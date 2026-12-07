import { afterEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import {
  claimBlockedCheckin,
  clearBlockedEpisode,
  countBlockedEpisodes,
  deferBlockedCheckin,
  getOpenBlockedEpisode,
  listOpenBlockedEpisodes,
  openBlockedEpisode,
} from '../src/db/repositories/blocked.js';
import { upsertPeople } from '../src/db/repositories/people.js';
import { updateTaskLocalFields, upsertTasks } from '../src/db/repositories/tasks.js';
import { countWorkdaysBetween, localDateTimeToUtc } from '../src/engine/dates.js';
import { evaluateTaskEscalation } from '../src/engine/ladder.js';
import { TaskSweeper } from '../src/engine/sweeper.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import type { TaskRecord } from '../src/types/domain.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

const BLOCKED_TASK = {
  slackListId: 'F_LIST_1',
  slackItemId: 'Rec_BLOCKED',
  title: 'Finish the vendor review',
  ownerSlackId: 'U_SARAH',
  dueDate: '2026-12-05',
  status: 'Blocked' as const,
  doneWhen: 'Signed copy in the shared drive',
  proofLink: null,
  proofFileIds: [],
  createdBy: 'U_MGR',
};

function makeMockSlack(
  db: Parameters<typeof upsertTasks>[0],
  posted: Array<{ channel: string; text: string }>,
) {
  const mockWeb = {
    users: { list: async () => ({ ok: true, members: [] }) },
    conversations: {
      open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `DM_${users}` } }),
    },
    chat: {
      postMessage: async (args: { channel: string; text: string }) => {
        posted.push({ channel: args.channel, text: args.text });
        return { ok: true, ts: `ts_${posted.length}` };
      },
    },
  };
  return new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
}

function mockListRepo(updates: Array<Record<string, unknown>>): SlackListRepo {
  return {
    fetchAllItems: async () => ({ schema: {} as never, items: [BLOCKED_TASK] }),
    updateTaskCells: async (_l: string, _r: string, patch: Record<string, unknown>) => {
      updates.push(patch);
    },
  } as unknown as SlackListRepo;
}

describe('Blocked tasks go quiet, not silent forever', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('counts working days without counting the Friday/Saturday weekend', () => {
    // 2026-12-07 is a Monday; 2026-12-11 Friday and 2026-12-12 Saturday are the weekend.
    expect(countWorkdaysBetween('2026-12-07', '2026-12-10', 'Asia/Dubai')).toBe(3);
    expect(countWorkdaysBetween('2026-12-07', '2026-12-14', 'Asia/Dubai')).toBe(5);
    expect(countWorkdaysBetween('2026-12-07', '2026-12-07', 'Asia/Dubai')).toBe(0);
  });

  it('keeps blocked tasks off the due-date ladder but marks them as blocked, not closed', () => {
    const task: TaskRecord = {
      ...BLOCKED_TASK,
      createdAt: new Date(),
      updatedAt: new Date(),
      archived: false,
    } as unknown as TaskRecord;

    const res = evaluateTaskEscalation({
      task,
      owner: { slackUserId: 'U_SARAH', displayName: 'Sarah', active: true } as never,
      nudgeSummary: undefined,
      now: localDateTimeToUtc('2026-12-10', 9, 5, 'Asia/Dubai'),
      timeZone: 'Asia/Dubai',
    });

    expect(res.eligible).toBe(false);
    expect(res.skipReason).toBe('blocked');
  });

  it('allows only one open episode per task and tracks repeat blockages', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    await upsertTasks(db, [BLOCKED_TASK]);

    const first = await openBlockedEpisode(db, {
      taskId: 'Rec_BLOCKED',
      reason: 'waiting on the vendor',
      blockedBy: 'U_SARAH',
      nextCheckinDate: '2026-12-11',
    });
    expect(first.checkinCount).toBe(0);

    // A second tap updates the open episode rather than opening a competing one.
    const second = await openBlockedEpisode(db, {
      taskId: 'Rec_BLOCKED',
      reason: 'still waiting on the vendor',
      blockedBy: 'U_SARAH',
      nextCheckinDate: '2026-12-18',
    });
    expect(second.id).toBe(first.id);
    expect(second.reason).toBe('still waiting on the vendor');
    expect(await listOpenBlockedEpisodes(db)).toHaveLength(1);

    // Clearing then blocking again is a new stretch, which is how "blocked twice
    // over" becomes a countable signal.
    expect(await clearBlockedEpisode(db, { taskId: 'Rec_BLOCKED', clearedBy: 'U_SARAH' })).toBe(
      true,
    );
    expect(await getOpenBlockedEpisode(db, 'Rec_BLOCKED')).toBeNull();

    await openBlockedEpisode(db, {
      taskId: 'Rec_BLOCKED',
      reason: 'vendor went quiet again',
      blockedBy: 'U_SARAH',
      nextCheckinDate: '2026-12-22',
    });
    expect(await countBlockedEpisodes(db, 'Rec_BLOCKED')).toBe(2);
  });

  it('claims a check-in exactly once, so two sweeps cannot both send it', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    await upsertTasks(db, [BLOCKED_TASK]);

    const episode = await openBlockedEpisode(db, {
      taskId: 'Rec_BLOCKED',
      reason: 'waiting on the vendor',
      blockedBy: 'U_SARAH',
      nextCheckinDate: '2026-12-10',
    });

    const first = await claimBlockedCheckin(db, {
      episodeId: episode.id,
      todayIso: '2026-12-10',
      nextCheckinDate: '2026-12-16',
    });
    expect(first?.checkinCount).toBe(1);

    // Same day, second attempt: the date guard has already moved, so nothing is sent.
    const second = await claimBlockedCheckin(db, {
      episodeId: episode.id,
      todayIso: '2026-12-10',
      nextCheckinDate: '2026-12-16',
    });
    expect(second).toBeNull();

    // Deferring pushes it out again, e.g. after the owner taps "Still blocked".
    await deferBlockedCheckin(db, { taskId: 'Rec_BLOCKED', nextCheckinDate: '2026-12-23' });
    const notYet = await claimBlockedCheckin(db, {
      episodeId: episode.id,
      todayIso: '2026-12-17',
      nextCheckinDate: '2026-12-30',
    });
    expect(notYet).toBeNull();
  });

  it('checks back after the quiet window, then tells the manager on the second check-in', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({
      DRY_RUN: false,
      BLOCKED_CHECKIN_WORKDAYS: 4,
      BLOCKED_MANAGER_NOTIFY_AFTER: 2,
    });

    await upsertPeople(db, [{ slackUserId: 'U_SARAH', displayName: 'Sarah' }]);
    await upsertTasks(db, [BLOCKED_TASK]);

    const posted: Array<{ channel: string; text: string }> = [];
    const updates: Array<Record<string, unknown>> = [];
    const slack = makeMockSlack(db, posted);
    const sweeper = new TaskSweeper({ config, db, slack, listRepo: mockListRepo(updates) });

    // Blocked on Monday 2026-12-07, first check-in due four working days later.
    await openBlockedEpisode(db, {
      taskId: 'Rec_BLOCKED',
      reason: 'waiting on the vendor to send the signed copy',
      blockedBy: 'U_SARAH',
      nextCheckinDate: '2026-12-10',
    });

    // Day 2: still inside the quiet window, so nothing is sent at all.
    const quiet = await sweeper.runSweep(localDateTimeToUtc('2026-12-08', 9, 15, 'Asia/Dubai'));
    expect(quiet.blockedCheckinsSent).toBe(0);
    expect(posted).toHaveLength(0);

    // Window elapsed: exactly one DM, to the owner only, and it asks rather than scolds.
    const firstCheck = await sweeper.runSweep(
      localDateTimeToUtc('2026-12-10', 9, 15, 'Asia/Dubai'),
    );
    expect(firstCheck.blockedCheckinsSent).toBe(1);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.channel).toBe('DM_U_SARAH');
    expect(posted[0]?.text).toContain('Still blocked?');
    expect(posted.some((m) => m.channel === 'DM_U_MGR')).toBe(false);

    // A later sweep the same day must not send again.
    const sameDay = await sweeper.runSweep(localDateTimeToUtc('2026-12-10', 9, 30, 'Asia/Dubai'));
    expect(sameDay.blockedCheckinsSent).toBe(0);
    expect(posted).toHaveLength(1);

    // Second check-in, four working days on: owner again, and now the manager once.
    const secondCheck = await sweeper.runSweep(
      localDateTimeToUtc('2026-12-16', 9, 15, 'Asia/Dubai'),
    );
    expect(secondCheck.blockedCheckinsSent).toBe(1);
    const managerDms = posted.filter((m) => m.channel === 'DM_U_MGR');
    expect(managerDms).toHaveLength(1);
    expect(managerDms[0]?.text).toContain('Blocker not clearing');

    // Third check-in: owner still asked, manager not told twice about the same stretch.
    const thirdCheck = await sweeper.runSweep(
      localDateTimeToUtc('2026-12-22', 9, 15, 'Asia/Dubai'),
    );
    expect(thirdCheck.blockedCheckinsSent).toBe(1);
    expect(posted.filter((m) => m.channel === 'DM_U_MGR')).toHaveLength(1);

    // The owner was never told their work was late or inadequate.
    for (const msg of posted.filter((m) => m.channel === 'DM_U_SARAH')) {
      expect(msg.text).not.toMatch(/overdue|late|failed|incomplete/i);
    }
  });

  it('closes the episode when someone moves the row off Blocked in Slack', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({ DRY_RUN: false });

    await upsertPeople(db, [{ slackUserId: 'U_SARAH', displayName: 'Sarah' }]);
    await upsertTasks(db, [BLOCKED_TASK]);
    await openBlockedEpisode(db, {
      taskId: 'Rec_BLOCKED',
      reason: 'waiting on the vendor',
      blockedBy: 'U_SARAH',
      nextCheckinDate: '2026-12-10',
    });

    const posted: Array<{ channel: string; text: string }> = [];
    const slack = makeMockSlack(db, posted);

    // The List is the human-facing record: someone sets it back to In progress there.
    const listRepo = {
      fetchAllItems: async () => ({
        schema: {} as never,
        items: [{ ...BLOCKED_TASK, status: 'In progress' as const }],
      }),
      updateTaskCells: async () => undefined,
    } as unknown as SlackListRepo;

    const sweeper = new TaskSweeper({ config, db, slack, listRepo });
    const res = await sweeper.runSweep(localDateTimeToUtc('2026-12-10', 9, 15, 'Asia/Dubai'));

    expect(res.blockedEpisodesCleared).toBe(1);
    expect(res.blockedCheckinsSent).toBe(0);
    expect(await getOpenBlockedEpisode(db, 'Rec_BLOCKED')).toBeNull();
  });

  it('does not check in on an owner who is on leave', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({ DRY_RUN: false });

    await upsertPeople(db, [{ slackUserId: 'U_SARAH', displayName: 'Sarah' }]);
    await upsertTasks(db, [BLOCKED_TASK]);
    await updateTaskLocalFields(db, 'Rec_BLOCKED', { status: 'Blocked' });
    await db.query(`UPDATE people SET on_leave_until = '2026-12-20' WHERE slack_user_id = $1`, [
      'U_SARAH',
    ]);
    await openBlockedEpisode(db, {
      taskId: 'Rec_BLOCKED',
      reason: 'waiting on the vendor',
      blockedBy: 'U_SARAH',
      nextCheckinDate: '2026-12-10',
    });

    const posted: Array<{ channel: string; text: string }> = [];
    const slack = makeMockSlack(db, posted);
    const updates: Array<Record<string, unknown>> = [];
    const sweeper = new TaskSweeper({ config, db, slack, listRepo: mockListRepo(updates) });

    const res = await sweeper.runSweep(localDateTimeToUtc('2026-12-10', 9, 15, 'Asia/Dubai'));
    expect(res.blockedCheckinsSent).toBe(0);
    expect(posted).toHaveLength(0);
  });

  it('writes nothing in DRY_RUN and does not repeat the same check-in every sweep', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({ DRY_RUN: true });

    await upsertPeople(db, [{ slackUserId: 'U_SARAH', displayName: 'Sarah' }]);
    await upsertTasks(db, [BLOCKED_TASK]);
    const episode = await openBlockedEpisode(db, {
      taskId: 'Rec_BLOCKED',
      reason: 'waiting on the vendor',
      blockedBy: 'U_SARAH',
      nextCheckinDate: '2026-12-10',
    });

    const posted: Array<{ channel: string; text: string }> = [];
    const mockWeb = {
      users: { list: async () => ({ ok: true, members: [] }) },
      conversations: { open: async () => ({ ok: true, channel: { id: 'DM_X' } }) },
      chat: {
        postMessage: async (args: { channel: string; text: string }) => {
          posted.push(args);
          return { ok: true, ts: 'ts_1' };
        },
      },
    };
    const slack = new PulseSlackClient(mockWeb as never, { dryRun: true, staggerMs: 0, db });
    const updates: Array<Record<string, unknown>> = [];
    const sweeper = new TaskSweeper({ config, db, slack, listRepo: mockListRepo(updates) });

    const first = await sweeper.runSweep(localDateTimeToUtc('2026-12-10', 9, 15, 'Asia/Dubai'));
    expect(first.blockedCheckinsSent).toBe(1);
    // Nothing reached Slack, and the episode was not advanced, so flipping DRY_RUN off
    // later does not swallow the first real check-in.
    expect(posted).toHaveLength(0);
    const afterDry = await getOpenBlockedEpisode(db, 'Rec_BLOCKED');
    expect(afterDry?.checkinCount).toBe(0);
    expect(afterDry?.nextCheckinDate).toBe(episode.nextCheckinDate);

    // The dry-run log does not repeat the same check-in on every 15-minute sweep.
    const second = await sweeper.runSweep(localDateTimeToUtc('2026-12-10', 9, 30, 'Asia/Dubai'));
    expect(second.blockedCheckinsSent).toBe(0);
  });
});

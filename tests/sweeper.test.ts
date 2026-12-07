import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { upsertPeople } from '../src/db/repositories/people.js';
import { upsertTasks } from '../src/db/repositories/tasks.js';
import { createRecurringRule } from '../src/db/repositories/recurring.js';
import { localDateTimeToUtc } from '../src/engine/dates.js';
import { TaskSweeper } from '../src/engine/sweeper.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

describe('TaskSweeper end-to-end sweep and idempotency', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('runs idempotently across simulated restarts and supports DRY_RUN safely', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;

    const postCalls: Array<{ channel: string; text: string }> = [];
    const mockWeb = {
      users: {
        list: async () => ({
          ok: true,
          members: [
            { id: 'U_SARAH', name: 'sarah', real_name: 'Sarah Ali', profile: { display_name: 'Sarah' } },
            { id: 'U_MGR', name: 'mgr', real_name: 'Manager', profile: { display_name: 'Manager' } },
          ],
        }),
      },
      conversations: {
        open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `DM_${users}` } }),
      },
      chat: {
        postMessage: async (args: { channel: string; text: string }) => {
          postCalls.push({ channel: args.channel, text: args.text });
          return { ok: true, ts: `ts_${postCalls.length}` };
        },
      },
    };

    const mockListItems = [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_1',
        title: 'Compliance report',
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-07', // due today (Monday)
        status: 'Not started' as const,
        doneWhen: 'PDF in drive',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ];

    const mockListRepo = {
      fetchAllItems: async () => ({ schema: {} as never, items: mockListItems }),
      createTaskRow: vi.fn(async () => 'Rec_RECUR_1'),
    } as unknown as SlackListRepo;

    await createRecurringRule(db, {
      slackListId: 'F_LIST_1',
      title: 'Daily standup summary',
      ownerSlackId: 'U_SARAH',
      doneWhen: 'Posted in channel',
      cadence: 'daily_workdays',
      leadDays: 1,
    });

    const sweepTime = localDateTimeToUtc('2026-12-07', 9, 15, 'Asia/Dubai');

    // 1. First run in DRY_RUN=true: sends 0 real Slack messages and does NOT record real nudges
    const dryConfig = createTestConfig({ DRY_RUN: true });
    const drySlack = new PulseSlackClient(mockWeb as never, { dryRun: true, staggerMs: 0, db });
    const drySweeper = new TaskSweeper({
      config: dryConfig,
      db,
      slack: drySlack,
      listRepo: mockListRepo,
    });

    const dryRes = await drySweeper.runSweep(sweepTime);
    expect(dryRes.nudgesSent).toBe(1);
    expect(dryRes.recurringCreated).toBe(1);
    expect(postCalls).toHaveLength(0); // DRY_RUN never calls chat.postMessage!

    // 2. Switch to LIVE: first live sweep sends the real DM + creates recurring row
    const liveConfig = createTestConfig({ DRY_RUN: false });
    const liveSlack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const liveSweeper1 = new TaskSweeper({
      config: liveConfig,
      db,
      slack: liveSlack,
      listRepo: mockListRepo,
    });
    const liveRes1 = await liveSweeper1.runSweep(sweepTime);
    expect(liveRes1.nudgesSent).toBe(1);
    expect(liveRes1.recurringCreated).toBe(1);
    expect(postCalls).toHaveLength(1);
    expect(postCalls[0]?.channel).toBe('DM_U_SARAH');

    // 3. Simulated process restart at 09:30: second TaskSweeper instance MUST NOT double-nudge!
    const liveSweeper2 = new TaskSweeper({
      config: liveConfig,
      db,
      slack: liveSlack,
      listRepo: mockListRepo,
    });
    const liveRes2 = await liveSweeper2.runSweep(
      localDateTimeToUtc('2026-12-07', 9, 30, 'Asia/Dubai'),
    );
    expect(liveRes2.nudgesSent).toBe(0);
    expect(liveRes2.recurringCreated).toBe(0);
    expect(postCalls).toHaveLength(1);
  });

  it('claims the rung in Postgres before sending, so a crash after the DM never re-nudges', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;

    const postCalls: string[] = [];
    let failAfterSend = true;
    const mockWeb = {
      users: { list: async () => ({ ok: true, members: [] }) },
      conversations: {
        open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `DM_${users}` } }),
      },
      chat: {
        postMessage: async (args: { channel: string }) => {
          postCalls.push(args.channel);
          // Slack delivered the DM, then the process died before anything was written back.
          if (failAfterSend) throw new Error('process died after delivery');
          return { ok: true, ts: `ts_${postCalls.length}` };
        },
      },
    };

    const items = [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_CRASH',
        title: 'Crash-window task',
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-07',
        status: 'Not started' as const,
        doneWhen: 'Submitted',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ];
    const mockListRepo = {
      fetchAllItems: async () => ({ schema: {} as never, items }),
    } as unknown as SlackListRepo;

    const config = createTestConfig({ DRY_RUN: false });
    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const sweepTime = localDateTimeToUtc('2026-12-07', 9, 15, 'Asia/Dubai');

    const sweeper1 = new TaskSweeper({ config, db, slack, listRepo: mockListRepo });
    await expect(sweeper1.runSweep(sweepTime)).rejects.toThrow('process died after delivery');
    expect(postCalls).toHaveLength(1);

    // Fresh process, fresh in-memory state: the Postgres claim is the only thing stopping a repeat.
    failAfterSend = false;
    const sweeper2 = new TaskSweeper({ config, db, slack, listRepo: mockListRepo });
    const res = await sweeper2.runSweep(localDateTimeToUtc('2026-12-07', 9, 30, 'Asia/Dubai'));
    expect(res.nudgesSent).toBe(0);
    expect(postCalls).toHaveLength(1);
  });

  it('releases the claim when Slack rejects the send, so the next sweep retries', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;

    const postCalls: string[] = [];
    let slackAccepts = false;
    const mockWeb = {
      users: { list: async () => ({ ok: true, members: [] }) },
      conversations: {
        open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `DM_${users}` } }),
      },
      chat: {
        postMessage: async (args: { channel: string }) => {
          postCalls.push(args.channel);
          return slackAccepts ? { ok: true, ts: `ts_${postCalls.length}` } : { ok: false };
        },
      },
    };

    const items = [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_RETRY',
        title: 'Retryable task',
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-07',
        status: 'Not started' as const,
        doneWhen: 'Submitted',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ];
    const mockListRepo = {
      fetchAllItems: async () => ({ schema: {} as never, items }),
    } as unknown as SlackListRepo;

    const config = createTestConfig({ DRY_RUN: false });
    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const sweeper = new TaskSweeper({ config, db, slack, listRepo: mockListRepo });

    const first = await sweeper.runSweep(localDateTimeToUtc('2026-12-07', 9, 15, 'Asia/Dubai'));
    expect(first.nudgesSent).toBe(0);
    expect(first.errorCount).toBe(1);

    slackAccepts = true;
    const second = await sweeper.runSweep(localDateTimeToUtc('2026-12-07', 9, 30, 'Asia/Dubai'));
    expect(second.nudgesSent).toBe(1);
    expect(postCalls).toHaveLength(2);
  });

  it('respects RUNG4_POST_TO_CHANNEL toggle on 3+ days overdue tasks', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;

    await upsertPeople(db, [{ slackUserId: 'U_SARAH', displayName: 'Sarah' }]);
    await upsertTasks(db, [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_OLD',
        title: 'Very overdue task',
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-03',
        status: 'In progress',
        doneWhen: 'Done',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ]);

    const channelsPosted: string[] = [];
    const mockWeb = {
      users: { list: async () => ({ ok: true, members: [] }) },
      conversations: {
        open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `DM_${users}` } }),
      },
      chat: {
        postMessage: async (args: { channel: string }) => {
          channelsPosted.push(args.channel);
          return { ok: true, ts: `ts_${channelsPosted.length}` };
        },
      },
    };
    const mockListRepo = {
      fetchAllItems: async () => ({
        schema: {} as never,
        items: [
          {
            slackListId: 'F_LIST_1',
            slackItemId: 'Rec_OLD',
            title: 'Very overdue task',
            ownerSlackId: 'U_SARAH',
            dueDate: '2026-12-03',
            status: 'In progress' as const,
            doneWhen: 'Done',
            proofLink: null,
            proofFileIds: [],
            createdBy: 'U_MGR',
          },
        ],
      }),
    } as unknown as SlackListRepo;

    const dmOnlyConfig = createTestConfig({ RUNG4_POST_TO_CHANNEL: false });
    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const sweeper = new TaskSweeper({ config: dmOnlyConfig, db, slack, listRepo: mockListRepo });

    await sweeper.runSweep(localDateTimeToUtc('2026-12-07', 9, 5, 'Asia/Dubai'));
    expect(channelsPosted).toEqual(['DM_U_SARAH', 'DM_U_MGR']);
    expect(channelsPosted).not.toContain('C_TEAM');
  });
});

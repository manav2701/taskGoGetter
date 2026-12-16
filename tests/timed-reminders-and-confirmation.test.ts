import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { upsertPeople } from '../src/db/repositories/people.js';
import { getTaskById, upsertTasks } from '../src/db/repositories/tasks.js';
import { getLocalParts, localDateTimeToUtc } from '../src/engine/dates.js';
import { computeTargetRung, computeTimedLadderThresholds, evaluateTaskEscalation } from '../src/engine/ladder.js';
import { TaskSweeper } from '../src/engine/sweeper.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import { executePulseTool } from '../src/tools/pulse-tools.js';
import type { PersonRecord, TaskRecord } from '../src/types/domain.js';
import { createFakeAiRouter } from './helpers/fake-ai.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

const sarah: PersonRecord = {
  slackUserId: 'U_SARAH',
  displayName: 'Sarah Ali',
  realName: 'Sarah Ali',
  email: 'sarah@fcpathway.com',
  tz: 'Asia/Dubai',
  active: true,
  onLeaveUntil: null,
  updatedAt: new Date(),
};

describe('Percentage Reminders (50% / 85% / Due / +1d / +3d Final), Friday Digest & AI Manager Confirmation', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('computes exact 50%, 85%, Due, +1d, and +3d thresholds for same-day and multi-day timed deadlines', () => {
    // 1. Same-day task: 2026-12-15 10:00 -> 18:00 (8 hours)
    const sameCreated = localDateTimeToUtc('2026-12-15', 10, 0, 'Asia/Dubai');
    const sameThresholds = computeTimedLadderThresholds({
      createdAt: sameCreated,
      dueDate: '2026-12-15',
      dueTime: '18:00',
      timeZone: 'Asia/Dubai',
    });
    expect(sameThresholds.isSameDay).toBe(true);
    // 50% of 8h = 14:00, 85% of 8h = 16:48, Due = 18:00
    expect(sameThresholds.halfwayAt.toISOString()).toBe(
      localDateTimeToUtc('2026-12-15', 14, 0, 'Asia/Dubai').toISOString(),
    );
    expect(sameThresholds.almostDueAt.toISOString()).toBe(
      localDateTimeToUtc('2026-12-15', 16, 48, 'Asia/Dubai').toISOString(),
    );
    expect(sameThresholds.dueAt.toISOString()).toBe(
      localDateTimeToUtc('2026-12-15', 18, 0, 'Asia/Dubai').toISOString(),
    );

    const optsSame = { createdAt: sameCreated, dueTime: '18:00' };
    expect(computeTargetRung('2026-12-15', localDateTimeToUtc('2026-12-15', 13, 59, 'Asia/Dubai'), 'Asia/Dubai', optsSame)).toBe(0);
    expect(computeTargetRung('2026-12-15', localDateTimeToUtc('2026-12-15', 14, 0, 'Asia/Dubai'), 'Asia/Dubai', optsSame)).toBe(1);
    expect(computeTargetRung('2026-12-15', localDateTimeToUtc('2026-12-15', 16, 47, 'Asia/Dubai'), 'Asia/Dubai', optsSame)).toBe(1);
    expect(computeTargetRung('2026-12-15', localDateTimeToUtc('2026-12-15', 16, 48, 'Asia/Dubai'), 'Asia/Dubai', optsSame)).toBe(2);
    expect(computeTargetRung('2026-12-15', localDateTimeToUtc('2026-12-15', 18, 0, 'Asia/Dubai'), 'Asia/Dubai', optsSame)).toBe(3);
    expect(computeTargetRung('2026-12-15', localDateTimeToUtc('2026-12-16', 18, 0, 'Asia/Dubai'), 'Asia/Dubai', optsSame)).toBe(4);
    expect(computeTargetRung('2026-12-15', localDateTimeToUtc('2026-12-18', 18, 0, 'Asia/Dubai'), 'Asia/Dubai', optsSame)).toBe(5);

    // 2. Multi-day task guarantees reminder at least on due-day morning even if 85% falls later in afternoon
    const multiCreated = localDateTimeToUtc('2026-12-16', 9, 0, 'Asia/Dubai');
    const multiThresholds = computeTimedLadderThresholds({
      createdAt: multiCreated,
      dueDate: '2026-12-17',
      dueTime: '22:00',
      timeZone: 'Asia/Dubai',
    });
    expect(multiThresholds.isSameDay).toBe(false);
    // 85% falls at Dec 17 16:27, so multi-day caps Rung 2 to Dec 17 09:00 morning
    expect(multiThresholds.almostDueAt.toISOString()).toBe(
      localDateTimeToUtc('2026-12-17', 9, 0, 'Asia/Dubai').toISOString(),
    );

    // Same-day Friday timed task evaluates cleanly on Friday
    const fridayTimedTask: TaskRecord = {
      slackListId: 'F_LIST_1',
      slackItemId: 'Rec_FRI_TIMED',
      title: 'Send Friday partner recap',
      ownerSlackId: 'U_SARAH',
      dueDate: '2026-12-18', // Friday
      dueTime: '17:00',
      status: 'In progress',
      doneWhen: 'Link posted',
      proofLink: null,
      proofFileIds: [],
      createdBy: 'U_MGR',
      createdAt: localDateTimeToUtc('2026-12-18', 9, 0, 'Asia/Dubai'),
      updatedAt: localDateTimeToUtc('2026-12-18', 9, 0, 'Asia/Dubai'),
      archived: false,
    };
    const fridayEval = evaluateTaskEscalation({
      task: fridayTimedTask,
      owner: sarah,
      nudgeSummary: undefined,
      now: localDateTimeToUtc('2026-12-18', 13, 30, 'Asia/Dubai'), // > 50%
      timeZone: 'Asia/Dubai',
    });
    expect(fridayEval).toEqual({ eligible: true, targetRung: 1 });
  });

  it('sends +3d final overdue Manager notification, sends deduplicated Friday End-of-Week incomplete Manager digest, and requires Manager confirmation before delegating in AI agent', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const { db } = setup;
    const config = createTestConfig({
      DRY_RUN: false,
      PULSE_MANAGER_ID: 'U_MGR',
      RUNG4_POST_TO_CHANNEL: false,
    });

    await upsertPeople(db, [
      {
        slackUserId: 'U_MGR',
        displayName: 'Muhad',
        email: 'muhad@esqyre.com',
        tz: 'Asia/Dubai',
        companies: ['Esqyre'],
        dashboardRole: 'manager',
        isOwner: true,
      },
      {
        slackUserId: 'U_SARAH',
        displayName: 'Sarah Ali',
        email: 'sarah@fcpathway.com',
        tz: 'Asia/Dubai',
        companies: ['FCB Academy UAE'],
      },
    ]);

    const sentMessages: Array<{ channel: string; text: string }> = [];
    const mockWeb = {
      users: { list: async () => ({ ok: true, members: [] }) },
      conversations: {
        open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `DM_${users}` } }),
      },
      chat: {
        postMessage: async (args: { channel: string; text: string }) => {
          sentMessages.push({ channel: args.channel, text: args.text });
          return { ok: true, ts: `ts_${sentMessages.length}` };
        },
      },
    };

    const timedOverdueTask: TaskRecord = {
      slackListId: 'F_LIST_1',
      slackItemId: 'Rec_3D',
      title: 'Submit sponsorship contract',
      ownerSlackId: 'U_SARAH',
      dueDate: '2026-12-14',
      dueTime: '17:00',
      status: 'In progress',
      doneWhen: 'Signed PDF',
      proofLink: null,
      proofFileIds: [],
      createdBy: 'U_MGR',
      createdAt: localDateTimeToUtc('2026-12-12', 10, 0, 'Asia/Dubai'),
      updatedAt: localDateTimeToUtc('2026-12-12', 10, 0, 'Asia/Dubai'),
      archived: false,
    };

    let createdSlackItems = 0;
    const listRepo = {
      fetchAllItems: async () => ({
        schema: {} as never,
        items: [
          {
            slackListId: timedOverdueTask.slackListId,
            slackItemId: timedOverdueTask.slackItemId,
            title: timedOverdueTask.title,
            ownerSlackId: timedOverdueTask.ownerSlackId,
            dueDate: timedOverdueTask.dueDate,
            dueTime: timedOverdueTask.dueTime,
            status: timedOverdueTask.status,
            doneWhen: timedOverdueTask.doneWhen,
            proofLink: null,
            proofFileIds: [],
            createdBy: 'U_MGR',
          },
        ],
      }),
      createTaskRow: vi.fn(async () => {
        createdSlackItems += 1;
        return `Rec_NEW_${createdSlackItems}`;
      }),
      updateTaskCells: async () => undefined,
    } as unknown as SlackListRepo;

    await upsertTasks(db, [
      {
        slackListId: timedOverdueTask.slackListId,
        slackItemId: timedOverdueTask.slackItemId,
        title: timedOverdueTask.title,
        ownerSlackId: timedOverdueTask.ownerSlackId,
        dueDate: timedOverdueTask.dueDate,
        dueTime: timedOverdueTask.dueTime,
        status: timedOverdueTask.status,
        doneWhen: timedOverdueTask.doneWhen,
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ]);

    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const sweeper = new TaskSweeper({ config, db, slack, listRepo });

    // Friday 2026-12-18 at 17:30 Asia/Dubai -> +3d overdue triggers Rung 5 final notice (assignee + Manager) + Friday End-of-Week Manager Digest!
    const fridayTime = localDateTimeToUtc('2026-12-18', 17, 30, 'Asia/Dubai');
    await sweeper.runSweep(fridayTime);

    expect(sentMessages.some((m) => m.channel === 'DM_U_MGR' && m.text.includes('Friday end-of-week'))).toBe(true);
    expect(sentMessages.some((m) => m.channel === 'DM_U_SARAH' && m.text.includes('rung 5'))).toBe(true);
    expect(sentMessages.some((m) => m.channel === 'DM_U_MGR' && m.text.includes('Final +3d overdue'))).toBe(true);

    // Re-running sweep 15 mins later on Friday MUST NOT re-send Rung 5 OR Friday Digest ("and that's it")
    const countBefore = sentMessages.length;
    await sweeper.runSweep(localDateTimeToUtc('2026-12-18', 17, 45, 'Asia/Dubai'));
    expect(sentMessages.length).toBe(countBefore);

    // Even days later (+6d overdue), NO additional rung exists after +3d Rung 5!
    await sweeper.runSweep(localDateTimeToUtc('2026-12-21', 10, 0, 'Asia/Dubai'));
    expect(sentMessages.length).toBe(countBefore);

    // Interactive AI agent (requireConfirmation: true) MUST hold draft for Manager Confirmation before creating
    const currentDubaiDateIso = getLocalParts(new Date(), 'Asia/Dubai').dateIso;
    const { ai } = createFakeAiRouter({
      respond: () => ({
        data: {
          tasks: [
            {
              title: 'Prepare 20 UAE sponsorship pitch emails for FCB Academy UAE',
              owner_hint: 'Sarah Ali',
              due_date: currentDubaiDateIso,
              due_time: '17:00',
              company: 'FCB Academy UAE',
              priority: 'high',
              description: 'Draft outreach copy + list 20 sponsors.',
              subtasks: ['List 20 prospects', 'Draft pitch deck link', 'Send tracker sheet'],
              was_elaborated: true,
              done_when: 'Google Sheet link with 20 sponsor contacts submitted before 5pm',
              confidence: 0.94,
            },
          ],
        },
      }),
    });

    const draftRes = await executePulseTool(
      { config, db, slack, listRepo, ai, actorSlackId: 'U_MGR', actorName: 'Muhad', requireConfirmation: true },
      'assign_and_elaborate_tasks',
      { request: 'Sarah send 20 FCB sponsors today at 5pm' },
    );
    expect(draftRes.data.awaitingManagerConfirmation).toBe(true);
    expect(draftRes.prose).toContain('Main task:');
    expect(draftRes.prose).toContain('Subtasks:');
    expect(draftRes.prose).toContain(`${currentDubaiDateIso} at 17:00`);
    expect(createdSlackItems).toBe(0); // Not created until Manager confirms!

    const draftId = String(draftRes.data.draftId);
    const confirmRes = await executePulseTool(
      { config, db, slack, listRepo, ai, actorSlackId: 'U_MGR', actorName: 'Muhad', requireConfirmation: true },
      'confirm_and_delegate_draft',
      { draftId },
    );
    expect(confirmRes.prose).toContain('Confirmed & delegated 1 task');
    expect(createdSlackItems).toBe(1);
    const saved = await getTaskById(db, 'Rec_NEW_1');
    expect(saved?.dueDate).toBe(currentDubaiDateIso);
    expect(saved?.dueTime).toBe('17:00');
  });
});

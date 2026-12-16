import type { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import { upsertPeople } from '../src/db/repositories/people.js';
import { upsertTasks } from '../src/db/repositories/tasks.js';
import { createAndNotifyTasks } from '../src/plan/assign.js';
import {
  buildAppHomeView,
  buildAskMoModal,
  buildLeaveRequestModal,
  buildSelfTaskModal,
  buildTeamAssignModal,
  publishPulseAppHome,
  setRecentMoReply,
  sortTasksByPriorityAndDue,
} from '../src/slack/app-home.js';
import { ACTION_IDS, buildAssignmentDmBlocks, CALLBACK_IDS } from '../src/slack/blocks.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

describe('Compact SS2 Assignment DMs & Slack App Home Dashboard', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('builds compact SS2 assignment DMs with Due/Status/Done-when fields and all 5 action buttons', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;

    const posted: Array<{ channel: string; text: string; blocks?: unknown[] }> = [];
    const mockWeb = {
      conversations: {
        open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `DM_${users}` } }),
      },
      chat: {
        postMessage: async (args: { channel: string; text: string; blocks?: unknown[] }) => {
          posted.push(args);
          return { ok: true, ts: `ts_${posted.length}` };
        },
      },
    };
    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const listRepo = {
      createTaskRow: async () => 'Rec_COMPACT_1',
    } as unknown as SlackListRepo;

    await createAndNotifyTasks({
      db,
      slack,
      listRepo,
      listId: 'F_LIST_1',
      rows: [
        {
          title: 'Finalize sponsor outreach sheet',
          ownerSlackId: 'U_ANJOOM',
          dueDate: '2026-12-18',
          dueTime: '17:00',
          doneWhen: 'Google Sheet link with 20 sponsor leads attached in Slack',
          company: 'Esqyre',
          priority: 'high',
          description: 'Very long internal paragraph that should NOT bloat the DM card.',
          subtasks: [
            { id: 's1', title: 'Step 1', done: false },
            { id: 's2', title: 'Step 2', done: false },
          ],
        },
      ],
      actorId: 'U_MANAV',
      managerId: 'U_MGR',
      contextTag: 'test_compact',
    });

    const assigneeDm = posted.find((p) => p.channel === 'DM_U_ANJOOM');
    expect(assigneeDm).toBeDefined();
    const blocksJson = JSON.stringify(assigneeDm?.blocks ?? []);
    expect(blocksJson).toContain('*Due:*');
    expect(blocksJson).toContain('*Status:*');
    expect(blocksJson).toContain('*Done when:*');
    expect(blocksJson).toContain('2 checklist steps in Pulse');
    expect(blocksJson).not.toContain('Very long internal paragraph');
    expect(blocksJson).toContain(ACTION_IDS.MARK_DONE);
    expect(blocksJson).toContain(ACTION_IDS.SNOOZE_1D);
    expect(blocksJson).toContain(ACTION_IDS.BLOCKED);
    expect(blocksJson).toContain(ACTION_IDS.NOT_MINE);
    expect(blocksJson).toContain(ACTION_IDS.COPY_AI_PROMPT);

    const directBlocks = buildAssignmentDmBlocks('<@U_MANAV> assigned you a task:', [
      {
        slackItemId: 'Rec_1',
        slackListId: 'F_LIST_1',
        title: 'Quick check',
        company: 'Fractur',
        dueDate: '2026-12-20',
        dueTime: '18:00',
        status: 'Not started',
        priority: 'urgent',
        doneWhen: 'Link attached',
      },
    ]);
    expect(JSON.stringify(directBlocks)).toContain('Priority: *URGENT*');
  });

  it('publishes tailored App Home for employees (priority-sorted + self-task + Ask Mo) vs managers (consolidated team view)', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({
      DASHBOARD_MANAGER_ONLY: true,
      DASHBOARD_MANAGER_EMAILS: 'manav@fractur.co',
      dashboardManagerEmails: ['manav@fractur.co'],
      BASE_URL: 'https://pulse.example.com',
    });

    await upsertPeople(db, [
      {
        slackUserId: 'U_MANAV',
        displayName: 'Manav Mehta',
        email: 'manav@fractur.co',
        companies: ['Fractur', 'Esqyre'],
        isOwner: true,
      },
      {
        slackUserId: 'U_ANJOOM',
        displayName: 'Anjoom Abdulla',
        email: 'anjoom@esqyre.com',
        companies: ['Esqyre'],
      },
    ]);

    await upsertTasks(db, [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_LOW',
        title: 'Organize shared assets folder',
        ownerSlackId: 'U_ANJOOM',
        dueDate: '2026-12-22',
        status: 'Not started',
        company: 'Esqyre',
        priority: 'low',
        doneWhen: 'Folder link shared',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MANAV',
      },
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_URGENT',
        title: 'Launch HR Spoke onboarding',
        ownerSlackId: 'U_ANJOOM',
        dueDate: '2026-12-17',
        status: 'In progress',
        company: 'Esqyre',
        priority: 'urgent',
        doneWhen: 'System live screenshot',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MANAV',
      },
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_DONE',
        title: 'Approve December holiday list',
        ownerSlackId: 'U_ANJOOM',
        dueDate: '2026-12-14',
        status: 'Done',
        company: 'Esqyre',
        priority: 'normal',
        doneWhen: 'Published to team',
        proofLink: 'https://example.com',
        proofFileIds: [],
        createdBy: 'U_MANAV',
      },
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_MGR',
        title: 'Sign partner MSA for FCB',
        ownerSlackId: 'U_MANAV',
        dueDate: '2026-12-16',
        status: 'Blocked',
        company: 'FCB Academy UAE',
        priority: 'high',
        doneWhen: 'Signed PDF uploaded',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MANAV',
      },
    ]);

    setRecentMoReply('U_ANJOOM', 'What is urgent today?', 'Launch HR Spoke onboarding is Urgent.');

    const published: Array<{ user_id: string; view: unknown }> = [];
    const fakeClient = {
      views: {
        publish: async (arg: { user_id: string; view: unknown }) => {
          published.push(arg);
          return { ok: true };
        },
      },
    };

    // Publish Employee App Home (Anjoom - member)
    await publishPulseAppHome({
      client: fakeClient as never,
      db,
      config,
      slackUserId: 'U_ANJOOM',
    });

    const empPub = published.find((p) => p.user_id === 'U_ANJOOM');
    expect(empPub).toBeDefined();
    const empJson = JSON.stringify(empPub?.view);
    expect(empJson).toContain(ACTION_IDS.HOME_NEW_SELF_TASK);
    expect(empJson).toContain(ACTION_IDS.HOME_ASK_MO);
    expect(empJson).toContain(ACTION_IDS.HOME_REQUEST_LEAVE);
    expect(empJson).toContain('Launch HR Spoke onboarding is Urgent.');
    expect(empJson).not.toContain(ACTION_IDS.HOME_ASSIGN_TEAM);
    expect(empJson).not.toContain('Manager Consolidated Team View');
    // Priority ordering: URGENT appears before LOW
    expect(empJson.indexOf('Launch HR Spoke onboarding')).toBeLessThan(
      empJson.indexOf('Organize shared assets folder'),
    );
    expect((empPub?.view as { blocks: unknown[] }).blocks.length).toBeLessThanOrEqual(95);

    // Publish Manager App Home (Manav - manager)
    await publishPulseAppHome({
      client: fakeClient as never,
      db,
      config,
      slackUserId: 'U_MANAV',
    });
    const mgrPub = published.find((p) => p.user_id === 'U_MANAV');
    const mgrJson = JSON.stringify(mgrPub?.view);
    expect(mgrJson).toContain(ACTION_IDS.HOME_ASSIGN_TEAM);
    expect(mgrJson).toContain('Web Dashboard');
    expect(mgrJson).toContain('Manager Consolidated Team View');
    expect(mgrJson).toContain('Anjoom Abdulla');
    expect(mgrJson).toContain('Launch HR Spoke onboarding');

    // Modals & sorting unit checks
    expect(buildSelfTaskModal({ todayIso: '2026-12-16', defaultDueDate: '2026-12-18' }).callback_id).toBe(
      CALLBACK_IDS.SELF_TASK_MODAL,
    );
    expect(buildTeamAssignModal({ defaultDueDate: '2026-12-18' }).callback_id).toBe(
      CALLBACK_IDS.TEAM_ASSIGN_MODAL,
    );
    expect(buildAskMoModal().callback_id).toBe(CALLBACK_IDS.ASK_MO_MODAL);
    expect(buildLeaveRequestModal({ todayIso: '2026-12-16' }).callback_id).toBe(
      CALLBACK_IDS.LEAVE_MODAL,
    );

    const sorted = sortTasksByPriorityAndDue([
      {
        slackListId: 'L',
        slackItemId: '1',
        title: 'Low later',
        ownerSlackId: 'U1',
        dueDate: '2026-12-16',
        status: 'Not started',
        priority: 'low',
        doneWhen: 'x',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U1',
        createdAt: new Date(),
        updatedAt: new Date(),
        archived: false,
      },
      {
        slackListId: 'L',
        slackItemId: '2',
        title: 'Urgent',
        ownerSlackId: 'U1',
        dueDate: '2026-12-20',
        status: 'Not started',
        priority: 'urgent',
        doneWhen: 'x',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U1',
        createdAt: new Date(),
        updatedAt: new Date(),
        archived: false,
      },
    ]);
    expect(sorted[0]?.title).toBe('Urgent');
    expect(buildAppHomeView).toBeTypeOf('function');
  });
});

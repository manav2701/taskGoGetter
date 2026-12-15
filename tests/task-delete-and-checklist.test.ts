import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { upsertPeople } from '../src/db/repositories/people.js';
import { insertProof } from '../src/db/repositories/proofs.js';
import {
  addTaskComment,
  getTaskById,
  listMonthlyCompletionChecklist,
  upsertTasks,
} from '../src/db/repositories/tasks.js';
import { appendVerdict } from '../src/db/repositories/verdicts.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import { executePulseTool } from '../src/tools/pulse-tools.js';
import { SESSION_COOKIE_NAME, signSessionCookie } from '../src/web/auth.js';
import { createHttpHandler } from '../src/web/server.js';
import { createFakeAiRouter } from './helpers/fake-ai.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

async function invokeHttp(
  handler: ReturnType<typeof createHttpHandler>,
  opts: {
    method: string;
    url: string;
    body?: string | Buffer;
    headers?: Record<string, string>;
  },
): Promise<{ status: number; headers: Record<string, string | string[]>; body: string }> {
  const reqStream = new PassThrough() as unknown as IncomingMessage;
  reqStream.method = opts.method;
  reqStream.url = opts.url;
  reqStream.headers = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) {
    if (!reqStream.headers['content-type']) {
      reqStream.headers['content-type'] = 'application/x-www-form-urlencoded';
    }
    reqStream.end(opts.body);
  } else {
    reqStream.end();
  }

  let status = 200;
  const headers: Record<string, string | string[]> = {};
  const chunks: Buffer[] = [];

  const res = {
    setHeader(name: string, val: string | string[]) {
      headers[name.toLowerCase()] = val;
    },
    writeHead(code: number, hdrs?: Record<string, string>) {
      status = code;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          headers[k.toLowerCase()] = v;
        }
      }
      return this;
    },
    end(chunk?: string | Buffer) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    },
  } as unknown as ServerResponse;

  await handler(reqStream, res);
  return {
    status,
    headers,
    body: Buffer.concat(chunks).toString('utf8'),
  };
}

describe('Permanent Task Deletion & Monthly Per-Person Completion Checklist', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('permanently deletes a task (with verdicts/proofs/comments/Slack row) and renders monthly per-person completion checklist on Dashboard & History', async () => {
    const t = await createTestDb();
    pg = t.pg;
    const { db } = t;
    const config = createTestConfig({
      DASHBOARD_MANAGER_ONLY: true,
      PULSE_MANAGER_ID: 'U_MANAV',
      allowedEmailDomains: ['fractur.co', 'fcpathway.com', 'esqyre.com'],
    });

    await upsertPeople(db, [
      {
        slackUserId: 'U_MANAV',
        displayName: 'Manav Mehta',
        realName: 'Manav Mehta',
        email: 'manav@fractur.co',
        tz: 'Asia/Dubai',
        active: true,
        onLeaveUntil: null,
        dashboardRole: 'manager',
        companies: ['Fractur'],
        roleTitle: 'Software & Automation',
      },
      {
        slackUserId: 'U_SARAH',
        displayName: 'Sarah Ali',
        realName: 'Sarah Ali',
        email: 'sarah@fcpathway.com',
        tz: 'Asia/Dubai',
        active: true,
        onLeaveUntil: null,
        dashboardRole: 'member',
        companies: ['FCB Academy UAE'],
        roleTitle: 'Partnerships',
      },
      {
        slackUserId: 'U_OMAR',
        displayName: 'Omar Hassan',
        realName: 'Omar Hassan',
        email: 'omar@esqyre.com',
        tz: 'Asia/Dubai',
        active: true,
        onLeaveUntil: null,
        dashboardRole: 'member',
        companies: ['Esqyre'],
        roleTitle: 'Operations',
      },
    ]);

    const slackDeleted: Array<{ listId: string; rowId: string }> = [];
    const slack = new PulseSlackClient(
      {
        conversations: { open: async () => ({ ok: true, channel: { id: 'DM_X' } }) },
        chat: { postMessage: async () => ({ ok: true, ts: '1.1' }) },
      } as never,
      { dryRun: true, staggerMs: 0, db },
    );
    const listRepo = {
      createTaskRow: async () => 'Rec_NEW',
      updateTaskCells: async () => undefined,
      deleteTaskRow: async (listId: string, rowId: string) => {
        slackDeleted.push({ listId, rowId });
      },
    } as unknown as SlackListRepo;
    const ai = createFakeAiRouter([]);
    const handler = createHttpHandler({ config, db, slack, listRepo, ai });

    const manavCookie = signSessionCookie(config.DASHBOARD_SECRET, {
      email: 'manav@fractur.co',
      name: 'Manav Mehta',
      slackUserId: 'U_MANAV',
      companies: ['Fractur'],
      isManager: true,
    });
    const sarahCookie = signSessionCookie(config.DASHBOARD_SECRET, {
      email: 'sarah@fcpathway.com',
      name: 'Sarah Ali',
      slackUserId: 'U_SARAH',
      companies: ['FCB Academy UAE'],
      isManager: false,
    });

    // Current local month bounds based on today
    const nowYm = new Date().toISOString().slice(0, 7);
    const curDate = `${nowYm}-10`;

    await upsertTasks(db, [
      {
        slackListId: config.PULSE_LIST_ID,
        slackItemId: 'Rec_DEL_1',
        title: 'Task To Completely Delete',
        ownerSlackId: 'U_SARAH',
        dueDate: curDate,
        status: 'Submitted',
        doneWhen: 'PDF report attached',
        company: 'FCB Academy UAE',
        proofLink: 'https://example.com/report',
        proofFileIds: [],
        createdBy: 'U_MANAV',
      },
      {
        slackListId: config.PULSE_LIST_ID,
        slackItemId: 'Rec_DONE_S1',
        title: 'Sign 15 UAE Academy Sponsors',
        ownerSlackId: 'U_SARAH',
        dueDate: curDate,
        status: 'Done',
        doneWhen: 'Sponsor sheet approved',
        company: 'FCB Academy UAE',
        proofLink: 'https://example.com/sponsors',
        proofFileIds: [],
        createdBy: 'U_MANAV',
      },
      {
        slackListId: config.PULSE_LIST_ID,
        slackItemId: 'Rec_DONE_S2',
        title: 'Prepare FCB Q4 Event Deck',
        ownerSlackId: 'U_SARAH',
        dueDate: curDate,
        status: 'Done',
        doneWhen: 'Deck reviewed',
        company: 'FCB Academy UAE',
        proofLink: 'https://example.com/deck',
        proofFileIds: [],
        createdBy: 'U_MANAV',
      },
      {
        slackListId: config.PULSE_LIST_ID,
        slackItemId: 'Rec_OPEN_O1',
        title: 'Audit Esqyre Warehouse Stock',
        ownerSlackId: 'U_OMAR',
        dueDate: curDate,
        status: 'In progress',
        doneWhen: 'Inventory CSV',
        company: 'Esqyre',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MANAV',
      },
    ]);

    // Attach proof, verdict, and comment to Rec_DEL_1 to ensure full deletion cascades cleanly even with append-only verdicts trigger
    const delProof = await insertProof(db, {
      taskId: 'Rec_DEL_1',
      kind: 'link',
      url: 'https://example.com/report',
      submittedBy: 'U_SARAH',
    });
    await appendVerdict(db, {
      proofId: delProof.id,
      taskId: 'Rec_DEL_1',
      tier: 'assisted',
      outcome: 'needs_review',
      meetsCriteria: 'partially',
      confidence: 0.72,
      aiScore: 72,
      model: 'gemini-2.5-flash',
      summary: 'Partial report',
      reasoning: 'Missing signature page',
    });
    await addTaskComment(db, {
      taskId: 'Rec_DEL_1',
      authorId: 'U_MANAV',
      authorName: 'Manav Mehta',
      body: 'Please remove duplicate',
    });

    // Attach verdicts on Sarah's completed tasks in current month
    const pS1 = await insertProof(db, {
      taskId: 'Rec_DONE_S1',
      kind: 'link',
      url: 'https://example.com/sponsors',
      submittedBy: 'U_SARAH',
    });
    await appendVerdict(db, {
      proofId: pS1.id,
      taskId: 'Rec_DONE_S1',
      tier: 'assisted',
      outcome: 'approved',
      meetsCriteria: 'yes',
      confidence: 0.94,
      aiScore: 94,
      model: 'gemini-2.5-flash',
      summary: 'All sponsors verified',
      reasoning: 'Meets criteria',
      decidedAt: new Date(`${curDate}T10:00:00Z`),
    });
    const pS2 = await insertProof(db, {
      taskId: 'Rec_DONE_S2',
      kind: 'link',
      url: 'https://example.com/deck',
      submittedBy: 'U_SARAH',
    });
    await appendVerdict(db, {
      proofId: pS2.id,
      taskId: 'Rec_DONE_S2',
      tier: 'assisted',
      outcome: 'approved',
      meetsCriteria: 'yes',
      confidence: 0.86,
      aiScore: 86,
      model: 'gemini-2.5-flash',
      summary: 'Deck approved',
      reasoning: 'Meets criteria',
      decidedAt: new Date(`${curDate}T11:00:00Z`),
    });

    // Non-manager is blocked from deleting
    const sarahDelAttempt = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/tasks/delete',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sarahCookie)}` },
      body: new URLSearchParams({ taskId: 'Rec_DEL_1' }).toString(),
    });
    expect(sarahDelAttempt.status).toBe(403);
    expect(await getTaskById(db, 'Rec_DEL_1')).not.toBeNull();

    // Manager sees Edit + Delete Task actions on Board & Task Details, plus "Do you confirm to delete?" modal
    const boardView = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=board&task=Rec_DEL_1',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
    });
    expect(boardView.status).toBe(200);
    expect(boardView.body).toContain('/app/tasks/delete');
    expect(boardView.body).toContain('Do you confirm to delete?');
    expect(boardView.body).toContain('data-delete-trigger');
    expect(boardView.body).toContain('>Edit</a>');
    expect(boardView.body).toContain('Delete Task');

    // Submitting delete WITHOUT confirmed=1 refuses to delete and routes to explicit confirmation step
    const unconfirmedDel = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/tasks/delete',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
      body: new URLSearchParams({
        taskId: 'Rec_DEL_1',
        back: '/app?tab=board&task=Rec_DEL_1',
      }).toString(),
    });
    expect(unconfirmedDel.status).toBe(303);
    expect(String(unconfirmedDel.headers.location)).toContain('confirmDelete=Rec_DEL_1');
    expect(await getTaskById(db, 'Rec_DEL_1')).not.toBeNull();

    const confirmPage = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=board&confirmDelete=Rec_DEL_1',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
    });
    expect(confirmPage.status).toBe(200);
    expect(confirmPage.body).toContain('Do you confirm to delete?');

    // Manager permanently deletes Rec_DEL_1 after confirmation (confirmed=1)
    const delRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/tasks/delete',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
      body: new URLSearchParams({
        taskId: 'Rec_DEL_1',
        back: '/app?tab=board&task=Rec_DEL_1',
        confirmed: '1',
      }).toString(),
    });
    expect(delRes.status).toBe(303);
    expect(String(delRes.headers.location)).toContain('notice=task_deleted');
    expect(String(delRes.headers.location)).not.toContain('task=Rec_DEL_1');
    expect(slackDeleted).toEqual([{ listId: config.PULSE_LIST_ID, rowId: 'Rec_DEL_1' }]);

    expect(await getTaskById(db, 'Rec_DEL_1')).toBeNull();
    const remnants = await db.query<{ cnt: string }>(
      `SELECT (SELECT COUNT(*) FROM proofs WHERE task_id = 'Rec_DEL_1')
            + (SELECT COUNT(*) FROM verdicts WHERE task_id = 'Rec_DEL_1')
            + (SELECT COUNT(*) FROM task_comments WHERE task_id = 'Rec_DEL_1') AS cnt`,
    );
    expect(Number(remnants.rows[0]?.cnt)).toBe(0);

    // Direct VERDICTS mutation outside deleteTaskCompletely remains strictly forbidden
    await expect(db.query(`DELETE FROM verdicts WHERE task_id = 'Rec_DONE_S1'`)).rejects.toThrow(
      /append-only/i,
    );

    // Monthly Completion Checklist aggregates per-person completed counts accurately
    const checklist = await listMonthlyCompletionChecklist(db, {
      fromDate: `${nowYm}-01`,
      toDate: `${nowYm}-28`,
    });
    const sarahEntry = checklist.find((c) => c.slackUserId === 'U_SARAH')!;
    const omarEntry = checklist.find((c) => c.slackUserId === 'U_OMAR')!;
    expect(sarahEntry.completedCount).toBe(2);
    expect(sarahEntry.avgAiScore).toBe(90);
    expect(sarahEntry.completedTasks.map((x) => x.title)).toContain('Sign 15 UAE Academy Sponsors');
    expect(omarEntry.completedCount).toBe(0);
    expect(omarEntry.openCount).toBe(1);

    // Checklist renders on both Dashboard Home & History
    const homePage = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=home',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
    });
    expect(homePage.status).toBe(200);
    expect(homePage.body).toContain('Monthly Completion Checklist');
    expect(homePage.body).toContain('Sign 15 UAE Academy Sponsors');
    expect(homePage.body).toContain('90/100');

    const historyPage = await invokeHttp(handler, {
      method: 'GET',
      url: `/app?tab=history&month=${nowYm}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
    });
    expect(historyPage.status).toBe(200);
    expect(historyPage.body).toContain('Monthly Completion Checklist');
    expect(historyPage.body).toContain('Prepare FCB Q4 Event Deck');

    // Create a new task, edit an existing task, and check Unified Audit Log (?tab=audit + CSV)
    await invokeHttp(handler, {
      method: 'POST',
      url: '/app/tasks/quick-create',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
      body: new URLSearchParams({
        title: 'Prepare Weekly Fractur Ops Brief',
        company: 'Fractur',
        ownerSlackId: 'U_OMAR',
        dueDate: curDate,
        priority: 'high',
        doneWhen: 'Published Notion doc',
      }).toString(),
    });
    await invokeHttp(handler, {
      method: 'POST',
      url: '/app/tasks/update',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
      body: new URLSearchParams({
        taskId: 'Rec_OPEN_O1',
        title: 'Audit Esqyre Warehouse Stock (Urgent)',
        company: 'Esqyre',
        ownerSlackId: 'U_OMAR',
        dueDate: curDate,
        status: 'In progress',
        priority: 'urgent',
        doneWhen: 'Inventory CSV',
      }).toString(),
    });

    // delete_task AI tool works cleanly too
    const toolDel = await executePulseTool(
      { config, db, slack, listRepo, actorSlackId: 'U_MANAV' },
      'delete_task',
      { taskId: 'Rec_OPEN_O1' },
    );
    expect(toolDel.prose).toContain('Permanently deleted');
    expect(await getTaskById(db, 'Rec_OPEN_O1')).toBeNull();

    const auditPage = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=audit',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
    });
    expect(auditPage.status).toBe(200);
    expect(auditPage.body).toContain('Prepare Weekly Fractur Ops Brief');
    expect(auditPage.body).toContain('Audit Esqyre Warehouse Stock (Urgent)');
    expect(auditPage.body).toContain('Task To Completely Delete');
    expect(auditPage.body).toContain('New Task');
    expect(auditPage.body).toContain('Edited');
    expect(auditPage.body).toContain('Deleted');

    const changesCsv = await invokeHttp(handler, {
      method: 'GET',
      url: '/app/audit-changes.csv',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(manavCookie)}` },
    });
    expect(changesCsv.status).toBe(200);
    expect(changesCsv.body).toContain('task_created');
    expect(changesCsv.body).toContain('task_updated');
    expect(changesCsv.body).toContain('task_deleted');
  });
});

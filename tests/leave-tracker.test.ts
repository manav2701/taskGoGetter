import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import { listLeaveEntries } from '../src/db/repositories/leave.js';
import { upsertPeople } from '../src/db/repositories/people.js';
import { upsertTasks } from '../src/db/repositories/tasks.js';
import { localDateTimeToUtc } from '../src/engine/dates.js';
import { TaskSweeper } from '../src/engine/sweeper.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import { executePulseTool } from '../src/tools/pulse-tools.js';
import { SESSION_COOKIE_NAME, signSessionCookie } from '../src/web/auth.js';
import { createHttpHandler } from '../src/web/server.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

async function invokeHttp(
  handler: ReturnType<typeof createHttpHandler>,
  opts: { method: string; url: string; body?: string; headers?: Record<string, string> },
): Promise<{ status: number; headers: Record<string, string | string[]>; rawBody: Buffer; body: string }> {
  const req = new PassThrough() as unknown as IncomingMessage;
  req.method = opts.method;
  req.url = opts.url;
  req.headers = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) {
    if (!req.headers['content-type']) {
      req.headers['content-type'] = 'application/x-www-form-urlencoded';
    }
    req.end(opts.body);
  } else {
    req.end();
  }

  let status = 200;
  const headers: Record<string, string | string[]> = {};
  const chunks: Buffer[] = [];
  const res = {
    setHeader(k: string, v: string | string[]) {
      headers[k.toLowerCase()] = v;
    },
    writeHead(code: number, h?: Record<string, string>) {
      status = code;
      if (h) {
        for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
      }
      return this;
    },
    end(c?: string | Buffer) {
      if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    },
  } as unknown as ServerResponse;

  await handler(req, res);
  const rawBody = Buffer.concat(chunks);
  return { status, headers, rawBody, body: rawBody.toString('utf8') };
}

describe('Leave Tracker product: Calendar, List, Monthly PDF Export & Reminder Pause Sync', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('tracks multi-day leaves, renders calendar & list views, exports valid monthly PDF, and pauses TaskSweeper reminders', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({ DRY_RUN: false });

    await upsertPeople(db, [
      {
        slackUserId: 'U_MANAV',
        displayName: 'Manav Mehta',
        email: 'manav@fractur.co',
        roleTitle: 'Managing Partner',
        tz: 'Asia/Dubai',
        companies: ['Esqyre', 'Fractur'],
      },
      {
        slackUserId: 'U_SARAH',
        displayName: 'Sarah Ali',
        email: 'sarah@fcpathway.com',
        roleTitle: 'Partnerships Lead',
        tz: 'Asia/Dubai',
        companies: ['FCB Academy UAE'],
      },
    ]);

    const postedDms: Array<{ userId: string; text: string }> = [];
    const mockWeb = {
      chat: {
        postMessage: async (args: { channel: string; text: string }) => {
          postedDms.push({ userId: args.channel, text: args.text });
          return { ok: true, ts: '1700000.1', channel: args.channel };
        },
      },
      conversations: {
        open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `DM_${users}` } }),
      },
      users: { info: async () => ({ ok: true, user: {} }), list: async () => ({ members: [] }) },
    };

    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const listRepo = {
      fetchAllItems: async () => ({
        items: [
          {
            slackListId: 'F_LIST_1',
            slackItemId: 'Rec_SARAH_TASK',
            title: 'Submit sponsorship deck',
            ownerSlackId: 'U_SARAH',
            dueDate: '2026-12-14',
            status: 'Not started' as const,
            company: 'FCB Academy UAE',
            priority: 'high' as const,
            doneWhen: 'Deck link shared',
            proofLink: null,
            proofFileIds: [],
            createdBy: 'U_MGR',
          },
        ],
      }),
      createTaskRow: async () => 'Rec_NEW',
      updateTaskCells: async () => undefined,
    } as unknown as SlackListRepo;

    const handler = createHttpHandler({ config, db, slack, listRepo });
    const cookie = signSessionCookie(config.DASHBOARD_SECRET, {
      email: 'manav@fractur.co',
      name: 'Manav Mehta',
      slackUserId: 'U_MANAV',
      companies: ['FCB Academy UAE', 'Esqyre', 'Fractur'],
      isManager: true,
    });
    const headers = { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(cookie)}` };

    // 1. /leave shortcut redirects to ?tab=leave
    const shortcutRes = await invokeHttp(handler, { method: 'GET', url: '/leave', headers });
    expect(shortcutRes.status).toBe(303);
    expect(shortcutRes.headers.location).toBe('/app?tab=leave');

    // 2. Log leave via web form for Sarah covering 2026-12-14..2026-12-16
    const saveRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/leave/save',
      headers,
      body: new URLSearchParams({
        slackUserId: 'U_SARAH',
        leaveType: 'Annual',
        startDate: '2026-12-14',
        endDate: '2026-12-16',
        status: 'Approved',
        note: 'Family trip',
        back: '/app?tab=leave&month=2026-12',
      }).toString(),
    });
    expect(saveRes.status).toBe(303);

    // 3. Log another leave via AI/MCP manage_leave tool for Manav
    const toolOut = await executePulseTool(
      { config, db, slack, listRepo, actorSlackId: 'U_MANAV', actorName: 'Manav Mehta' },
      'manage_leave',
      {
        person: 'Manav Mehta',
        startDate: '2026-12-20',
        untilDate: '2026-12-22',
        leaveType: 'Remote / WFH',
        note: 'Working remotely from London',
      },
    );
    expect(toolOut.prose).toContain('Remote / WFH');

    // 3b. AI/MCP list_leaves & update_leave_status tools work cleanly by person name
    const listToolOut = await executePulseTool(
      { config, db, slack, listRepo, actorSlackId: 'U_MANAV', actorName: 'Manav Mehta' },
      'list_leaves',
      { month: '2026-12', person: 'me' },
    );
    expect(listToolOut.prose).toContain('Found 1 leave');
    expect(listToolOut.data.pdfExportUrl).toBe('/app/leave/export.pdf?month=2026-12');

    // 4. Calendar & List views both display Leave Tracker entries cleanly
    const calRes = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=leave&view=calendar&month=2026-12',
      headers,
    });
    expect(calRes.status).toBe(200);
    expect(calRes.body).toContain('Leave Tracker');
    expect(calRes.body).toContain('Sarah Ali');
    expect(calRes.body).toContain('Manav Mehta');
    expect(calRes.body).toContain('Family trip');
    expect(calRes.body).toContain('Export December 2026 PDF');

    const listRes = await invokeHttp(handler, {
      method: 'GET',
      url: '/app?tab=leave&view=list&month=2026-12',
      headers,
    });
    expect(listRes.status).toBe(200);
    expect(listRes.body).toContain('Working remotely from London');

    // 5. Export monthly PDF -> valid ESQYRE-branded PDF 1.4 containing names, charts, KPIs, and clean pagination
    const pdfRes = await invokeHttp(handler, {
      method: 'GET',
      url: '/app/leave/export.pdf?month=2026-12',
      headers,
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toBe('application/pdf');
    expect(pdfRes.rawBody.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
    expect(pdfRes.body).toContain('%%EOF');
    expect(pdfRes.body).toContain('ESQYRE');
    expect(pdfRes.body).toContain('EXECUTIVE SUMMARY');
    expect(pdfRes.body).toContain('LEAVE DAYS BY COMPANY');
    expect(pdfRes.body).toContain('LEAVE DAYS BY CATEGORY');
    expect(pdfRes.body).toContain('PAGE 1 OF');
    expect(pdfRes.body).not.toMatch(/[\u2013\u2014]/);
    expect(pdfRes.body).toContain('Sarah Ali');
    expect(pdfRes.body).toContain('Manav Mehta');

    // 6. TaskSweeper on 2026-12-14 skips Sarah's reminder automatically while she is on leave
    await upsertTasks(db, [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_SARAH_TASK',
        title: 'Submit sponsorship deck',
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-14',
        status: 'Not started',
        company: 'FCB Academy UAE',
        priority: 'high',
        doneWhen: 'Deck link shared',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ]);
    const sweeper = new TaskSweeper({ config, db, slack, listRepo });
    const sweepOnLeave = await sweeper.runSweep(localDateTimeToUtc('2026-12-14', 10, 0, 'Asia/Dubai'));
    expect(sweepOnLeave.nudgesSent).toBe(0);
    expect(postedDms).toHaveLength(0);

    // 7. Cancel Sarah's leave -> next sweep resumes and sends the Rung 2 reminder cleanly!
    const sarahLeaves = await listLeaveEntries(db, { slackUserId: 'U_SARAH' });
    const cancelRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/leave/status',
      headers,
      body: new URLSearchParams({
        id: String(sarahLeaves[0]!.id),
        status: 'Cancelled',
        back: '/app?tab=leave&month=2026-12',
      }).toString(),
    });
    expect(cancelRes.status).toBe(303);

    const sweepAfterCancel = await sweeper.runSweep(
      localDateTimeToUtc('2026-12-14', 10, 15, 'Asia/Dubai'),
    );
    expect(sweepAfterCancel.nudgesSent).toBe(1);
    expect(postedDms.some((d) => d.userId === 'DM_U_SARAH')).toBe(true);
  });
});

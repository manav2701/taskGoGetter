import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { upsertPeople } from '../src/db/repositories/people.js';
import { insertProof } from '../src/db/repositories/proofs.js';
import { upsertTasks } from '../src/db/repositories/tasks.js';
import { appendVerdict } from '../src/db/repositories/verdicts.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import { signDashboardToken, verifyDashboardToken } from '../src/web/auth.js';
import { escapeCsvCell } from '../src/web/dashboard.js';
import { AiRouter } from '../src/ai/router.js';
import { getAiSettings } from '../src/db/repositories/settings.js';
import { createHttpHandler } from '../src/web/server.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

async function invokeHttp(
  handler: ReturnType<typeof createHttpHandler>,
  opts: { method: string; url: string; body?: string },
): Promise<{ status: number; headers: Record<string, string | string[]>; body: string }> {
  const reqStream = new PassThrough() as unknown as IncomingMessage;
  reqStream.method = opts.method;
  reqStream.url = opts.url;
  reqStream.headers = {};
  if (opts.body !== undefined) {
    reqStream.headers['content-type'] = 'application/x-www-form-urlencoded';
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

describe('Signed dashboard, HTTP routes, XSS & CSV safety', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('verifies HMAC dashboard tokens and rejects expired or tampered tokens', () => {
    const secret = 'my-very-strong-secret-key-12345';
    const now = new Date('2026-12-07T10:00:00Z');
    const token = signDashboardToken(secret, { issuedAt: now, ttlMs: 3600_000 });

    expect(verifyDashboardToken(token, secret, new Date('2026-12-07T10:30:00Z')).valid).toBe(true);
    expect(verifyDashboardToken(token, secret, new Date('2026-12-07T12:00:00Z')).valid).toBe(false);
    expect(verifyDashboardToken(`${token}tampered`, secret, now).valid).toBe(false);
  });

  it('renders all dashboard tabs safely, exports CSV, and processes review/leave actions', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig();

    await upsertPeople(db, [
      { slackUserId: 'U_SARAH', displayName: 'Sarah <script>alert(1)</script>' },
    ]);
    await upsertTasks(db, [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_1',
        title: '=HYPERLINK("http://evil") <img src=x onerror=alert(1)>',
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-05',
        status: 'Submitted',
        doneWhen: 'Verified report',
        proofLink: 'https://example.com/report',
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ]);
    const proof = await insertProof(db, {
      taskId: 'Rec_1',
      kind: 'link',
      url: 'https://example.com/report',
      submittedBy: 'U_SARAH',
    });
    await appendVerdict(db, {
      proofId: proof.id,
      taskId: 'Rec_1',
      tier: 'assisted',
      outcome: 'needs_review',
      meetsCriteria: 'partially',
      confidence: 0.72,
      model: 'gemini-3.1-flash-lite',
      summary: 'Report linked, needs manager sign-off.',
      reasoning: 'Missing signature.',
      missing: 'Signature',
    });

    const mockWeb = {
      conversations: {
        open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `DM_${users}` } }),
      },
      chat: {
        postMessage: async () => ({ ok: true, ts: 'ts_1' }),
      },
    };
    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const mockListRepo = {
      updateTaskCells: async () => undefined,
    } as unknown as SlackListRepo;

    const ai = new AiRouter({
      config,
      db,
      // No network in tests: the OpenRouter catalog is unreachable, which the AI tab
      // must survive by falling back to the Gemini options it already knows.
      fetchImpl: async () => {
        throw new Error('catalog offline');
      },
    });

    const handler = createHttpHandler({
      config,
      db,
      slack,
      listRepo: mockListRepo,
      ai,
      socketHealth: {
        connected: true,
        lastConnectedAt: new Date(),
        lastDisconnectedAt: null,
        reconnectCount: 0,
      },
    });

    // 1. /healthz
    const healthRes = await invokeHttp(handler, { method: 'GET', url: '/healthz' });
    expect(healthRes.status).toBe(200);
    expect(JSON.parse(healthRes.body).status).toBe('ok');

    // 2. Invalid dashboard token -> 403
    const badDash = await invokeHttp(handler, { method: 'GET', url: '/d/invalid.token' });
    expect(badDash.status).toBe(403);

    // 3. Valid token renders all tabs and escapes XSS
    const token = signDashboardToken(config.DASHBOARD_SECRET);
    for (const tab of ['board', 'review', 'history', 'audit', 'people', 'health', 'ai']) {
      const res = await invokeHttp(handler, { method: 'GET', url: `/d/${token}?tab=${tab}` });
      expect(res.status).toBe(200);
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.body).not.toContain('<script>alert(1)</script>');
      expect(res.body).not.toContain('<img src=x');
    }

    // 4. CSV export protects against formula injection
    const csvRes = await invokeHttp(handler, { method: 'GET', url: `/d/${token}/audit.csv` });
    expect(csvRes.status).toBe(200);
    expect(csvRes.body).toContain('verdict_id,decided_at');
    expect(escapeCsvCell('=CMD()')).toBe("'=CMD()");
    expect(csvRes.body).toContain("'=HYPERLINK");

    // 4b. POST /ai/settings persists the manager's model choice
    const aiSaveRes = await invokeHttp(handler, {
      method: 'POST',
      url: `/d/${token}/ai/settings`,
      body: 'provider=openrouter&textModel=acme%2Fcheap&visionModel=&pdfEngine=mistral-ocr&maxOutputTokens=250',
    });
    expect(aiSaveRes.status).toBe(303);

    const savedAi = await getAiSettings(db, {
      provider: 'gemini',
      textModel: 'x',
      visionModel: 'y',
      maxOutputTokens: 350,
      pdfEngine: 'auto',
    });
    expect(savedAi.provider).toBe('openrouter');
    expect(savedAi.textModel).toBe('acme/cheap');
    // Empty means auto, and must be stored as such rather than rejected.
    expect(savedAi.visionModel).toBe('');
    expect(savedAi.pdfEngine).toBe('mistral-ocr');
    expect(savedAi.maxOutputTokens).toBe(250);

    // An out-of-range token count falls back to the configured default, never saved raw.
    await invokeHttp(handler, {
      method: 'POST',
      url: `/d/${token}/ai/settings`,
      body: 'provider=gemini&textModel=&visionModel=&pdfEngine=bogus&maxOutputTokens=999999',
    });
    const clamped = await getAiSettings(db, {
      provider: 'gemini',
      textModel: 'x',
      visionModel: 'y',
      maxOutputTokens: 350,
      pdfEngine: 'auto',
    });
    expect(clamped.maxOutputTokens).toBe(config.GEMINI_MAX_OUTPUT_TOKENS);
    expect(clamped.pdfEngine).toBe('auto');

    // 5. POST /people/leave sets leave date
    const leaveRes = await invokeHttp(handler, {
      method: 'POST',
      url: `/d/${token}/people/leave`,
      body: 'userId=U_SARAH&untilDate=2026-12-20',
    });
    expect(leaveRes.status).toBe(303);

    // 6. POST /review/approve closes the task
    const approveRes = await invokeHttp(handler, {
      method: 'POST',
      url: `/d/${token}/review/approve`,
      body: `proofId=${proof.id}`,
    });
    expect(approveRes.status).toBe(303);
    const taskCheck = await db.query<{ status: string }>(
      `SELECT status FROM tasks WHERE slack_item_id = 'Rec_1'`,
    );
    expect(taskCheck.rows[0]?.status).toBe('Done');
  });
});

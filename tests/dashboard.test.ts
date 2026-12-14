import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { AiRouter } from '../src/ai/router.js';
import { upsertPeople } from '../src/db/repositories/people.js';
import { insertProof } from '../src/db/repositories/proofs.js';
import { getAiSettings } from '../src/db/repositories/settings.js';
import { getTaskById, listTaskComments, upsertTasks } from '../src/db/repositories/tasks.js';
import { appendVerdict } from '../src/db/repositories/verdicts.js';
import { ProofPipeline } from '../src/proof/pipeline.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import {
  isEmailAllowed,
  SESSION_COOKIE_NAME,
  signDashboardToken,
  signSessionCookie,
  verifyDashboardToken,
} from '../src/web/auth.js';
import { escapeCsvCell } from '../src/web/dashboard.js';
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

function extractCookie(setCookie: string | string[] | undefined, name: string): string | null {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const item of arr) {
    const prefix = `${name}=`;
    if (item.startsWith(prefix)) {
      const val = item.slice(prefix.length).split(';')[0] ?? '';
      return decodeURIComponent(val);
    }
  }
  return null;
}

describe('Google OAuth, Persistent Sessions, Dashboard Views & Web Proof Upload', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('enforces allowed Google domains strictly', () => {
    const cfg = createTestConfig();
    expect(isEmailAllowed('manav@fracture.co', true, cfg)).toBe(true);
    expect(isEmailAllowed('sarah@fcpathway.com', true, cfg)).toBe(true);
    expect(isEmailAllowed('omar@esquire.com', true, cfg)).toBe(true);
    expect(isEmailAllowed('manav@fracture.co', false, cfg)).toBe(false);
    expect(isEmailAllowed('outsider@gmail.com', true, cfg)).toBe(false);
    expect(isEmailAllowed('evil@fracture.co.attacker.com', true, cfg)).toBe(false);
  });

  it('verifies HMAC dashboard tokens and rejects expired or tampered tokens', () => {
    const secret = 'my-very-strong-secret-key-12345';
    const now = new Date('2026-12-07T10:00:00Z');
    const token = signDashboardToken(secret, { issuedAt: now, ttlMs: 3600_000 });

    expect(verifyDashboardToken(token, secret, new Date('2026-12-07T10:30:00Z')).valid).toBe(true);
    expect(verifyDashboardToken(token, secret, new Date('2026-12-07T12:00:00Z')).valid).toBe(false);
    expect(verifyDashboardToken(`${token}tampered`, secret, now).valid).toBe(false);
  });

  it('completes Google OAuth login, blocks unauthorized domains, renders all tabs & handles web proof upload', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig();

    await upsertPeople(db, [
      {
        slackUserId: 'U_SARAH',
        displayName: 'Sarah <script>alert(1)</script>',
        email: 'sarah@fcpathway.com',
        companies: ['FCB Academy UAE', 'Fracture'],
      },
    ]);
    await upsertTasks(db, [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_1',
        title: '=HYPERLINK("http://evil") <img src=x onerror=alert(1)>',
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-05',
        status: 'Submitted',
        company: 'FCB Academy UAE',
        priority: 'urgent',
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
      createTaskRow: async () => 'Rec_CREATED_1',
      updateTaskCells: async () => undefined,
    } as unknown as SlackListRepo;

    const { ai: fakeProofAi } = createFakeAiRouter({
      respond: () => ({
        tokensIn: 120,
        tokensOut: 40,
        estimatedCostUsd: 0.0001,
        data: {
          summary: 'Uploaded screenshot confirms all requirements.',
          meets_criteria: 'yes',
          confidence: 0.95,
          evidence: 'Screenshot clearly shows deliverable.',
          missing: '',
        },
      }),
    });
    const aiRouter = new AiRouter({
      config,
      db,
      fetchImpl: async () => {
        throw new Error('catalog offline');
      },
    });
    const proofPipeline = new ProofPipeline({
      config,
      db,
      slack,
      listRepo: mockListRepo,
      ai: fakeProofAi,
    });

    let googleProfileEmail = 'outsider@gmail.com';
    const googleFetch = async (url: string | URL | Request): Promise<Response> => {
      const u = String(url);
      if (u.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'g_tok' }), { status: 200 });
      }
      if (u.includes('userinfo')) {
        return new Response(
          JSON.stringify({
            email: googleProfileEmail,
            email_verified: true,
            name: 'Test User',
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const handler = createHttpHandler({
      config,
      db,
      slack,
      listRepo: mockListRepo,
      ai: aiRouter,
      proofPipeline,
      fetchImpl: googleFetch as typeof fetch,
      socketHealth: {
        connected: true,
        lastConnectedAt: new Date(),
        lastDisconnectedAt: null,
        reconnectCount: 0,
      },
    });

    // 1. /ping (GET & HEAD) and /healthz (GET & HEAD)
    expect((await invokeHttp(handler, { method: 'GET', url: '/ping' })).body).toBe('ok');
    expect((await invokeHttp(handler, { method: 'HEAD', url: '/ping' })).status).toBe(200);
    expect((await invokeHttp(handler, { method: 'HEAD', url: '/healthz' })).status).toBe(200);
    const healthRes = await invokeHttp(handler, { method: 'GET', url: '/healthz' });
    expect(JSON.parse(healthRes.body).status).toBe('ok');

    // 2. Login page shows Google Sign-In only (no access code field)
    const loginPage = await invokeHttp(handler, { method: 'GET', url: '/' });
    expect(loginPage.status).toBe(200);
    expect(loginPage.body).toContain('Continue with Google');
    expect(loginPage.body).not.toContain('name="code"');

    // 3. Unauthorized Google domain is rejected cleanly
    const authStart1 = await invokeHttp(handler, { method: 'GET', url: '/auth/google' });
    const stateCookie1 = extractCookie(authStart1.headers['set-cookie'], 'pulse_oauth_state')!;
    const googleRedirect1 = new URL(String(authStart1.headers.location));
    const deniedCb = await invokeHttp(handler, {
      method: 'GET',
      url: `/auth/google/callback?code=c1&state=${googleRedirect1.searchParams.get('state')}`,
      headers: { cookie: `pulse_oauth_state=${encodeURIComponent(stateCookie1)}` },
    });
    expect(deniedCb.status).toBe(303);
    expect(String(deniedCb.headers.location)).toContain('error=domain');

    // 4. Authorized Google domain (@fcpathway.com) gets 30-day persistent session cookie
    googleProfileEmail = 'sarah@fcpathway.com';
    const authStart2 = await invokeHttp(handler, { method: 'GET', url: '/auth/google' });
    const stateCookie2 = extractCookie(authStart2.headers['set-cookie'], 'pulse_oauth_state')!;
    const googleRedirect2 = new URL(String(authStart2.headers.location));
    const okCb = await invokeHttp(handler, {
      method: 'GET',
      url: `/auth/google/callback?code=c2&state=${googleRedirect2.searchParams.get('state')}`,
      headers: { cookie: `pulse_oauth_state=${encodeURIComponent(stateCookie2)}` },
    });
    expect(okCb.status).toBe(303);
    expect(String(okCb.headers.location)).toBe('/app?tab=home');
    const sessionCookie = extractCookie(okCb.headers['set-cookie'], SESSION_COOKIE_NAME)!;
    expect(sessionCookie).toBeTruthy();
    const cookieHeader = { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionCookie)}` };

    // 5. All dashboard tabs render safely via session cookie and escape XSS
    for (const tab of [
      'home',
      'calendar',
      'board',
      'recurring',
      'review',
      'history',
      'people',
      'connect',
      'audit',
      'health',
      'ai',
    ]) {
      const res = await invokeHttp(handler, {
        method: 'GET',
        url: `/app?tab=${tab}`,
        headers: cookieHeader,
      });
      expect(res.status).toBe(200);
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.body).not.toContain('<script>alert(1)</script>');
      expect(res.body).not.toContain('<img src=x');
    }

    // 6. CSV export protects against formula injection
    const csvRes = await invokeHttp(handler, {
      method: 'GET',
      url: '/app/audit.csv',
      headers: cookieHeader,
    });
    expect(csvRes.status).toBe(200);
    expect(escapeCsvCell('=CMD()')).toBe("'=CMD()");
    expect(csvRes.body).toContain("'=HYPERLINK");

    // 7. POST /app/ai/settings persists choices
    const aiSaveRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/ai/settings',
      headers: cookieHeader,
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

    // 8. Quick-create from Calendar + subtask + comment + multipart web proof upload
    const quickRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/tasks/quick-create',
      headers: cookieHeader,
      body: 'title=Audit+Esquire+contracts&company=Esquire&ownerSlackId=U_SARAH&dueDate=2026-12-20&priority=high&doneWhen=Signed+PDF',
    });
    expect(quickRes.status).toBe(303);
    const createdTask = await getTaskById(db, 'Rec_CREATED_1');
    expect(createdTask?.company).toBe('Esquire');
    expect(createdTask?.priority).toBe('high');

    await invokeHttp(handler, {
      method: 'POST',
      url: '/app/tasks/subtask-add',
      headers: cookieHeader,
      body: 'taskId=Rec_CREATED_1&title=Check+clause+3&back=%2Fapp%3Ftab%3Dboard',
    });
    const withSubtask = await getTaskById(db, 'Rec_CREATED_1');
    expect(withSubtask?.subtasks).toHaveLength(1);

    await invokeHttp(handler, {
      method: 'POST',
      url: '/app/tasks/comment',
      headers: cookieHeader,
      body: 'taskId=Rec_CREATED_1&body=Followed+up&back=%2Fapp%3Ftab%3Dboard',
    });
    expect(await listTaskComments(db, 'Rec_CREATED_1')).toHaveLength(1);

    // Multipart web proof upload with an image buffer
    const fd = new FormData();
    fd.append('taskId', 'Rec_CREATED_1');
    fd.append('note', 'Attached final screenshot');
    fd.append('files', new File([Buffer.from('PNGDATA')], 'proof.png', { type: 'image/png' }));
    const mpReq = new Request('http://localhost/upload', { method: 'POST', body: fd });
    const mpBuf = Buffer.from(await mpReq.arrayBuffer());
    const proofRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/app/tasks/proof-json',
      headers: {
        ...cookieHeader,
        'content-type': mpReq.headers.get('content-type')!,
      },
      body: mpBuf,
    });
    expect(proofRes.status).toBe(200);
    expect(JSON.parse(proofRes.body).outcome).toBe('approved');
    expect((await getTaskById(db, 'Rec_CREATED_1'))?.status).toBe('Done');
  });
});

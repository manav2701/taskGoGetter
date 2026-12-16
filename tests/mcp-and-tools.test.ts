import crypto from 'node:crypto';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { runPulseAssistantTurn } from '../src/ai/assistant-chat.js';
import { resolveOwnerFromRoster } from '../src/ai/draft-tasks.js';
import { bulkImportContacts, listContacts } from '../src/db/repositories/contacts.js';
import { createMcpToken, revokeMcpToken } from '../src/db/repositories/oauth.js';
import { upsertPeople } from '../src/db/repositories/people.js';
import { getTaskById } from '../src/db/repositories/tasks.js';
import { ProofPipeline } from '../src/proof/pipeline.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import {
  executePulseTool,
  getGeminiFunctionDeclarations,
  isLikelyDuplicateTaskTitle,
} from '../src/tools/pulse-tools.js';
import { SESSION_COOKIE_NAME, sha256Base64Url, signSessionCookie } from '../src/web/auth.js';
import { createHttpHandler } from '../src/web/server.js';
import { createFakeAiRouter } from './helpers/fake-ai.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

async function invokeHttp(
  handler: ReturnType<typeof createHttpHandler>,
  opts: {
    method: string;
    url: string;
    body?: string;
    headers?: Record<string, string>;
  },
): Promise<{ status: number; headers: Record<string, string | string[]>; body: string }> {
  const reqStream = new PassThrough() as unknown as IncomingMessage;
  reqStream.method = opts.method;
  reqStream.url = opts.url;
  reqStream.headers = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) {
    if (!reqStream.headers['content-type']) {
      reqStream.headers['content-type'] = 'application/json';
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
  return { status, headers, body: Buffer.concat(chunks).toString('utf8') };
}

describe('Remote MCP Server (OAuth + Bearer), Multi-Company Contacts & Self-Test Rail', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('supports MCP OAuth PKCE flow, Remote MCP tools, multi-company contacts import, and TEST_ONLY_USER_ID rail', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({ TEST_ONLY_USER_ID: 'U_MANAV' });

    await upsertPeople(db, [
      {
        slackUserId: 'U_MANAV',
        displayName: 'Manav Mehta',
        email: 'manav@fractur.co',
        companies: ['FCB Academy UAE', 'Esqyre', 'Fractur'],
      },
      {
        slackUserId: 'U_SARAH',
        displayName: 'Sarah',
        email: 'sarah@fcpathway.com',
        companies: ['FCB Academy UAE'],
      },
    ]);

    const imported = await bulkImportContacts(
      db,
      `Name, Email, Role, Companies
Ali Khan, ali@fcpathway.com, Partnerships, FCB Academy UAE; Fractur
Maya Patel, maya@esqyre.com, Producer, Esqyre`,
    );
    expect(imported).toBe(2);
    expect(await listContacts(db, 'Fractur')).toHaveLength(1);
    expect(await listContacts(db, 'Esqyre')).toHaveLength(1);

    const postedDms: string[] = [];
    const mockWeb = {
      conversations: {
        open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `DM_${users}` } }),
      },
      chat: {
        postMessage: async (args: { channel: string; text: string }) => {
          postedDms.push(args.channel);
          return { ok: true, ts: 'ts_real' };
        },
      },
    };
    const slack = new PulseSlackClient(mockWeb as never, {
      dryRun: false,
      staggerMs: 0,
      db,
      testOnlyUserId: config.TEST_ONLY_USER_ID,
    });
    const listRepo = {
      createTaskRow: async () => 'Rec_MCP_1',
      updateTaskCells: async () => undefined,
    } as unknown as SlackListRepo;

    const { ai } = createFakeAiRouter({
      respond: (call) => {
        if (call.schemaName === 'task_drafts') {
          return {
            tokensIn: 150,
            tokensOut: 90,
            estimatedCostUsd: 0.0001,
            data: {
              tasks: [
                {
                  title: 'Compile 25 FCB Academy UAE sponsorship contacts',
                  owner_hint: 'Manav',
                  due_date: '2026-12-20',
                  company: 'FCB Academy UAE',
                  priority: 'high',
                  description: 'Research UAE retail and sports brands.',
                  subtasks: ['Build shortlist', 'Verify emails'],
                  was_elaborated: true,
                  done_when: 'Shared Google Sheet with 25 leads',
                  confidence: 0.95,
                },
              ],
            },
          };
        }
        return {
          tokensIn: 100,
          tokensOut: 40,
          estimatedCostUsd: 0.0001,
          data: {
            summary: 'Sheet verified with 25 leads.',
            meets_criteria: 'yes',
            confidence: 0.92,
            evidence: 'All columns filled.',
            missing: '',
          },
        };
      },
    });
    const proofPipeline = new ProofPipeline({
      config,
      db,
      slack,
      listRepo,
      ai,
      fetchImpl: async () => new Response('25 sponsorship leads verified', { status: 200 }),
    });

    const handler = createHttpHandler({ config, db, slack, listRepo, ai, proofPipeline });

    // 1. Unauthenticated /mcp returns 401 + OAuth metadata pointer
    const unauthMcp = await invokeHttp(handler, {
      method: 'POST',
      url: '/mcp',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(unauthMcp.status).toBe(401);
    expect(String(unauthMcp.headers['www-authenticate'])).toContain('oauth-protected-resource');

    // 2. OAuth discovery + Dynamic Client Registration + PKCE authorize (with signed-in cookie)
    const prMeta = await invokeHttp(handler, {
      method: 'GET',
      url: '/.well-known/oauth-protected-resource',
    });
    expect(prMeta.status).toBe(200);
    expect(JSON.parse(prMeta.body).resource).toBe('https://pulse.example.com/mcp');

    const regRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/oauth/register',
      body: JSON.stringify({
        client_name: 'Claude Desktop',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      }),
    });
    expect(regRes.status).toBe(201);
    const clientId = JSON.parse(regRes.body).client_id as string;

    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = sha256Base64Url(codeVerifier);
    const sessionCookie = signSessionCookie(config.DASHBOARD_SECRET, {
      email: 'manav@fractur.co',
      name: 'Manav Mehta',
      slackUserId: 'U_MANAV',
      companies: ['FCB Academy UAE', 'Esqyre', 'Fractur'],
      isManager: true,
    });

    const authzRes = await invokeHttp(handler, {
      method: 'GET',
      url: `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent('https://claude.ai/api/mcp/auth_callback')}&code_challenge=${encodeURIComponent(codeChallenge)}&code_challenge_method=S256&state=xyz`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionCookie)}` },
    });
    expect(authzRes.status).toBe(302);
    const cbUrl = new URL(String(authzRes.headers.location));
    const authCode = cbUrl.searchParams.get('code')!;
    expect(cbUrl.searchParams.get('state')).toBe('xyz');

    const tokRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: clientId,
        redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
        code_verifier: codeVerifier,
      }).toString(),
    });
    expect(tokRes.status).toBe(200);
    const accessToken = JSON.parse(tokRes.body).access_token as string;
    const mcpAuth = { authorization: `Bearer ${accessToken}` };

    // 3. Call MCP tools: initialize, tools/list, assign_and_elaborate_tasks, submit_task_proof
    const initRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/mcp',
      headers: mcpAuth,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    expect(initRes.status).toBe(200);
    expect(JSON.parse(initRes.body).result.serverInfo.name).toBe('project-pulse');

    const assignRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/mcp',
      headers: mcpAuth,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'assign_and_elaborate_tasks',
          arguments: { request: 'Manav find sponsorship leads for FCB Academy' },
        },
      }),
    });
    expect(assignRes.status).toBe(200);
    expect(JSON.parse(assignRes.body).result.isError).toBeUndefined();
    const task = await getTaskById(db, 'Rec_MCP_1');
    expect(task?.company).toBe('FCB Academy UAE');
    expect(task?.subtasks).toHaveLength(2);
    // TEST_ONLY_USER_ID allowed Manav DM to send
    expect(postedDms).toContain('DM_U_MANAV');

    // Sending DM to someone else (Sarah) is safely intercepted by TEST_ONLY_USER_ID
    await slack.postMessage({ kind: 'dm', userId: 'U_SARAH', text: 'Should be intercepted' });
    expect(postedDms).not.toContain('DM_U_SARAH');

    // 4. Personal Bearer token also authenticates /mcp until revoked
    const personal = await createMcpToken(db, {
      label: 'Test CLI',
      userEmail: 'manav@fractur.co',
      slackUserId: 'U_MANAV',
    });
    const listRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${personal.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
    });
    expect(listRes.status).toBe(200);
    expect(JSON.parse(listRes.body).result.tools.length).toBeGreaterThanOrEqual(10);

    await revokeMcpToken(db, personal.record.id);
    const revokedRes = await invokeHttp(handler, {
      method: 'POST',
      url: '/mcp',
      headers: { authorization: `Bearer ${personal.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
    });
    expect(revokedRes.status).toBe(401);
  });

  it('converts Pulse tools to Gemini Live schemas and runs multi-step assistant turns', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig();

    const decls = getGeminiFunctionDeclarations();
    expect(decls.length).toBeGreaterThanOrEqual(10);
    for (const d of decls) {
      const params = d.parameters as { type?: string };
      expect(params.type).toBe('OBJECT');
    }

    let step = 0;
    const { ai } = createFakeAiRouter({
      respond: () => {
        step += 1;
        if (step === 1) {
          return {
            data: {
              mode: 'call_tool',
              tool_name: 'get_pulse_overview',
              tool_args_json: '{}',
              reply: '',
            },
          };
        }
        return {
          data: {
            mode: 'reply',
            tool_name: '',
            tool_args_json: '{}',
            reply: 'Everything is clear with 0 open tasks.',
          },
        };
      },
    });

    const slack = new PulseSlackClient({} as never, { dryRun: true, staggerMs: 0, db });
    const listRepo = {} as SlackListRepo;
    const out = await runPulseAssistantTurn({
      ctx: { config, db, slack, listRepo, ai, actorName: 'Manav' },
      message: 'Give me an overview',
      channelLabel: 'slack',
    });
    expect(out.toolsUsed).toHaveLength(1);
    expect(out.toolsUsed[0]?.name).toBe('get_pulse_overview');
    expect(out.reply).toContain('0 open tasks');
  });

  it('prevents duplicate task creation within minutes across companies for slightly rephrased titles', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({ DRY_RUN: true });

    await upsertPeople(db, [
      {
        slackUserId: 'U_MANAV',
        displayName: 'Manav Mehta',
        tz: 'Asia/Dubai',
        companies: ['Esqyre', 'Fractur'],
      },
    ]);

    expect(
      isLikelyDuplicateTaskTitle(
        'Resolve Zoho CRM and WhatsApp integration issues',
        'Resolve Zoho CRM and WhatsApp integration technical issues',
      ),
    ).toBe(true);

    let createdCount = 0;
    let draftCall = 0;
    const { ai } = createFakeAiRouter({
      respond: () => {
        draftCall += 1;
        return {
          data: {
            tasks: [
              {
                title:
                  draftCall === 1
                    ? 'Resolve Zoho CRM and WhatsApp integration issues'
                    : 'Resolve Zoho CRM and WhatsApp integration technical issues',
                owner_hint: 'Manav Mehta',
                due_date: '2026-12-20',
                done_when: 'Both platforms sync live messages without error logs',
                company: draftCall === 1 ? 'Fractur' : 'Esqyre',
                priority: 'urgent',
                description: 'Fix webhook tokens and test message sync.',
                subtasks: ['Check API tokens', 'Verify webhooks'],
                was_elaborated: true,
                confidence: 0.95,
              },
            ],
          },
        };
      },
    });

    const slack = new PulseSlackClient({} as never, { dryRun: true, staggerMs: 0, db });
    const listRepo = {
      listItems: async () => [],
      createTaskRow: async () => {
        createdCount += 1;
        return `Rec_DUP_${createdCount}`;
      },
      updateTaskCells: async () => undefined,
    } as unknown as SlackListRepo;

    const first = await executePulseTool(
      { config, db, slack, listRepo, ai, actorSlackId: 'U_MANAV', actorName: 'Manav Mehta' },
      'assign_and_elaborate_tasks',
      { request: 'Assign me an urgent task to fix Zoho CRM and WhatsApp integration today' },
    );
    expect((first.data.created as unknown[]).length).toBe(1);

    const second = await executePulseTool(
      { config, db, slack, listRepo, ai, actorSlackId: 'U_MANAV', actorName: 'Manav Mehta' },
      'assign_and_elaborate_tasks',
      { request: 'Assign me an urgent task to fix Zoho CRM and WhatsApp integration technical issues' },
    );
    expect((second.data.created as unknown[]).length).toBe(0);
    expect((second.data.deduplicated as unknown[]).length).toBe(1);
    expect(second.prose).toContain('Skipped duplicate');
    expect(createdCount).toBe(1);
  });

  it('honors explicit tool owner/dueDate over LLM guesses, matches Anjum->Anjoom, and resolves draftId fallback', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({ DRY_RUN: true });

    await upsertPeople(db, [
      { slackUserId: 'U_MANAV', displayName: 'Manav Mehta', email: 'manav@fractur.co', companies: ['Fractur'] },
      { slackUserId: 'U_ANJOOM', displayName: 'Anjoom Abdulla', realName: 'Anjoom', email: 'anjoom@esqyre.com', companies: ['Esqyre'] },
      { slackUserId: 'U_CLARE', displayName: 'Clare', email: 'clare@esqyre.com', companies: ['Esqyre'] },
    ]);

    const roster = [
      { slackUserId: 'U_MANAV', displayName: 'Manav Mehta', realName: 'Manav Mehta', email: 'manav@fractur.co', tz: 'Asia/Dubai', active: true, onLeaveUntil: null, updatedAt: new Date(), companies: ['Fractur'] },
      { slackUserId: 'U_ANJOOM', displayName: 'Anjoom Abdulla', realName: 'Anjoom', email: 'anjoom@esqyre.com', tz: 'Asia/Dubai', active: true, onLeaveUntil: null, updatedAt: new Date(), companies: ['Esqyre'] },
      { slackUserId: 'U_CLARE', displayName: 'Clare', realName: 'Clare', email: 'clare@esqyre.com', tz: 'Asia/Dubai', active: true, onLeaveUntil: null, updatedAt: new Date(), companies: ['Esqyre'] },
    ];
    expect(resolveOwnerFromRoster('Anjum', roster).userId).toBe('U_ANJOOM');
    expect(resolveOwnerFromRoster('Claire', roster).userId).toBe('U_CLARE');

    // Simulate the exact bug where sub-LLM guessed Clare + wrong date despite explicit owner="Anjoom Abdulla" & dueDate="2026-12-22"
    const { ai } = createFakeAiRouter({
      respond: () => ({
        data: {
          tasks: [
            {
              title: 'Set up company leave tracker system',
              owner_hint: 'Clare',
              due_date: '2026-12-28',
              due_time: '18:00',
              company: 'Fractur',
              priority: 'normal',
              done_when: 'Leave tracker operational',
              description: 'Configure HR leave workflows',
              subtasks: ['Import roster'],
              was_elaborated: true,
              confidence: 0.9,
            },
          ],
        },
      }),
    });

    const slack = new PulseSlackClient({} as never, { dryRun: true, staggerMs: 0, db });
    let createdCount = 0;
    const listRepo = {
      listItems: async () => [],
      createTaskRow: async () => `Rec_ANJOOM_${++createdCount}`,
      updateTaskCells: async () => undefined,
    } as unknown as SlackListRepo;

    const draft = await executePulseTool(
      { config, db, slack, listRepo, ai, actorSlackId: 'U_MANAV', actorName: 'Manav Mehta', requireConfirmation: true },
      'assign_and_elaborate_tasks',
      {
        request: 'Complete the leave tracker setup with the applicable leave policy',
        owner: 'Anjum',
        company: 'Esqyre',
        dueDate: '2026-12-22',
        dueTime: '17:00',
        previewOnly: true, // Gemini Live mistakenly set previewOnly: true before confirmation
      },
    );
    expect(draft.data.awaitingManagerConfirmation).toBe(true);
    expect(draft.prose).toContain('Anjoom Abdulla (Esqyre)');
    expect(draft.prose).toContain('2026-12-22 at 17:00');
    expect(createdCount).toBe(0);

    // Even if Gemini Live hallucinates draftId="1", confirm_and_delegate_draft resolves the user's unconsumed draft
    const confirm = await executePulseTool(
      { config, db, slack, listRepo, ai, actorSlackId: 'U_MANAV', actorName: 'Manav Mehta', requireConfirmation: true },
      'confirm_and_delegate_draft',
      { draftId: '1' },
    );
    expect(confirm.prose).toContain('Anjoom Abdulla');
    const saved = await getTaskById(db, 'Rec_ANJOOM_1');
    expect(saved?.ownerSlackId).toBe('U_ANJOOM');
    expect(saved?.dueDate).toBe('2026-12-22');
    expect(saved?.company).toBe('Esqyre');

    // Reassigning an existing task via update_task notifies the new owner in Slack automatically
    const reassign = await executePulseTool(
      { config, db, slack, listRepo, ai, actorSlackId: 'U_MANAV', actorName: 'Manav Mehta' },
      'update_task',
      { taskId: 'Rec_ANJOOM_1', owner: 'Clare' },
    );
    expect(reassign.data.notifiedNewOwner).toBe(true);
    expect(reassign.prose).toContain('notified new owner in Slack');
  });
});

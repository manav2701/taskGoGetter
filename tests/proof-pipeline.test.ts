import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { upsertTasks, getTaskById } from '../src/db/repositories/tasks.js';
import { listAuditVerdicts } from '../src/db/repositories/verdicts.js';
import { runMechanicalLinkCheck } from '../src/proof/checkers.js';
import { downloadAndHashSlackFile } from '../src/proof/downloader.js';
import { ProofPipeline } from '../src/proof/pipeline.js';
import { approveSubmittedProof, sendBackSubmittedProof } from '../src/proof/review-actions.js';
import { PulseSlackClient } from '../src/slack/client.js';
import type { SlackListRepo } from '../src/slack/list-repo.js';
import { createFakeAiRouter } from './helpers/fake-ai.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

describe('Proof capture, mechanical checks, and AI verification pipeline', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('downloads private Slack files with bearer auth and computes SHA-256', async () => {
    const sampleBytes = Buffer.from('Quarterly compliance summary text');
    const expectedSha = crypto.createHash('sha256').update(sampleBytes).digest('hex');

    const mockFetch: typeof fetch = async (_url, init) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer xoxb-secret');
      return new Response(sampleBytes, { status: 200 });
    };

    const dl = await downloadAndHashSlackFile({
      fileMeta: {
        id: 'F_FILE_99',
        name: 'summary.txt',
        filetype: 'txt',
        url_private: 'https://files.slack.com/files-pri/T1-F99/summary.txt',
      },
      botToken: 'xoxb-secret',
      fetchImpl: mockFetch,
    });

    expect(dl.sha256).toBe(expectedSha);
    expect(dl.mimeType).toBe('text/plain');
    expect(dl.sizeBytes).toBe(sampleBytes.byteLength);

    await expect(
      downloadAndHashSlackFile({
        fileMeta: {
          id: 'F_BAD',
          name: 'malware.exe',
          url_private: 'https://files.slack.com/files-pri/T1-FBAD/malware.exe',
        },
        botToken: 'xoxb-secret',
        fetchImpl: mockFetch,
      }),
    ).rejects.toThrow(/unsupported proof file extension/i);
  });

  it('runs mechanical checks with SSRF guard and GitHub PR merged detection', async () => {
    const blocked = await runMechanicalLinkCheck({
      url: 'http://127.0.0.1:8080/internal',
    });
    expect(blocked.resolved).toBe(false);
    expect(blocked.autoClose).toBe(false);

    const ghMerged = await runMechanicalLinkCheck({
      url: 'https://github.com/acme/pulse/pull/42',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            title: 'Add audit log export',
            state: 'closed',
            merged: true,
            merged_at: '2026-12-07T07:00:00Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    });
    expect(ghMerged.kind).toBe('github_pr');
    expect(ghMerged.autoClose).toBe(true);

    const loginWall = await runMechanicalLinkCheck({
      url: 'https://docs.google.com/document/d/123',
      fetchImpl: async () =>
        ({
          ok: true,
          status: 200,
          url: 'https://accounts.google.com/v3/signin',
          headers: new Headers({ 'content-type': 'text/html' }),
          text: async () => '<html><title>Sign in</title></html>',
        }) as unknown as Response,
    });
    expect(loginWall.autoClose).toBe(false);
  });

  it('escalates low-confidence text proof to Flash and never sends negative messages to owner', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig();

    await upsertTasks(db, [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_1',
        title: 'Write compliance memo',
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-10',
        status: 'In progress',
        doneWhen: 'Covers sections A, B, and C',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ]);

    const postedMessages: Array<{ channel: string; text: string; thread_ts?: string }> = [];
    const listUpdates: Array<Record<string, unknown>> = [];

    const mockWeb = {
      conversations: {
        open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `DM_${users}` } }),
      },
      chat: {
        postMessage: async (args: { channel: string; text: string; thread_ts?: string }) => {
          postedMessages.push(args);
          return { ok: true, ts: `ts_${postedMessages.length}` };
        },
      },
    };
    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const mockListRepo = {
      updateTaskCells: async (_listId: string, _rowId: string, patch: Record<string, unknown>) => {
        listUpdates.push(patch);
      },
    } as unknown as SlackListRepo;

    const { ai, calls: aiCalls } = createFakeAiRouter({
      respond: (call) =>
        call.capability === 'text'
          ? {
              tokensIn: 300,
              tokensOut: 50,
              estimatedCostUsd: 0.00015,
              data: {
                summary: 'Submitted partial memo draft covering sections A and B.',
                meets_criteria: 'partially',
                confidence: 0.55,
                evidence: 'Sections A and B present.',
                missing: 'Section C missing',
              },
            }
          : {
              tokensIn: 450,
              tokensOut: 60,
              estimatedCostUsd: 0.00056,
              data: {
                summary: 'Memo covers sections A and B cleanly, but section C is omitted.',
                meets_criteria: 'partially',
                confidence: 0.91,
                evidence: 'Only A and B are present in memo.md.',
                missing: 'Section C',
              },
            },
    });

    const pipeline = new ProofPipeline({
      config,
      db,
      slack,
      listRepo: mockListRepo,
      ai,
      fetchImpl: async () => new Response('# Memo\nSection A\nSection B', { status: 200 }),
    });

    const result = await pipeline.processSubmission({
      taskId: 'Rec_1',
      listId: 'F_LIST_1',
      submittedBy: 'U_SARAH',
      files: [
        {
          id: 'F_MD_1',
          name: 'memo.md',
          filetype: 'md',
          url_private: 'https://files.slack.com/files-pri/T1-FMD1/memo.md',
        },
      ],
      dmChannelId: 'DM_U_SARAH',
      dmMessageTs: '1700000001.000',
    });

    expect(result.outcome).toBe('needs_review');
    // Escalation is by capability, not vendor: cheap text model first, capable second.
    expect(aiCalls.map((c) => c.capability)).toEqual(['text', 'vision']);
    expect(aiCalls.map((c) => c.model)).toEqual(['gemini-3.1-flash-lite', 'gemini-3.8-flash']);

    // Owner received ONLY "Got it, checking now" — NEVER any negative feedback!
    const ownerMessages = postedMessages.filter((m) => m.channel === 'DM_U_SARAH');
    expect(ownerMessages).toHaveLength(1);
    expect(ownerMessages[0]?.text).toContain('Got it, checking now');

    // Manager received the review queue DM
    const managerMessages = postedMessages.filter((m) => m.channel === 'DM_U_MGR');
    expect(managerMessages).toHaveLength(1);
    expect(managerMessages[0]?.text).toContain('Proof review needed');

    // Slack List updated with Submitted + attachment file ID
    expect(listUpdates[0]).toEqual({ status: 'Submitted', attachmentFileIds: ['F_MD_1'] });

    // Both AI passes logged append-only in verdicts
    const audit = await listAuditVerdicts(db);
    expect(audit).toHaveLength(2);

    // Human send-back sends manager's human note and reverts List status to In progress
    await sendBackSubmittedProof({
      db,
      slack,
      listRepo: mockListRepo,
      proofId: result.proofId,
      reviewerSlackId: 'U_MGR',
      note: 'Please add section C',
    });
    expect(listUpdates[1]).toEqual({ status: 'In progress' });
    expect((await getTaskById(db, 'Rec_1'))?.status).toBe('In progress');

    // Human approve closes task to Done
    await approveSubmittedProof({
      db,
      slack,
      listRepo: mockListRepo,
      proofId: result.proofId,
      reviewerSlackId: 'U_MGR',
    });
    expect((await getTaskById(db, 'Rec_1'))?.status).toBe('Done');
    expect(await listAuditVerdicts(db)).toHaveLength(4);
  });

  it('does not auto-close a link on HTTP 200 alone: the AI reads the page first (option B)', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({ DRY_RUN: false });

    await upsertTasks(db, [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_LINK',
        title: 'Ship the pricing page redesign',
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-05',
        status: 'In progress',
        doneWhen: 'Live on staging, all three tiers visible',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ]);

    // A bare 200 must no longer close anything by itself.
    const mech = await runMechanicalLinkCheck({
      url: 'https://staging.example.com/pricing',
      fetchImpl: async () =>
        new Response('<html><title>Pricing</title><body>Starter Team Enterprise</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    });
    expect(mech.resolved).toBe(true);
    expect(mech.autoClose).toBe(false);
    expect(mech.extractedText).toContain('Starter');

    const posted: Array<{ channel: string; text: string }> = [];
    const mockWeb = {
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
    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const listUpdates: Array<Record<string, unknown>> = [];
    const mockListRepo = {
      updateTaskCells: async (_l: string, _r: string, patch: Record<string, unknown>) => {
        listUpdates.push(patch);
      },
    } as unknown as SlackListRepo;

    const { ai, calls: aiCalls } = createFakeAiRouter({
      respond: () => ({
        data: {
          summary:
            'The staging pricing page renders three tiers — Starter, Team and Enterprise — each with pricing and a CTA.',
          meets_criteria: 'yes',
          confidence: 0.91,
          evidence: 'All three tier names appear in the page body.',
          missing: '',
        },
      }),
    });

    const pipeline = new ProofPipeline({
      config,
      db,
      slack,
      listRepo: mockListRepo,
      ai,
      fetchImpl: async () =>
        new Response('<html><title>Pricing</title><body>Starter Team Enterprise</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    });

    const res = await pipeline.processSubmission({
      taskId: 'Rec_LINK',
      listId: 'F_LIST_1',
      submittedBy: 'U_SARAH',
      url: 'https://staging.example.com/pricing',
      dmChannelId: 'DM_U_SARAH',
      dmMessageTs: '1700000002.000',
    });

    // The AI was consulted, and the page text reached it.
    expect(aiCalls).toHaveLength(1);
    expect(aiCalls[0]?.capability).toBe('text');
    expect(aiCalls[0]?.prompt).toContain('Starter');

    // It agreed with high confidence, so the task still closes — but on the content.
    expect(res.outcome).toBe('approved');
    expect(listUpdates.some((p) => p.status === 'Done')).toBe(true);

    // The manager gets three sentences about the work, not a status code.
    const managerDm = posted.find((m) => m.channel === 'DM_U_MGR');
    expect(managerDm?.text).toContain('three tiers');
    expect(managerDm?.text).not.toContain('HTTP 200');

    const verdicts = await listAuditVerdicts(db, 10);
    expect(verdicts[0]?.tier).toBe('assisted');
  });

  it('routes an unrelated but resolving link to manager review instead of closing it', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({ DRY_RUN: false });

    await upsertTasks(db, [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_JUNK',
        title: 'Ship the pricing page redesign',
        ownerSlackId: 'U_SARAH',
        dueDate: '2026-12-05',
        status: 'In progress',
        doneWhen: 'Live on staging, all three tiers visible',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ]);

    const posted: Array<{ channel: string; text: string }> = [];
    const mockWeb = {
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
    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const listUpdates: Array<Record<string, unknown>> = [];
    const mockListRepo = {
      updateTaskCells: async (_l: string, _r: string, patch: Record<string, unknown>) => {
        listUpdates.push(patch);
      },
    } as unknown as SlackListRepo;

    const { ai } = createFakeAiRouter({
      respond: () => ({
        data: {
          summary: 'The submitted link is the Google search homepage.',
          meets_criteria: 'no',
          confidence: 0.95,
          evidence: 'Page contains only a search box.',
          missing: 'Any sign of a pricing page with three tiers.',
        },
      }),
    });

    const pipeline = new ProofPipeline({
      config,
      db,
      slack,
      listRepo: mockListRepo,
      ai,
      fetchImpl: async () =>
        new Response('<html><title>Google</title><body>Search</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    });

    const res = await pipeline.processSubmission({
      taskId: 'Rec_JUNK',
      listId: 'F_LIST_1',
      submittedBy: 'U_SARAH',
      url: 'https://google.com',
      dmChannelId: 'DM_U_SARAH',
      dmMessageTs: '1700000003.000',
    });

    expect(res.outcome).toBe('needs_review');
    // Never closed, and the owner is never told their work was rejected.
    expect(listUpdates.some((p) => p.status === 'Done')).toBe(false);
    const ownerMessages = posted.filter((m) => m.channel === 'DM_U_SARAH');
    expect(ownerMessages).toHaveLength(1);
    expect(ownerMessages[0]?.text).toContain('Got it, checking now');
    expect(posted.some((m) => m.channel === 'DM_U_MGR')).toBe(true);
  });

  it('auto-closes high-confidence AI approval without routing to review queue', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig();

    await upsertTasks(db, [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_2',
        title: 'Screenshot check',
        ownerSlackId: 'U_OMAR',
        dueDate: '2026-12-10',
        status: 'Not started',
        doneWhen: 'Screenshot shows green build',
        proofLink: null,
        proofFileIds: [],
        createdBy: 'U_MGR',
      },
    ]);

    const mockWeb = {
      conversations: {
        open: vi.fn(async ({ users }: { users: string }) => ({
          ok: true,
          channel: { id: `DM_${users}` },
        })),
      },
      chat: {
        postMessage: vi.fn(async () => ({ ok: true, ts: 'ts_1' })),
      },
    };
    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const updateSpy = vi.fn(async () => undefined);
    const mockListRepo = { updateTaskCells: updateSpy } as unknown as SlackListRepo;

    const { ai, calls: aiCalls } = createFakeAiRouter({
      respond: (call) => {
        // Image proof must be routed to a vision-capable model, in one pass.
        expect(call.capability).toBe('vision');
        expect(call.hasFile).toBe(true);
        expect(call.fileMimeType).toBe('image/png');
        return {
          tokensIn: 600,
          tokensOut: 40,
          estimatedCostUsd: 0.0006,
          data: {
            summary: 'Screenshot confirms all 12 CI checks passed in green.',
            meets_criteria: 'yes',
            confidence: 0.94,
            evidence: 'Green banner with 12/12 passing.',
            missing: '',
          },
        };
      },
    });

    const pipeline = new ProofPipeline({
      config,
      db,
      slack,
      listRepo: mockListRepo,
      ai,
      fetchImpl: async () => new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47]), { status: 200 }),
    });

    const res = await pipeline.processSubmission({
      taskId: 'Rec_2',
      listId: 'F_LIST_1',
      submittedBy: 'U_OMAR',
      files: [
        {
          id: 'F_PNG_1',
          name: 'ci.png',
          filetype: 'png',
          mimetype: 'image/png',
          url_private: 'https://files.slack.com/files-pri/T1-FPNG/ci.png',
        },
      ],
    });

    expect(res.outcome).toBe('approved');
    expect((await getTaskById(db, 'Rec_2'))?.status).toBe('Done');
    expect(updateSpy).toHaveBeenLastCalledWith('F_LIST_1', 'Rec_2', { status: 'Done' });
  });
});

import type { PGlite } from '@electric-sql/pglite';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { appendVerdict } from '../src/db/repositories/verdicts.js';
import { insertProof } from '../src/db/repositories/proofs.js';
import { getTaskById, upsertTasks } from '../src/db/repositories/tasks.js';
import { localDateTimeToUtc } from '../src/engine/dates.js';
import { TaskSweeper } from '../src/engine/sweeper.js';
import { fetchSlackFileForPreview } from '../src/proof/downloader.js';
import { ProofPipeline } from '../src/proof/pipeline.js';
import { PulseSlackClient } from '../src/slack/client.js';
import { parseSlackListItem, type SlackListRepo } from '../src/slack/list-repo.js';
import { buildListSchemaMap } from '../src/slack/list-schema.js';
import { SESSION_COOKIE_NAME, signSessionCookie } from '../src/web/auth.js';
import { createHttpHandler } from '../src/web/server.js';
import { createFakeAiRouter } from './helpers/fake-ai.js';
import { createTestConfig, createTestDb } from './helpers/pglite-db.js';

async function invokeHttp(
  handler: ReturnType<typeof createHttpHandler>,
  opts: { method: string; url: string; headers?: Record<string, string> },
): Promise<{ status: number; body: string }> {
  const req = new PassThrough() as unknown as IncomingMessage;
  req.method = opts.method;
  req.url = opts.url;
  req.headers = { ...(opts.headers ?? {}) };
  req.end();

  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    setHeader() {},
    writeHead(code: number) {
      status = code;
      return this;
    },
    end(chunk?: string | Buffer) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    },
  } as unknown as ServerResponse;

  await handler(req, res);
  return { status, body: Buffer.concat(chunks).toString('utf8') };
}

describe('Slack List PDF verification, 0-100 AI score, manager alerts & single Voice Agent', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('extracts Slack attachment file IDs even when column has custom name and scans them before nudging', async () => {
    const schema = buildListSchemaMap('F_LIST_1', [
      { id: 'c_task', key: 'task', name: 'Task', type: 'text' },
      { id: 'c_owner', key: 'owner', name: 'Owner', type: 'user' },
      { id: 'c_due', key: 'due', name: 'Due', type: 'date' },
      {
        id: 'c_status',
        key: 'status',
        name: 'Status',
        type: 'select',
        options: {
          choices: [
            { value: 'in_progress', label: 'In progress' },
            { value: 'done', label: 'Done' },
          ],
        },
      },
      { id: 'c_done', key: 'done_when', name: 'Done when', type: 'text' },
      { id: 'c_custom_doc', key: 'deliverable', name: 'Deliverable PDF', type: 'attachment' },
    ]);

    const parsed = parseSlackListItem(
      {
        id: 'Rec_OLD_OVERDUE',
        list_id: 'F_LIST_1',
        fields: [
          { column_id: 'c_task', text: 'Finish Q4 sponsorship deck' },
          { column_id: 'c_owner', user: ['U_MANAV'] },
          { column_id: 'c_due', date: ['2026-12-03'] },
          { column_id: 'c_status', select: ['in_progress'] },
          { column_id: 'c_done', text: 'PDF deck uploaded' },
          { column_id: 'c_custom_doc', attachment: [{ id: 'F_PDF_999' }] },
        ],
      },
      'F_LIST_1',
      schema,
    );

    expect(parsed?.proofFileIds).toEqual(['F_PDF_999']);

    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig({ DRY_RUN: false, PULSE_MANAGER_ID: 'U_MGR' });

    const postCalls: Array<{ channel: string; text: string }> = [];
    const listUpdates: Array<{ itemId: string; patch: Record<string, unknown> }> = [];
    const mockWeb = {
      users: { list: async () => ({ ok: true, members: [] }) },
      files: {
        info: async () => ({
          ok: true,
          file: {
            id: 'F_PDF_999',
            name: 'sponsorship-deck.pdf',
            mimetype: 'application/pdf',
            filetype: 'pdf',
            size: 1024,
            url_private_download: 'https://files.slack.com/files-pri/T1-F999/sponsorship-deck.pdf',
            permalink: 'https://slack.com/files/U_MANAV/F_PDF_999',
          },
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

    const slack = new PulseSlackClient(mockWeb as never, { dryRun: false, staggerMs: 0, db });
    const mockListRepo = {
      fetchAllItems: async () => ({ schema, items: [parsed!] }),
      updateTaskCells: async (_l: string, itemId: string, patch: Record<string, unknown>) => {
        listUpdates.push({ itemId, patch });
        // Reflect Done update in future polls
        if (patch.status && parsed) parsed.status = patch.status as never;
      },
    } as unknown as SlackListRepo;

    const { ai } = createFakeAiRouter({
      respond: () => ({
        data: {
          summary: 'Complete sponsorship deck PDF with all 12 slides verified.',
          meets_criteria: 'yes',
          score: 94,
          confidence: 0.94,
          evidence: 'All required sections present in sponsorship-deck.pdf.',
          missing: '',
        },
      }),
    });

    const proofPipeline = new ProofPipeline({
      config,
      db,
      slack,
      listRepo: mockListRepo,
      ai,
      fetchImpl: async () => new Response(Buffer.from('%PDF-1.4 fake pdf'), { status: 200 }),
    });

    const sweeper = new TaskSweeper({ config, db, slack, listRepo: mockListRepo, proofPipeline });

    const sweepRes = await sweeper.runSweep(localDateTimeToUtc('2026-12-07', 9, 15, 'Asia/Dubai'));

    // PDF was checked & auto-closed BEFORE any overdue nudge fired!
    expect(sweepRes.nudgesSent).toBe(0);
    expect((await getTaskById(db, 'Rec_OLD_OVERDUE'))?.status).toBe('Done');
    expect(listUpdates.some((u) => u.patch.status === 'Done')).toBe(true);

    // Manager got the notification with explicit AI Score / 100!
    const mgrNotif = postCalls.find((p) => p.channel === 'DM_U_MGR');
    expect(mgrNotif?.text).toContain('94 / 100');
    expect(mgrNotif?.text).toContain('Auto-closed');

    // Second sweep must NOT re-process F_PDF_999
    postCalls.length = 0;
    const secondSync = await sweeper.syncListAndCheckSlackProofs();
    expect(secondSync.proofsChecked).toBe(0);
    expect(postCalls).toHaveLength(0);
  });

  it('renders single Main Voice Agent with animated bun SVG, no popup dock, and 0-100 AI scores across views', async () => {
    const setup = await createTestDb();
    pg = setup.pg;
    const db = setup.db;
    const config = createTestConfig();

    await upsertTasks(db, [
      {
        slackListId: 'F_LIST_1',
        slackItemId: 'Rec_SCORED',
        title: 'Finalize Esqyre PDF deck',
        ownerSlackId: 'U_MANAV',
        dueDate: '2026-12-10',
        status: 'Submitted',
        company: 'Esqyre',
        priority: 'high',
        doneWhen: 'PDF deck approved',
        proofLink: null,
        proofFileIds: ['F_PDF_1'],
        createdBy: 'U_MGR',
      },
    ]);
    const proof = await insertProof(db, {
      taskId: 'Rec_SCORED',
      kind: 'file',
      slackFileId: 'F_PDF_1',
      originalFilename: 'esqyre-deck.pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 245760,
      note: 'Updated slide deck attached for review.',
      submittedBy: 'U_MANAV',
    });
    const imgProof = await insertProof(db, {
      taskId: 'Rec_SCORED',
      kind: 'file',
      slackFileId: 'F_IMG_1',
      originalFilename: 'proof-shot.png',
      mimeType: 'image/png',
      fileSizeBytes: 98304,
      note: 'Screenshot of analytics dashboard.',
      submittedBy: 'U_MANAV',
    });
    void imgProof;
    await appendVerdict(db, {
      proofId: proof.id,
      taskId: 'Rec_SCORED',
      tier: 'assisted',
      outcome: 'needs_review',
      meetsCriteria: 'partially',
      confidence: 0.76,
      aiScore: 76,
      model: 'gemini-3.8-flash',
      summary: 'Good layout, missing final Q1 pricing slide.',
      reasoning: '11 of 12 slides completed cleanly.',
      missing: 'Slide 12 Q1 pricing table',
    });
    await appendVerdict(db, {
      proofId: imgProof.id,
      taskId: 'Rec_SCORED',
      tier: 'assisted',
      outcome: 'needs_review',
      meetsCriteria: 'partially',
      confidence: 0.76,
      aiScore: 76,
      model: 'gemini-3.8-flash',
      summary: 'Screenshot shows partial funnel metrics.',
      reasoning: 'Needs PDF deck confirmation too.',
      missing: 'Q1 targets',
    });

    const slack = new PulseSlackClient({} as never, { dryRun: true, staggerMs: 0, db });
    const listRepo = {
      listItems: async () => [],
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

    const homeRes = await invokeHttp(handler, { method: 'GET', url: '/app?tab=home', headers });
    expect(homeRes.status).toBe(200);
    // One Main Voice Agent + animated bun SVG + singleton session lock, NO popup FAB/dock or proof upload form inside Voice Agent
    expect(homeRes.body).toContain('id="voice-agent"');
    expect(homeRes.body).toContain('MO, YOUR VOICE AGENT');
    expect(homeRes.body).toContain('va-bun-svg');
    expect(homeRes.body).toContain('va-bun-rig');
    expect(homeRes.body).toContain('sessionSeq');
    expect(homeRes.body).not.toContain('id="va-fab"');
    expect(homeRes.body).not.toContain('id="va-dock"');
    expect(homeRes.body).not.toContain('id="va-proof-form"');

    // Raw Form Brutalist Poster design + custom #DB4A2B scrollbar + favicon + left sidebar + Dashboard heading
    expect(homeRes.body).toContain('Clash Display');
    expect(homeRes.body).toContain('/favicon.svg');
    expect(homeRes.body).toContain('#DB4A2B');
    expect(homeRes.body).toContain('#E4E2DD');
    expect(homeRes.body).toContain('::-webkit-scrollbar-thumb');
    expect(homeRes.body).toContain('word-spacing:0.24em');
    expect(homeRes.body).toContain('<aside class="side">');
    expect(homeRes.body).toContain('<h1>Dashboard</h1>');
    expect(homeRes.body).toContain('rf-campaign');
    expect(homeRes.body).toContain('rf-foot');
    expect(homeRes.body).not.toContain('COMMAND<span class="rf-indent">CENTER</span>');

    const favRes = await invokeHttp(handler, { method: 'GET', url: '/favicon.svg' });
    expect(favRes.status).toBe(200);
    expect(favRes.body).toContain('#DB4A2B');

    // Review, Tasks, Audit, and Task Details show Score /100 AND inline submitted work previews cleanly
    const boardRes = await invokeHttp(handler, { method: 'GET', url: '/app?tab=board', headers });
    expect(boardRes.body).toContain('Score 76/100');
    expect(boardRes.body).toContain('View work');

    const reviewRes = await invokeHttp(handler, { method: 'GET', url: '/app?tab=review', headers });
    expect(reviewRes.body).toContain('Score 76/100');
    expect(reviewRes.body).toContain('/app/proof-file?taskId=Rec_SCORED&amp;fileId=F_PDF_1');
    expect(reviewRes.body).toContain('<iframe class="proof-frame"');
    expect(reviewRes.body).toContain('<img class="proof-img"');
    expect(reviewRes.body).toContain('Updated slide deck attached for review.');

    const auditRes = await invokeHttp(handler, { method: 'GET', url: '/app?tab=audit', headers });
    expect(auditRes.body).toContain('Score 76/100');

    const detailRes = await invokeHttp(handler, {
      method: 'GET',
      url: '/app/task-detail?id=Rec_SCORED',
      headers,
    });
    expect(detailRes.body).toContain('Score 76/100');
    expect(detailRes.body).toContain('Slack Proof &amp; AI Score (/100)');
    expect(detailRes.body).toContain('Check Slack Proof Now');
    expect(detailRes.body).toContain('<iframe class="proof-frame"');
    expect(detailRes.body).toContain('<img class="proof-img"');
    expect(detailRes.body).toContain('Screenshot of analytics dashboard.');
    expect(detailRes.body).toContain('Copy AI Prompt');
    expect(detailRes.body).toContain('AI WORK &amp; SESSION TRANSCRIPT');
    expect(detailRes.body).not.toContain('type="file"');

    const connectRes = await invokeHttp(handler, { method: 'GET', url: '/app?tab=connect', headers });
    expect(connectRes.status).toBe(200);
    expect(connectRes.body).toContain('Assignee AI Prompt Template');
    expect(connectRes.body).toContain('Copy Template');

    // Proof file proxy denies unattached Slack file IDs
    const unauthorizedFile = await invokeHttp(handler, {
      method: 'GET',
      url: '/app/proof-file?taskId=Rec_SCORED&fileId=F_NOT_ATTACHED',
      headers,
    });
    expect(unauthorizedFile.status).toBe(404);

    // Proof preview downloader fetches private Slack file with bot token
    const previewFile = await fetchSlackFileForPreview({
      fileId: 'F_IMG_1',
      botToken: 'xoxb-test',
      web: {
        files: {
          info: async () => ({
            file: {
              id: 'F_IMG_1',
              name: 'proof-shot.png',
              mimetype: 'image/png',
              size: 4,
              url_private_download: 'https://files.slack.com/files-pri/T1/proof-shot.png',
            },
          }),
        },
      } as never,
      fetchImpl: async () => new Response(Buffer.from([137, 80, 78, 71]), { status: 200 }),
    });
    expect(previewFile.filename).toBe('proof-shot.png');
    expect(previewFile.mimeType).toBe('image/png');
    expect(previewFile.bytes.byteLength).toBe(4);
  });
});

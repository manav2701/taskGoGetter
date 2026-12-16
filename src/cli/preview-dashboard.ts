/**
 * Local dashboard preview — look at the UI without Slack or Neon.
 *
 *   npm run dashboard:preview
 */
import 'dotenv/config';
import http from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { AiRouter } from '../ai/router.js';
import type { AppConfig } from '../config/env.js';
import { runMigrations } from '../db/migrate.js';
import type { QueryResult, SqlExecutor } from '../db/pool.js';
import { openBlockedEpisode, claimBlockedCheckin } from '../db/repositories/blocked.js';
import { upsertContact } from '../db/repositories/contacts.js';
import { claimNudgeRung, recordNudgeDelivery } from '../db/repositories/nudges.js';
import { upsertPeople } from '../db/repositories/people.js';
import { insertProof } from '../db/repositories/proofs.js';
import { createRecurringRule } from '../db/repositories/recurring.js';
import { upsertTasks } from '../db/repositories/tasks.js';
import { finishSweepRun, recordAppEvent, startSweepRun } from '../db/repositories/telemetry.js';
import { appendVerdict } from '../db/repositories/verdicts.js';
import { addCalendarDays, getLocalParts } from '../engine/dates.js';
import { ProofPipeline } from '../proof/pipeline.js';
import { PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import { attachVoiceWebSocketServer } from '../voice/live-proxy.js';
import { createHttpHandler } from '../web/server.js';

const PORT = Number(process.env.PREVIEW_PORT ?? 4000);
let previewRowCounter = 0;
const TZ = 'Asia/Dubai';
const LIST_ID = 'F09PREVIEW1';

function wrapPGlite(pg: PGlite): SqlExecutor {
  const wrapClient = (client: Pick<PGlite, 'query' | 'exec'>): SqlExecutor => ({
    async query<R = Record<string, unknown>>(
      text: string,
      params?: unknown[],
    ): Promise<QueryResult<R>> {
      const res = await client.query<R>(text, params);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
    },
    async exec(sql: string): Promise<void> {
      await client.exec(sql);
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return pg.transaction(async (tx) => fn(wrapClient(tx)));
    },
  });
  return wrapClient(pg);
}

function previewConfig(): AppConfig {
  return {
    NODE_ENV: 'development',
    PORT,
    BASE_URL: `http://localhost:${PORT}`,
    SLACK_BOT_TOKEN: 'xoxb-preview-not-a-real-token',
    SLACK_APP_TOKEN: 'xapp-preview-not-a-real-token',
    SLACK_SIGNING_SECRET: 'preview-signing-secret',
    PULSE_LIST_ID: LIST_ID,
    PULSE_LIST_IDS: undefined,
    PULSE_MANAGER_ID: 'U_MANAGER',
    PULSE_CHANNEL_ID: 'C_PROJECTS',
    PULSE_FALLBACK_ADMIN_ID: undefined,
    RUNG4_POST_TO_CHANNEL: true,
    TEST_ONLY_USER_ID: undefined,
    DATABASE_URL: 'pglite://memory',
    DATABASE_URL_UNPOOLED: undefined,
    AI_PROVIDER: 'gemini',
    AI_PDF_ENGINE: 'auto',
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || undefined,
    GEMINI_MODEL_CHEAP: 'gemini-3.1-flash-lite',
    GEMINI_MODEL_CAPABLE: 'gemini-3.8-flash',
    GEMINI_LIVE_MODEL: 'gemini-3.8-live',
    GEMINI_VOICE: 'Puck',
    GEMINI_MAX_OUTPUT_TOKENS: 2048,
    AI_DAILY_BUDGET_USD: 2.0,
    AI_MONTHLY_BUDGET_USD: 25.0,
    VOICE_IDLE_TIMEOUT_SECONDS: 90,
    VOICE_MAX_SESSION_MINUTES: 10,
    VOICE_MAX_TOOLS_PER_SESSION: 20,
    OPENROUTER_API_KEY: undefined,
    OPENROUTER_MODEL_CHEAP: '',
    OPENROUTER_MODEL_VISION: '',
    OPENROUTER_MODEL_AUDIO: '',
    DASHBOARD_SECRET: 'preview-dashboard-secret-at-least-16-chars',
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined,
    ALLOWED_EMAIL_DOMAINS: 'fractur.co,fcpathway.com,esqyre.com',
    ALLOWED_EMAILS: '',
    DASHBOARD_MANAGER_ONLY: true,
    DASHBOARD_MANAGER_EMAILS: '',
    allowedEmailDomains: ['fractur.co', 'fcpathway.com', 'esqyre.com'],
    allowedEmails: [],
    dashboardManagerEmails: [],
    TZ,
    DRY_RUN: true,
    SWEEP_CRON: '*/15 * * * *',
    DAILY_SELF_CHECK_HOUR: 18,
    WEEKLY_ROLLUP_DAY: 0,
    WEEKLY_ROLLUP_HOUR: 9,
    DM_STAGGER_MS: 0,
    BLOCKED_CHECKIN_WORKDAYS: 4,
    BLOCKED_MANAGER_NOTIFY_AFTER: 2,
    GITHUB_TOKEN: undefined,
    PROOF_RETENTION_DAYS: 0,
    listIds: [LIST_ID],
    adminRecipientId: 'U_MANAGER',
  };
}

async function seed(db: SqlExecutor): Promise<void> {
  const today = getLocalParts(new Date(), TZ).dateIso;
  const day = (offset: number): string => addCalendarDays(today, offset);

  await upsertPeople(db, [
    {
      slackUserId: 'U_SARAH',
      displayName: 'Sarah',
      realName: 'Sarah Ali',
      email: 'sarah@fcpathway.com',
      companies: ['FCB Academy UAE', 'Fractur'],
      roleTitle: 'Partnerships Lead',
    },
    {
      slackUserId: 'U_OMAR',
      displayName: 'Omar',
      realName: 'Omar Haddad',
      email: 'omar@esqyre.com',
      companies: ['Esqyre', 'Fractur'],
      roleTitle: 'Operations Manager',
    },
    {
      slackUserId: 'U_LAYLA',
      displayName: 'Layla',
      realName: 'Layla Nasser',
      email: 'layla@fractur.co',
      companies: ['FCB Academy UAE', 'Esqyre', 'Fractur'],
      roleTitle: 'Creative Director',
    },
    {
      slackUserId: 'U_MANAGER',
      displayName: 'Manav Mehta',
      realName: 'Manav Mehta',
      email: 'manav@fractur.co',
      companies: ['FCB Academy UAE', 'Esqyre', 'Fractur'],
      roleTitle: 'Managing Partner',
    },
  ]);

  await upsertContact(db, {
    name: 'Sarah Ali',
    email: 'sarah@fcpathway.com',
    phone: '+971 50 555 0101',
    roleTitle: 'Partnerships Lead',
    companies: ['FCB Academy UAE', 'Fractur'],
    slackUserId: 'U_SARAH',
  });
  await upsertContact(db, {
    name: 'Omar Haddad',
    email: 'omar@esqyre.com',
    phone: '+971 50 555 0202',
    roleTitle: 'Operations Manager',
    companies: ['Esqyre', 'Fractur'],
    slackUserId: 'U_OMAR',
  });
  await upsertContact(db, {
    name: 'Rami Khoury',
    email: 'rami@emirates-partners.ae',
    phone: '+971 52 555 0303',
    roleTitle: 'External Brand Sponsor',
    companies: ['FCB Academy UAE'],
  });

  await db.query(`UPDATE people SET on_leave_until = $1 WHERE slack_user_id = 'U_LAYLA'`, [
    day(5),
  ]);

  const tasks = [
    {
      slackItemId: 'Rec_OVERDUE',
      title: 'Research and compile 30 sponsorship leads for FCB Academy UAE',
      ownerSlackId: 'U_SARAH',
      dueDate: day(-2),
      status: 'In progress' as const,
      company: 'FCB Academy UAE',
      priority: 'urgent' as const,
      description: 'Focus on UAE sports, automotive, F&B, and banking sponsors for the 2027 season.',
      subtasks: [
        { id: 's1', title: 'Identify 30 target brands', done: true },
        { id: 's2', title: 'Find Marketing Director contacts', done: false },
        { id: 's3', title: 'Draft sponsorship tier recommendations', done: false },
      ],
      doneWhen: 'Shared Google Sheet with 30 verified contacts, decision-maker emails, and sponsorship tiers',
    },
    {
      slackItemId: 'Rec_DUE_TODAY',
      title: 'Ship Esqyre Q1 brand partnership deck',
      ownerSlackId: 'U_OMAR',
      dueDate: today,
      status: 'In progress' as const,
      company: 'Esqyre',
      priority: 'high' as const,
      description: 'Update commercial slides and Q1 media kit pricing.',
      subtasks: [
        { id: 's4', title: 'Update audience metrics', done: true },
        { id: 's5', title: 'Export final PDF', done: false },
      ],
      doneWhen: 'PDF deck link uploaded and pricing tiers verified',
    },
    {
      slackItemId: 'Rec_SUBMITTED',
      title: 'Fractur client onboarding checklist & NDA',
      ownerSlackId: 'U_OMAR',
      dueDate: day(1),
      status: 'Submitted' as const,
      company: 'Fractur',
      priority: 'normal' as const,
      doneWhen: 'All 12 onboarding items checked and signed NDA attached',
    },
    {
      slackItemId: 'Rec_BLOCKED',
      title: 'Finalize FCB Academy UAE stadium signage vendor contract',
      ownerSlackId: 'U_SARAH',
      dueDate: day(3),
      status: 'Blocked' as const,
      company: 'FCB Academy UAE',
      priority: 'high' as const,
      doneWhen: 'Signed vendor agreement PDF in Drive',
    },
    {
      slackItemId: 'Rec_UPCOMING',
      title: 'Design Fractur & Esqyre joint showcase invite',
      ownerSlackId: 'U_LAYLA',
      dueDate: day(6),
      status: 'Not started' as const,
      company: 'Fractur',
      priority: 'normal' as const,
      doneWhen: 'Figma link with mobile + desktop invite variations',
    },
    {
      slackItemId: 'Rec_DONE_1',
      title: 'Publish Esqyre winter campaign landing page',
      ownerSlackId: 'U_OMAR',
      dueDate: day(-5),
      status: 'Done' as const,
      company: 'Esqyre',
      priority: 'normal' as const,
      doneWhen: 'Live URL returning 200 with sign-up form',
    },
  ];

  await upsertTasks(
    db,
    tasks.map((t) => ({
      slackListId: LIST_ID,
      proofLink: null,
      proofFileIds: [],
      createdBy: 'U_MANAGER',
      ...t,
    })),
  );

  await createRecurringRule(db, {
    slackListId: LIST_ID,
    title: 'Weekly FCB Academy UAE sponsorship pipeline update',
    ownerSlackId: 'U_SARAH',
    doneWhen: 'Updated tracker link with new calls & replies',
    company: 'FCB Academy UAE',
    priority: 'high',
    cadence: 'weekly',
    dayOfWeek: 0,
    createdBy: 'U_MANAGER',
  });

  const sentNudges: Array<[string, 1 | 2 | 3 | 4, string]> = [
    ['Rec_OVERDUE', 1, day(-2)],
    ['Rec_OVERDUE', 2, day(-2)],
    ['Rec_OVERDUE', 3, day(-2)],
    ['Rec_DUE_TODAY', 1, today],
    ['Rec_DUE_TODAY', 2, today],
  ];
  for (const [taskId, rung, dueDate] of sentNudges) {
    const claimed = await claimNudgeRung(db, { taskId, rung, dueDateSnapshot: dueDate, dryRun: false });
    if (claimed) {
      await recordNudgeDelivery(db, {
        taskId,
        rung,
        dueDateSnapshot: dueDate,
        slackTs: `17000000${rung}.0001`,
        channelId: 'D_PREVIEW',
      });
    }
  }

  await openBlockedEpisode(db, {
    taskId: 'Rec_BLOCKED',
    reason: 'Waiting on vendor legal redlines',
    blockedBy: 'U_SARAH',
    nextCheckinDate: day(-1),
  });
  const ep = await db.query<{ id: number }>(
    `SELECT id FROM blocked_episodes WHERE task_id = 'Rec_BLOCKED' AND cleared_at IS NULL`,
  );
  const episodeId = Number(ep.rows[0]?.id);
  if (episodeId) {
    await db.query(`UPDATE blocked_episodes SET blocked_at = $1 WHERE id = $2`, [
      `${day(-6)}T06:00:00Z`,
      episodeId,
    ]);
    await claimBlockedCheckin(db, { episodeId, todayIso: day(-1), nextCheckinDate: day(3) });
  }

  const pendingProof = await insertProof(db, {
    taskId: 'Rec_SUBMITTED',
    kind: 'file',
    slackFileId: 'F_PREVIEW_PDF',
    sha256: 'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9',
    originalFilename: 'fracture-nda-checklist.pdf',
    mimeType: 'application/pdf',
    fileSizeBytes: 312_000,
    note: '11 of 12 checked, legal sign-off pending on final clause.',
    submittedBy: 'U_OMAR',
  });
  await appendVerdict(db, {
    proofId: pendingProof.id,
    taskId: 'Rec_SUBMITTED',
    tier: 'assisted',
    outcome: 'needs_review',
    meetsCriteria: 'partially',
    confidence: 0.65,
    model: 'gemini-3.8-flash',
    summary: 'Onboarding PDF shows 11 of 12 items checked; final NDA countersignature is blank.',
    reasoning: 'Checked document completeness against Done when.',
    missing: 'Countersigned NDA signature block.',
    tokensIn: 2100,
    tokensOut: 64,
    estimatedCostUsd: 0.0018,
  });

  const runId = await startSweepRun(db, true);
  await finishSweepRun(db, runId, {
    status: 'ok',
    tasksSeen: tasks.length,
    nudgesSent: 2,
    errorCount: 0,
  });

  await recordAppEvent(db, {
    level: 'info',
    category: 'slack_outbound_dry_run',
    message: 'DRY_RUN skipped chat.postMessage to U_SARAH',
  });
}

async function main(): Promise<void> {
  console.info('[preview] booting in-memory Postgres...');
  const pg = new PGlite();
  const db = wrapPGlite(pg);
  await runMigrations(db);
  await seed(db);

  const config = previewConfig();
  const stubWeb = {
    conversations: {
      open: async ({ users }: { users: string }) => ({ ok: true, channel: { id: `D_${users}` } }),
    },
    chat: {
      postMessage: async (args: { channel: string; text: string }) => {
        console.info(`[preview][slack] would DM ${args.channel}: ${args.text.slice(0, 120)}`);
        return { ok: true, ts: `${Date.now()}.0001` };
      },
      postEphemeral: async () => ({ ok: true }),
    },
  };
  const slack = new PulseSlackClient(stubWeb as never, { dryRun: false, staggerMs: 0, db });
  const stubListRepo = {
    updateTaskCells: async (_listId: string, rowId: string, patch: Record<string, unknown>) => {
      console.info(`[preview][list] would update ${rowId}:`, patch);
    },
    createTaskRow: async (_listId: string, input: { title: string }) => {
      previewRowCounter += 1;
      console.info(`[preview][list] would create row "${input.title}"`);
      return `Rec_preview_${previewRowCounter}`;
    },
  } as unknown as SlackListRepo;

  const realAi = new AiRouter({
    config,
    db,
    fetchImpl: async () => {
      throw new Error('preview mode: OpenRouter catalog offline');
    },
  });

  const previewToday = getLocalParts(new Date(), TZ).dateIso;
  const dayFromNow = (offset: number): string => addCalendarDays(previewToday, offset);

  function parseOfflinePreviewDraft(promptText: string) {
    const rawReq = promptText.replace(/^Draft tasks from this request:\s*/i, '').trim();
    const lower = rawReq.toLowerCase();
    const knownNames = ['Manav Mehta', 'Manav', 'Sarah', 'Omar', 'Layla'];
    const ownerHint = knownNames.find((n) => new RegExp(`\\b${n.toLowerCase()}\\b`).test(lower)) ?? '';
    const company = /fcb|academy|bayern|fcpathway/.test(lower)
      ? 'FCB Academy UAE'
      : /esqyre|esquire/.test(lower)
        ? 'Esqyre'
        : /fractur|fracture/.test(lower)
          ? 'Fractur'
          : '';
    const isShort = rawReq.length < 110;
    const isLeads = /\blead|\bsponsor|\bcontact/.test(lower);
    const title = isShort && isLeads
      ? `Research and compile 30 qualified sponsorship leads${company ? ` for ${company}` : ''}`
      : rawReq.slice(0, 120) || 'Follow up on delegated deliverable';

    return {
      tasks: [
        {
          title,
          owner_hint: ownerHint === 'Manav' ? 'Manav Mehta' : ownerHint,
          due_date: dayFromNow(3),
          company,
          priority: /\burgent|\basap/i.test(lower) ? 'urgent' : 'high',
          description: isShort
            ? `Elaborated from "${rawReq}": cover target UAE brands, decision-maker roles, verified emails/LinkedIn URLs, and suggested tier fit.`
            : rawReq,
          subtasks: isShort
            ? [
                'Shortlist 30 target companies & decision-makers',
                'Verify emails and LinkedIn contact profiles',
                'Categorize by tier/fit and share tracker link',
              ]
            : [],
          was_elaborated: isShort,
          done_when: isLeads
            ? `Shared spreadsheet with 30 verified leads, roles, emails, and recommended next steps`
            : `Link or document proving "${title}" is complete`,
          confidence: ownerHint ? 0.94 : 0.72,
        },
      ],
    };
  }

  const ai = Object.create(realAi) as AiRouter;
  Object.defineProperty(ai, 'configured', { get: () => true });
  ai.run = (async (capability: string, request: { schemaName: string; prompt: string }) => {
    if (realAi.configured && process.env.PREVIEW_OFFLINE !== '1') {
      try {
        return await realAi.run(capability as never, request as never);
      } catch (err) {
        console.warn(
          '[preview][ai] live Gemini call failed, falling back to local parser:',
          err instanceof Error ? err.message : String(err),
        );
      }
    }

    await new Promise((r) => setTimeout(r, 250));
    if (request.schemaName === 'transcript') {
      return {
        data: { transcript: 'Manav needs to find sponsorship leads for FCB Academy UAE by Thursday.' },
        provider: 'gemini',
        model: `preview-${capability}`,
        tokensIn: 900,
        tokensOut: 40,
        estimatedCostUsd: 0.0005,
      };
    }
    if (request.schemaName === 'proof_assessment') {
      return {
        data: {
          summary: 'Preview verification saw the attached proof against the criteria.',
          meets_criteria: 'yes',
          confidence: 0.91,
          evidence: 'Uploaded document covers requested items.',
          missing: '',
        },
        provider: 'gemini',
        model: `preview-${capability}`,
        tokensIn: 600,
        tokensOut: 50,
        estimatedCostUsd: 0.0004,
      };
    }
    return {
      data: parseOfflinePreviewDraft(request.prompt),
      provider: 'gemini',
      model: `preview-${capability}`,
      tokensIn: 420,
      tokensOut: 280,
      estimatedCostUsd: 0.0008,
    };
  }) as unknown as AiRouter['run'];

  const proofPipeline = new ProofPipeline({ config, db, slack, listRepo: stubListRepo, ai });

  const handler = createHttpHandler({
    config,
    db,
    slack,
    listRepo: stubListRepo,
    ai,
    proofPipeline,
    allowPreviewAutoLogin: true,
    socketHealth: {
      connected: true,
      lastConnectedAt: new Date(),
      lastDisconnectedAt: null,
      reconnectCount: 0,
    },
  });

  const server = http.createServer((req, res) => void handler(req, res));
  attachVoiceWebSocketServer(server, {
    config,
    db,
    slack,
    listRepo: stubListRepo,
    ai,
    proofPipeline,
    allowUnauthenticatedPreview: true,
  });

  server.listen(PORT, '127.0.0.1', () => {
    console.info(`\n[preview] Project Pulse ready: http://localhost:${PORT}/`);
    console.info('[preview] Auto-signs into /app?tab=home (in-memory DB).\n');
  });

  const shutdown = async (): Promise<void> => {
    server.close();
    await pg.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((error) => {
  console.error('[preview] failed:', error);
  process.exit(1);
});

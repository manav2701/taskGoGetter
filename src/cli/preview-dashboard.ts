/**
 * Local dashboard preview — look at the UI without Slack, Neon or any credentials.
 *
 *   npm run dashboard:preview
 *
 * Boots an in-memory Postgres (PGlite), runs every migration, seeds a plausible week
 * of activity, and serves the real dashboard on http://localhost:4000. Opening `/`
 * redirects to a freshly signed link, so there is no token to copy.
 *
 * Nothing here touches the network: the Slack client is a stub that logs instead of
 * posting, so the Approve / Send back / leave buttons work end to end against the fake
 * database. The data is thrown away when the process stops.
 *
 * This is a development tool. It is not wired into `npm start` and never runs on Render.
 */
import http from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { AiRouter } from '../ai/router.js';
import type { AppConfig } from '../config/env.js';
import { runMigrations } from '../db/migrate.js';
import type { QueryResult, SqlExecutor } from '../db/pool.js';
import { openBlockedEpisode, claimBlockedCheckin } from '../db/repositories/blocked.js';
import { claimNudgeRung, recordNudgeDelivery } from '../db/repositories/nudges.js';
import { upsertPeople } from '../db/repositories/people.js';
import { insertProof } from '../db/repositories/proofs.js';
import { upsertTasks } from '../db/repositories/tasks.js';
import { finishSweepRun, recordAppEvent, startSweepRun } from '../db/repositories/telemetry.js';
import { appendVerdict } from '../db/repositories/verdicts.js';
import { addCalendarDays, getLocalParts } from '../engine/dates.js';
import { PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import { signDashboardToken } from '../web/auth.js';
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
    DATABASE_URL: 'pglite://memory',
    DATABASE_URL_UNPOOLED: undefined,
    AI_PROVIDER: 'gemini',
    AI_PDF_ENGINE: 'auto',
    GEMINI_API_KEY: 'preview-key',
    GEMINI_MODEL_CHEAP: 'gemini-3.1-flash-lite',
    GEMINI_MODEL_CAPABLE: 'gemini-3.8-flash',
    GEMINI_MAX_OUTPUT_TOKENS: 350,
    OPENROUTER_API_KEY: undefined,
    OPENROUTER_MODEL_CHEAP: '',
    OPENROUTER_MODEL_VISION: '',
    OPENROUTER_MODEL_AUDIO: '',
    DASHBOARD_SECRET: 'preview-dashboard-secret-at-least-16-chars',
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
    { slackUserId: 'U_SARAH', displayName: 'Sarah', realName: 'Sarah Ali' },
    { slackUserId: 'U_OMAR', displayName: 'Omar', realName: 'Omar Haddad' },
    { slackUserId: 'U_LAYLA', displayName: 'Layla', realName: 'Layla Nasser' },
    { slackUserId: 'U_MANAGER', displayName: 'Imran', realName: 'Imran Qureshi' },
  ]);

  // Layla is away, so the scheduler should be leaving her alone.
  await db.query(`UPDATE people SET on_leave_until = $1 WHERE slack_user_id = 'U_LAYLA'`, [
    day(5),
  ]);

  const tasks = [
    {
      slackItemId: 'Rec_OVERDUE',
      title: 'Draft the Q4 compliance summary',
      ownerSlackId: 'U_SARAH',
      dueDate: day(-4),
      status: 'In progress' as const,
      doneWhen: 'In the shared drive, covering the three agreed sections',
    },
    {
      slackItemId: 'Rec_DUE_TODAY',
      title: 'Ship the pricing page redesign',
      ownerSlackId: 'U_OMAR',
      dueDate: today,
      status: 'In progress' as const,
      doneWhen: 'Live on staging, all three tiers visible',
    },
    {
      slackItemId: 'Rec_SUBMITTED',
      title: 'Vendor security questionnaire',
      ownerSlackId: 'U_OMAR',
      dueDate: day(-1),
      status: 'Submitted' as const,
      doneWhen: 'All 40 questions answered and the PDF signed',
    },
    {
      slackItemId: 'Rec_BLOCKED',
      title: 'Finish the vendor review',
      ownerSlackId: 'U_SARAH',
      dueDate: day(-9),
      status: 'Blocked' as const,
      doneWhen: 'Signed copy in the shared drive',
    },
    {
      slackItemId: 'Rec_UPCOMING',
      title: 'Prep the board deck',
      ownerSlackId: 'U_LAYLA',
      dueDate: day(6),
      status: 'Not started' as const,
      doneWhen: 'Deck shared with the board channel',
    },
    {
      slackItemId: 'Rec_DONE_1',
      title: 'Fix the login redirect bug',
      ownerSlackId: 'U_OMAR',
      dueDate: day(-6),
      status: 'Done' as const,
      doneWhen: 'PR merged to main',
    },
    {
      slackItemId: 'Rec_DONE_2',
      title: 'Rotate the staging credentials',
      ownerSlackId: 'U_SARAH',
      dueDate: day(-8),
      status: 'Done' as const,
      doneWhen: 'New values in the vault, old ones revoked',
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

  // Nudges already sent, so the board shows real rungs and counts.
  const sentNudges: Array<[string, 1 | 2 | 3 | 4, string]> = [
    ['Rec_OVERDUE', 1, day(-4)],
    ['Rec_OVERDUE', 2, day(-4)],
    ['Rec_OVERDUE', 3, day(-4)],
    ['Rec_OVERDUE', 4, day(-4)],
    ['Rec_DUE_TODAY', 1, today],
    ['Rec_DUE_TODAY', 2, today],
    ['Rec_SUBMITTED', 1, day(-1)],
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

  // A blocked stretch that has already had two check-ins and been raised.
  await openBlockedEpisode(db, {
    taskId: 'Rec_BLOCKED',
    reason: 'Waiting on the vendor to send the signed copy',
    blockedBy: 'U_SARAH',
    nextCheckinDate: day(-1),
  });
  const ep = await db.query<{ id: number }>(
    `SELECT id FROM blocked_episodes WHERE task_id = 'Rec_BLOCKED' AND cleared_at IS NULL`,
  );
  const episodeId = Number(ep.rows[0]?.id);
  if (episodeId) {
    await db.query(`UPDATE blocked_episodes SET blocked_at = $1 WHERE id = $2`, [
      `${day(-8)}T06:00:00Z`,
      episodeId,
    ]);
    await claimBlockedCheckin(db, {
      episodeId,
      todayIso: day(-1),
      nextCheckinDate: day(-1),
    });
    await claimBlockedCheckin(db, { episodeId, todayIso: day(-1), nextCheckinDate: day(3) });
    await db.query(`UPDATE blocked_episodes SET manager_notified_at = NOW() WHERE id = $1`, [
      episodeId,
    ]);
  }

  // --- Proof + verdict history, so the review queue, audit log and history fill up ---

  // 1. Waiting on a human: AI read it and was not convinced.
  const pendingProof = await insertProof(db, {
    taskId: 'Rec_SUBMITTED',
    kind: 'file',
    slackFileId: 'F_PREVIEW_PDF',
    sha256: 'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9',
    originalFilename: 'vendor-questionnaire.pdf',
    mimeType: 'application/pdf',
    fileSizeBytes: 486_201,
    note: 'Everything except question 38, still chasing legal on that one.',
    submittedBy: 'U_OMAR',
  });
  await appendVerdict(db, {
    proofId: pendingProof.id,
    taskId: 'Rec_SUBMITTED',
    tier: 'assisted',
    outcome: 'needs_review',
    meetsCriteria: 'partially',
    confidence: 0.62,
    model: 'gemini-3.8-flash',
    summary:
      'A 12-page completed vendor questionnaire with 39 of 40 questions answered. The signature block on the final page is filled in and dated. Question 38, on sub-processor locations, is left blank.',
    reasoning: 'Counted answered fields against the stated criterion of all 40 questions.',
    missing: 'Question 38 (sub-processor locations) is unanswered.',
    tokensIn: 4820,
    tokensOut: 96,
    estimatedCostUsd: 0.004_02,
  });

  // 2. Closed mechanically: a merged PR needs no model at all.
  const prProof = await insertProof(db, {
    taskId: 'Rec_DONE_1',
    kind: 'link',
    url: 'https://github.com/acme/pulse/pull/412',
    submittedBy: 'U_OMAR',
  });
  await appendVerdict(db, {
    proofId: prProof.id,
    taskId: 'Rec_DONE_1',
    tier: 'machine',
    outcome: 'approved',
    meetsCriteria: 'yes',
    confidence: 1,
    summary: 'GitHub PR #412 ("Fix login redirect loop") in acme/pulse is merged.',
    reasoning: 'Mechanical GitHub PR check confirmed merged=true.',
  });

  // 3. Closed by the model after reading the page behind the link.
  const linkProof = await insertProof(db, {
    taskId: 'Rec_DONE_2',
    kind: 'link',
    url: 'https://vault.internal.example.com/staging/rotated',
    note: 'Rotated both keys, old pair revoked at 14:20.',
    submittedBy: 'U_SARAH',
  });
  await appendVerdict(db, {
    proofId: linkProof.id,
    taskId: 'Rec_DONE_2',
    tier: 'assisted',
    outcome: 'approved',
    meetsCriteria: 'yes',
    confidence: 0.88,
    model: 'gemini-3.1-flash-lite',
    summary:
      'The vault page lists two staging credentials created today and shows the previous pair as revoked. Both halves of the criterion are visible on the page.',
    reasoning: 'Page content names the new values and marks the old ones revoked.',
    tokensIn: 1340,
    tokensOut: 72,
    estimatedCostUsd: 0.000_44,
  });

  // 4. Nothing checkable: logged as self-declared, flagged unverified.
  const declaredProof = await insertProof(db, {
    taskId: 'Rec_OVERDUE',
    kind: 'declared',
    note: 'Mostly written, needs a proofread before I share it.',
    submittedBy: 'U_SARAH',
  });
  await appendVerdict(db, {
    proofId: declaredProof.id,
    taskId: 'Rec_OVERDUE',
    tier: 'declared',
    outcome: 'unverified',
    meetsCriteria: 'cannot_tell',
    confidence: 0,
    summary: 'Submitter self-declared progress with a note. No link or file attached.',
    reasoning: 'Nothing mechanically or visually verifiable submitted.',
    missing: 'Supporting link or file.',
  });

  // Telemetry, for the Health tab.
  for (let i = 6; i >= 1; i -= 1) {
    const runId = await startSweepRun(db, true);
    await finishSweepRun(db, runId, {
      status: i === 4 ? 'error' : 'ok',
      tasksSeen: tasks.length,
      nudgesSent: i === 1 ? 2 : 0,
      errorCount: i === 4 ? 1 : 0,
      errorMessage: i === 4 ? 'slackLists.items.list failed: ratelimited' : null,
    });
  }

  await recordAppEvent(db, {
    level: 'warn',
    category: 'slack_rate_limit',
    message: 'Rate limited on chat.postMessage; backing off 1250ms',
    meta: { operationName: 'chat.postMessage', attempt: 1 },
  });
  await recordAppEvent(db, {
    level: 'info',
    category: 'slack_outbound_dry_run',
    message: 'DRY_RUN skipped chat.postMessage to U_SARAH',
    meta: { kind: 'dm', target: 'U_SARAH' },
  });
  await recordAppEvent(db, {
    level: 'error',
    category: 'sweep',
    message: 'Sweep failed: slackLists.items.list failed: ratelimited',
  });
}

async function main(): Promise<void> {
  console.info('[preview] booting in-memory Postgres...');
  const pg = new PGlite();
  const db = wrapPGlite(pg);
  await runMigrations(db);
  await seed(db);
  console.info('[preview] migrations applied and demo data seeded');

  const config = previewConfig();

  // Stub Slack: logs instead of posting, so the dashboard's write actions work
  // without a workspace and without touching the network.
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

  // No OpenRouter key in the preview, so the catalog is deliberately unreachable —
  // the AI tab should degrade to the Gemini options rather than erroring.
  const realAi = new AiRouter({
    config,
    db,
    fetchImpl: async () => {
      throw new Error('preview mode: OpenRouter catalog not fetched');
    },
  });

  // Drafting and transcription are answered locally so the composer can be tried with
  // no key and no network. Everything else (settings, model list) is the real router.
  const previewToday = getLocalParts(new Date(), TZ).dateIso;
  const dayFromNow = (offset: number): string => addCalendarDays(previewToday, offset);
  const ai = Object.create(realAi) as AiRouter;
  ai.run = (async (capability: string, request: { schemaName: string }) => {
    await new Promise((r) => setTimeout(r, 900));
    if (request.schemaName === 'transcript') {
      return {
        data: {
          transcript:
            'Sarah needs to finish the vendor review by Thursday. Omar should prepare the board deck for the fifth, and Layla books the venue for the offsite before the end of next week.',
        },
        provider: 'gemini',
        model: `preview-${capability}`,
        tokensIn: 1800,
        tokensOut: 60,
        estimatedCostUsd: 0.0015,
      };
    }
    return {
      data: {
        tasks: [
          {
            title: 'Finish the vendor review',
            owner_hint: 'Sarah',
            due_date: dayFromNow(3),
            done_when: 'A link to the completed vendor review document in the shared drive',
            confidence: 0.93,
          },
          {
            title: 'Prepare the board deck',
            owner_hint: 'Omar',
            due_date: dayFromNow(5),
            done_when: 'The board deck file attached, covering Q4 results and next quarter plan',
            confidence: 0.88,
          },
          {
            title: 'Book the venue for the offsite',
            owner_hint: 'Priya',
            due_date: '',
            done_when: 'A screenshot of the venue booking confirmation',
            confidence: 0.45,
          },
        ],
      },
      provider: 'gemini',
      model: `preview-${capability}`,
      tokensIn: 420,
      tokensOut: 310,
      estimatedCostUsd: 0.0009,
    };
  }) as unknown as AiRouter['run'];

  const handler = createHttpHandler({
    config,
    db,
    slack,
    listRepo: stubListRepo,
    ai,
    socketHealth: {
      connected: true,
      lastConnectedAt: new Date(),
      lastDisconnectedAt: null,
      reconnectCount: 0,
    },
  });

  const server = http.createServer((req, res) => {
    // Convenience for the preview only: '/' mints a fresh signed link, so there is no
    // token to copy by hand. The real service has no such route.
    if ((req.url ?? '/') === '/') {
      const token = signDashboardToken(config.DASHBOARD_SECRET);
      res.writeHead(302, { Location: `/d/${token}?tab=home` });
      res.end();
      return;
    }
    void handler(req, res);
  });

  server.listen(PORT, '127.0.0.1', () => {
    const token = signDashboardToken(config.DASHBOARD_SECRET);
    console.info(`\n[preview] dashboard ready: http://localhost:${PORT}/`);
    console.info(`[preview] direct link:      http://localhost:${PORT}/d/${token}?tab=board`);
    console.info('[preview] data is in memory and disappears when you stop this (Ctrl+C).\n');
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

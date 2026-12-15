import type { AiRouter } from '../ai/router.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import { listPendingReviewQueue } from '../db/repositories/proofs.js';
import { listOpenTasks } from '../db/repositories/tasks.js';
import { listAuditActivityEvents } from '../db/repositories/telemetry.js';
import { listAuditVerdicts } from '../db/repositories/verdicts.js';
import { getLocalParts } from '../engine/dates.js';
import type { SocketHealthState } from '../slack/app.js';
import type { SessionUser } from '../types/domain.js';
import { renderShell, type DashboardTab, type PageCtx, type PageResult } from './layout.js';
import { renderCalendar } from './pages-calendar.js';
import { renderHome } from './pages-home.js';
import { renderLeaveTracker } from './pages-leave.js';
import { renderAi, renderAudit, renderConnect, renderHealth, renderPeople } from './pages-system.js';
import { renderTeamsPage } from './pages-teams.js';
import { renderBoard, renderHistory, renderRecurring, renderReview } from './pages-work.js';

export type { DashboardTab } from './layout.js';
export { escapeHtml } from './theme.js';
export { safeExternalHref } from './pages-work.js';

export const DASHBOARD_TABS: readonly DashboardTab[] = [
  'home',
  'calendar',
  'leave',
  'board',
  'recurring',
  'review',
  'history',
  'people',
  'teams',
  'connect',
  'audit',
  'health',
  'ai',
];

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export async function renderAuditCsv(db: SqlExecutor): Promise<string> {
  const entries = await listAuditVerdicts(db, 5000);
  const headers = [
    'verdict_id',
    'decided_at',
    'task_id',
    'task_title',
    'proof_id',
    'proof_kind',
    'slack_file_id',
    'sha256',
    'proof_url',
    'tier',
    'outcome',
    'meets_criteria',
    'ai_score',
    'confidence',
    'model',
    'tokens_in',
    'tokens_out',
    'estimated_cost_usd',
    'human_override',
    'overridden_by',
    'summary',
    'reasoning',
    'missing',
  ];

  const lines = [headers.join(',')];
  for (const e of entries) {
    lines.push(
      [
        e.id,
        e.decidedAt.toISOString(),
        e.taskId,
        e.taskTitle,
        e.proofId,
        e.proofKind,
        e.slackFileId,
        e.sha256,
        e.proofUrl,
        e.tier,
        e.outcome,
        e.meetsCriteria,
        e.aiScore ?? (e.confidence !== null ? Math.round(e.confidence * 100) : null),
        e.confidence,
        e.model,
        e.tokensIn,
        e.tokensOut,
        e.estimatedCostUsd,
        e.humanOverride,
        e.overriddenBy,
        e.summary,
        e.reasoning,
        e.missing,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

export async function renderAuditChangesCsv(db: SqlExecutor): Promise<string> {
  const events = await listAuditActivityEvents(db, { limit: 500 });
  const headers = ['event_id', 'created_at', 'category', 'message', 'task_id', 'actor', 'meta_json'];
  const lines = [headers.join(',')];
  for (const ev of events) {
    const meta = ev.meta ?? {};
    lines.push(
      [
        ev.id,
        ev.createdAt.toISOString(),
        ev.category,
        ev.message,
        typeof meta.taskId === 'string' ? meta.taskId : '',
        typeof meta.actorName === 'string'
          ? meta.actorName
          : typeof meta.actorId === 'string'
            ? meta.actorId
            : '',
        JSON.stringify(meta),
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

const PAGES: Record<DashboardTab, (ctx: PageCtx) => Promise<PageResult>> = {
  home: renderHome,
  calendar: renderCalendar,
  leave: renderLeaveTracker,
  board: renderBoard,
  recurring: renderRecurring,
  review: renderReview,
  history: renderHistory,
  people: renderPeople,
  teams: renderTeamsPage,
  connect: renderConnect,
  audit: renderAudit,
  health: renderHealth,
  ai: renderAi,
};

export async function renderDashboardHtml(deps: {
  config: AppConfig;
  db: SqlExecutor;
  basePath: string;
  user: SessionUser;
  tab: DashboardTab;
  query: URLSearchParams;
  ai?: AiRouter | undefined;
  socketHealth?: SocketHealthState | undefined;
  now?: Date;
  nonce?: string;
}): Promise<string> {
  const now = deps.now ?? new Date();
  const todayIso = getLocalParts(now, deps.config.TZ).dateIso;

  const shell = Promise.all([listPendingReviewQueue(deps.db), listOpenTasks(deps.db)]).then(
    ([reviewQueue, openTasks]) => ({ reviewQueue, openTasks }),
  );

  const ctx: PageCtx = {
    config: deps.config,
    db: deps.db,
    basePath: deps.basePath,
    user: deps.user,
    now,
    todayIso,
    query: deps.query,
    shell,
    ai: deps.ai,
    socketHealth: deps.socketHealth,
  };

  const [page, shellData] = await Promise.all([PAGES[deps.tab](ctx), shell]);
  return renderShell({
    ctx,
    tab: deps.tab,
    page,
    reviewCount: shellData.reviewQueue.length,
    openTasks: shellData.openTasks,
    nonce: deps.nonce ?? '',
  });
}

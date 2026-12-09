import type { AiRouter } from '../ai/router.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import { listPendingReviewQueue } from '../db/repositories/proofs.js';
import { listOpenTasks } from '../db/repositories/tasks.js';
import { listAuditVerdicts } from '../db/repositories/verdicts.js';
import { getLocalParts } from '../engine/dates.js';
import type { SocketHealthState } from '../slack/app.js';
import { renderShell, type DashboardTab, type PageCtx, type PageResult } from './layout.js';
import { renderHome } from './pages-home.js';
import { renderAi, renderAudit, renderHealth, renderPeople } from './pages-system.js';
import { renderBoard, renderHistory, renderReview } from './pages-work.js';

export type { DashboardTab } from './layout.js';
export { escapeHtml } from './theme.js';
export { safeExternalHref } from './pages-work.js';

export const DASHBOARD_TABS: readonly DashboardTab[] = [
  'home',
  'board',
  'review',
  'history',
  'audit',
  'people',
  'health',
  'ai',
];

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Mitigate spreadsheet formula injection when exported to Excel/Sheets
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

const PAGES: Record<DashboardTab, (ctx: PageCtx) => Promise<PageResult>> = {
  home: renderHome,
  board: renderBoard,
  review: renderReview,
  history: renderHistory,
  audit: renderAudit,
  people: renderPeople,
  health: renderHealth,
  ai: renderAi,
};

export async function renderDashboardHtml(deps: {
  config: AppConfig;
  db: SqlExecutor;
  token: string;
  tab: DashboardTab;
  query: URLSearchParams;
  ai?: AiRouter | undefined;
  socketHealth?: SocketHealthState | undefined;
  now?: Date;
  /** CSP nonce for the inline script. */
  nonce?: string;
}): Promise<string> {
  const now = deps.now ?? new Date();
  const todayIso = getLocalParts(now, deps.config.TZ).dateIso;

  // The shell (sidebar counts) and the page's own data are fetched together rather than
  // one after the other: with the database a long way off, each round trip is the cost.
  const shell = Promise.all([listPendingReviewQueue(deps.db), listOpenTasks(deps.db)]).then(
    ([reviewQueue, openTasks]) => ({ reviewQueue, openTasks }),
  );

  const ctx: PageCtx = {
    config: deps.config,
    db: deps.db,
    basePath: `/d/${encodeURIComponent(deps.token)}`,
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
    nonce: deps.nonce ?? '',
  });
}

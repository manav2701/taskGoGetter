import type { AiRouter } from '../ai/router.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import type { PendingReviewItem } from '../db/repositories/proofs.js';
import type { SocketHealthState } from '../slack/app.js';
import type { TaskRecord } from '../types/domain.js';
import { BRAND_MARK, CLIENT_JS, CSS, escapeHtml, icon, longDate } from './theme.js';

export type DashboardTab =
  | 'home'
  | 'board'
  | 'review'
  | 'history'
  | 'audit'
  | 'people'
  | 'health'
  | 'ai';

export interface ShellData {
  reviewQueue: PendingReviewItem[];
  openTasks: TaskRecord[];
}

/** Everything a page needs. `shell` is already in flight so pages can overlap their own queries with it. */
export interface PageCtx {
  config: AppConfig;
  db: SqlExecutor;
  basePath: string;
  now: Date;
  todayIso: string;
  query: URLSearchParams;
  shell: Promise<ShellData>;
  ai?: AiRouter | undefined;
  socketHealth?: SocketHealthState | undefined;
}

export interface PageResult {
  title: string;
  subtitle?: string;
  /** Right-aligned actions in the page header. */
  actions?: string;
  body: string;
}

type NoticeTone = 'ok' | 'warn' | 'err';

/**
 * Messages arrive as a short code in the query string, never as text, so a crafted link
 * cannot put words in the dashboard's mouth.
 */
export function renderNotice(query: URLSearchParams, config: AppConfig): string {
  const code = query.get('notice');
  if (!code) return '';
  const rawN = Number(query.get('n'));
  const n = Number.isInteger(rawN) && rawN >= 0 && rawN <= 99 ? rawN : 0;
  const plural = (count: number, one: string, many: string): string =>
    `${count} ${count === 1 ? one : many}`;

  let tone: NoticeTone = 'ok';
  let text = '';
  switch (code) {
    case 'assigned':
      text =
        `${plural(n, 'task', 'tasks')} assigned and added to the Slack List. ` +
        (config.DRY_RUN
          ? 'Pulse is in dry run, so the owners have not been messaged yet.'
          : 'Each owner has been told in Slack.');
      break;
    case 'partial':
      tone = 'warn';
      text = `${plural(n, 'task was', 'tasks were')} not created because Slack refused them. The rest went through. Details are in Health.`;
      break;
    case 'fix':
      tone = 'warn';
      text = 'A few details need fixing before this can be assigned. They are marked below.';
      break;
    case 'empty':
      tone = 'warn';
      text = 'Write or record what needs doing first, then draft the plan.';
      break;
    case 'ai_off':
      tone = 'warn';
      text = 'No AI key is set up, so here is a blank plan to fill in by hand.';
      break;
    case 'ai_fail':
      tone = 'warn';
      text = 'The AI could not draft this just now, so here is a blank plan. Your request is shown above it.';
      break;
    case 'gone':
      tone = 'warn';
      text = 'That plan was already assigned or removed.';
      break;
    case 'nothing':
      tone = 'warn';
      text = 'Every task was removed. Add one back, or start over.';
      break;
    case 'discarded':
      text = 'Plan discarded.';
      break;
    case 'busy':
      tone = 'warn';
      text = 'That is a lot of requests in a short time. Wait a few minutes and try again.';
      break;
    default:
      return '';
  }
  return `<div class="notice ${tone}" role="status">${icon(tone === 'ok' ? 'check' : 'alert')}<span>${escapeHtml(text)}</span></div>`;
}

const NAV: Array<{
  group: string;
  items: Array<{ tab: DashboardTab; label: string; icon: string }>;
}> = [
  {
    group: 'Work',
    items: [
      { tab: 'home', label: 'Overview', icon: 'home' },
      { tab: 'board', label: 'Tasks', icon: 'tasks' },
      { tab: 'review', label: 'Review', icon: 'review' },
      { tab: 'history', label: 'History', icon: 'history' },
    ],
  },
  { group: 'Team', items: [{ tab: 'people', label: 'People', icon: 'people' }] },
  {
    group: 'System',
    items: [
      { tab: 'audit', label: 'Audit log', icon: 'audit' },
      { tab: 'health', label: 'Health', icon: 'health' },
      { tab: 'ai', label: 'AI models', icon: 'ai' },
    ],
  },
];

export function renderShell(input: {
  ctx: PageCtx;
  tab: DashboardTab;
  page: PageResult;
  reviewCount: number;
  nonce: string;
}): string {
  const { ctx, tab, page, reviewCount, nonce } = input;
  const { basePath, config, todayIso } = ctx;

  const nav = NAV.map(
    (g) => `
      <div class="nav-group">
        <div class="nav-label">${g.group}</div>
        ${g.items
          .map((item) => {
            const count = item.tab === 'review' && reviewCount > 0 ? reviewCount : 0;
            return `<a class="nav-link" href="${basePath}?tab=${item.tab}"${
              tab === item.tab ? ' aria-current="page"' : ''
            }>${icon(item.icon)}<span>${item.label}</span>${
              count ? `<span class="count" aria-label="${count} waiting">${count}</span>` : ''
            }</a>`;
          })
          .join('')}
      </div>`,
  ).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light">
<title>${escapeHtml(page.title)} · Project Pulse</title>
<style>${CSS}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<div class="app">
  <aside class="side">
    <a class="brand" href="${basePath}?tab=home">${BRAND_MARK}<span>Pulse</span></a>
    <a class="btn" href="${basePath}?tab=home#compose">${icon('plus', 16)}<span>New plan</span></a>
    <nav class="side-nav" aria-label="Dashboard">${nav}</nav>
    <div class="side-foot">
      <div class="mode ${config.DRY_RUN ? 'dry' : 'live'}"><span class="dot"></span>${
        config.DRY_RUN ? 'Dry run' : 'Live'
      }</div>
      <div>${config.DRY_RUN ? 'Reminders are logged, not sent.' : 'Reminders are being sent.'}</div>
      <div style="margin-top:6px">${escapeHtml(longDate(todayIso))} · ${escapeHtml(config.TZ)}</div>
    </div>
  </aside>
  <div class="content">
    <header class="top">
      <div>
        <h1>${escapeHtml(page.title)}</h1>
        ${page.subtitle ? `<p>${escapeHtml(page.subtitle)}</p>` : ''}
      </div>
      ${page.actions ? `<div>${page.actions}</div>` : ''}
    </header>
    <main id="main">
${page.body}
    </main>
  </div>
</div>
<script nonce="${nonce}">${CLIENT_JS}</script>
</body>
</html>`;
}

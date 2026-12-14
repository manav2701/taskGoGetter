import type { AiRouter } from '../ai/router.js';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import type { PendingReviewItem } from '../db/repositories/proofs.js';
import type { SocketHealthState } from '../slack/app.js';
import type { SessionUser, TaskRecord } from '../types/domain.js';
import { BRAND_MARK, CLIENT_JS, CSS, escapeHtml, FONTS_HEAD, icon, longDate } from './theme.js';

export type DashboardTab =
  | 'home'
  | 'calendar'
  | 'board'
  | 'recurring'
  | 'review'
  | 'history'
  | 'people'
  | 'connect'
  | 'audit'
  | 'health'
  | 'ai';

export interface ShellData {
  reviewQueue: PendingReviewItem[];
  openTasks: TaskRecord[];
}

export interface PageCtx {
  config: AppConfig;
  db: SqlExecutor;
  basePath: string;
  user: SessionUser;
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
  actions?: string;
  body: string;
}

type NoticeTone = 'ok' | 'warn' | 'err';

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
          ? 'Pulse is in dry run, so owners were not messaged yet.'
          : config.TEST_ONLY_USER_ID
            ? 'Self-test mode is active: only your test Slack ID receives DMs.'
            : 'Each owner has been notified in Slack.');
      break;
    case 'partial':
      tone = 'warn';
      text = `${plural(n, 'task was', 'tasks were')} not created because Slack refused them. Details are in Health.`;
      break;
    case 'updated':
      text = 'Task updated and synced with Slack List.';
      break;
    case 'reminded':
      text = config.DRY_RUN
        ? 'Reminder logged (dry run).'
        : 'Slack reminder DM sent to the task owner.';
      break;
    case 'proof_ok':
      text = 'Proof uploaded and evaluated by Pulse.';
      break;
    case 'contacts_saved':
      text = `${n > 0 ? `${n} ` : ''}contact${n === 1 ? '' : 's'} saved to the directory.`;
      break;
    case 'roster_synced':
      text = `Synced ${n} Slack user profile${n === 1 ? '' : 's'} into Pulse.`;
      break;
    case 'roster_sync_err':
      tone = 'warn';
      text = 'Could not sync all Slack profiles right now. Check Slack bot scopes or Health logs.';
      break;
    case 'token_created':
      text = 'Personal Claude MCP token created. Copy it now—it will not be shown again.';
      break;
    case 'fix':
      tone = 'warn';
      text = 'A few details need fixing before assigning. Marked below.';
      break;
    case 'empty':
      tone = 'warn';
      text = 'Describe or dictate the task first, then draft the plan.';
      break;
    case 'ai_off':
      tone = 'warn';
      text = 'No AI key is configured, so here is a blank plan to fill in.';
      break;
    case 'ai_fail':
      tone = 'warn';
      text = 'The AI could not draft this just now, so here is a blank plan.';
      break;
    case 'gone':
      tone = 'warn';
      text = 'That plan was already assigned or removed.';
      break;
    case 'nothing':
      tone = 'warn';
      text = 'Every task was removed. Add one back or start over.';
      break;
    case 'discarded':
      text = 'Plan discarded.';
      break;
    case 'busy':
      tone = 'warn';
      text = 'Too many requests in a short window. Wait a minute and try again.';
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
      { tab: 'calendar', label: 'Calendar', icon: 'calendar' },
      { tab: 'board', label: 'Tasks', icon: 'tasks' },
      { tab: 'recurring', label: 'Recurring', icon: 'repeat' },
      { tab: 'review', label: 'Review', icon: 'review' },
      { tab: 'history', label: 'History', icon: 'history' },
    ],
  },
  {
    group: 'Umbrella',
    items: [
      { tab: 'people', label: 'People & Contacts', icon: 'people' },
      { tab: 'connect', label: 'Claude & Slack', icon: 'connect' },
    ],
  },
  {
    group: 'System',
    items: [
      { tab: 'audit', label: 'Audit log', icon: 'audit' },
      { tab: 'health', label: 'Health', icon: 'health' },
      { tab: 'ai', label: 'AI models', icon: 'ai' },
    ],
  },
];

function renderVoiceDock(openTasks: TaskRecord[]): string {
  const taskOptions = openTasks
    .slice(0, 60)
    .map(
      (t) =>
        `<option value="${escapeHtml(t.slackItemId)}">${
          t.company ? `[${escapeHtml(t.company)}] ` : ''
        }${escapeHtml(t.title)}</option>`,
    )
    .join('');

  return `
  <button type="button" class="va-fab" id="va-fab" aria-label="Open Pulse Voice Assistant">
    <span class="va-dot"></span><span>Voice Agent</span>
  </button>
  <section class="va-dock" id="va-dock" hidden aria-label="Pulse Voice Agent">
    <div class="va-head">
      <button type="button" class="va-orb" id="va-orb" title="Start or stop live two-way voice">${icon('mic', 18)}</button>
      <div class="va-head-info">
        <b>Pulse Voice Agent</b>
        <span id="va-state">Tap mic to talk live, or type below</span>
      </div>
      <button type="button" class="btn small secondary" id="va-proof-toggle" title="Upload proof of work">${icon('upload', 14)}<span>Proof</span></button>
      <button type="button" class="va-close" id="va-close" aria-label="Close voice assistant">&times;</button>
    </div>
    <div class="va-meter"><div id="va-meter-bar"></div></div>
    <div class="va-log" id="va-log">
      <p class="va-msg pulse">Hi! Ask me to delegate &amp; elaborate tasks, check FCB Academy / Esqyre / Fractur schedules, send Slack reminders, or upload proof of work.</p>
    </div>
    <div class="va-proof" id="va-proof-panel" hidden>
      <div class="small" style="font-weight:650">Upload proof of work</div>
      <form id="va-proof-form" enctype="multipart/form-data" style="display:flex;flex-direction:column;gap:7px">
        <select name="taskId" required><option value="">Select task…</option>${taskOptions}</select>
        <input type="url" name="proofUrl" placeholder="Link (Google Doc, Sheet, PR…)">
        <input type="file" name="files" multiple accept=".png,.jpg,.jpeg,.pdf,.docx,.xlsx,.md,.txt">
        <input type="text" name="note" placeholder="Optional note…">
        <button type="submit" class="btn small">Submit &amp; Verify Proof</button>
      </form>
    </div>
    <form class="va-form" id="va-form">
      <input type="text" id="va-input" placeholder="Speak live or type a command…" autocomplete="off">
      <button type="submit" class="btn small">Send</button>
    </form>
  </section>
  <dialog class="task-dialog" id="task-dialog"><div class="dlg-head"><div style="display:flex;align-items:center;gap:12px"><div class="browser-dots"><span class="b-dot b-red"></span><span class="b-dot b-yel"></span><span class="b-dot b-grn"></span></div><strong>TASK DETAILS // PROJECT PULSE</strong></div><button type="button" class="btn yellow small" data-dlg-close>&times; Close</button></div><div class="dlg-body" id="task-dialog-body"></div></dialog>`;
}

export function renderShell(input: {
  ctx: PageCtx;
  tab: DashboardTab;
  page: PageResult;
  reviewCount: number;
  openTasks: TaskRecord[];
  nonce: string;
}): string {
  const { ctx, tab, page, reviewCount, openTasks, nonce } = input;
  const { basePath, config, todayIso, user } = ctx;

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

  const modeLabel = config.DRY_RUN
    ? 'Dry run'
    : config.TEST_ONLY_USER_ID
      ? 'Self-test mode'
      : 'Live';
  const modeDesc = config.DRY_RUN
    ? 'DMs are logged, not sent.'
    : config.TEST_ONLY_USER_ID
      ? 'Only your test Slack ID receives DMs.'
      : 'Reminders are being sent.';

  const voiceDockHtml = renderVoiceDock(openTasks);

  const topTabs: Array<{ tab: DashboardTab; label: string }> = [
    { tab: 'home', label: 'Overview' },
    { tab: 'calendar', label: 'Calendar' },
    { tab: 'board', label: 'Tasks' },
    { tab: 'recurring', label: 'Recurring' },
    { tab: 'review', label: 'Review' },
    { tab: 'people', label: 'Contacts' },
    { tab: 'connect', label: 'Claude & Slack' },
  ];
  const topLinks = topTabs
    .map((item) => {
      const count = item.tab === 'review' && reviewCount > 0 ? reviewCount : 0;
      return `<a class="top-link" href="${basePath}?tab=${item.tab}"${
        tab === item.tab ? ' aria-current="page"' : ''
      }>${item.label}${count ? `<span class="count" aria-label="${count} waiting">${count}</span>` : ''}</a>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light">
<title>${escapeHtml(page.title)} · Project Pulse</title>
${FONTS_HEAD}
<style>${CSS}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="topbar">
  <a class="brand" href="${basePath}?tab=home">${BRAND_MARK}<span>Project Pulse</span></a>
  <nav class="top-links" aria-label="Primary navigation">${topLinks}</nav>
  <div class="top-actions">
    <span class="pill" title="${escapeHtml(user.email)}">${escapeHtml(user.name)}</span>
    <a class="btn small" href="${basePath}?tab=home#compose">${icon('plus', 14)}<span>New plan</span></a>
  </div>
</header>
<div class="app">
  <aside class="side">
    <nav class="side-nav" aria-label="Dashboard">${nav}</nav>
    <div class="side-foot">
      <div class="mode ${config.DRY_RUN || config.TEST_ONLY_USER_ID ? 'dry' : 'live'}"><span class="dot"></span>${modeLabel}</div>
      <div>${modeDesc}</div>
      <div style="margin-top:4px">${escapeHtml(longDate(todayIso))} · ${escapeHtml(config.TZ)}</div>
      <div class="user-foot">
        <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(user.email)}">${escapeHtml(user.name)}</span>
        <form method="post" action="/logout" style="margin:0"><button type="submit" class="btn secondary small" title="Sign out">${icon('logout', 14)}</button></form>
      </div>
    </div>
  </aside>
  <div class="content">
    <header class="top">
      <div>
        <h1>${escapeHtml(page.title)}</h1>
        ${page.subtitle ? `<p>${escapeHtml(page.subtitle)}</p>` : ''}
      </div>
      ${page.actions ? `<div class="inline-form">${page.actions}</div>` : ''}
    </header>
    <main id="main">
${page.body}
    </main>
  </div>
</div>
${voiceDockHtml}
<script nonce="${nonce}">${CLIENT_JS}</script>
</body>
</html>`;
}

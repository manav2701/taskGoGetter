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
  | 'leave'
  | 'board'
  | 'recurring'
  | 'review'
  | 'history'
  | 'people'
  | 'teams'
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
      text = 'Slack proof evaluated and scored by AI.';
      break;
    case 'list_synced':
      text = `Slack List synced (${n} attached proof${n === 1 ? '' : 's'} AI-checked).`;
      break;
    case 'contacts_saved':
      text = `${n > 0 ? `${n} ` : ''}contact${n === 1 ? '' : 's'} saved to the directory.`;
      break;
    case 'leave_saved':
      text = 'Leave recorded and Slack reminder pauses synced.';
      break;
    case 'leave_updated':
      text = 'Leave status updated and reminder schedule synced.';
      break;
    case 'leave_deleted':
      text = 'Leave record removed.';
      break;
    case 'roster_synced':
      text = `Synced ${n} Slack user profile${n === 1 ? '' : 's'} into Pulse.`;
      break;
    case 'task_deleted':
      text = 'Task permanently deleted from Pulse and Slack.';
      break;
    case 'managers_updated':
      text = 'Dashboard Manager roles updated — changes apply immediately.';
      break;
    case 'team_saved':
      text = 'Team saved with assigned managers and members.';
      break;
    case 'team_deleted':
      text = 'Team removed (existing tasks remain in Pulse).';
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
    case 'ai_budget':
      tone = 'warn';
      text = 'AI budget limit reached or AI agents are paused in Guardrails (?tab=ai), so here is a blank plan.';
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
      { tab: 'home', label: 'Dashboard', icon: 'home' },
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
      { tab: 'teams', label: 'Teams & Managers', icon: 'flag' },
      { tab: 'connect', label: 'Claude & Slack', icon: 'connect' },
    ],
  },
  {
    group: 'Products',
    items: [{ tab: 'leave', label: 'Leave Tracker', icon: 'leave' }],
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

function renderTaskDialog(): string {
  return `<dialog class="task-dialog" id="task-dialog"><div class="dlg-head"><strong>TASK DETAILS // PROJECT PULSE</strong><button type="button" class="btn secondary small" data-dlg-close>&times; Close</button></div><div class="dlg-body" id="task-dialog-body"></div></dialog>
<dialog class="task-dialog" id="delete-confirm-dialog" style="max-width:480px">
  <div class="dlg-head"><strong>CONFIRM TASK DELETION</strong><button type="button" class="btn secondary small" data-del-cancel>&times; Close</button></div>
  <div class="dlg-body" style="display:flex;flex-direction:column;gap:14px">
    <div>
      <strong style="font-size:18px;display:block;margin-bottom:6px">Do you confirm to delete?</strong>
      <p class="small muted" style="margin:0">Task: <strong id="del-task-title"></strong></p>
      <p class="small muted" style="margin:6px 0 0">This permanently removes the task, subtasks, proofs, and history from Pulse and the Slack List, and records the deletion in the Audit Log.</p>
    </div>
    <form method="post" id="del-confirm-form" style="display:flex;justify-content:flex-end;gap:10px;margin:0">
      <input type="hidden" name="taskId" id="del-task-id">
      <input type="hidden" name="back" id="del-task-back">
      <input type="hidden" name="confirmed" value="1">
      <button type="button" class="btn secondary small" data-del-cancel>Cancel</button>
      <button type="submit" class="btn danger small">Yes, Confirm Delete</button>
    </form>
  </div>
</dialog>`;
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

  const taskDialogHtml = renderTaskDialog();
  void openTasks;

  const sideNav = NAV.map(
    (g) => `
      <div class="side-group">
        <div class="side-label">${escapeHtml(g.group)}</div>
        ${g.items
          .map((item) => {
            const count = item.tab === 'review' && reviewCount > 0 ? reviewCount : 0;
            return `<a class="side-link" href="${basePath}?tab=${item.tab}"${
              tab === item.tab ? ' aria-current="page"' : ''
            }>${icon(item.icon, 15)}<span>${item.label}</span>${
              count ? `<span class="count" aria-label="${count} waiting">${count}</span>` : ''
            }</a>`;
          })
          .join('')}
      </div>`,
  ).join('');

  const footerGroups = NAV.map(
    (g) => `
      <div>
        <h4>${escapeHtml(g.group)}</h4>
        <ul>
          ${g.items
            .map((item) => {
              const count = item.tab === 'review' && reviewCount > 0 ? ` (${reviewCount})` : '';
              return `<li><a href="${basePath}?tab=${item.tab}"${
                tab === item.tab ? ' aria-current="page"' : ''
              }>${escapeHtml(item.label)}${count}</a></li>`;
            })
            .join('')}
        </ul>
      </div>`,
  ).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light">
<title>${escapeHtml(page.title)} &middot; Project Pulse</title>
${FONTS_HEAD}
<style>${CSS}</style>
</head>
<body>
<div class="rf-blobs" aria-hidden="true"><div class="rf-blob rf-blob-1"></div><div class="rf-blob rf-blob-2"></div></div>
<a class="skip" href="#main">Skip to content</a>
<header class="topbar">
  <a class="brand" href="${basePath}?tab=home">${BRAND_MARK}<span>PROJECT PULSE</span></a>
  <div class="top-actions">
    <a class="btn secondary small" href="${basePath}?tab=home#voice-agent">${icon('mic', 14)}<span>Voice</span></a>
    <a class="btn small" href="${basePath}?tab=home#compose">${icon('plus', 14)}<span>New plan</span></a>
    <form method="post" action="/logout" style="margin:0"><button type="submit" class="btn secondary small" title="Sign out (${escapeHtml(user.email)})">${icon('logout', 14)}<span>Sign out</span></button></form>
  </div>
</header>
<div class="app">
  <aside class="side">
    <nav class="side-nav" aria-label="Dashboard navigation">${sideNav}</nav>
    <div class="side-foot">
      <div class="mode ${config.DRY_RUN || config.TEST_ONLY_USER_ID ? 'dry' : 'live'}"><span class="dot"></span>${modeLabel}</div>
      <div style="font-weight:700;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(user.email)}">${escapeHtml(user.name)}</div>
      <div>${escapeHtml(longDate(todayIso))} &middot; ${escapeHtml(config.TZ)}</div>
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
    <main id="main" class="rf-rise">
${page.body}
    </main>
  </div>
</div>
<footer class="rf-foot">
  <div class="rf-foot-grid">
    <div>
      <div class="rf-foot-brand">PROJECT PULSE</div>
      <p style="margin:12px 0 0;color:rgba(228,226,221,.68);font-size:13px;line-height:1.5;max-width:30ch">
        Delegation, proof review, and voice command across FCB Academy UAE, Esqyre, and Fractur.
      </p>
      <div style="margin-top:14px;display:flex;flex-wrap:wrap;gap:8px;align-items:center">
        <span class="mode ${config.DRY_RUN || config.TEST_ONLY_USER_ID ? 'dry' : 'live'}"><span class="dot"></span>${modeLabel}</span>
        <span style="font-size:12px;color:rgba(228,226,221,.6)">${escapeHtml(modeDesc)}</span>
      </div>
    </div>
    ${footerGroups}
    <div>
      <h4>Session</h4>
      <ul>
        <li><span style="color:#E4E2DD;font-weight:700">${escapeHtml(user.name)}</span></li>
        <li><span style="color:rgba(228,226,221,.62)">${escapeHtml(user.email)}</span></li>
        <li><span style="color:rgba(228,226,221,.62)">${escapeHtml(longDate(todayIso))} &middot; ${escapeHtml(config.TZ)}</span></li>
        <li style="margin-top:6px"><a href="${basePath}?tab=home#voice-agent">Open Voice Studio &rarr;</a></li>
      </ul>
    </div>
  </div>
  <div class="rf-foot-bottom">
    <div class="rf-year" aria-hidden="true">${escapeHtml(todayIso.slice(0, 4))}</div>
    <div class="rf-foot-copy">AH Holdings &middot; FCB Academy UAE &middot; Esqyre &middot; Fractur &middot; Raw Form</div>
  </div>
</footer>
${taskDialogHtml}
<script nonce="${nonce}">${CLIENT_JS}</script>
</body>
</html>`;
}

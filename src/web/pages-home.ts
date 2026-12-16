import { defaultAiSettings, getAiSettings } from '../db/repositories/settings.js';
import { getTaskDraft, listRecentTaskDrafts } from '../db/repositories/drafts.js';
import { listPeopleWithLoad, type PersonWithLoad } from '../db/repositories/people.js';
import { listMonthlyCompletionChecklist } from '../db/repositories/tasks.js';
import { resolveAiGuardrails, type ResolvedAiGuardrails } from '../db/repositories/usage.js';
import { MONTH_NAMES, monthDateBounds, parseYearMonth } from '../engine/dates.js';
import { COMPANIES, TASK_PRIORITIES, type DraftTaskProposal } from '../types/domain.js';
import { VOICE_AVATAR_SVG } from './avatar.js';
import { renderNotice, type PageCtx, type PageResult } from './layout.js';
import { renderMonthlyCompletionChecklistCard } from './pages-work.js';
import {
  avatar,
  companyBadge,
  daysBetween,
  escapeHtml,
  icon,
  longDate,
  timeAgo,
} from './theme.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function firstNames(people: PersonWithLoad[]): [string, string] {
  const names = people
    .map((p) => (p.displayName || p.realName || '').trim().split(/\s+/)[0] ?? '')
    .filter(Boolean);
  return [names[0] ?? 'Sarah', names[1] ?? 'Omar'];
}

function ownerOptions(people: PersonWithLoad[], selectedId: string | null): string {
  const opts = people
    .map((p) => {
      const cos = p.companies?.length ? ` (${p.companies.join('/')})` : '';
      const leave = p.onLeaveUntil ? ` · leave until ${p.onLeaveUntil}` : '';
      return `<option value="${escapeHtml(p.slackUserId)}"${
        p.slackUserId === selectedId ? ' selected' : ''
      }>${escapeHtml(p.displayName)}${escapeHtml(cos)} · ${p.openTaskCount} open${escapeHtml(leave)}</option>`;
    })
    .join('');
  return `<option value=""${selectedId ? '' : ' selected'}>Choose a person…</option>${opts}`;
}

function companyOptions(selected: string | null | undefined, autoLabel = 'No company / Unassigned'): string {
  const opts = COMPANIES.map(
    (c) => `<option value="${escapeHtml(c)}"${selected === c ? ' selected' : ''}>${escapeHtml(c)}</option>`,
  ).join('');
  return `<option value=""${!selected ? ' selected' : ''}>${escapeHtml(autoLabel)}</option>${opts}`;
}

function priorityOptions(selected: string | null | undefined): string {
  return TASK_PRIORITIES.map(
    (p) =>
      `<option value="${p}"${(selected ?? 'normal') === p ? ' selected' : ''}>${
        p.charAt(0).toUpperCase() + p.slice(1)
      }</option>`,
  ).join('');
}

interface RowView {
  title: string;
  ownerId: string | null;
  dueDate: string | null;
  dueTime: string | null;
  company: string | null;
  priority: string;
  description: string;
  subtasksText: string;
  wasElaborated: boolean;
  doneWhen: string;
  hints: { title?: string; owner?: string; due?: string; done?: string; unsure?: boolean };
}

function planRow(index: number | string, row: RowView, people: PersonWithLoad[], todayIso: string): string {
  const hint = (text: string | undefined): string =>
    text ? `<span class="hint warn">${escapeHtml(text)}</span>` : '';
  return `
      <li class="plan-row" data-row>
        <div class="plan-fields">
          <label class="f title-f"><span>Task ${row.wasElaborated ? '<span class="pill pill-blue" style="margin-left:6px">AI Elaborated</span>' : ''}</span>
            <input type="text" name="title_${index}" value="${escapeHtml(row.title)}" maxlength="200" placeholder="Start with a verb, e.g. Research 30 sponsorship leads" autocomplete="off">
            ${hint(row.hints.title)}${row.hints.unsure ? hint('Check details before approving.') : ''}
          </label>
          <label class="f col-3"><span>Owner</span>
            <select name="owner_${index}">${ownerOptions(people, row.ownerId)}</select>
            ${hint(row.hints.owner)}
          </label>
          <label class="f col-3"><span>Company</span>
            <select name="company_${index}">${companyOptions(row.company)}</select>
          </label>
          <label class="f col-2"><span>Priority</span>
            <select name="priority_${index}">${priorityOptions(row.priority)}</select>
          </label>
          <label class="f col-2"><span>Due date</span>
            <input type="date" name="due_${index}" value="${escapeHtml(row.dueDate ?? '')}" min="${escapeHtml(todayIso)}">
            ${hint(row.hints.due)}
          </label>
          <label class="f col-2"><span>Due time</span>
            <input type="time" name="dueTime_${index}" value="${escapeHtml(row.dueTime ?? '18:00')}">
            <span class="hint">Asia/Dubai (50% / 85% / due)</span>
          </label>
          <label class="f wide"><span>Brief / Scope</span>
            <textarea name="desc_${index}" rows="2" maxlength="2000" placeholder="Detailed context or target scope for the assignee…">${escapeHtml(row.description)}</textarea>
          </label>
          <label class="f wide"><span>Subtasks checklist (one per line)</span>
            <textarea name="subtasks_${index}" rows="2" maxlength="2000" placeholder="Step 1&#10;Step 2">${escapeHtml(row.subtasksText)}</textarea>
          </label>
          <label class="f wide"><span>Done when (verifiable proof)</span>
            <textarea name="done_${index}" rows="2" maxlength="1000" placeholder="What link, spreadsheet, file, or screenshot proves this is finished?">${escapeHtml(row.doneWhen)}</textarea>
            ${hint(row.hints.done)}
          </label>
        </div>
        <button type="button" class="btn quiet small remove" data-skip>Remove</button>
        <input type="checkbox" name="skip_${index}" value="1" hidden tabindex="-1">
      </li>`;
}

function rowFromProposal(t: DraftTaskProposal, validated: boolean): RowView {
  const hints: RowView['hints'] = {};
  if (validated) {
    if (!t.title.trim()) hints.title = 'A task needs a title';
    if (!t.resolvedOwnerId) hints.owner = 'Choose who this is for';
    if (!t.dueDate) hints.due = t.dateNote ?? 'Pick a due date';
    if (!t.doneWhen.trim()) hints.done = 'Say what finished looks like';
  } else {
    if (!t.resolvedOwnerId && t.ownerMatchNote) hints.owner = t.ownerMatchNote;
    if (!t.dueDate && t.dateNote) hints.due = t.dateNote;
    if (t.confidence < 0.6) hints.unsure = true;
  }
  return {
    title: t.title,
    ownerId: t.resolvedOwnerId,
    dueDate: t.dueDate,
    dueTime: t.dueTime ?? '18:00',
    company: t.company ?? null,
    priority: t.priority ?? 'normal',
    description: t.description ?? '',
    subtasksText: (t.subtasks ?? []).join('\n'),
    wasElaborated: Boolean(t.wasElaborated),
    doneWhen: t.doneWhen,
    hints,
  };
}

function renderPlanReview(
  ctx: PageCtx,
  draft: { id: string; prompt: string; tasks: DraftTaskProposal[] },
  people: PersonWithLoad[],
  validated: boolean,
): string {
  const { basePath, todayIso, config } = ctx;
  const rows = draft.tasks.map((t, i) => planRow(i, rowFromProposal(t, validated), people, todayIso));
  const blank = planRow(
    '__i__',
    {
      title: '',
      ownerId: null,
      dueDate: null,
      dueTime: '18:00',
      company: null,
      priority: 'normal',
      description: '',
      subtasksText: '',
      wasElaborated: false,
      doneWhen: '',
      hints: {},
    },
    people,
    todayIso,
  );
  const n = draft.tasks.length;

  return `
  <section class="card" id="compose">
    <form method="post" action="${basePath}/plan/approve" data-plan data-busy>
      <input type="hidden" name="draftId" value="${escapeHtml(draft.id)}">
      <input type="hidden" name="count" value="${n}">
      <div class="plan-head">
        <div>
          <h2>Review &amp; approve the plan</h2>
          <p class="muted" style="margin:4px 0 0">${n} ${n === 1 ? 'task' : 'tasks'} drafted and elaborated from your request. Edit anything below before assigning.</p>
        </div>
      </div>
      <details style="margin-top:10px"><summary>Your request</summary><div class="request-box">${escapeHtml(draft.prompt)}</div></details>
      <ol class="plan-list" data-plan-list>${rows.join('')}</ol>
      <template id="plan-row-tpl">${blank}</template>
      <div style="margin-top:14px"><button type="button" class="btn secondary small" data-add-row>${icon('plus', 15)}<span>Add another task</span></button></div>
      <div class="plan-actions">
        <p class="hint" style="margin:0;max-width:520px">${
          config.DRY_RUN
            ? 'Approving adds tasks to the Slack List. Dry run is on, so Slack DMs are logged only.'
            : config.TEST_ONLY_USER_ID
              ? 'Self-test mode is on: tasks are created in Slack List, DMs only go to your test user.'
              : 'Approving adds tasks to the Slack List and notifies each owner in Slack.'
        }</p>
        <div class="group">
          <button class="btn secondary" type="submit" formaction="${basePath}/plan/discard" formnovalidate>Start over</button>
          <button class="btn big" type="submit" data-plan-submit>Approve and assign ${n} ${n === 1 ? 'task' : 'tasks'}</button>
        </div>
      </div>
    </form>
  </section>`;
}

function renderMainVoiceAgent(guardrails: ResolvedAiGuardrails): string {
  const guardBadge = guardrails.paused
    ? '<span class="pill pill-red" style="font-size:11px;padding:2px 8px">AI PAUSED</span>'
    : '<span class="pill" id="va-mood-pill" style="font-size:11px;padding:2px 8px">IDLE</span>';
  const guardHint = guardrails.paused
    ? 'AI is currently paused by manager guardrails (?tab=ai).'
    : `Auto-stops after ${guardrails.voiceIdleSeconds}s silence · ${guardrails.voiceMaxMinutes}m max · Proofs in Slack`;
  return `
  <section class="browser-box" id="voice-agent" aria-label="Mo, your voice agent">
    <div class="browser-bar">
      <span class="browser-title va-title-lg">MO, YOUR VOICE AGENT</span>
      ${guardBadge}
    </div>
    <div class="va-studio-body">
      <div class="va-left">
        <button type="button" class="va-stage" id="va-orb" data-mood="idle" aria-label="Start or stop Mo live Voice Agent"${guardrails.paused ? ' disabled' : ''}>
          ${VOICE_AVATAR_SVG}
        </button>
        <button type="button" class="btn small" id="va-toggle-btn"${guardrails.paused ? ' disabled' : ''}>${guardrails.paused ? 'AI Paused' : 'Start Live Voice'}</button>
        <div class="va-meter"><div id="va-meter-bar"></div></div>
      </div>
      <div class="va-right">
        <div class="va-status-row">
          <span id="va-state" class="small" style="font-weight:700">${guardrails.paused ? 'AI paused — resume in AI Models to talk' : 'Click Mo or Start Live Voice to talk'}</span>
          <span class="muted small">${escapeHtml(guardHint)}</span>
        </div>
        <div class="va-log" id="va-log">
          <p class="va-msg pulse">Hi, I&#39;m Mo! Ask me to delegate &amp; elaborate tasks, check FCB Academy / Esqyre / Fractur schedules, send Slack reminders, or inspect AI scores out of 100. Work proof files must be attached directly in Slack.</p>
        </div>
        <form class="va-form" id="va-form">
          <input type="text" id="va-input" placeholder="Speak live or type a command to Mo…" autocomplete="off">
          <button type="submit" class="btn small">Send</button>
        </form>
      </div>
    </div>
  </section>`;
}

function renderComposer(ctx: PageCtx, people: PersonWithLoad[]): string {
  const { basePath } = ctx;
  const [a, b] = firstNames(people);
  const ex1 = `${a} to find sponsorship contacts for FCB Academy UAE by Thursday, and ${b} to finalize the Esqyre deck by Sunday.`;
  const ex2 = `Fractur launch audit: check all partner links and prepare Q1 checklist by next Tuesday.`;
  return `
  <section class="browser-box composer" id="compose">
    <div class="browser-bar">
      <span class="browser-title">DELEGATE &amp; ELABORATE // SLACK LIST</span>
    </div>
    <form method="post" action="${basePath}/plan/draft" data-busy>
      <div class="composer-top">
        <div>
          <span class="pill" style="margin-bottom:10px">AI TASK ELABORATOR</span>
          <h2>Delegate <span style="color:var(--red)">Work</span></h2>
          <p>Give a one-liner or full brief. Pulse automatically elaborates short requests into concrete deliverables, matches owners &amp; companies, and waits for your approval.</p>
        </div>
      </div>
      <textarea name="prompt" data-prompt maxlength="4000" rows="3" aria-label="Describe the tasks to assign" placeholder="For example: ${escapeHtml(ex1)}"></textarea>
      <div class="composer-opts">
        <select name="defaultCompany" aria-label="Default company">${companyOptions(null, 'Company: Auto-detect')}</select>
        <select name="defaultPriority" aria-label="Default priority">${priorityOptions('normal')}</select>
      </div>
      <div class="examples" aria-label="Examples">
        <button type="button" class="example" data-example="${escapeHtml(ex1)}">Try: FCB Academy + Esqyre</button>
        <button type="button" class="example" data-example="${escapeHtml(ex2)}">Try: Fractur audit</button>
      </div>
      <div class="composer-bar">
        <span class="rec-status">Prefer voice? Talk to Mo beside this panel.</span>
        <button class="btn big" type="submit" data-draft-submit>Elaborate &amp; draft ${icon('arrow', 16)}</button>
      </div>
    </form>
  </section>`;
}

export async function renderHome(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, todayIso, now, query } = ctx;
  const draftId = query.get('draft');
  const validDraftId = draftId && UUID_RE.test(draftId) ? draftId : null;

  const { year, month } = parseYearMonth(null, todayIso);
  const { ymStr, firstOfMonth, lastOfMonth } = monthDateBounds(year, month);
  const monthLabel = `${MONTH_NAMES[month - 1] ?? ymStr} ${year}`;

  const [shell, people, recent, draft, monthlyChecklist, aiSettings] = await Promise.all([
    ctx.shell,
    listPeopleWithLoad(db, todayIso),
    listRecentTaskDrafts(db, 8),
    validDraftId ? getTaskDraft(db, validDraftId) : Promise.resolve(null),
    listMonthlyCompletionChecklist(db, { fromDate: firstOfMonth, toDate: lastOfMonth }),
    getAiSettings(db, defaultAiSettings(ctx.config)).catch(() => defaultAiSettings(ctx.config)),
  ]);
  const guardrails = resolveAiGuardrails(ctx.config, aiSettings);
  const { reviewQueue, openTasks } = shell;
  const peopleById = new Map(people.map((p) => [p.slackUserId, p]));

  const overdue = openTasks
    .filter((t) => t.dueDate && t.dueDate < todayIso)
    .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  const blocked = openTasks.filter((t) => t.status === 'Blocked');

  const activeDraft = draft && !draft.consumedAt ? draft : null;
  const validated = query.get('notice') === 'fix';
  const compose = activeDraft
    ? renderPlanReview(ctx, activeDraft, people, validated)
    : renderComposer(ctx, people);

  const notice = renderNotice(query, ctx.config);

  const flowStep = (
    num: number,
    label: string,
    sub: string,
    href: string,
    ringClass: string,
  ): string => `<a class="flow-step" href="${href}">
    <div class="flow-circle ${ringClass}">${num}</div>
    <div style="min-width:0">
      <div style="font-family:var(--head);font-weight:800;font-size:15px">${label}</div>
      <div style="font-size:12.5px;color:#b7c6c2;font-weight:600">${sub}</div>
    </div>
  </a>`;

  const flowBar = `
  <section class="flow-bar" aria-label="Task pipeline summary">
    <div class="flow-grid">
      ${flowStep(openTasks.length, 'Open tasks', 'across all 3 companies', `${basePath}?tab=board`, 'fc-sage')}
      ${flowStep(overdue.length, 'Overdue', overdue.length ? 'past due date' : 'on track', `${basePath}?tab=board&filter=overdue`, 'fc-yellow')}
      ${flowStep(reviewQueue.length, 'Waiting review', reviewQueue.length ? 'proofs to verify' : 'none waiting', `${basePath}?tab=review`, 'fc-white')}
      ${flowStep(blocked.length, 'Blocked', blocked.length ? 'being followed up' : 'none stuck', `${basePath}?tab=board&filter=blocked`, 'fc-sage')}
    </div>
  </section>`;

  const marquee = `
  <div class="marquee-bar" aria-hidden="true">
    <div class="marquee-track">
      <span>FCB ACADEMY UAE</span><span>&#9889;</span>
      <span>ESQYRE</span><span>&#9889;</span>
      <span>FRACTUR</span><span>&#9889;</span>
      <span>SLACK LIST SYNC</span><span>&#9889;</span>
      <span>CLAUDE MCP SERVER</span><span>&#9889;</span>
      <span>GEMINI LIVE VOICE AGENT</span><span>&#9889;</span>
      <span>FCB ACADEMY UAE</span><span>&#9889;</span>
      <span>ESQYRE</span><span>&#9889;</span>
      <span>FRACTUR</span><span>&#9889;</span>
      <span>SLACK LIST SYNC</span><span>&#9889;</span>
      <span>CLAUDE MCP SERVER</span><span>&#9889;</span>
      <span>GEMINI LIVE VOICE AGENT</span><span>&#9889;</span>
    </div>
  </div>`;

  const bentoTone = (co: string): string =>
    co === 'FCB Academy UAE' ? 'b-sage' : co === 'Esqyre' ? 'b-yellow' : 'b-dark';

  const companyCards = COMPANIES.map((co) => {
    const coTasks = openTasks.filter((t) => t.company === co);
    const coOverdue = coTasks.filter((t) => t.dueDate && t.dueDate < todayIso).length;
    const tone = bentoTone(co);
    return `<a class="bento-card ${tone}" href="${basePath}?tab=calendar&company=${encodeURIComponent(co)}">
      <div class="bento-title">${escapeHtml(co.toUpperCase())}</div>
      <div class="bento-val num">${coTasks.length}</div>
      <div style="font-size:13.5px;font-weight:700;display:flex;align-items:center;justify-content:space-between;gap:8px">${
        coOverdue > 0
          ? `<span class="tone-overdue">${coOverdue} overdue</span>`
          : '<span>On schedule</span>'
      }<span class="arrow-circle" aria-hidden="true">&nearr;</span></div>
    </a>`;
  }).join('');

  const attention: string[] = [];
  for (const item of reviewQueue.slice(0, 3)) {
    attention.push(`<li>
      <div class="main"><span class="title">${escapeHtml(item.taskTitle)}</span>
        <span class="muted small">Proof to review${item.ownerName ? ` &middot; ${escapeHtml(item.ownerName)}` : ''}</span></div>
      <div class="meta" style="display:flex;align-items:center;gap:8px"><a class="pill pill-amber" href="${basePath}?tab=review">Review</a><a class="arrow-circle" href="${basePath}?tab=review" aria-label="Review proof">&nearr;</a></div>
    </li>`);
  }
  for (const t of overdue.slice(0, 5)) {
    const owner = t.ownerSlackId ? peopleById.get(t.ownerSlackId) : null;
    const days = daysBetween(t.dueDate ?? todayIso, todayIso);
    attention.push(`<li>
      <div class="main"><span class="title"><a href="#" data-open-task="${escapeHtml(t.slackItemId)}">${escapeHtml(t.title)}</a></span>
        <span class="who small muted">${companyBadge(t.company)} ${avatar(owner?.displayName ?? '?', t.ownerSlackId ?? '', owner?.avatarUrl)}${escapeHtml(owner?.displayName ?? 'Unassigned')}</span></div>
      <div class="meta" style="display:flex;align-items:center;gap:8px"><span class="tone-overdue">${days}d late</span><a class="btn secondary small" href="${basePath}?tab=board&amp;task=${encodeURIComponent(t.slackItemId)}" data-open-task="${escapeHtml(t.slackItemId)}">Edit</a></div>
    </li>`);
  }
  const attentionHtml = attention.length
    ? `<ul class="rows">${attention.join('')}</ul>`
    : `<div class="empty">${icon('check', 26)}<strong>All clear</strong><span>Nothing is overdue and no proof is waiting.</span></div>`;

  const recentHtml = recent.length
    ? `<ul class="rows">${recent
        .map((d) => {
          const snippet = d.prompt.replace(/\s+/g, ' ').slice(0, 90);
          const status = d.consumedAt
            ? '<span class="pill pill-green">Assigned</span>'
            : `<a class="pill pill-amber" href="${basePath}?tab=home&draft=${encodeURIComponent(d.id)}#compose">Review draft</a>`;
          return `<li>
            <div class="main"><span class="title">${escapeHtml(snippet)}</span>
              <span class="muted small">${d.taskCount} ${d.taskCount === 1 ? 'task' : 'tasks'} &middot; ${escapeHtml(timeAgo(d.consumedAt ?? d.createdAt, now))}</span></div>
            <div class="meta">${status}</div>
          </li>`;
        })
        .join('')}</ul>`
    : `<div class="empty"><strong>No plans yet</strong><span>Delegate work above and it will show up here.</span></div>`;

  const mainVoiceAgent = renderMainVoiceAgent(guardrails);
  const topWorkspace = activeDraft
    ? `${compose}${mainVoiceAgent}`
    : `<div class="cols">${mainVoiceAgent}${compose}</div>`;

  const body = `
  ${notice}
  ${topWorkspace}
  ${flowBar}
  <section class="rf-divider" aria-label="Portfolio brands">
    <div class="rf-cat-head">UMBRELLA // BRANDS</div>
  </section>
  ${marquee}
  <section class="bento-3" aria-label="Companies umbrella">${companyCards}</section>
  <section class="rf-campaign" aria-label="Attention and recent delegations">
    <div class="rf-12col">
      <div>
        <div class="card-head"><h2>Needs your attention</h2><a class="arrow-circle" href="${basePath}?tab=board&amp;filter=overdue" aria-label="Open overdue tasks">&nearr;</a></div>
        ${attentionHtml}
      </div>
      <div>
        <div class="card-head"><h2>Recent delegations</h2><a class="arrow-circle" href="${basePath}?tab=history" aria-label="View delegation history">&nearr;</a></div>
        ${recentHtml}
      </div>
    </div>
  </section>
  ${renderMonthlyCompletionChecklistCard({
    basePath,
    entries: monthlyChecklist,
    monthLabel,
    monthYm: ymStr,
    compact: true,
  })}`;

  return {
    title: 'Dashboard',
    subtitle: `${longDate(todayIso)} · ${openTasks.length} open · ${overdue.length} overdue`,
    actions: `<a class="btn secondary" href="${basePath}?tab=calendar">${icon('calendar', 16)}<span>Open Calendar</span></a>`,
    body,
  };
}

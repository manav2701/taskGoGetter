import { getTaskDraft, listRecentTaskDrafts } from '../db/repositories/drafts.js';
import { listPeopleWithLoad, type PersonWithLoad } from '../db/repositories/people.js';
import type { DraftTaskProposal } from '../types/domain.js';
import { renderNotice, type PageCtx, type PageResult } from './layout.js';
import {
  avatar,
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
      const leave = p.onLeaveUntil ? ` · on leave until ${p.onLeaveUntil}` : '';
      return `<option value="${escapeHtml(p.slackUserId)}"${
        p.slackUserId === selectedId ? ' selected' : ''
      }>${escapeHtml(p.displayName)} · ${p.openTaskCount} open${escapeHtml(leave)}</option>`;
    })
    .join('');
  return `<option value=""${selectedId ? '' : ' selected'}>Choose a person…</option>${opts}`;
}

interface RowView {
  title: string;
  ownerId: string | null;
  dueDate: string | null;
  doneWhen: string;
  hints: { title?: string; owner?: string; due?: string; done?: string; unsure?: boolean };
}

function planRow(index: number | string, row: RowView, people: PersonWithLoad[], todayIso: string): string {
  const hint = (text: string | undefined): string =>
    text ? `<span class="hint warn">${escapeHtml(text)}</span>` : '';
  return `
      <li class="plan-row" data-row>
        <div class="plan-fields">
          <label class="f title-f"><span>Task</span>
            <input type="text" name="title_${index}" value="${escapeHtml(row.title)}" maxlength="200" placeholder="Start with a verb, e.g. Finish the vendor review" autocomplete="off">
            ${hint(row.hints.title)}${row.hints.unsure ? hint('The AI was not sure about this one. Check it before you approve.') : ''}
          </label>
          <label class="f owner-f"><span>Owner</span>
            <select name="owner_${index}">${ownerOptions(people, row.ownerId)}</select>
            ${hint(row.hints.owner)}
          </label>
          <label class="f due-f"><span>Due</span>
            <input type="date" name="due_${index}" value="${escapeHtml(row.dueDate ?? '')}" min="${escapeHtml(todayIso)}">
            ${hint(row.hints.due)}
          </label>
          <label class="f wide"><span>Done when</span>
            <textarea name="done_${index}" rows="2" maxlength="1000" placeholder="What can the owner attach to prove it is finished: a link, a file or a screenshot?">${escapeHtml(row.doneWhen)}</textarea>
            ${hint(row.hints.done)}
          </label>
        </div>
        <button type="button" class="btn quiet small remove" data-skip>Remove</button>
        <input type="checkbox" name="skip_${index}" value="1" hidden tabindex="-1">
      </li>`;
}

function rowFromProposal(t: DraftTaskProposal, todayIso: string, validated: boolean): RowView {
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
  void todayIso;
  return {
    title: t.title,
    ownerId: t.resolvedOwnerId,
    dueDate: t.dueDate,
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
  const rows = draft.tasks.map((t, i) => planRow(i, rowFromProposal(t, todayIso, validated), people, todayIso));
  const blank = planRow(
    '__i__',
    { title: '', ownerId: null, dueDate: null, doneWhen: '', hints: {} },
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
          <h2>Review the plan</h2>
          <p class="muted" style="margin:4px 0 0">${n} ${n === 1 ? 'task' : 'tasks'} drafted from your request. Change anything, remove what you do not want, then approve.</p>
        </div>
      </div>
      <details style="margin-top:10px"><summary>Your request</summary><div class="request-box">${escapeHtml(draft.prompt)}</div></details>
      <ol class="plan-list" data-plan-list>${rows.join('')}</ol>
      <template id="plan-row-tpl">${blank}</template>
      <div style="margin-top:14px"><button type="button" class="btn secondary small" data-add-row>${icon('plus', 15)}<span>Add a task</span></button></div>
      <div class="plan-actions">
        <p class="hint" style="margin:0;max-width:520px">${
          config.DRY_RUN
            ? 'Approving adds the tasks to the Slack List. Pulse is in dry run, so owners are not messaged yet.'
            : 'Approving adds the tasks to the Slack List and tells each owner in Slack.'
        }</p>
        <div class="group">
          <button class="btn secondary" type="submit" formaction="${basePath}/plan/discard" formnovalidate>Start over</button>
          <button class="btn big" type="submit" data-plan-submit>Approve and assign ${n} ${n === 1 ? 'task' : 'tasks'}</button>
        </div>
      </div>
    </form>
  </section>`;
}

function renderComposer(ctx: PageCtx, people: PersonWithLoad[]): string {
  const { basePath } = ctx;
  const [a, b] = firstNames(people);
  const ex1 = `${a} to finish the vendor review by Thursday, and ${b} to prepare the board deck for the 5th.`;
  const ex2 = `Everyone on the team sends me their weekly update by Sunday noon.`;
  return `
  <section class="card composer" id="compose">
    <form method="post" action="${basePath}/plan/draft" data-busy>
      <div class="composer-top">
        <h2>What needs to get done?</h2>
        <p>Type it or say it out loud. Pulse turns it into tasks with owners, due dates and a clear definition of done. Nothing is sent until you approve it.</p>
      </div>
      <textarea name="prompt" data-prompt maxlength="4000" rows="3" aria-label="Describe the tasks to assign" placeholder="For example: ${escapeHtml(ex1)}"></textarea>
      <div class="examples" aria-label="Examples">
        <button type="button" class="example" data-example="${escapeHtml(ex1)}">Try: ${escapeHtml(a)} and ${escapeHtml(b)}</button>
        <button type="button" class="example" data-example="${escapeHtml(ex2)}">Try: weekly update</button>
      </div>
      <div class="composer-bar">
        <div class="left" data-recorder data-state="idle" data-base="${escapeHtml(basePath)}">
          <button type="button" class="rec-btn" data-rec-btn aria-pressed="false">${icon('mic', 17)}<span data-rec-label>Record</span></button>
          <span class="rec-status" data-rec-status aria-live="polite">Recordings are sent to your AI provider to be typed out. They are not kept.</span>
        </div>
        <button class="btn big" type="submit" data-draft-submit>Draft the plan ${icon('arrow', 16)}</button>
      </div>
    </form>
  </section>`;
}

export async function renderHome(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, todayIso, now, query } = ctx;
  const draftId = query.get('draft');
  const validDraftId = draftId && UUID_RE.test(draftId) ? draftId : null;

  const [shell, people, recent, draft] = await Promise.all([
    ctx.shell,
    listPeopleWithLoad(db, todayIso),
    listRecentTaskDrafts(db, 8),
    validDraftId ? getTaskDraft(db, validDraftId) : Promise.resolve(null),
  ]);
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

  const stat = (label: string, value: number, sub: string, href: string, alert = false): string =>
    `<a class="stat${alert && value > 0 ? ' alert' : ''}" href="${href}"><span class="label">${label}</span><span class="value">${value}</span><span class="sub">${sub}</span></a>`;

  const stats = `
  <div class="stats">
    ${stat('Open tasks', openTasks.length, 'across the team', `${basePath}?tab=board`)}
    ${stat('Overdue', overdue.length, overdue.length ? 'past their due date' : 'nothing late', `${basePath}?tab=board&filter=overdue`, true)}
    ${stat('Waiting on you', reviewQueue.length, reviewQueue.length ? 'proofs to review' : 'nothing to review', `${basePath}?tab=review`, true)}
    ${stat('Blocked', blocked.length, blocked.length ? 'being checked on' : 'none stuck', `${basePath}?tab=board&filter=blocked`)}
  </div>`;

  const attention: string[] = [];
  for (const item of reviewQueue.slice(0, 3)) {
    attention.push(`<li>
      <div class="main"><span class="title">${escapeHtml(item.taskTitle)}</span>
        <span class="muted small">Proof to review${item.ownerName ? ` · ${escapeHtml(item.ownerName)}` : ''}</span></div>
      <div class="meta"><a class="pill pill-amber" href="${basePath}?tab=review">Review</a></div>
    </li>`);
  }
  for (const t of overdue.slice(0, 5)) {
    const owner = t.ownerSlackId ? peopleById.get(t.ownerSlackId) : null;
    const days = daysBetween(t.dueDate ?? todayIso, todayIso);
    attention.push(`<li>
      <div class="main"><span class="title">${escapeHtml(t.title)}</span>
        <span class="who small muted">${avatar(owner?.displayName ?? '?', t.ownerSlackId ?? '')}${escapeHtml(owner?.displayName ?? 'Unassigned')}</span></div>
      <div class="meta tone-overdue">${days} day${days === 1 ? '' : 's'} late</div>
    </li>`);
  }
  const attentionHtml = attention.length
    ? `<ul class="rows">${attention.join('')}</ul>`
    : `<div class="empty">${icon('check', 26)}<strong>All clear</strong><span>Nothing is overdue and no proof is waiting on you.</span></div>`;

  const recentHtml = recent.length
    ? `<ul class="rows">${recent
        .map((d) => {
          const snippet = d.prompt.replace(/\s+/g, ' ').slice(0, 90);
          const status = d.consumedAt
            ? '<span class="pill pill-green">Assigned</span>'
            : `<a class="pill pill-amber" href="${basePath}?tab=home&draft=${encodeURIComponent(d.id)}#compose">Waiting for you</a>`;
          return `<li>
            <div class="main"><span class="title">${escapeHtml(snippet)}</span>
              <span class="muted small">${d.taskCount} ${d.taskCount === 1 ? 'task' : 'tasks'} · ${escapeHtml(timeAgo(d.consumedAt ?? d.createdAt, now))}</span></div>
            <div class="meta">${status}</div>
          </li>`;
        })
        .join('')}</ul>`
    : `<div class="empty"><strong>No plans yet</strong><span>Describe some work above and it will show up here.</span></div>`;

  const body = `
  ${notice}
  ${compose}
  ${stats}
  <div class="cols">
    <section class="card"><div class="card-head"><h2>Needs your attention</h2></div>${attentionHtml}</section>
    <section class="card"><div class="card-head"><h2>Recent plans</h2></div>${recentHtml}</section>
  </div>`;

  return {
    title: 'Overview',
    subtitle: `${longDate(todayIso)} · ${openTasks.length} open · ${overdue.length} overdue`,
    body,
  };
}


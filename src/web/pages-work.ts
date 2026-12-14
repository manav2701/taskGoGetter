import { listOpenBlockedEpisodes } from '../db/repositories/blocked.js';
import { getNudgeSummariesForTasks } from '../db/repositories/nudges.js';
import { listPeopleWithLoad, type PersonWithLoad } from '../db/repositories/people.js';
import { listAllRecurringRules } from '../db/repositories/recurring.js';
import {
  getTaskById,
  listCompletedTasksHistory,
  listTaskComments,
  listTasksFiltered,
} from '../db/repositories/tasks.js';
import { getLatestTaskVerdict, getLatestVerdictsForTasks } from '../db/repositories/verdicts.js';
import { countWorkdaysBetween, getLocalParts } from '../engine/dates.js';
import { computeTargetRung } from '../engine/ladder.js';
import {
  COMPANIES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type TaskRecord,
  type TaskStatus,
  type VerdictRecord,
} from '../types/domain.js';
import { renderNotice, type PageCtx, type PageResult } from './layout.js';
import {
  avatar,
  companyBadge,
  dueLabel,
  escapeHtml,
  icon,
  longDate,
  priorityBadge,
  scoreBadge,
  shortDate,
} from './theme.js';

export function safeExternalHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
    return null;
  } catch {
    return null;
  }
}

export function statusPillClass(status: string): string {
  switch (status) {
    case 'Done':
    case 'approved':
      return 'pill-green';
    case 'Submitted':
    case 'needs_review':
    case 'unverified':
      return 'pill-amber';
    case 'Blocked':
    case 'sent_back':
      return 'pill-red';
    case 'In progress':
      return 'pill-blue';
    default:
      return 'pill-gray';
  }
}

const FILTERS = [
  { key: 'all', label: 'All open' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'urgent', label: 'Urgent / High' },
  { key: 'done', label: 'Include done' },
] as const;

export async function renderTaskDetailHtml(input: {
  db: PageCtx['db'];
  basePath: string;
  taskId: string;
  backUrl: string;
  todayIso: string;
}): Promise<string> {
  const { db, basePath, taskId, backUrl, todayIso } = input;
  const [task, people, comments, latestVerdict] = await Promise.all([
    getTaskById(db, taskId),
    listPeopleWithLoad(db, todayIso),
    listTaskComments(db, taskId),
    getLatestTaskVerdict(db, taskId),
  ]);
  if (!task) {
    return '<div class="notice warn">Task not found.</div>';
  }

  const ownerOpts = people
    .map(
      (p) =>
        `<option value="${escapeHtml(p.slackUserId)}"${
          task.ownerSlackId === p.slackUserId ? ' selected' : ''
        }>${escapeHtml(p.displayName)}</option>`,
    )
    .join('');

  const companyOpts = COMPANIES.map(
    (c) => `<option value="${escapeHtml(c)}"${task.company === c ? ' selected' : ''}>${escapeHtml(c)}</option>`,
  ).join('');

  const statusOpts = TASK_STATUSES.map(
    (s) => `<option value="${escapeHtml(s)}"${task.status === s ? ' selected' : ''}>${escapeHtml(s)}</option>`,
  ).join('');

  const priOpts = TASK_PRIORITIES.map(
    (p) =>
      `<option value="${p}"${(task.priority ?? 'normal') === p ? ' selected' : ''}>${
        p.charAt(0).toUpperCase() + p.slice(1)
      }</option>`,
  ).join('');

  const subtasks = task.subtasks ?? [];
  const subtasksHtml = subtasks.length
    ? subtasks
        .map(
          (st) => `
          <form method="post" action="${basePath}/tasks/subtask-toggle" class="subtask-item${st.done ? ' done' : ''}" style="margin:0">
            <input type="hidden" name="taskId" value="${escapeHtml(task.slackItemId)}">
            <input type="hidden" name="subtaskId" value="${escapeHtml(st.id)}">
            <input type="hidden" name="back" value="${escapeHtml(backUrl)}">
            <button type="submit" class="btn small ${st.done ? 'secondary' : 'quiet'}" style="padding:3px 8px">${
              st.done ? '✓' : '○'
            }</button>
            <span style="flex:1">${escapeHtml(st.title)}</span>
          </form>`,
        )
        .join('')
    : '<p class="muted small" style="margin:0">No subtasks yet.</p>';

  const commentsHtml = comments.length
    ? comments
        .map(
          (c) => `<div class="comment-item">
            <div class="small" style="display:flex;justify-content:space-between;margin-bottom:3px">
              <strong>${escapeHtml(c.authorName)}</strong>
              <span class="muted">${escapeHtml(c.createdAt.toISOString().slice(0, 16).replace('T', ' '))} UTC</span>
            </div>
            <div>${escapeHtml(c.body)}</div>
          </div>`,
        )
        .join('')
    : '<p class="muted small" style="margin:0">No comments or activity yet.</p>';

  const hasSlackAttachment = (task.proofFileIds?.length ?? 0) > 0 || Boolean(task.proofLink);
  const verdictScoreHtml = latestVerdict
    ? `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:8px">
        ${scoreBadge(latestVerdict.aiScore, latestVerdict.confidence)}
        <span class="pill ${statusPillClass(latestVerdict.outcome)}">${escapeHtml(latestVerdict.outcome.replace('_', ' '))}</span>
        ${latestVerdict.model ? `<span class="muted small">Model: ${escapeHtml(latestVerdict.model)}</span>` : ''}
      </div>
      <div class="small"><strong>AI Summary:</strong> ${escapeHtml(latestVerdict.summary)}</div>
      <div class="small muted" style="margin-top:4px">${escapeHtml(latestVerdict.reasoning)}</div>
      ${latestVerdict.missing ? `<div class="small" style="margin-top:4px"><strong>Missing:</strong> ${escapeHtml(latestVerdict.missing)}</div>` : ''}`
    : '<p class="muted small" style="margin:0">No AI proof evaluation recorded yet.</p>';

  return `
  <div style="display:flex;flex-direction:column;gap:16px">
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between">
      <div class="inline-form">
        ${companyBadge(task.company)}
        ${priorityBadge(task.priority)}
        <span class="pill ${statusPillClass(task.status)}">${escapeHtml(task.status)}</span>
        ${latestVerdict ? scoreBadge(latestVerdict.aiScore, latestVerdict.confidence) : ''}
      </div>
      <form method="post" action="${basePath}/tasks/remind" style="margin:0">
        <input type="hidden" name="taskId" value="${escapeHtml(task.slackItemId)}">
        <input type="hidden" name="back" value="${escapeHtml(backUrl)}">
        <button type="submit" class="btn secondary small"${!task.ownerSlackId ? ' disabled' : ''}>${icon('bell', 14)}<span>Send Reminder DM</span></button>
      </form>
    </div>

    <form method="post" action="${basePath}/tasks/update" style="display:flex;flex-direction:column;gap:12px">
      <input type="hidden" name="taskId" value="${escapeHtml(task.slackItemId)}">
      <input type="hidden" name="back" value="${escapeHtml(backUrl)}">
      <label class="f">Title<input type="text" name="title" value="${escapeHtml(task.title)}" required maxlength="200"></label>
      <div class="dlg-grid">
        <label class="f">Company<select name="company"><option value="">General</option>${companyOpts}</select></label>
        <label class="f">Owner<select name="ownerSlackId"><option value="">Unassigned</option>${ownerOpts}</select></label>
        <label class="f">Due date<input type="date" name="dueDate" value="${escapeHtml(task.dueDate ?? '')}"></label>
        <label class="f">Status<select name="status">${statusOpts}</select></label>
        <label class="f">Priority<select name="priority">${priOpts}</select></label>
      </div>
      <label class="f">Brief / Scope<textarea name="description" rows="2">${escapeHtml(task.description ?? '')}</textarea></label>
      <label class="f">Done when<textarea name="doneWhen" rows="2">${escapeHtml(task.doneWhen ?? '')}</textarea></label>
      <div><button type="submit" class="btn small">Save Changes &amp; Sync to Slack</button></div>
    </form>

    <div style="border-top:1px solid var(--line);padding-top:14px;display:flex;flex-direction:column;gap:8px">
      <strong style="font-size:14px">Subtasks (${subtasks.filter((s) => s.done).length}/${subtasks.length})</strong>
      ${subtasksHtml}
      <form method="post" action="${basePath}/tasks/subtask-add" class="inline-form">
        <input type="hidden" name="taskId" value="${escapeHtml(task.slackItemId)}">
        <input type="hidden" name="back" value="${escapeHtml(backUrl)}">
        <input type="text" name="title" placeholder="Add subtask…" required style="flex:1;min-width:200px">
        <button type="submit" class="btn secondary small">Add</button>
      </form>
    </div>

    <div style="border-top:2px solid #000;padding-top:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
        <strong style="font-size:14px">Slack Proof &amp; AI Score (/100)</strong>
        ${
          hasSlackAttachment
            ? `<form method="post" action="${basePath}/tasks/check-slack-proof" style="margin:0">
                <input type="hidden" name="taskId" value="${escapeHtml(task.slackItemId)}">
                <input type="hidden" name="back" value="${escapeHtml(backUrl)}">
                <button type="submit" class="btn yellow small">${icon('check', 14)}<span>Check Slack Proof Now</span></button>
              </form>`
            : ''
        }
      </div>
      ${verdictScoreHtml}
      ${
        hasSlackAttachment
          ? `<div class="small muted" style="margin-top:6px">Slack attachments: ${
              task.proofFileIds?.length ? task.proofFileIds.map((f) => `<code>${escapeHtml(f)}</code>`).join(' ') : ''
            } ${
              safeExternalHref(task.proofLink)
                ? `<a href="${escapeHtml(safeExternalHref(task.proofLink)!)}" target="_blank" rel="noreferrer noopener">Proof Link</a>`
                : ''
            }</div>`
          : '<p class="hint" style="margin:6px 0 0">Work proofs are uploaded directly in Slack (attach a PDF/file/link on the Slack List task or DM @pulse). Pulse automatically scores submissions out of 100 and notifies the manager.</p>'
      }
    </div>

    <div style="border-top:1px solid var(--line);padding-top:14px;display:flex;flex-direction:column;gap:8px">
      <strong style="font-size:14px">Comments &amp; Activity</strong>
      ${commentsHtml}
      <form method="post" action="${basePath}/tasks/comment" class="inline-form">
        <input type="hidden" name="taskId" value="${escapeHtml(task.slackItemId)}">
        <input type="hidden" name="back" value="${escapeHtml(backUrl)}">
        <input type="text" name="body" placeholder="Write a comment or follow-up…" required style="flex:1;min-width:200px">
        <button type="submit" class="btn secondary small">Post</button>
      </form>
    </div>
  </div>`;
}

function renderTaskRow(
  t: TaskRecord,
  peopleById: Map<string, PersonWithLoad>,
  nudgeMap: Awaited<ReturnType<typeof getNudgeSummariesForTasks>>,
  verdictMap: Map<string, VerdictRecord>,
  todayIso: string,
  now: Date,
  tz: string,
  basePath: string,
): string {
  const due = dueLabel(t.dueDate, todayIso);
  const isOverdue = Boolean(t.dueDate && t.dueDate < todayIso && t.status !== 'Done');
  const owner = t.ownerSlackId ? peopleById.get(t.ownerSlackId) : null;
  const summary = nudgeMap.get(t.slackItemId);
  const verdict = verdictMap.get(t.slackItemId);
  const step = Math.max(
    summary?.highestRungSent ?? 0,
    t.dueDate ? computeTargetRung(t.dueDate, now, tz) : 0,
  );
  const subs = t.subtasks ?? [];
  const subDone = subs.filter((s) => s.done).length;

  return `<tr class="${isOverdue ? 'row-overdue' : ''}">
    <td data-label="Task">
      <div class="title"><a href="${basePath}?tab=board&task=${encodeURIComponent(t.slackItemId)}" data-open-task="${escapeHtml(t.slackItemId)}">${escapeHtml(t.title)}</a></div>
      <div class="sub">${companyBadge(t.company)} ${priorityBadge(t.priority)} ${
        verdict ? scoreBadge(verdict.aiScore, verdict.confidence) : ''
      }${subs.length > 0 ? ` <span class="pill pill-gray">${subDone}/${subs.length} subtasks</span>` : ''}</div>
      ${t.doneWhen ? `<div class="sub">Done when: ${escapeHtml(t.doneWhen)}</div>` : ''}
    </td>
    <td data-label="Owner"><span class="who">${avatar(owner?.displayName ?? '?', t.ownerSlackId ?? '', owner?.avatarUrl)}${escapeHtml(owner?.displayName ?? 'Unassigned')}</span></td>
    <td data-label="Due"><span class="tone-${due.tone}">${escapeHtml(due.text)}</span>${
      t.dueDate ? `<div class="sub">${escapeHtml(longDate(t.dueDate))}</div>` : ''
    }</td>
    <td data-label="Status"><span class="pill ${statusPillClass(t.status)}">${escapeHtml(t.status)}</span></td>
    <td data-label="Reminders">${
      step > 0 ? `Step ${step} of 4` : '<span class="muted">Not started</span>'
    }<div class="sub">${summary?.totalNudgesSent ?? 0} sent</div></td>
  </tr>`;
}

export async function renderBoard(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, config, now, todayIso, query } = ctx;
  const view = query.get('view') === 'kanban' ? 'kanban' : 'list';
  const groupBy = query.get('group') === 'company' ? 'company' : query.get('group') === 'status' ? 'status' : 'owner';
  const filter = FILTERS.some((f) => f.key === query.get('filter')) ? query.get('filter')! : 'all';
  const companyFilter = query.get('company')?.trim() || '';
  const searchQuery = query.get('q')?.trim() || '';
  const directTaskId = query.get('task')?.trim() || '';

  const [tasks, people, blockedEpisodes] = await Promise.all([
    listTasksFiltered(db, {
      company: companyFilter || undefined,
      includeDone: filter === 'done' || view === 'kanban',
      overdueOnly: filter === 'overdue',
      status: filter === 'blocked' ? 'Blocked' : undefined,
      todayIso,
      search: searchQuery || undefined,
      limit: 300,
    }),
    listPeopleWithLoad(db, todayIso),
    listOpenBlockedEpisodes(db),
  ]);

  const visible =
    filter === 'urgent'
      ? tasks.filter((t) => t.priority === 'urgent' || t.priority === 'high')
      : tasks;

  const [nudgeMap, verdictMap] = await Promise.all([
    getNudgeSummariesForTasks(
      db,
      visible.map((t) => ({ slackItemId: t.slackItemId, dueDate: t.dueDate })),
    ),
    getLatestVerdictsForTasks(
      db,
      visible.map((t) => t.slackItemId),
    ),
  ]);
  const peopleById = new Map(people.map((p) => [p.slackUserId, p]));

  const boardLink = (extra: Record<string, string>): string => {
    const p = new URLSearchParams();
    p.set('tab', 'board');
    p.set('view', view);
    p.set('group', groupBy);
    if (filter !== 'all') p.set('filter', filter);
    if (companyFilter) p.set('company', companyFilter);
    if (searchQuery) p.set('q', searchQuery);
    for (const [k, v] of Object.entries(extra)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    return `${basePath}?${p.toString()}`;
  };

  let blockedCard = '';
  if (blockedEpisodes.length > 0 && filter !== 'overdue') {
    const taskById = new Map(visible.map((t) => [t.slackItemId, t]));
    const rows = blockedEpisodes
      .map((ep) => {
        const task = taskById.get(ep.taskId);
        if (!task) return '';
        const since = getLocalParts(ep.blockedAt, config.TZ).dateIso;
        const days = countWorkdaysBetween(since, todayIso, config.TZ);
        const owner = task.ownerSlackId ? peopleById.get(task.ownerSlackId) : null;
        return `<tr class="${days >= 10 ? 'row-overdue' : ''}">
          <td data-label="Task"><div class="title">${escapeHtml(task.title)}</div><div class="sub">${companyBadge(task.company)}</div></td>
          <td data-label="Owner"><span class="who">${avatar(owner?.displayName ?? '?', task.ownerSlackId ?? '', owner?.avatarUrl)}${escapeHtml(owner?.displayName ?? 'Unassigned')}</span></td>
          <td data-label="Blocked">${days} working day${days === 1 ? '' : 's'}<div class="sub">since ${escapeHtml(shortDate(since))}</div></td>
          <td data-label="Reason">${escapeHtml(ep.reason ?? '')}</td>
          <td data-label="Check-ins">${ep.checkinCount}<div class="sub">next ${escapeHtml(shortDate(ep.nextCheckinDate))}</div></td>
          <td data-label="Manager">${
            ep.managerNotifiedAt
              ? '<span class="pill pill-red">Told</span>'
              : '<span class="pill pill-gray">Owner only</span>'
          }</td>
        </tr>`;
      })
      .filter(Boolean)
      .join('');
    if (rows) {
      blockedCard = `
      <section class="card">
        <div class="card-head"><h2>Blocked</h2><span class="muted small">Check-ins run every ${config.BLOCKED_CHECKIN_WORKDAYS} working days</span></div>
        <div class="table-wrap"><table class="stack">
          <thead><tr><th>Task</th><th>Owner</th><th>Blocked</th><th>Reason</th><th>Check-ins</th><th>Manager</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </section>`;
    }
  }

  let contentHtml = '';
  if (view === 'kanban') {
    const columns = TASK_STATUSES.map((status: TaskStatus) => {
      const colTasks = visible.filter((t) => t.status === status);
      const cards = colTasks
        .map((t) => {
          const owner = t.ownerSlackId ? peopleById.get(t.ownerSlackId)?.displayName ?? t.ownerSlackId : 'Unassigned';
          const isOverdue = Boolean(t.dueDate && t.dueDate < todayIso && t.status !== 'Done');
          const subs = t.subtasks ?? [];
          const verdict = verdictMap.get(t.slackItemId);
          return `<a href="${boardLink({ task: t.slackItemId })}" class="kanban-card${isOverdue ? ' is-overdue' : ''}" data-open-task="${escapeHtml(t.slackItemId)}">
            <div style="display:flex;justify-content:space-between;gap:6px;align-items:center;flex-wrap:wrap">${companyBadge(t.company)}${priorityBadge(t.priority)}${verdict ? scoreBadge(verdict.aiScore, verdict.confidence) : ''}</div>
            <div class="kanban-card-title">${escapeHtml(t.title)}</div>
            <div class="kanban-card-meta">
              <span>${escapeHtml(owner)}</span>
              <span class="${isOverdue ? 'tone-overdue' : ''}">${t.dueDate ? escapeHtml(shortDate(t.dueDate)) : 'No date'}</span>
            </div>
            ${subs.length > 0 ? `<div class="small muted">${subs.filter((s) => s.done).length}/${subs.length} subtasks</div>` : ''}
          </a>`;
        })
        .join('');
      return `<div class="kanban-col">
        <div class="kanban-col-head"><span>${escapeHtml(status)}</span><span class="pill pill-gray">${colTasks.length}</span></div>
        ${cards || '<div class="muted small" style="padding:8px 4px">Empty</div>'}
      </div>`;
    }).join('');
    contentHtml = `<div class="kanban">${columns}</div>`;
  } else if (visible.length === 0) {
    contentHtml = `<div class="card empty">${icon('check', 26)}<strong>No matching tasks</strong><span>Adjust filters or delegate a new task.</span></div>`;
  } else {
    const groups = new Map<string, TaskRecord[]>();
    for (const t of visible) {
      const key =
        groupBy === 'company'
          ? t.company || 'General'
          : groupBy === 'status'
            ? t.status
            : (t.ownerSlackId ?? 'UNASSIGNED');
      const arr = groups.get(key) ?? [];
      arr.push(t);
      groups.set(key, arr);
    }

    contentHtml = [...groups.entries()]
      .map(([key, grpTasks]) => {
        const person = groupBy === 'owner' && key !== 'UNASSIGNED' ? peopleById.get(key) : null;
        const heading =
          groupBy === 'owner'
            ? key === 'UNASSIGNED'
              ? 'Unassigned'
              : (person?.displayName ?? key)
            : key;
        const late = grpTasks.filter((t) => t.dueDate && t.dueDate < todayIso && t.status !== 'Done').length;
        const rows = grpTasks
          .map((t) =>
            renderTaskRow(t, peopleById, nudgeMap, verdictMap, todayIso, now, config.TZ, basePath),
          )
          .join('');
        return `<section class="card">
          <div class="card-head">
            <h2 class="who">${groupBy === 'owner' ? avatar(heading, key) : ''}<span>${escapeHtml(heading)}</span></h2>
            <span class="muted small num">${grpTasks.length} task${grpTasks.length === 1 ? '' : 's'}${late ? ` · <span class="tone-overdue">${late} overdue</span>` : ''}</span>
          </div>
          <div class="table-wrap"><table class="stack">
            <thead><tr><th>Task</th><th>Owner</th><th>Due</th><th>Status</th><th>Reminders</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>
        </section>`;
      })
      .join('');
  }

  const directDetailCard = directTaskId
    ? `<section class="card"><div class="card-head"><h2>Task details</h2><a class="btn quiet small" href="${boardLink({ task: '' })}">Close</a></div>${await renderTaskDetailHtml({
        db,
        basePath,
        taskId: directTaskId,
        backUrl: boardLink({ task: directTaskId }),
        todayIso,
      })}</section>`
    : '';

  const companyChips = ['', ...COMPANIES]
    .map(
      (co) =>
        `<a class="chip" href="${boardLink({ company: co })}"${
          companyFilter.toLowerCase() === co.toLowerCase() ? ' aria-current="true"' : ''
        }>${escapeHtml(co || 'All companies')}</a>`,
    )
    .join('');

  const filterChips = FILTERS.map(
    (f) =>
      `<a class="chip" href="${boardLink({ filter: f.key })}"${
        filter === f.key ? ' aria-current="true"' : ''
      }>${f.label}</a>`,
  ).join('');

  const viewBar = `
  <div class="toolbar">
    <div class="chips">${companyChips}</div>
    <div class="chips">
      <a class="chip" href="${boardLink({ view: 'list' })}"${view === 'list' ? ' aria-current="true"' : ''}>List</a>
      <a class="chip" href="${boardLink({ view: 'kanban' })}"${view === 'kanban' ? ' aria-current="true"' : ''}>Kanban</a>
      ${
        view === 'list'
          ? `<a class="chip" href="${boardLink({ group: 'owner' })}"${groupBy === 'owner' ? ' aria-current="true"' : ''}>By Owner</a>
             <a class="chip" href="${boardLink({ group: 'company' })}"${groupBy === 'company' ? ' aria-current="true"' : ''}>By Company</a>
             <a class="chip" href="${boardLink({ group: 'status' })}"${groupBy === 'status' ? ' aria-current="true"' : ''}>By Status</a>`
          : ''
      }
    </div>
  </div>
  <div class="toolbar">
    <div class="chips">${filterChips}</div>
    <form method="get" action="${basePath}" class="inline-form">
      <input type="hidden" name="tab" value="board">
      <input type="hidden" name="view" value="${view}">
      <input type="hidden" name="group" value="${groupBy}">
      <input type="hidden" name="filter" value="${filter}">
      <input type="hidden" name="company" value="${escapeHtml(companyFilter)}">
      <input type="text" name="q" value="${escapeHtml(searchQuery)}" placeholder="Search tasks…">
      <button type="submit" class="btn secondary small">Search</button>
    </form>
  </div>`;

  return {
    title: 'Tasks',
    subtitle: `${visible.length} task${visible.length === 1 ? '' : 's'} shown · click any task to inspect details & Slack AI score`,
    actions: `<form method="post" action="${basePath}/tasks/sync-list?back=${encodeURIComponent(boardLink({}))}" style="margin:0"><button type="submit" class="btn yellow">${icon('check', 16)}<span>Sync Slack &amp; Check Proofs</span></button></form><a class="btn secondary" href="${basePath}?tab=calendar">${icon('calendar', 16)}<span>Calendar</span></a><a class="btn" href="${basePath}?tab=home#compose">${icon('plus', 16)}<span>Delegate</span></a>`,
    body: `${renderNotice(query, config)}${directDetailCard}${viewBar}${blockedCard}${contentHtml}`,
  };
}

export async function renderRecurring(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, todayIso, query } = ctx;
  const [rules, people] = await Promise.all([
    listAllRecurringRules(db),
    listPeopleWithLoad(db, todayIso),
  ]);
  const peopleById = new Map(people.map((p) => [p.slackUserId, p]));

  const rows = rules
    .map((r) => {
      const owner = r.ownerSlackId ? peopleById.get(r.ownerSlackId)?.displayName ?? r.ownerSlackId : 'Unassigned';
      const scheduleText =
        r.cadence === 'daily_workdays'
          ? 'Daily (Sun–Thu)'
          : r.cadence === 'weekly'
            ? `Weekly (day ${r.dayOfWeek ?? 0})`
            : `Monthly (day ${r.dayOfMonth ?? 1})`;
      return `<tr>
        <td data-label="Task"><div class="title">${escapeHtml(r.title)}</div><div class="sub">${companyBadge(r.company)} ${priorityBadge(r.priority)}</div><div class="sub">Done when: ${escapeHtml(r.doneWhen)}</div></td>
        <td data-label="Owner">${escapeHtml(owner)}</td>
        <td data-label="Cadence">${escapeHtml(scheduleText)}<div class="sub">Lead: ${r.leadDays}d</div></td>
        <td data-label="Status"><span class="pill ${r.active ? 'pill-green' : 'pill-gray'}">${r.active ? 'Active' : 'Paused'}</span></td>
        <td data-label="Actions" class="inline-form">
          <form method="post" action="${basePath}/recurring/toggle" style="margin:0">
            <input type="hidden" name="id" value="${r.id}">
            <input type="hidden" name="active" value="${r.active ? '0' : '1'}">
            <button type="submit" class="btn secondary small">${r.active ? 'Pause' : 'Resume'}</button>
          </form>
          <form method="post" action="${basePath}/recurring/delete" style="margin:0">
            <input type="hidden" name="id" value="${r.id}">
            <button type="submit" class="btn danger small">Delete</button>
          </form>
        </td>
      </tr>`;
    })
    .join('');

  const ownerOpts = people
    .map((p) => `<option value="${escapeHtml(p.slackUserId)}">${escapeHtml(p.displayName)}</option>`)
    .join('');
  const companyOpts = COMPANIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');

  return {
    title: 'Recurring tasks',
    subtitle: 'Automated schedules that recreate tasks in Slack Lists before they are due',
    body: `
    ${renderNotice(query, ctx.config)}
    <section class="browser-box">
      <div class="browser-bar">
        <div class="browser-dots"><span class="b-dot b-red"></span><span class="b-dot b-yel"></span><span class="b-dot b-grn"></span></div>
        <span class="browser-title">RECURRING ENGINE // SLACK LIST SCHEDULES</span>
      </div>
      <div style="padding:20px">
        <div class="card-head"><h2>Create recurring rule</h2></div>
        <form method="post" action="${basePath}/recurring/create" style="display:grid;gap:12px">
          <div class="dlg-grid">
            <label class="f">Title<input type="text" name="title" required placeholder="e.g. Weekly sponsor outreach report"></label>
            <label class="f">Company<select name="company"><option value="">General</option>${companyOpts}</select></label>
            <label class="f">Owner<select name="ownerSlackId"><option value="">Unassigned</option>${ownerOpts}</select></label>
            <label class="f">Priority<select name="priority"><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option><option value="low">Low</option></select></label>
            <label class="f">Cadence<select name="cadence"><option value="weekly">Weekly</option><option value="daily_workdays">Daily (Sun–Thu)</option><option value="monthly">Monthly</option></select></label>
            <label class="f">Day (0=Sun..6=Sat or 1..31)<input type="number" name="dayNum" min="0" max="31" value="0"></label>
          </div>
          <label class="f">Done when<input type="text" name="doneWhen" required placeholder="Link to the weekly report in Drive"></label>
          <div><button type="submit" class="btn small">Add Recurring Rule</button></div>
        </form>
      </div>
    </section>
    <section class="card">
      <div class="table-wrap"><table class="stack">
        <thead><tr><th>Task</th><th>Owner</th><th>Cadence</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="muted">No recurring rules yet.</td></tr>'}</tbody>
      </table></div>
    </section>`,
  };
}

export async function renderReview(ctx: PageCtx): Promise<PageResult> {
  const { basePath } = ctx;
  const { reviewQueue } = await ctx.shell;

  const body =
    reviewQueue.length === 0
      ? `<div class="card empty">${icon('check', 26)}<strong>All clear</strong><span>No submissions are waiting on a human decision.</span></div>`
      : reviewQueue
          .map((item) => {
            const safeLink = safeExternalHref(item.proofUrl);
            const evidence = safeLink
              ? `<a href="${escapeHtml(safeLink)}" target="_blank" rel="noreferrer noopener">Open submitted link</a>`
              : item.slackFileId
                ? `Slack file <code>${escapeHtml(item.originalFilename ?? item.slackFileId)}</code>`
                : item.originalFilename
                  ? `Uploaded file <code>${escapeHtml(item.originalFilename)}</code>`
                  : 'Self-declared, with nothing attached';
            return `
          <article class="card card-asym">
            <div class="card-head">
              <div>
                <h2>${escapeHtml(item.taskTitle)}</h2>
                <div class="muted small">${escapeHtml(item.ownerName ?? item.ownerSlackId ?? 'Unassigned')} · submitted ${escapeHtml(item.submittedAt.toISOString().slice(0, 10))}</div>
              </div>
              <div class="inline-form">
                ${scoreBadge(item.aiScore, item.confidence)}
                <span class="pill ${statusPillClass(item.verdictOutcome)}">${escapeHtml(item.verdictOutcome.replace('_', ' '))}</span>
              </div>
            </div>
            <dl class="evidence">
              <div><dt>Done when</dt><dd>${escapeHtml(item.doneWhen ?? 'Not specified')}</dd></div>
              <div><dt>What the AI saw</dt><dd>${escapeHtml(item.summary)}</dd></div>
              ${item.missing ? `<div><dt>Missing or unclear</dt><dd>${escapeHtml(item.missing)}</dd></div>` : ''}
              <div><dt>Evidence</dt><dd>${evidence}</dd></div>
            </dl>
            <div class="review-actions">
              <form method="post" action="${basePath}/review/approve" data-busy>
                <input type="hidden" name="proofId" value="${item.proofId}">
                <button type="submit" class="btn">${icon('check', 16)}<span>Approve and close</span></button>
              </form>
              <form method="post" action="${basePath}/review/send-back" class="inline-form" data-busy>
                <input type="hidden" name="proofId" value="${item.proofId}">
                <input type="text" name="note" required placeholder="What does the owner need to fix?" aria-label="Note for the owner">
                <button type="submit" class="btn danger">Send back</button>
              </form>
            </div>
          </article>`;
          })
          .join('');

  return {
    title: 'Review',
    subtitle: reviewQueue.length
      ? `${reviewQueue.length} ${reviewQueue.length === 1 ? 'submission needs' : 'submissions need'} your decision`
      : 'Nothing waiting',
    body,
  };
}

export async function renderHistory(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, todayIso, query } = ctx;
  const ownerFilter = query.get('owner')?.trim() || '';
  const companyFilter = query.get('company')?.trim() || '';
  const fromFilter = query.get('from')?.trim() || '';
  const toFilter = query.get('to')?.trim() || '';

  const [history, people] = await Promise.all([
    listCompletedTasksHistory(db, {
      ownerSlackId: ownerFilter || undefined,
      company: companyFilter || undefined,
      fromDate: fromFilter || undefined,
      toDate: toFilter || undefined,
      limit: 150,
    }),
    listPeopleWithLoad(db, todayIso),
  ]);

  const ownerOptions = people
    .map(
      (p) =>
        `<option value="${escapeHtml(p.slackUserId)}"${ownerFilter === p.slackUserId ? ' selected' : ''}>${escapeHtml(p.displayName)}</option>`,
    )
    .join('');

  const companyOptions = COMPANIES.map(
    (c) => `<option value="${escapeHtml(c)}"${companyFilter === c ? ' selected' : ''}>${escapeHtml(c)}</option>`,
  ).join('');

  const rows = history
    .map((h) => {
      const safeUrl = safeExternalHref(h.proofLink);
      return `<tr>
        <td data-label="Task"><div class="title">${escapeHtml(h.title)}</div><div class="sub">${companyBadge(h.company)} ${
          h.verdictSummary ? escapeHtml(h.verdictSummary) : ''
        }</div></td>
        <td data-label="Owner">${escapeHtml(h.ownerName ?? h.ownerSlackId ?? 'Unassigned')}</td>
        <td data-label="Due">${escapeHtml(h.dueDate ? shortDate(h.dueDate) : '—')}</td>
        <td data-label="Checked by">${escapeHtml(h.verdictTier ?? '—')}${h.humanOverride ? ' <span class="pill pill-blue">Human</span>' : ''}</td>
        <td data-label="Proof">${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noreferrer noopener">Open</a>` : '—'}</td>
        <td data-label="Closed">${h.decidedAt ? escapeHtml(shortDate(h.decidedAt.toISOString().slice(0, 10))) : '—'}</td>
      </tr>`;
    })
    .join('');

  return {
    title: 'History',
    subtitle: 'Finished work and how it was verified',
    body: `
    <section class="card">
      <form method="get" action="${basePath}" class="filter-bar">
        <input type="hidden" name="tab" value="history">
        <label class="f">Company<select name="company"><option value="">All companies</option>${companyOptions}</select></label>
        <label class="f">Owner<select name="owner"><option value="">Everyone</option>${ownerOptions}</select></label>
        <label class="f">From<input type="date" name="from" value="${escapeHtml(fromFilter)}"></label>
        <label class="f">To<input type="date" name="to" value="${escapeHtml(toFilter)}"></label>
        <button type="submit" class="btn secondary">Filter</button>
      </form>
      <div class="table-wrap"><table class="stack">
        <thead><tr><th>Task</th><th>Owner</th><th>Due</th><th>Checked by</th><th>Proof</th><th>Closed</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6" class="muted">No finished tasks match.</td></tr>'}</tbody>
      </table></div>
    </section>`,
  };
}

import { listOpenBlockedEpisodes } from '../db/repositories/blocked.js';
import { getNudgeSummariesForTasks } from '../db/repositories/nudges.js';
import { listPeopleWithLoad } from '../db/repositories/people.js';
import { listCompletedTasksHistory } from '../db/repositories/tasks.js';
import { countWorkdaysBetween, getLocalParts } from '../engine/dates.js';
import { computeTargetRung } from '../engine/ladder.js';
import type { TaskRecord } from '../types/domain.js';
import { renderNotice, type PageCtx, type PageResult } from './layout.js';
import { avatar, dueLabel, escapeHtml, icon, longDate, shortDate } from './theme.js';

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
  { key: 'all', label: 'All' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'blocked', label: 'Blocked' },
] as const;

export async function renderBoard(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, config, now, todayIso, query } = ctx;
  const filter = FILTERS.some((f) => f.key === query.get('filter')) ? query.get('filter')! : 'all';

  const [shell, people, blockedEpisodes] = await Promise.all([
    ctx.shell,
    listPeopleWithLoad(db, todayIso),
    listOpenBlockedEpisodes(db),
  ]);
  const { openTasks } = shell;
  const nudgeMap = await getNudgeSummariesForTasks(
    db,
    openTasks.map((t) => ({ slackItemId: t.slackItemId, dueDate: t.dueDate })),
  );
  const peopleById = new Map(people.map((p) => [p.slackUserId, p]));
  const isOverdue = (t: TaskRecord): boolean => Boolean(t.dueDate && t.dueDate < todayIso);

  const visible = openTasks.filter((t) =>
    filter === 'overdue' ? isOverdue(t) : filter === 'blocked' ? t.status === 'Blocked' : true,
  );

  const groups = new Map<string, TaskRecord[]>();
  for (const task of visible) {
    const key = task.ownerSlackId ?? 'UNASSIGNED';
    const arr = groups.get(key) ?? [];
    arr.push(task);
    groups.set(key, arr);
  }

  // Blocked work is off the due-date ladder, so it needs somewhere that shows how long
  // it has been stuck.
  let blockedCard = '';
  if (blockedEpisodes.length > 0 && filter !== 'overdue') {
    const taskById = new Map(openTasks.map((t) => [t.slackItemId, t]));
    const rows = blockedEpisodes
      .map((ep) => {
        const task = taskById.get(ep.taskId);
        if (!task) return '';
        const since = getLocalParts(ep.blockedAt, config.TZ).dateIso;
        const days = countWorkdaysBetween(since, todayIso, config.TZ);
        const owner = task.ownerSlackId ? peopleById.get(task.ownerSlackId) : null;
        return `<tr class="${days >= 10 ? 'row-overdue' : ''}">
          <td data-label="Task"><div class="title">${escapeHtml(task.title)}</div></td>
          <td data-label="Owner"><span class="who">${avatar(owner?.displayName ?? '?', task.ownerSlackId ?? '')}${escapeHtml(owner?.displayName ?? 'Unassigned')}</span></td>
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
        <div class="card-head"><h2>Blocked</h2><span class="muted small">Pulse asks the owner again every ${config.BLOCKED_CHECKIN_WORKDAYS} working days</span></div>
        <div class="table-wrap"><table class="stack">
          <thead><tr><th>Task</th><th>Owner</th><th>Blocked</th><th>Reason</th><th>Check-ins</th><th>Manager</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </section>`;
    }
  }

  const chips = FILTERS.map(
    (f) =>
      `<a class="chip" href="${basePath}?tab=board${f.key === 'all' ? '' : `&filter=${f.key}`}"${
        filter === f.key ? ' aria-current="true"' : ''
      }>${f.label}</a>`,
  ).join('');

  let groupsHtml: string;
  if (groups.size === 0) {
    groupsHtml = `<div class="card empty">${icon('check', 26)}<strong>${
      filter === 'all' ? 'No open tasks' : 'Nothing matches this filter'
    }</strong><span>${
      filter === 'all' ? 'Plan some work from the Overview and it will appear here.' : 'Good news.'
    }</span></div>`;
  } else {
    groupsHtml = [...groups.entries()]
      .map(([ownerId, tasks]) => {
        const person = ownerId === 'UNASSIGNED' ? null : peopleById.get(ownerId);
        const name = ownerId === 'UNASSIGNED' ? 'Unassigned' : (person?.displayName ?? ownerId);
        const late = tasks.filter(isOverdue).length;
        const leave =
          person?.onLeaveUntil && todayIso <= person.onLeaveUntil
            ? `<span class="pill pill-amber">On leave until ${escapeHtml(shortDate(person.onLeaveUntil))}</span>`
            : '';
        const rows = tasks
          .map((t) => {
            const due = dueLabel(t.dueDate, todayIso);
            const summary = nudgeMap.get(t.slackItemId);
            const step = Math.max(
              summary?.highestRungSent ?? 0,
              t.dueDate ? computeTargetRung(t.dueDate, now, config.TZ) : 0,
            );
            return `<tr class="${isOverdue(t) ? 'row-overdue' : ''}">
              <td data-label="Task"><div class="title">${escapeHtml(t.title)}</div>${
                t.doneWhen ? `<div class="sub">Done when: ${escapeHtml(t.doneWhen)}</div>` : ''
              }</td>
              <td data-label="Due"><span class="tone-${due.tone}">${escapeHtml(due.text)}</span>${
                t.dueDate ? `<div class="sub">${escapeHtml(longDate(t.dueDate))}</div>` : ''
              }</td>
              <td data-label="Status"><span class="pill ${statusPillClass(t.status)}">${escapeHtml(t.status)}</span></td>
              <td data-label="Reminders">${
                step > 0 ? `Step ${step} of 4` : '<span class="muted">Not started</span>'
              }<div class="sub">${summary?.totalNudgesSent ?? 0} sent</div></td>
            </tr>`;
          })
          .join('');
        return `
        <section class="card">
          <div class="card-head">
            <h2 class="who">${avatar(name, ownerId)}<span>${escapeHtml(name)}</span>${leave}</h2>
            <span class="muted small num">${tasks.length} open${late ? ` · <span class="tone-overdue">${late} overdue</span>` : ''}</span>
          </div>
          <div class="table-wrap"><table class="stack">
            <thead><tr><th>Task</th><th>Due</th><th>Status</th><th>Reminders</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>
        </section>`;
      })
      .join('');
  }

  return {
    title: 'Tasks',
    subtitle: `${openTasks.length} open across ${new Set(openTasks.map((t) => t.ownerSlackId ?? 'x')).size} people`,
    actions: `<a class="btn" href="${basePath}?tab=home#compose">${icon('plus', 16)}<span>New plan</span></a>`,
    body: `${renderNotice(query, config)}<div class="chips" role="group" aria-label="Filter tasks">${chips}</div>${blockedCard}${groupsHtml}`,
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
              ? `<a href="${escapeHtml(safeLink)}" target="_blank" rel="noreferrer noopener">Open the submitted link</a>`
              : item.slackFileId
                ? `Slack file <code>${escapeHtml(item.originalFilename ?? item.slackFileId)}</code>`
                : 'Self-declared, with nothing attached';
            const conf = item.confidence !== null ? `${Math.round(item.confidence * 100)}% sure` : 'No score';
            return `
          <article class="card">
            <div class="card-head">
              <div>
                <h2>${escapeHtml(item.taskTitle)}</h2>
                <div class="muted small">${escapeHtml(item.ownerName ?? item.ownerSlackId ?? 'Unassigned')} · submitted ${escapeHtml(item.submittedAt.toISOString().slice(0, 10))}</div>
              </div>
              <span class="pill ${statusPillClass(item.verdictOutcome)}">${escapeHtml(item.verdictOutcome.replace('_', ' '))} · ${conf}</span>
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
  const fromFilter = query.get('from')?.trim() || '';
  const toFilter = query.get('to')?.trim() || '';

  const [history, people] = await Promise.all([
    listCompletedTasksHistory(db, {
      ownerSlackId: ownerFilter || undefined,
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

  const rows = history
    .map((h) => {
      const safeUrl = safeExternalHref(h.proofLink);
      return `<tr>
        <td data-label="Task"><div class="title">${escapeHtml(h.title)}</div>${
          h.verdictSummary ? `<div class="sub">${escapeHtml(h.verdictSummary)}</div>` : ''
        }</td>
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
    subtitle: 'Finished work and how it was checked',
    body: `
    <section class="card">
      <form method="get" action="${basePath}" class="filter-bar">
        <input type="hidden" name="tab" value="history">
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

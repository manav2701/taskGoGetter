import { listPeopleWithLoad } from '../db/repositories/people.js';
import { listTasksFiltered } from '../db/repositories/tasks.js';
import { addCalendarDays } from '../engine/dates.js';
import { COMPANIES, TASK_PRIORITIES, type TaskRecord } from '../types/domain.js';
import { renderNotice, type PageCtx, type PageResult } from './layout.js';
import { companyBadge, companySlug, escapeHtml, icon, longDate, shortDate } from './theme.js';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function parseYearMonth(raw: string | null, fallbackIso: string): { year: number; month: number } {
  if (raw && /^\d{4}-\d{2}$/.test(raw)) {
    const [y, m] = raw.split('-').map(Number);
    if (y && m && m >= 1 && m <= 12) return { year: y, month: m };
  }
  const [fy, fm] = fallbackIso.split('-').map(Number);
  return { year: fy ?? 2026, month: fm ?? 1 };
}

function formatYearMonth(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

function shiftYearMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const d = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

function isoWeekday(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay();
}

export async function renderCalendar(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, todayIso, query } = ctx;
  const view = query.get('view') === 'week' ? 'week' : 'month';
  const companyFilter = query.get('company')?.trim() || '';
  const ownerFilter = query.get('owner')?.trim() || '';
  const showDone = query.get('done') === '1';

  const { year, month } = parseYearMonth(query.get('month'), todayIso);
  const ymStr = formatYearMonth(year, month);
  const firstOfMonth = `${ymStr}-01`;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lastOfMonth = `${ymStr}-${String(daysInMonth).padStart(2, '0')}`;

  let gridStart: string;
  let gridEnd: string;
  let prevHref: string;
  let nextHref: string;
  let headingLabel: string;

  const commonParams = (extra: Record<string, string>): string => {
    const p = new URLSearchParams();
    p.set('tab', 'calendar');
    p.set('view', view);
    if (companyFilter) p.set('company', companyFilter);
    if (ownerFilter) p.set('owner', ownerFilter);
    if (showDone) p.set('done', '1');
    for (const [k, v] of Object.entries(extra)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    return `${basePath}?${p.toString()}`;
  };

  if (view === 'week') {
    const anchor = query.get('week') && /^\d{4}-\d{2}-\d{2}$/.test(query.get('week')!)
      ? query.get('week')!
      : todayIso;
    const dow = isoWeekday(anchor);
    gridStart = addCalendarDays(anchor, -dow);
    gridEnd = addCalendarDays(gridStart, 6);
    prevHref = commonParams({ week: addCalendarDays(gridStart, -7) });
    nextHref = commonParams({ week: addCalendarDays(gridStart, 7) });
    headingLabel = `Week of ${shortDate(gridStart)} – ${shortDate(gridEnd)}`;
  } else {
    const firstDow = isoWeekday(firstOfMonth);
    gridStart = addCalendarDays(firstOfMonth, -firstDow);
    const lastDow = isoWeekday(lastOfMonth);
    gridEnd = addCalendarDays(lastOfMonth, 6 - lastDow);
    const prevYm = shiftYearMonth(year, month, -1);
    const nextYm = shiftYearMonth(year, month, 1);
    prevHref = commonParams({ month: formatYearMonth(prevYm.year, prevYm.month) });
    nextHref = commonParams({ month: formatYearMonth(nextYm.year, nextYm.month) });
    headingLabel = `${MONTH_NAMES[month - 1]} ${year}`;
  }

  const [tasks, people] = await Promise.all([
    listTasksFiltered(db, {
      company: companyFilter || undefined,
      ownerSlackId: ownerFilter || undefined,
      includeDone: showDone,
      limit: 400,
    }),
    listPeopleWithLoad(db, todayIso),
  ]);

  const peopleById = new Map(people.map((p) => [p.slackUserId, p]));
  const byDate = new Map<string, TaskRecord[]>();
  const unscheduled: TaskRecord[] = [];
  for (const t of tasks) {
    if (!t.dueDate) {
      unscheduled.push(t);
      continue;
    }
    const list = byDate.get(t.dueDate) ?? [];
    list.push(t);
    byDate.set(t.dueDate, list);
  }

  const cells: string[] = [];
  let cursor = gridStart;
  while (cursor <= gridEnd) {
    const dow = isoWeekday(cursor);
    const isWeekend = dow === 5 || dow === 6; // Dubai Fri/Sat weekend
    const isOut = view === 'month' && cursor.slice(0, 7) !== ymStr;
    const isToday = cursor === todayIso;
    const dayNum = Number(cursor.slice(8, 10));
    const dayTasks = byDate.get(cursor) ?? [];

    const chips = dayTasks
      .map((t) => {
        const owner = t.ownerSlackId ? peopleById.get(t.ownerSlackId)?.displayName ?? t.ownerSlackId : 'Unassigned';
        const isOverdue = Boolean(t.dueDate && t.dueDate < todayIso && t.status !== 'Done');
        const isDone = t.status === 'Done';
        const coSlug = companySlug(t.company);
        const priPrefix = t.priority === 'urgent' ? '!! ' : t.priority === 'high' ? '! ' : '';
        return `<a href="${basePath}?tab=board&task=${encodeURIComponent(t.slackItemId)}" class="cal-chip co-${coSlug}${isOverdue ? ' is-overdue' : ''}${isDone ? ' is-done' : ''}" data-open-task="${escapeHtml(t.slackItemId)}" title="${escapeHtml(t.title)}">
          <span class="cal-chip-title">${escapeHtml(priPrefix + t.title)}</span>
          <span class="cal-chip-meta"><span>${escapeHtml(t.company || 'General')}</span><span>${escapeHtml(owner.split(' ')[0] ?? owner)}</span></span>
        </a>`;
      })
      .join('');

    cells.push(`<div class="cal-day${isWeekend ? ' is-weekend' : ''}${isOut ? ' is-out' : ''}${isToday ? ' is-today' : ''}">
      <div class="cal-day-top">
        <span>${dayNum === 1 || view === 'week' ? escapeHtml(shortDate(cursor)) : dayNum}${isToday ? ' <span class="pill pill-blue" style="padding:0 6px;font-size:10px">Today</span>' : ''}</span>
        <button type="button" class="cal-add" data-quick-date="${escapeHtml(cursor)}" title="Delegate task for ${escapeHtml(cursor)}">+</button>
      </div>
      ${chips}
    </div>`);

    cursor = addCalendarDays(cursor, 1);
  }

  const companyTabs = ['', ...COMPANIES]
    .map((co) => {
      const label = co || 'All companies';
      const active = companyFilter.toLowerCase() === co.toLowerCase();
      const href = commonParams({ company: co });
      return `<a class="chip" href="${href}"${active ? ' aria-current="true"' : ''}>${escapeHtml(label)}</a>`;
    })
    .join('');

  const ownerOpts = people
    .map(
      (p) =>
        `<option value="${escapeHtml(p.slackUserId)}"${ownerFilter === p.slackUserId ? ' selected' : ''}>${escapeHtml(p.displayName)}</option>`,
    )
    .join('');

  const companyOpts = COMPANIES.map(
    (c) => `<option value="${escapeHtml(c)}"${companyFilter === c ? ' selected' : ''}>${escapeHtml(c)}</option>`,
  ).join('');

  const priOpts = TASK_PRIORITIES.map(
    (p) => `<option value="${p}"${p === 'normal' ? ' selected' : ''}>${p.charAt(0).toUpperCase() + p.slice(1)}</option>`,
  ).join('');

  const unscheduledHtml =
    unscheduled.length > 0
      ? `<section class="card card-asym">
          <div class="card-head"><h2>Unscheduled tasks (${unscheduled.length})</h2><span class="muted small">Click a task to assign a due date so it lands on the calendar.</span></div>
          <div class="chips">${unscheduled
            .map(
              (t) =>
                `<a href="#" class="cal-chip co-${companySlug(t.company)}" data-open-task="${escapeHtml(t.slackItemId)}"><span class="cal-chip-title">${escapeHtml(t.title)}</span><span class="cal-chip-meta">${companyBadge(t.company)}</span></a>`,
            )
            .join('')}</div>
        </section>`
      : '';

  const quickAssignModal = `
  <dialog class="task-dialog" id="quick-assign-dialog">
    <div class="dlg-head"><div style="display:flex;align-items:center;gap:12px"><div class="browser-dots"><span class="b-dot b-red"></span><span class="b-dot b-yel"></span><span class="b-dot b-grn"></span></div><strong>DELEGATE TASK // CALENDAR</strong></div><button type="button" class="btn yellow small" data-quick-close>&times; Close</button></div>
    <form method="post" action="${basePath}/tasks/quick-create" class="dlg-body" data-busy>
      <label class="f">What needs to get done? (short requests are elaborated by AI if you check below, or type exact title)
        <input type="text" name="title" required maxlength="200" placeholder="e.g. Find sponsorship leads for FCB Academy UAE">
      </label>
      <div class="dlg-grid">
        <label class="f">Company<select name="company"><option value="">General</option>${companyOpts}</select></label>
        <label class="f">Owner<select name="ownerSlackId" required><option value="">Select owner…</option>${people
          .map((p) => `<option value="${escapeHtml(p.slackUserId)}">${escapeHtml(p.displayName)}</option>`)
          .join('')}</select></label>
        <label class="f">Due date<input type="date" name="dueDate" value="${escapeHtml(todayIso)}" required></label>
        <label class="f">Priority<select name="priority">${priOpts}</select></label>
      </div>
      <label class="f">Done when (optional if AI elaborates)
        <input type="text" name="doneWhen" maxlength="1000" placeholder="e.g. Shared sheet with 30 verified sponsorship contacts">
      </label>
      <label class="chk"><input type="checkbox" name="elaborate" value="1" checked> Automatically elaborate brief into detailed deliverables &amp; subtasks</label>
      <div style="display:flex;justify-content:flex-end;gap:10px">
        <button type="submit" class="btn">Create &amp; Notify in Slack</button>
      </div>
    </form>
  </dialog>`;

  const body = `
  ${renderNotice(query, ctx.config)}
  <div class="toolbar">
    <div class="chips" role="group" aria-label="Filter by company">${companyTabs}</div>
    <form method="get" action="${basePath}" class="inline-form">
      <input type="hidden" name="tab" value="calendar">
      <input type="hidden" name="view" value="${view}">
      <input type="hidden" name="company" value="${escapeHtml(companyFilter)}">
      <select name="owner" aria-label="Filter by person"><option value="">Everyone</option>${ownerOpts}</select>
      <label class="chk"><input type="checkbox" name="done" value="1"${showDone ? ' checked' : ''}> Show done</label>
      <button type="submit" class="btn secondary small">Apply</button>
    </form>
  </div>
  <section class="browser-box">
    <div class="browser-bar">
      <div class="browser-dots"><span class="b-dot b-red"></span><span class="b-dot b-yel"></span><span class="b-dot b-grn"></span></div>
      <span class="browser-title">DELEGATION CALENDAR // ${escapeHtml(view.toUpperCase())} VIEW</span>
    </div>
    <div style="padding:18px">
      <div class="cal-head" style="margin-bottom:14px">
        <div class="inline-form">
          <a class="btn secondary small" href="${prevHref}">&larr; Prev</a>
          <a class="btn yellow small" href="${commonParams({ month: todayIso.slice(0, 7), week: todayIso })}">Today</a>
          <a class="btn secondary small" href="${nextHref}">Next &rarr;</a>
          <h2 style="margin-left:6px">${escapeHtml(headingLabel)}</h2>
        </div>
        <div class="chips">
          <a class="chip" href="${basePath}?tab=calendar&view=month${companyFilter ? `&company=${encodeURIComponent(companyFilter)}` : ''}"${view === 'month' ? ' aria-current="true"' : ''}>Month</a>
          <a class="chip" href="${basePath}?tab=calendar&view=week${companyFilter ? `&company=${encodeURIComponent(companyFilter)}` : ''}"${view === 'week' ? ' aria-current="true"' : ''}>Week</a>
          <button type="button" class="btn small" data-quick-date="${escapeHtml(todayIso)}">${icon('plus', 14)}<span>Delegate task</span></button>
        </div>
      </div>
      <div class="cal-grid">
        ${DOW_LABELS.map((d) => `<div class="cal-dow">${d}</div>`).join('')}
        ${cells.join('')}
      </div>
    </div>
  </section>
  ${unscheduledHtml}
  ${quickAssignModal}`;

  return {
    title: 'Delegation Calendar',
    subtitle: `${longDate(todayIso)} · ${tasks.length} task${tasks.length === 1 ? '' : 's'} shown (Fri/Sat weekend shaded)`,
    actions: `<button type="button" class="btn" data-quick-date="${escapeHtml(todayIso)}">${icon('plus', 15)}<span>Quick delegate</span></button>`,
    body,
  };
}

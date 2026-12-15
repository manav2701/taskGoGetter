import { listLeaveEntries } from '../db/repositories/leave.js';
import { listPeopleWithLoad } from '../db/repositories/people.js';
import { listTeamsWithMembers } from '../db/repositories/teams.js';
import {
  addCalendarDays,
  diffCalendarDays,
  DOW_SHORT,
  isoWeekday,
  MONTH_NAMES,
  monthDateBounds,
  parseYearMonth,
  shiftYearMonth,
} from '../engine/dates.js';
import { COMPANIES, LEAVE_STATUSES, LEAVE_TYPES, type LeaveEntryRecord } from '../types/domain.js';
import { renderNotice, type PageCtx, type PageResult } from './layout.js';
import { avatar, companyBadge, companySlug, escapeHtml, icon, shortDate } from './theme.js';

function statusBadge(status: string): string {
  switch (status) {
    case 'Approved':
      return '<span class="pill pill-green">Approved</span>';
    case 'Pending':
      return '<span class="pill pill-amber">Pending</span>';
    case 'Rejected':
      return '<span class="pill pill-red">Rejected</span>';
    default:
      return '<span class="pill pill-gray">Cancelled</span>';
  }
}

function overlapDays(entry: LeaveEntryRecord, firstIso: string, lastIso: string): number {
  const s = entry.startDate > firstIso ? entry.startDate : firstIso;
  const e = entry.endDate < lastIso ? entry.endDate : lastIso;
  return e < s ? 0 : diffCalendarDays(s, e) + 1;
}

export async function renderLeaveTracker(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, todayIso, query } = ctx;
  const view = query.get('view') === 'list' ? 'list' : 'calendar';
  const companyFilter = query.get('company')?.trim() || '';
  const teamIdParam = Number(query.get('team') ?? '');
  const teamFilter = Number.isInteger(teamIdParam) && teamIdParam > 0 ? teamIdParam : 0;
  const personFilter = query.get('person')?.trim() || '';
  const { year, month } = parseYearMonth(query.get('month'), todayIso);
  const { ymStr, firstOfMonth, lastOfMonth, daysInMonth } = monthDateBounds(year, month);
  const monthLabel = `${MONTH_NAMES[month - 1] ?? ymStr} ${year}`;

  const [people, rawMonthEntries, teams] = await Promise.all([
    listPeopleWithLoad(db, todayIso),
    listLeaveEntries(db, {
      startDate: firstOfMonth,
      endDate: lastOfMonth,
      company: companyFilter || undefined,
      slackUserId: personFilter || undefined,
    }),
    listTeamsWithMembers(db),
  ]);

  const activeTeam = teamFilter ? teams.find((t) => t.id === teamFilter) ?? null : null;
  const teamMemberIds = activeTeam
    ? new Set(activeTeam.allMembers.map((m) => m.slackUserId))
    : null;
  const monthEntries = teamMemberIds
    ? rawMonthEntries.filter((e) => teamMemberIds.has(e.slackUserId))
    : rawMonthEntries;

  const activeEntries = monthEntries.filter(
    (e) => e.status !== 'Cancelled' && e.status !== 'Rejected',
  );
  const approvedEntries = activeEntries.filter((e) => e.status === 'Approved');
  const outTodayIds = new Set(
    approvedEntries
      .filter((e) => e.startDate <= todayIso && e.endDate >= todayIso)
      .map((e) => e.slackUserId),
  );
  for (const p of people) {
    if (p.onLeaveUntil && todayIso <= p.onLeaveUntil && !companyFilter && !personFilter) {
      outTodayIds.add(p.slackUserId);
    }
  }
  const pendingCount = monthEntries.filter((e) => e.status === 'Pending').length;
  const approvedDays = approvedEntries.reduce(
    (sum, e) => sum + overlapDays(e, firstOfMonth, lastOfMonth),
    0,
  );

  const buildUrl = (extra: Record<string, string>): string => {
    const p = new URLSearchParams();
    p.set('tab', 'leave');
    p.set('view', view);
    p.set('month', ymStr);
    if (companyFilter) p.set('company', companyFilter);
    if (teamFilter) p.set('team', String(teamFilter));
    if (personFilter) p.set('person', personFilter);
    for (const [k, v] of Object.entries(extra)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    return `${basePath}?${p.toString()}`;
  };

  const prevYm = shiftYearMonth(year, month, -1);
  const nextYm = shiftYearMonth(year, month, 1);
  const prevHref = buildUrl({
    month: `${prevYm.year}-${String(prevYm.month).padStart(2, '0')}`,
  });
  const nextHref = buildUrl({
    month: `${nextYm.year}-${String(nextYm.month).padStart(2, '0')}`,
  });
  const todayYm = todayIso.slice(0, 7);
  const exportPdfHref = `${basePath}/leave/export.pdf?month=${encodeURIComponent(ymStr)}${
    companyFilter ? `&company=${encodeURIComponent(companyFilter)}` : ''
  }`;

  const companyTabs = ['', ...COMPANIES]
    .map(
      (co) =>
        `<a class="chip" href="${buildUrl({ company: co })}"${
          companyFilter.toLowerCase() === co.toLowerCase() ? ' aria-current="true"' : ''
        }>${escapeHtml(co || 'All companies')}</a>`,
    )
    .join('');

  const personOptions = people
    .map(
      (p) =>
        `<option value="${escapeHtml(p.slackUserId)}"${
          p.slackUserId === personFilter ? ' selected' : ''
        }>${escapeHtml(p.displayName)}${p.companies?.length ? ` (${escapeHtml(p.companies.join('/'))})` : ''}</option>`,
    )
    .join('');

  const teamFilterOptions = teams
    .map(
      (t) =>
        `<option value="${t.id}"${t.id === teamFilter ? ' selected' : ''}>${escapeHtml(t.name)}</option>`,
    )
    .join('');

  const typeOptions = LEAVE_TYPES.map(
    (lt) => `<option value="${escapeHtml(lt)}">${escapeHtml(lt)}</option>`,
  ).join('');
  const statusOptions = LEAVE_STATUSES.map(
    (st) => `<option value="${escapeHtml(st)}"${st === 'Approved' ? ' selected' : ''}>${escapeHtml(st)}</option>`,
  ).join('');

  // Calendar grid (Sun..Sat)
  const firstDow = isoWeekday(firstOfMonth);
  const lastDow = isoWeekday(lastOfMonth);
  const gridStart = addCalendarDays(firstOfMonth, -firstDow);
  const gridEnd = addCalendarDays(lastOfMonth, 6 - lastDow);
  const totalDays = Math.round(
    (Date.parse(`${gridEnd}T00:00:00Z`) - Date.parse(`${gridStart}T00:00:00Z`)) / 86_400_000,
  ) + 1;

  const calendarCells: string[] = [];
  for (let i = 0; i < totalDays; i += 1) {
    const iso = addCalendarDays(gridStart, i);
    const inMonth = iso >= firstOfMonth && iso <= lastOfMonth;
    const dow = isoWeekday(iso);
    const isWeekend = dow === 5 || dow === 6;
    const isToday = iso === todayIso;
    const dayLeaves = activeEntries.filter((e) => e.startDate <= iso && e.endDate >= iso);

    const chips = dayLeaves
      .map((e) => {
        const slug = companySlug(e.companies[0] ?? null);
        const pendingTag = e.status === 'Pending' ? ' (Pending)' : '';
        return `<div class="cal-chip co-${slug}" title="${escapeHtml(`${e.personName} · ${e.leaveType} · ${e.startDate} to ${e.endDate}${e.note ? ` · ${e.note}` : ''}`)}">
          <div class="cal-chip-title">${escapeHtml(e.personName)}</div>
          <div class="cal-chip-meta"><span>${escapeHtml(e.leaveType)}${escapeHtml(pendingTag)}</span><span>${
            e.status === 'Approved' ? 'Paused' : ''
          }</span></div>
        </div>`;
      })
      .join('');

    calendarCells.push(`<div class="cal-day${inMonth ? '' : ' is-out'}${isWeekend ? ' is-weekend' : ''}${
      isToday ? ' is-today' : ''
    }">
      <div class="cal-day-top">
        <span>${Number(iso.slice(8, 10))}</span>
        <span class="muted" style="font-size:10px;font-weight:500">${DOW_SHORT[dow]}</span>
      </div>
      ${chips}
    </div>`);
  }

  const calendarSection = `
  <section class="browser-box">
    <div class="browser-bar">
      <span class="browser-title">LEAVE CALENDAR // ${escapeHtml(monthLabel.toUpperCase())}</span>
      <span class="pill" style="border-color:var(--orange);color:var(--orange)">Approved leaves pause task reminders automatically</span>
    </div>
    <div style="padding:18px">
      <div class="cal-head" style="margin-bottom:14px">
        <div class="inline-form">
          <a class="btn secondary small" href="${prevHref}">&larr; Prev</a>
          <a class="btn yellow small" href="${buildUrl({ month: todayYm })}">This Month</a>
          <a class="btn secondary small" href="${nextHref}">Next &rarr;</a>
          <h2 style="margin-left:8px">${escapeHtml(monthLabel)}</h2>
        </div>
        <div class="inline-form">
          <form method="get" action="${basePath}" class="inline-form" style="margin:0">
            <input type="hidden" name="tab" value="leave">
            <input type="hidden" name="view" value="${view}">
            <input type="hidden" name="company" value="${escapeHtml(companyFilter)}">
            <input type="hidden" name="person" value="${escapeHtml(personFilter)}">
            <input type="month" name="month" value="${escapeHtml(ymStr)}" aria-label="Jump to month" style="padding:6px 10px">
            <button type="submit" class="btn secondary small">Go</button>
          </form>
        </div>
      </div>
      <div class="cal-grid">
        ${DOW_SHORT.map((d) => `<div class="cal-dow">${d}</div>`).join('')}
        ${calendarCells.join('')}
      </div>
    </div>
  </section>`;

  const backHere = buildUrl({});
  const listRows = monthEntries
    .map((e) => {
      const totalDaysInEntry = diffCalendarDays(e.startDate, e.endDate) + 1;
      const inThisMonth = overlapDays(e, firstOfMonth, lastOfMonth);
      const isActiveToday =
        e.status === 'Approved' && e.startDate <= todayIso && e.endDate >= todayIso;
      const reminderSync =
        e.status !== 'Approved'
          ? '<span class="muted small">Reminders active</span>'
          : isActiveToday
            ? '<span class="pill pill-red">Reminders paused now</span>'
            : e.startDate > todayIso
              ? '<span class="pill pill-amber">Pauses on start</span>'
              : '<span class="pill pill-gray">Completed</span>';

      return `<tr>
        <td data-label="Person">
          <span class="who">${avatar(e.personName, e.slackUserId, e.avatarUrl)}<span>
            <div class="title">${escapeHtml(e.personName)}</div>
            ${e.roleTitle ? `<div class="sub">${escapeHtml(e.roleTitle)}</div>` : ''}
          </span></span>
        </td>
        <td data-label="Companies">${e.companies.map((c) => companyBadge(c)).join(' ') || '<span class="muted">General</span>'}</td>
        <td data-label="Type"><span class="pill">${escapeHtml(e.leaveType)}</span></td>
        <td data-label="Dates">
          <div>${escapeHtml(shortDate(e.startDate))} &rarr; ${escapeHtml(shortDate(e.endDate))}</div>
          <div class="sub num">${totalDaysInEntry}d total${inThisMonth !== totalDaysInEntry ? ` (${inThisMonth}d in ${ymStr})` : ''}</div>
        </td>
        <td data-label="Status">
          ${statusBadge(e.status)}
          <div class="sub" style="margin-top:6px">${reminderSync}</div>
        </td>
        <td data-label="Note">${e.note ? escapeHtml(e.note) : '<span class="muted">—</span>'}</td>
        <td data-label="Actions">
          <div class="inline-form">
            ${
              e.status !== 'Approved'
                ? `<form method="post" action="${basePath}/leave/status" style="margin:0">
                    <input type="hidden" name="id" value="${e.id}">
                    <input type="hidden" name="status" value="Approved">
                    <input type="hidden" name="back" value="${escapeHtml(backHere)}">
                    <button type="submit" class="btn small">Approve</button>
                  </form>`
                : ''
            }
            ${
              e.status === 'Approved' || e.status === 'Pending'
                ? `<form method="post" action="${basePath}/leave/status" style="margin:0">
                    <input type="hidden" name="id" value="${e.id}">
                    <input type="hidden" name="status" value="Cancelled">
                    <input type="hidden" name="back" value="${escapeHtml(backHere)}">
                    <button type="submit" class="btn secondary small">Cancel</button>
                  </form>`
                : ''
            }
            <form method="post" action="${basePath}/leave/delete" style="margin:0">
              <input type="hidden" name="id" value="${e.id}">
              <input type="hidden" name="back" value="${escapeHtml(backHere)}">
              <button type="submit" class="btn danger small">Delete</button>
            </form>
          </div>
        </td>
      </tr>`;
    })
    .join('');

  const listSection = `
  <section class="card">
    <div class="card-head">
      <div>
        <h2>Leave List &mdash; ${escapeHtml(monthLabel)} (${monthEntries.length})</h2>
        <span class="muted small">Every approved range syncs automatically with Slack reminder pauses</span>
      </div>
      <a class="btn small" href="${exportPdfHref}">${icon('download', 14)}<span>Export ${escapeHtml(monthLabel)} PDF</span></a>
    </div>
    <div class="table-wrap"><table class="stack">
      <thead><tr><th>Person</th><th>Companies</th><th>Type</th><th>Dates</th><th>Status &amp; Reminders</th><th>Note</th><th>Actions</th></tr></thead>
      <tbody>${listRows || '<tr><td colspan="7" class="muted">No leave records found for this month.</td></tr>'}</tbody>
    </table></div>
  </section>`;

  const stat = (label: string, value: string, sub: string, alert = false): string =>
    `<div class="stat${alert ? ' alert' : ''}"><span class="label">${label}</span><span class="value">${value}</span><span class="sub">${sub}</span></div>`;

  const body = `
  ${renderNotice(query, ctx.config)}
  <div class="stats">
    ${stat('Out today', String(outTodayIds.size), outTodayIds.size ? 'reminders paused right now' : 'full team available', outTodayIds.size > 0)}
    ${stat('Leaves this month', String(activeEntries.length), monthLabel)}
    ${stat('Approved leave days', String(approvedDays), `calendar days in ${ymStr}`)}
    ${stat('Pending requests', String(pendingCount), pendingCount ? 'awaiting manager decision' : 'none waiting')}
  </div>

  <div class="toolbar">
    <div class="chips">${companyTabs}</div>
    <div class="inline-form">
      <div class="chips">
        <a class="chip" href="${buildUrl({ view: 'calendar' })}"${view === 'calendar' ? ' aria-current="true"' : ''}>${icon('calendar', 14)}<span>Calendar</span></a>
        <a class="chip" href="${buildUrl({ view: 'list' })}"${view === 'list' ? ' aria-current="true"' : ''}>${icon('list', 14)}<span>List</span></a>
      </div>
      <form method="get" action="${basePath}" class="inline-form" style="margin:0">
        <input type="hidden" name="tab" value="leave">
        <input type="hidden" name="view" value="${view}">
        <input type="hidden" name="month" value="${escapeHtml(ymStr)}">
        <input type="hidden" name="company" value="${escapeHtml(companyFilter)}">
        ${teams.length > 0 ? `<select name="team" aria-label="Filter by team"><option value="">All teams</option>${teamFilterOptions}</select>` : ''}
        <select name="person" aria-label="Filter by employee"><option value="">All people</option>${personOptions}</select>
        <button type="submit" class="btn secondary small">Filter</button>
      </form>
    </div>
  </div>

  <section class="card card-yellow">
    <div class="card-head">
      <h2>Log Leave &amp; Pause Task Reminders</h2>
      <span class="muted small">Pauses Slack nudges &amp; blocked check-ins for the selected date range</span>
    </div>
    <form method="post" action="${basePath}/leave/save" style="display:grid;gap:12px">
      <input type="hidden" name="back" value="${escapeHtml(backHere)}">
      <div class="dlg-grid">
        <label class="f">Employee
          <select name="slackUserId" required><option value="">Select person…</option>${personOptions}</select>
        </label>
        <label class="f">Leave Type
          <select name="leaveType">${typeOptions}</select>
        </label>
        <label class="f">Start Date
          <input type="date" name="startDate" value="${escapeHtml(todayIso)}" required>
        </label>
        <label class="f">End Date
          <input type="date" name="endDate" value="${escapeHtml(todayIso)}" required>
        </label>
        <label class="f">Status
          <select name="status">${statusOptions}</select>
        </label>
      </div>
      <div class="inline-form" style="justify-content:space-between;align-items:flex-end">
        <label class="f" style="flex:1;min-width:240px">Note / Coverage Handoff
          <input type="text" name="note" maxlength="500" placeholder="Optional reason or handoff contact…">
        </label>
        <button type="submit" class="btn">${icon('check', 15)}<span>Record Leave &amp; Sync Reminders</span></button>
      </div>
    </form>
  </section>

  ${view === 'calendar' ? `${calendarSection}${listSection}` : `${listSection}${calendarSection}`}`;

  return {
    title: 'Leave Tracker',
    subtitle: `${monthLabel} · Track team time off in calendar & list views, pause task reminders automatically, and export monthly PDFs`,
    actions: `<a class="btn" href="${exportPdfHref}">${icon('download', 15)}<span>Export ${escapeHtml(monthLabel)} PDF</span></a><a class="btn secondary" href="${buildUrl({ view: view === 'calendar' ? 'list' : 'calendar' })}">${icon(view === 'calendar' ? 'list' : 'calendar', 15)}<span>${view === 'calendar' ? 'Focus List' : 'Focus Calendar'}</span></a>`,
    body,
  };
}

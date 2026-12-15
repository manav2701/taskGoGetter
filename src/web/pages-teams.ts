import type { AppConfig } from '../config/env.js';
import { listPeopleWithLoad, resolveIsDashboardManager, type PersonWithLoad } from '../db/repositories/people.js';
import {
  explainDashboardManagerReasons,
  listTeamsWithMembers,
  type TeamRecord,
} from '../db/repositories/teams.js';
import { COMPANIES } from '../types/domain.js';
import { renderNotice, type PageCtx, type PageResult } from './layout.js';
import {
  avatar,
  companyBadge,
  escapeHtml,
  formatPersonName,
  icon,
  summarizeDashboardRole,
} from './theme.js';

function renderPersonPicker(input: {
  fieldName: string;
  people: PersonWithLoad[];
  selectedIds: string[];
  placeholder?: string;
  emptyLabel?: string;
}): string {
  const { fieldName, people, selectedIds, placeholder, emptyLabel } = input;
  const activePeople = people.filter((p) => p.active);
  const byId = new Map(activePeople.map((p) => [p.slackUserId, p]));
  const selectedSet = new Set(selectedIds);

  const selectedChips = selectedIds
    .map((id) => {
      const p = byId.get(id);
      const label = formatPersonName(p?.displayName) || id;
      return `<span class="picker-chip" data-picker-chip="${escapeHtml(id)}">
        <span>${escapeHtml(label)}</span>
        <input type="hidden" name="${escapeHtml(fieldName)}" value="${escapeHtml(id)}">
        <button type="button" aria-label="Remove ${escapeHtml(label)}">&times;</button>
      </span>`;
    })
    .join('');

  const options = activePeople
    .filter((p) => !selectedSet.has(p.slackUserId))
    .map((p) => {
      const displayName = formatPersonName(p.displayName);
      const shortRole = summarizeDashboardRole(p.roleTitle, p.department);
      const meta = [p.email, ...(p.companies ?? []), shortRole].filter(Boolean).join(' · ');
      const searchStr = `${displayName} ${p.realName ?? ''} ${p.email ?? ''} ${(p.companies ?? []).join(' ')} ${p.roleTitle ?? ''}`.toLowerCase();
      return `<option value="${escapeHtml(p.slackUserId)}" data-label="${escapeHtml(displayName)}" data-search="${escapeHtml(searchStr)}">${escapeHtml(displayName)}${meta ? ` — ${escapeHtml(meta)}` : ''}</option>`;
    })
    .join('');

  return `
  <div class="person-picker" data-person-picker data-field="${escapeHtml(fieldName)}">
    <div class="picker-chips" data-picker-chips>
      ${selectedChips}
      <span class="muted small" data-picker-empty>${escapeHtml(emptyLabel ?? 'None selected yet — search or pick below')}</span>
    </div>
    <div class="picker-controls">
      <input type="search" data-picker-search placeholder="${escapeHtml(placeholder ?? 'Search by name, email, or company…')}" autocomplete="off">
      <select data-picker-select aria-label="Select person">
        <option value="">Choose member from dropdown…</option>
        ${options}
      </select>
      <button type="button" class="btn secondary small" data-picker-add>+ Add</button>
    </div>
  </div>`;
}

export function renderManagersOverviewCard(input: {
  basePath: string;
  people: PersonWithLoad[];
  teams: TeamRecord[];
  config: AppConfig;
}): string {
  const { basePath, people, teams, config } = input;
  const activePeople = people.filter((p) => p.active);

  const managers = activePeople.filter((p) =>
    resolveIsDashboardManager({ email: p.email, person: p, config }),
  );
  const selectedDbManagerIds = activePeople
    .filter((p) => p.dashboardRole === 'manager')
    .map((p) => p.slackUserId);

  const teamManagerNamesByUser = new Map<string, string[]>();
  for (const tm of teams) {
    for (const mgr of tm.managers) {
      const list = teamManagerNamesByUser.get(mgr.slackUserId) ?? [];
      list.push(tm.name);
      teamManagerNamesByUser.set(mgr.slackUserId, list);
    }
  }

  const managerRows = managers
    .map((m) => {
      const reasons = explainDashboardManagerReasons({ person: m, config });
      const leadsTeams = teamManagerNamesByUser.get(m.slackUserId) ?? [];
      const reasonPills = reasons
        .map((r) => {
          const cls = r === 'Assigned Manager' ? 'pill-green' : 'pill-amber';
          return `<span class="pill ${cls}">${escapeHtml(r)}</span>`;
        })
        .join(' ');
      const teamPills = leadsTeams
        .map((tn) => `<span class="pill pill-gray">Leads ${escapeHtml(tn)}</span>`)
        .join(' ');
      const canRevokeDb = m.dashboardRole === 'manager';
      const protectedByEnv = reasons.some((r) => r !== 'Assigned Manager');

      const mgrName = formatPersonName(m.displayName);
      const mgrRole = m.roleTitle || m.department ? summarizeDashboardRole(m.roleTitle, m.department) : '';
      return `<tr>
        <td data-label="Manager">
          <div class="who">${avatar(mgrName, m.slackUserId, m.avatarUrl)}<div>
            <strong>${escapeHtml(mgrName)}</strong>
            <div class="sub">${escapeHtml(m.email ?? m.slackUserId)}${mgrRole ? ` &middot; ${escapeHtml(mgrRole)}` : ''}</div>
          </div></div>
        </td>
        <td data-label="Companies">${(m.companies ?? []).map((c) => companyBadge(c)).join(' ') || '<span class="muted small">General</span>'}</td>
        <td data-label="Why Manager">${reasonPills} ${teamPills}</td>
        <td data-label="Action">
          ${
            canRevokeDb && !protectedByEnv
              ? `<form method="post" action="${basePath}/people/profile" style="margin:0">
                  <input type="hidden" name="userId" value="${escapeHtml(m.slackUserId)}">
                  <input type="hidden" name="preserveMeta" value="1">
                  <input type="hidden" name="dashboardRole" value="member">
                  <button type="submit" class="btn secondary small">Revoke Manager</button>
                </form>`
              : canRevokeDb && protectedByEnv
                ? `<form method="post" action="${basePath}/people/profile" style="margin:0" title="Also matched by Root Env/Owner">
                    <input type="hidden" name="userId" value="${escapeHtml(m.slackUserId)}">
                    <input type="hidden" name="preserveMeta" value="1">
                    <input type="hidden" name="dashboardRole" value="member">
                    <button type="submit" class="btn quiet small">Remove DB Flag</button>
                  </form>`
                : '<span class="muted small">Root Env / Owner</span>'
          }
        </td>
      </tr>`;
    })
    .join('');

  return `
  <section class="card card-yellow" id="managers-panel">
    <div class="card-head">
      <div>
        <h2>Dashboard Managers (${managers.length} Active)</h2>
        <span class="muted small">Policy: <strong>${
          config.DASHBOARD_MANAGER_ONLY
            ? 'Managers only can sign in &amp; view dashboard + voice console'
            : 'All allowed Google domains enabled'
        }</strong>${
          config.dashboardManagerEmails.length > 0
            ? ` &middot; Env allowlist: ${config.dashboardManagerEmails.map((e) => `<code>${escapeHtml(e)}</code>`).join(', ')}`
            : ''
        }</span>
      </div>
      <span class="pill pill-red">${managers.length} Manager${managers.length === 1 ? '' : 's'}</span>
    </div>
    <div class="table-wrap" style="margin-bottom:14px">
      <table class="stack">
        <thead><tr><th>Active Manager</th><th>Companies</th><th>Access Source &amp; Teams</th><th>Access</th></tr></thead>
        <tbody>${managerRows || '<tr><td colspan="4" class="muted">No active managers resolved.</td></tr>'}</tbody>
      </table>
    </div>
    <form method="post" action="${basePath}/people/managers" style="border-top:1px solid var(--line);padding-top:14px;display:flex;flex-direction:column;gap:10px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
        <strong style="font-size:13px;text-transform:uppercase;letter-spacing:.06em">Add or Update Dashboard Managers</strong>
        <label class="small" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
          <input type="checkbox" name="revokeUnchecked" value="1">
          <span>Demote anyone removed above back to Member</span>
        </label>
      </div>
      ${renderPersonPicker({
        fieldName: 'managerIds',
        people: activePeople,
        selectedIds: selectedDbManagerIds,
        placeholder: 'Search person by name or email to grant manager access…',
        emptyLabel: 'No DB-assigned managers selected yet — search or pick from dropdown below',
      })}
      <div>
        <button type="submit" class="btn small">${icon('check', 14)}<span>Save Manager Access</span></button>
      </div>
    </form>
  </section>`;
}

export function renderTeamsSection(input: {
  basePath: string;
  people: PersonWithLoad[];
  teams: TeamRecord[];
  editTeamId?: number | null;
}): string {
  const { basePath, people, teams, editTeamId } = input;
  const activePeople = people.filter((p) => p.active);
  const editingTeam = editTeamId ? teams.find((t) => t.id === editTeamId) ?? null : null;

  const editingManagerIds = editingTeam?.managers.map((m) => m.slackUserId) ?? [];
  const editingMemberIds = editingTeam?.members.map((m) => m.slackUserId) ?? [];

  const teamCards = teams
    .map((tm) => {
      const mgrBadges = tm.managers.length
        ? tm.managers
            .map((m) => `<span class="pill pill-red">${escapeHtml(m.displayName)} (Mgr)</span>`)
            .join(' ')
        : '<span class="muted small">No team manager assigned</span>';
      const memBadges = tm.members.length
        ? tm.members
            .map((m) => `<span class="pill pill-gray">${escapeHtml(m.displayName)}</span>`)
            .join(' ')
        : '<span class="muted small">No members yet</span>';

      return `
      <div class="card" style="margin:0">
        <div class="card-head">
          <div>
            <h3>${escapeHtml(tm.name)}</h3>
            <div class="inline-form" style="margin-top:4px;gap:6px">
              ${tm.company ? companyBadge(tm.company) : '<span class="pill pill-gray">Cross-Company</span>'}
              <a class="pill pill-blue" href="${basePath}?tab=board&amp;team=${tm.id}">${tm.openTaskCount} open task${tm.openTaskCount === 1 ? '' : 's'}</a>
              <a class="pill pill-gray" href="${basePath}?tab=leave&amp;team=${tm.id}">Leave tracker</a>
            </div>
          </div>
          <div class="inline-form">
            <a class="btn secondary small" href="${basePath}?tab=teams&amp;editTeam=${tm.id}#team-editor">Edit</a>
            <form method="post" action="${basePath}/teams/delete" style="margin:0">
              <input type="hidden" name="teamId" value="${tm.id}">
              <button type="submit" class="btn danger small">Delete</button>
            </form>
          </div>
        </div>
        ${tm.description ? `<p class="small muted" style="margin:0 0 10px">${escapeHtml(tm.description)}</p>` : ''}
        <div style="display:flex;flex-direction:column;gap:8px">
          <div>
            <div class="small muted" style="margin-bottom:4px">Team Managers (${tm.managers.length})</div>
            <div class="inline-form" style="flex-wrap:wrap;gap:6px">${mgrBadges}</div>
          </div>
          <div>
            <div class="small muted" style="margin-bottom:4px">Members (${tm.members.length})</div>
            <div class="inline-form" style="flex-wrap:wrap;gap:6px">${memBadges}</div>
          </div>
        </div>
      </div>`;
    })
    .join('');

  const companyOptions = COMPANIES.map(
    (co) =>
      `<option value="${escapeHtml(co)}"${editingTeam?.company === co ? ' selected' : ''}>${escapeHtml(co)}</option>`,
  ).join('');

  return `
  <section class="card" id="teams-directory">
    <div class="card-head">
      <div>
        <h2>Separate Teams (${teams.length})</h2>
        <span class="muted small">Group people into functional teams with dedicated Team Managers &amp; shared filters across Tasks &amp; Leave</span>
      </div>
      <a class="btn secondary small" href="${basePath}?tab=teams#team-editor">${icon('plus', 14)}<span>New Team</span></a>
    </div>
    ${
      teams.length > 0
        ? `<div class="rf-card-grid" style="margin-bottom:18px">${teamCards}</div>`
        : '<p class="muted small" style="margin:0 0 16px">No separate teams created yet. Use the form below to set up your first team (e.g. Fractur Engineering, FCB Partnerships, Esqyre Operations).</p>'
    }
    <form method="post" action="${basePath}/teams/save" id="team-editor" style="border-top:1px solid var(--line);padding-top:16px;display:flex;flex-direction:column;gap:12px">
      ${editingTeam ? `<input type="hidden" name="teamId" value="${editingTeam.id}">` : ''}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
        <strong style="font-size:14px">${editingTeam ? `Edit Team: ${escapeHtml(editingTeam.name)}` : 'Create Separate Team'}</strong>
        ${editingTeam ? `<a class="btn quiet small" href="${basePath}?tab=teams#teams-directory">Cancel edit</a>` : ''}
      </div>
      <div class="dlg-grid">
        <label class="f">Team Name
          <input type="text" name="name" value="${escapeHtml(editingTeam?.name ?? '')}" placeholder="e.g. FCB Partnerships, Fractur Eng" required maxlength="80">
        </label>
        <label class="f">Company Alignment
          <select name="company"><option value="">Cross-Company / General</option>${companyOptions}</select>
        </label>
        <label class="f">Description / Focus
          <input type="text" name="description" value="${escapeHtml(editingTeam?.description ?? '')}" placeholder="Scope &amp; deliverables owned by this team" maxlength="240">
        </label>
      </div>
      <div class="cols">
        <div>
          <div class="small muted" style="margin-bottom:6px"><strong>Team Managers</strong> (select one or more)</div>
          ${renderPersonPicker({
            fieldName: 'managerIds',
            people: activePeople,
            selectedIds: editingManagerIds,
            placeholder: 'Search or pick Team Manager…',
            emptyLabel: 'No team managers selected',
          })}
          <label class="small" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;margin-top:8px">
            <input type="checkbox" name="grantDashboardManager" value="1" checked>
            <span>Grant Dashboard Manager access to selected Team Managers</span>
          </label>
        </div>
        <div>
          <div class="small muted" style="margin-bottom:6px"><strong>Team Members</strong></div>
          ${renderPersonPicker({
            fieldName: 'memberIds',
            people: activePeople,
            selectedIds: editingMemberIds,
            placeholder: 'Search or pick Team Member…',
            emptyLabel: 'No team members selected',
          })}
        </div>
      </div>
      <div>
        <button type="submit" class="btn small">${icon('check', 14)}<span>${editingTeam ? 'Save Team Changes' : 'Create Team'}</span></button>
      </div>
    </form>
  </section>`;
}

export async function renderTeamsPage(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, todayIso, query } = ctx;
  const rawEditTeam = Number(query.get('editTeam') ?? '');
  const editTeamId = Number.isInteger(rawEditTeam) && rawEditTeam > 0 ? rawEditTeam : null;

  const [people, teams] = await Promise.all([
    listPeopleWithLoad(db, todayIso),
    listTeamsWithMembers(db),
  ]);

  return {
    title: 'Teams & Managers',
    subtitle: 'Assign Dashboard Managers and organize Separate Teams across FCB Academy UAE, Esqyre & Fractur',
    actions: `<a class="btn secondary" href="${basePath}?tab=people">${icon('people', 15)}<span>View People Directory</span></a>`,
    body: `
    ${renderNotice(query, ctx.config)}
    ${renderManagersOverviewCard({ basePath, people, teams, config: ctx.config })}
    ${renderTeamsSection({ basePath, people, teams, editTeamId })}
    `,
  };
}

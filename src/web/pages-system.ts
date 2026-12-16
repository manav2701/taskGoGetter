import { formatPricePerM, PDF_ENGINES, type ModelOption } from '../ai/types.js';
import { listContacts } from '../db/repositories/contacts.js';
import { countNudgesSentSince } from '../db/repositories/nudges.js';
import { listMcpTokens } from '../db/repositories/oauth.js';
import { listPeopleWithLoad, resolveIsDashboardManager } from '../db/repositories/people.js';
import { listTeamsWithMembers } from '../db/repositories/teams.js';
import {
  countErrorsSince,
  getLatestSweepRun,
  listAuditActivityEvents,
  listRecentAppEvents,
} from '../db/repositories/telemetry.js';
import { getMonthlyGeminiUsage, listAuditVerdicts } from '../db/repositories/verdicts.js';
import { checkAiBudget } from '../db/repositories/usage.js';
import { getDayStartUtc, getMonthStartUtc } from '../engine/dates.js';
import { getSlackRosterSyncStatus } from '../slack/roster.js';
import { buildAssigneeAiWorkPrompt } from '../ai/assignee-prompt.js';
import { COMPANIES } from '../types/domain.js';
import { renderNotice, type PageCtx, type PageResult } from './layout.js';
import {
  avatar,
  companyBadge,
  escapeHtml,
  formatPersonName,
  icon,
  scoreBadge,
  shortDate,
  summarizeDashboardRole,
  timeAgo,
} from './theme.js';
import { safeExternalHref, statusPillClass } from './pages-work.js';

export async function renderAudit(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, query } = ctx;
  const catFilter = query.get('cat')?.trim() || '';

  const [activityEvents, entries] = await Promise.all([
    listAuditActivityEvents(db, { category: catFilter || undefined, limit: 200 }),
    listAuditVerdicts(db, 200),
  ]);

  const catBadge = (cat: string): string => {
    switch (cat) {
      case 'task_created':
        return '<span class="pill pill-green">New Task</span>';
      case 'task_updated':
        return '<span class="pill pill-blue">Edited</span>';
      case 'task_deleted':
        return '<span class="pill pill-red">Deleted</span>';
      case 'teams':
        return '<span class="pill pill-amber">Teams</span>';
      case 'rbac':
        return '<span class="pill pill-red">Managers</span>';
      case 'review_override':
        return '<span class="pill pill-blue">Review Override</span>';
      default:
        return `<span class="pill pill-gray">${escapeHtml(cat)}</span>`;
    }
  };

  const catTabs = [
    { key: '', label: 'All changes' },
    { key: 'task_created', label: 'New tasks' },
    { key: 'task_updated', label: 'Edited' },
    { key: 'task_deleted', label: 'Deleted' },
    { key: 'teams', label: 'Teams' },
    { key: 'rbac', label: 'Managers' },
  ]
    .map(
      (c) =>
        `<a class="chip" href="${basePath}?tab=audit${c.key ? `&amp;cat=${encodeURIComponent(c.key)}` : ''}"${
          catFilter === c.key ? ' aria-current="true"' : ''
        }>${escapeHtml(c.label)}</a>`,
    )
    .join('');

  const activityRows = activityEvents
    .map((ev) => {
      const meta = ev.meta ?? {};
      const taskId = typeof meta.taskId === 'string' ? meta.taskId : '';
      const actor =
        typeof meta.actorName === 'string' && meta.actorName
          ? meta.actorName
          : typeof meta.actorId === 'string'
            ? meta.actorId
            : 'System';
      return `<tr>
        <td data-label="When" class="small num">${escapeHtml(ev.createdAt.toISOString().replace('T', ' ').slice(0, 16))}</td>
        <td data-label="Event">${catBadge(ev.category)}</td>
        <td data-label="Details">${escapeHtml(ev.message)}${taskId ? `<div class="sub">Task ID: <code>${escapeHtml(taskId)}</code></div>` : ''}</td>
        <td data-label="By" class="small">${escapeHtml(actor)}</td>
      </tr>`;
    })
    .join('');

  const rows = entries
    .map((e) => {
      const safeUrl = safeExternalHref(e.proofUrl);
      const ref = safeUrl
        ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noreferrer noopener">Open link</a>`
        : e.slackFileId
          ? `<code>${escapeHtml(e.slackFileId)}</code>`
          : 'Self-declared / upload';
      return `<tr>
        <td data-label="When" class="small num">${escapeHtml(e.decidedAt.toISOString().replace('T', ' ').slice(0, 16))}</td>
        <td data-label="Task"><div class="title">${escapeHtml(e.taskTitle)}</div><div class="sub">Verdict #${e.id} · proof #${e.proofId}</div></td>
        <td data-label="Verdict">${scoreBadge(e.aiScore, e.confidence)} <span class="pill ${statusPillClass(e.outcome)}">${escapeHtml(e.outcome.replace('_', ' '))}</span><div class="sub">${escapeHtml(e.tier)}</div></td>
        <td data-label="Model">${escapeHtml(e.model ?? '—')}<div class="sub">${e.tokensIn} in · ${e.tokensOut} out</div></td>
        <td data-label="Reasoning">${escapeHtml(e.summary)}<div class="sub">${escapeHtml(e.reasoning)}</div></td>
        <td data-label="Evidence">${ref}${e.sha256 ? `<div class="sub">sha256 ${escapeHtml(e.sha256.slice(0, 12))}…</div>` : ''}</td>
        <td data-label="Human">${e.humanOverride ? `Yes (${escapeHtml(e.overriddenBy ?? '')})` : 'No'}</td>
      </tr>`;
    })
    .join('');

  return {
    title: 'Audit log',
    subtitle: 'Full change history for new tasks, edits, deletions, teams, and AI proof verdicts',
    actions: `<a class="btn secondary" href="${basePath}/audit-changes.csv">${icon('download', 16)}<span>Export Changes CSV</span></a><a class="btn secondary" href="${basePath}/audit.csv">${icon('download', 16)}<span>Export Verdicts CSV</span></a>`,
    body: `
    <section class="card">
      <div class="card-head">
        <div>
          <h2>Task &amp; Access Change Log (${activityEvents.length})</h2>
          <span class="muted small">Every created, edited, or deleted task and manager/team update</span>
        </div>
        <div class="chips">${catTabs}</div>
      </div>
      <div class="table-wrap"><table class="stack">
        <thead><tr><th>When (UTC)</th><th>Event</th><th>Change Details</th><th>Actor</th></tr></thead>
        <tbody>${activityRows || '<tr><td colspan="4" class="muted">No task or access changes recorded yet.</td></tr>'}</tbody>
      </table></div>
    </section>
    <section class="card">
      <div class="card-head"><h2>AI Proof Verdicts Audit Trail (${entries.length})</h2></div>
      <div class="table-wrap"><table class="stack">
        <thead><tr><th>When (UTC)</th><th>Task</th><th>Verdict</th><th>Model</th><th>Reasoning</th><th>Evidence</th><th>Human</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7" class="muted">No decisions recorded yet.</td></tr>'}</tbody>
      </table></div>
    </section>`,
  };
}

export async function renderPeople(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, now, todayIso, query } = ctx;
  const companyFilter = query.get('company')?.trim() || '';
  const roleFilter =
    query.get('role') === 'manager' || query.get('role') === 'member'
      ? (query.get('role') as 'manager' | 'member')
      : '';

  const [allPeople, contacts, syncStatus, teams] = await Promise.all([
    listPeopleWithLoad(db, todayIso),
    listContacts(db, companyFilter || undefined),
    getSlackRosterSyncStatus(db),
    listTeamsWithMembers(db),
  ]);

  const isEffectiveManager = (p: (typeof allPeople)[number]): boolean =>
    resolveIsDashboardManager({ email: p.email, person: p, config: ctx.config });

  const people = allPeople.filter((p) => {
    if (
      companyFilter &&
      !(p.companies ?? []).some((c) => c.toLowerCase() === companyFilter.toLowerCase())
    ) {
      return false;
    }
    if (roleFilter === 'manager' && !isEffectiveManager(p)) return false;
    if (roleFilter === 'member' && isEffectiveManager(p)) return false;
    return true;
  });

  const peopleUrl = (extra: { company?: string; role?: string }): string => {
    const p = new URLSearchParams();
    p.set('tab', 'people');
    const c = extra.company !== undefined ? extra.company : companyFilter;
    const r = extra.role !== undefined ? extra.role : roleFilter;
    if (c) p.set('company', c);
    if (r) p.set('role', r);
    return `${basePath}?${p.toString()}`;
  };

  const companyTabs = ['', ...COMPANIES]
    .map(
      (co) =>
        `<a class="chip" href="${peopleUrl({ company: co })}"${
          companyFilter.toLowerCase() === co.toLowerCase() ? ' aria-current="true"' : ''
        }>${escapeHtml(co || 'All companies')}</a>`,
    )
    .join('');

  const roleTabs = [
    { key: '', label: 'All roles' },
    { key: 'manager', label: 'Managers only' },
    { key: 'member', label: 'Members only' },
  ]
    .map(
      (rt) =>
        `<a class="chip" href="${peopleUrl({ role: rt.key })}"${
          roleFilter === rt.key ? ' aria-current="true"' : ''
        }>${escapeHtml(rt.label)}</a>`,
    )
    .join('');

  const teamsByUser = new Map<string, Array<{ name: string; role: 'manager' | 'member' }>>();
  for (const tm of teams) {
    for (const m of tm.allMembers) {
      const list = teamsByUser.get(m.slackUserId) ?? [];
      list.push({ name: tm.name, role: m.role });
      teamsByUser.set(m.slackUserId, list);
    }
  }

  const teamCards = people
    .map((p) => {
      const onLeave = Boolean(p.onLeaveUntil && todayIso <= p.onLeaveUntil);
      const coCheckboxes = COMPANIES.map((co) => {
        const checked = (p.companies ?? []).includes(co);
        return `<label class="chk"><input type="checkbox" name="companies" value="${escapeHtml(co)}"${
          checked ? ' checked' : ''
        }>${escapeHtml(co.replace(' UAE', ''))}</label>`;
      }).join('');

      const customBadges = Object.values(p.customFields ?? {})
        .slice(0, 10)
        .map(
          (f) =>
            `<span class="pill pill-gray" title="${escapeHtml(f.label)}">${escapeHtml(f.label)}: ${escapeHtml(f.value)}</span>`,
        );
      if (p.department) {
        customBadges.unshift(`<span class="pill pill-green">Dept: ${escapeHtml(p.department)}</span>`);
      }
      if (p.startDate) {
        customBadges.push(`<span class="pill pill-gray">Joined: ${escapeHtml(p.startDate)}</span>`);
      }
      if (p.pronouns) {
        customBadges.push(`<span class="pill pill-gray">${escapeHtml(p.pronouns)}</span>`);
      }

      const isManagerUser = isEffectiveManager(p);
      const roleBadge = isManagerUser
        ? `<span class="pill pill-red">${p.isOwner ? 'Owner / Manager' : 'Manager'}</span>`
        : p.isAdmin
          ? '<span class="pill">Slack Admin · Member</span>'
          : '<span class="pill pill-gray">Member</span>';
      const companyTags = (p.companies ?? []).map((co) => companyBadge(co)).join(' ');
      const userTeams = teamsByUser.get(p.slackUserId) ?? [];
      const userTeamTags = userTeams
        .map(
          (ut) =>
            `<span class="pill ${ut.role === 'manager' ? 'pill-blue' : 'pill-gray'}">${escapeHtml(ut.name)}${ut.role === 'manager' ? ' Lead' : ''}</span>`,
        )
        .join(' ');
      const displayName = formatPersonName(p.displayName);
      const headlineRole = summarizeDashboardRole(p.roleTitle, p.department);
      const slackStatusLine = p.statusText
        ? `<div class="sub">${escapeHtml([p.statusEmoji, p.statusText].filter(Boolean).join(' '))}</div>`
        : '';

      return `<article class="profile-card">
        <div class="profile-top">
          ${avatar(displayName, p.slackUserId, p.avatarUrl)}
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <div class="profile-name">${escapeHtml(displayName)}</div>
              ${roleBadge}
            </div>
            <div class="profile-meta">${escapeHtml(headlineRole)}</div>
          </div>
        </div>
        <div class="chips" style="margin:0">${companyTags || '<span class="pill pill-gray">Unassigned</span>'} ${userTeamTags}</div>
        <div class="small" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;color:var(--muted)">
          ${p.email ? `<span>${escapeHtml(p.email)}</span><span>&middot;</span>` : ''}
          <span class="num" style="color:var(--ink);font-weight:700">${p.openTaskCount} open</span>
          ${p.overdueTaskCount > 0 ? `<span class="pill pill-red">${p.overdueTaskCount} late</span>` : ''}
          ${onLeave ? `<span class="pill pill-amber">Away until ${escapeHtml(p.onLeaveUntil ?? '')}</span>` : ''}
        </div>
        <details class="profile-more">
          <summary>Full Slack Profile &amp; Edit</summary>
          <div class="profile-more-body">
            <div class="small" style="color:var(--muted)">
              ${p.realName && p.realName !== p.displayName ? `<div>Full name: <strong>${escapeHtml(p.realName)}</strong></div>` : ''}
              ${p.handle ? `<div>Slack handle: <strong>@${escapeHtml(p.handle)}</strong></div>` : ''}
              ${p.phone ? `<div>Phone: <strong>${escapeHtml(p.phone)}</strong></div>` : ''}
              <div>Timezone: <strong>${escapeHtml(p.tzLabel || p.tz)}</strong></div>
              ${slackStatusLine}
            </div>
            ${customBadges.length > 0 ? `<div class="profile-tags">${customBadges.join('')}</div>` : ''}
            <form method="post" action="${basePath}/people/profile" style="display:flex;flex-direction:column;gap:8px;margin-top:6px">
              <input type="hidden" name="userId" value="${escapeHtml(p.slackUserId)}">
              <div class="checks-row">${coCheckboxes}</div>
              <label class="f">Dashboard Access Role
                <select name="dashboardRole">
                  <option value="member"${(p.dashboardRole ?? 'member') === 'member' ? ' selected' : ''}>Member (Slack Only)</option>
                  <option value="manager"${p.dashboardRole === 'manager' ? ' selected' : ''}>Manager (Full Dashboard Access)</option>
                </select>
              </label>
              <input type="text" name="roleTitle" value="${escapeHtml(p.roleTitle ?? '')}" placeholder="Role / title">
              <input type="text" name="phone" value="${escapeHtml(p.phone ?? '')}" placeholder="Phone">
              <input type="text" name="altEmails" value="${escapeHtml((p.altEmails ?? []).join(', '))}" placeholder="Work email(s) for Google SSO">
              <div><button type="submit" class="btn secondary small">Save profile</button></div>
            </form>
            <form method="post" action="${basePath}/people/leave" class="inline-form" style="margin-top:4px">
              <input type="hidden" name="userId" value="${escapeHtml(p.slackUserId)}">
              <input type="date" name="untilDate" value="${escapeHtml(p.onLeaveUntil ?? '')}" aria-label="On leave until">
              <button type="submit" class="btn secondary small">Set leave</button>
              ${onLeave ? '<button type="submit" name="clear" value="1" class="btn quiet small">Resume</button>' : ''}
            </form>
          </div>
        </details>
      </article>`;
    })
    .join('');

  const syncMetaText = syncStatus.syncedAt
    ? `Last synced ${escapeHtml(timeAgo(new Date(syncStatus.syncedAt), now))} · ${syncStatus.syncedCount} team members · ${syncStatus.profilesEnrichedCount} with full Slack custom profile fields`
    : 'Slack roster has not been synced yet.';
  const scopeWarn =
    syncStatus.missingScopes.length > 0
      ? `<div class="notice warn" role="status">${icon('alert')}<span>To import optional fields not yet exposed by Slack, add Bot Scope${syncStatus.missingScopes.length === 1 ? '' : 's'} ${syncStatus.missingScopes
          .map((s) => `<code>${escapeHtml(s)}</code>`)
          .join(' ')} under <strong>OAuth &amp; Permissions</strong> in Slack and reinstall to workspace, then click <strong>Sync Slack Profiles</strong>.</span></div>`
      : '';

  const slackOpts = allPeople
    .map((p) => `<option value="${escapeHtml(p.slackUserId)}">${escapeHtml(p.displayName)}</option>`)
    .join('');

  const contactRows = contacts
    .map((c) => {
      const linked = c.slackUserId
        ? allPeople.find((p) => p.slackUserId === c.slackUserId)?.displayName ?? c.slackUserId
        : null;
      return `<tr>
        <td data-label="Name"><div class="title">${escapeHtml(c.name)}</div>${c.roleTitle ? `<div class="sub">${escapeHtml(c.roleTitle)}</div>` : ''}</td>
        <td data-label="Companies">${c.companies.map((co) => companyBadge(co)).join(' ') || '<span class="muted">General</span>'}</td>
        <td data-label="Contact">${c.email ? `<div>${escapeHtml(c.email)}</div>` : ''}${c.phone ? `<div class="sub">${escapeHtml(c.phone)}</div>` : ''}</td>
        <td data-label="Slack Match">${linked ? `<span class="pill pill-green">${escapeHtml(linked)}</span>` : '<span class="muted">External</span>'}</td>
        <td data-label="Remove">
          <form method="post" action="${basePath}/contacts/delete" style="margin:0">
            <input type="hidden" name="id" value="${c.id}">
            <button type="submit" class="btn quiet small">Remove</button>
          </form>
        </td>
      </tr>`;
    })
    .join('');

  return {
    title: 'People & Contacts',
    subtitle: 'Full Slack profiles, shared company roles across FCB Academy UAE, Esqyre, and Fractur',
    actions: `<a class="btn secondary" href="${basePath}?tab=teams">${icon('flag', 15)}<span>Teams &amp; Managers</span></a><form method="post" action="${basePath}/people/sync" style="margin:0"><button type="submit" class="btn">${icon('plus', 15)}<span>Sync Slack Profiles</span></button></form>`,
    body: `
    ${renderNotice(query, ctx.config)}
    ${scopeWarn}
    <div class="toolbar">
      <div class="chips">${companyTabs}</div>
      <div class="chips">${roleTabs}</div>
    </div>
    <section class="card">
      <div class="card-head">
        <h2>Slack Workspace Profiles (${people.length})</h2>
        <span class="muted small">${syncMetaText}</span>
      </div>
      ${
        teamCards
          ? `<div class="rf-card-grid">${teamCards}</div>`
          : '<p class="muted" style="margin:0">No team members match this filter.</p>'
      }
    </section>
    <div class="cols">
      <section class="card card-sage card-asym">
        <div class="card-head"><h2>Add Business Contact</h2></div>
        <form method="post" action="${basePath}/contacts/save" style="display:flex;flex-direction:column;gap:10px">
          <label class="f">Name<input type="text" name="name" required placeholder="Full name"></label>
          <div class="dlg-grid">
            <label class="f">Email<input type="email" name="email" placeholder="name@fractur.co"></label>
            <label class="f">Phone<input type="text" name="phone" placeholder="+971..."></label>
          </div>
          <div class="dlg-grid">
            <label class="f">Role<input type="text" name="roleTitle" placeholder="Partnerships Lead"></label>
            <label class="f">Linked Slack Member<select name="slackUserId"><option value="">External contact (no Slack)</option>${slackOpts}</select></label>
          </div>
          <div class="f"><span>Companies</span>
            <div class="checks-row">
              ${COMPANIES.map((co) => `<label class="chk"><input type="checkbox" name="companies" value="${escapeHtml(co)}">${escapeHtml(co)}</label>`).join('')}
            </div>
          </div>
          <div><button type="submit" class="btn small">Save Contact</button></div>
        </form>
      </section>
      <section class="card card-yellow card-asym">
        <div class="card-head"><h2>Bulk Paste Contacts</h2></div>
        <form method="post" action="${basePath}/contacts/import" style="display:flex;flex-direction:column;gap:10px">
          <label class="f">Paste lines (<code>Name, Email, Role, Companies</code>)
            <textarea name="bulkText" rows="5" required placeholder="Ali Khan, ali@fcpathway.com, Sponsorship Manager, FCB Academy UAE; Fractur&#10;Maya Patel, maya@esqyre.com, Operations, Esqyre"></textarea>
          </label>
          <label class="f">Default company (if omitted on a line)
            <select name="defaultCompany"><option value="">None</option>${COMPANIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}</select>
          </label>
          <div><button type="submit" class="btn small">Import Contacts</button></div>
        </form>
      </section>
    </div>
    <section class="card">
      <div class="card-head"><h2>Business Contacts Directory (${contacts.length})</h2></div>
      <div class="table-wrap"><table class="stack">
        <thead><tr><th>Name</th><th>Companies</th><th>Email &amp; Phone</th><th>Slack Match</th><th>Action</th></tr></thead>
        <tbody>${contactRows || '<tr><td colspan="5" class="muted">No business contacts added yet.</td></tr>'}</tbody>
      </table></div>
    </section>`,
  };
}

export async function renderConnect(ctx: PageCtx): Promise<PageResult> {
  const { basePath, config, db, query, user } = ctx;
  const tokens = await listMcpTokens(db, user.email);
  const baseUrl = (config.BASE_URL || 'https://project-pulse-xhst.onrender.com').replace(/\/+$/, '');
  const mcpUrl = `${baseUrl}/mcp`;
  const newToken = query.get('newToken')?.trim() || '';

  const tokenRows = tokens
    .map(
      (t) => `<tr>
        <td data-label="Label"><strong>${escapeHtml(t.label)}</strong></td>
        <td data-label="Prefix"><code>${escapeHtml(t.tokenPrefix)}…</code></td>
        <td data-label="Last used">${t.lastUsedAt ? escapeHtml(t.lastUsedAt.toISOString().slice(0, 10)) : 'Never'}</td>
        <td data-label="Revoke">
          <form method="post" action="${basePath}/mcp/tokens/revoke" style="margin:0">
            <input type="hidden" name="id" value="${t.id}">
            <button type="submit" class="btn danger small">Revoke</button>
          </form>
        </td>
      </tr>`,
    )
    .join('');

  const templatePrompt = buildAssigneeAiWorkPrompt({
    title: '[Paste Task Title]',
    company: '[FCB Academy UAE / Esqyre / Fractur]',
    dueDate: '[YYYY-MM-DD]',
    priority: 'normal',
    description: '[Paste brief / context given by your manager]',
    subtasks: [
      { title: '[Step 1]', done: false },
      { title: '[Step 2]', done: false },
    ],
    doneWhen: '[Paste Done When proof criteria]',
  });

  return {
    title: 'Claude & Slack',
    subtitle: 'Query tasks, elaborate delegations, send reminders, and verify proof from Claude or Slack',
    body: `
    ${renderNotice(query, config)}
    ${
      newToken
        ? `<section class="notice ok" style="flex-direction:column;gap:8px">
            <strong>Copy your personal Claude MCP Bearer token now (shown once):</strong>
            <div class="inline-form" style="width:100%">
              <code style="flex:1;padding:8px;word-break:break-all">${escapeHtml(newToken)}</code>
              <button type="button" class="btn small" data-copy="${escapeHtml(newToken)}">Copy token</button>
            </div>
          </section>`
        : ''
    }
    <div class="cols">
      <section class="card card-yellow card-asym">
        <div class="card-head"><h2>Claude.ai &amp; Claude Desktop (No Coding)</h2><span class="pill">Easiest</span></div>
        <p class="small">Non-technical team members can connect Claude directly using your Google Workspace sign-in:</p>
        <ol class="small" style="padding-left:18px;display:flex;flex-direction:column;gap:6px">
          <li>Open <strong>Claude.ai</strong> or <strong>Claude Desktop</strong> &rarr; <strong>Settings &rarr; Connectors</strong>.</li>
          <li>Click <strong>Add custom connector</strong> and paste this MCP URL:</li>
        </ol>
        <div class="inline-form" style="margin:8px 0 12px">
          <code style="flex:1;padding:8px">${escapeHtml(mcpUrl)}</code>
          <button type="button" class="btn small" data-copy="${escapeHtml(mcpUrl)}">Copy URL</button>
        </div>
        <p class="small" style="margin:0">Click <strong>Connect</strong> and sign in with your Google account (<code>${config.allowedEmailDomains.map((d) => `@${escapeHtml(d)}`).join(', ')}</code>). Pulse automatically enforces the same domain allowlist.</p>
      </section>
      <section class="card card-sage card-asym">
        <div class="card-head"><h2>Claude Code CLI</h2></div>
        <p class="small">Run this one-line command to add Project Pulse to Claude Code (opens Google sign-in automatically on first use):</p>
        <pre class="codebox">claude mcp add --transport http pulse ${escapeHtml(mcpUrl)}</pre>
        <div style="margin-top:10px">
          <button type="button" class="btn secondary small" data-copy="claude mcp add --transport http pulse ${escapeHtml(mcpUrl)}">Copy command</button>
        </div>
        <h3 style="font-size:15px;margin:18px 0 6px">In-Slack AI Assistant</h3>
        <p class="small" style="margin:0">Anyone in Slack can DM the <strong>@pulse</strong> bot directly or mention <code>@pulse</code> in a channel in plain English (e.g. <em>"What's due for FCB Academy this week?"</em> or <em>"Remind Omar about the Esqyre deck"</em>).</p>
      </section>
    </div>
    <section class="card">
      <div class="card-head">
        <div>
          <h2>Assignee AI Prompt Template (Downloadable File + Work Transcript)</h2>
          <span class="muted small">Each task also generates its own pre-filled prompt inside Task Details and Slack DMs (&ldquo;Get AI Work Prompt&rdquo;).</span>
        </div>
        <button type="button" class="btn secondary small" data-copy="${escapeHtml(templatePrompt)}">Copy Template</button>
      </div>
      <pre class="codebox" style="white-space:pre-wrap;max-height:280px;overflow-y:auto;margin-top:0">${escapeHtml(templatePrompt)}</pre>
    </section>
    <section class="card">
      <div class="card-head"><h2>Personal API Tokens (Optional for scripts / headless Claude)</h2></div>
      <form method="post" action="${basePath}/mcp/tokens/create" class="inline-form" style="margin-bottom:14px">
        <input type="text" name="label" required placeholder="Label e.g. My Laptop Claude Code" style="min-width:240px">
        <button type="submit" class="btn small">Generate Token</button>
      </form>
      <div class="table-wrap"><table class="stack">
        <thead><tr><th>Label</th><th>Prefix</th><th>Last used</th><th>Action</th></tr></thead>
        <tbody>${tokenRows || '<tr><td colspan="4" class="muted">No personal tokens issued.</td></tr>'}</tbody>
      </table></div>
    </section>`,
  };
}

export async function renderHealth(ctx: PageCtx): Promise<PageResult> {
  const { config, db, now } = ctx;
  const dayStart = getDayStartUtc(now, config.TZ);
  const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const monthStart = getMonthStartUtc(now, config.TZ);

  const [latestSweep, nudgesToday, errors24h, monthlyAi, events] = await Promise.all([
    getLatestSweepRun(db),
    countNudgesSentSince(db, dayStart),
    countErrorsSince(db, last24h),
    getMonthlyGeminiUsage(db, monthStart),
    listRecentAppEvents(db, 30),
  ]);

  const sweepAgeMin = latestSweep
    ? Math.round((now.getTime() - latestSweep.startedAt.getTime()) / 60_000)
    : null;

  const eventRows = events
    .map(
      (ev) => `<tr>
        <td data-label="Time" class="small num">${escapeHtml(ev.createdAt.toISOString().replace('T', ' ').slice(0, 19))}</td>
        <td data-label="Level"><span class="pill ${ev.level === 'error' ? 'pill-red' : ev.level === 'warn' ? 'pill-amber' : 'pill-gray'}">${escapeHtml(ev.level)}</span></td>
        <td data-label="Category"><code>${escapeHtml(ev.category)}</code></td>
        <td data-label="Message">${escapeHtml(ev.message)}</td>
      </tr>`,
    )
    .join('');

  const stat = (label: string, value: string, sub: string, alert = false): string =>
    `<div class="stat${alert ? ' alert' : ''}"><span class="label">${label}</span><span class="value">${value}</span><span class="sub">${sub}</span></div>`;

  return {
    title: 'Health',
    subtitle: 'Service health, keep-alive ping, Slack Socket Mode, and AI spend',
    body: `
    <div class="stats">
      ${stat('Last sweep', latestSweep ? escapeHtml(latestSweep.status.toUpperCase()) : 'None', sweepAgeMin !== null ? `${sweepAgeMin} min ago · ${latestSweep?.tasksSeen ?? 0} tasks` : 'No sweep yet', latestSweep?.status === 'error')}
      ${stat('Reminders today', String(nudgesToday), config.DRY_RUN ? 'Dry run: logged only' : config.TEST_ONLY_USER_ID ? `Self-test (${config.TEST_ONLY_USER_ID})` : 'Live in Slack')}
      ${stat('Errors, 24h', String(errors24h), `Slack ${ctx.socketHealth?.connected ? 'connected' : 'disconnected'} · ${ctx.socketHealth?.reconnectCount ?? 0} reconnects`, errors24h > 0)}
      ${stat('AI spend this month', `$${monthlyAi.estimatedCostUsd.toFixed(4)}`, `${monthlyAi.tokensIn.toLocaleString('en-US')} in · ${monthlyAi.tokensOut.toLocaleString('en-US')} out`)}
    </div>
    <section class="card card-sage">
      <div class="card-head"><h2>Deployment &amp; Security</h2></div>
      <p class="small" style="margin:0">Keep-alive monitor endpoint: <code>GET /ping</code> or <code>HEAD /ping</code> (2 bytes, no DB dependency). Authorized Google SSO domains: ${config.allowedEmailDomains.map((d) => `<code>@${escapeHtml(d)}</code>`).join(' ')}. Dashboard access policy: <strong>${config.DASHBOARD_MANAGER_ONLY ? 'Managers only (RBAC enforced)' : 'All allowed domain accounts'}</strong>.</p>
    </section>
    <section class="card">
      <div class="card-head"><h2>Recent events</h2></div>
      <div class="table-wrap"><table class="stack">
        <thead><tr><th>Time (UTC)</th><th>Level</th><th>Category</th><th>Message</th></tr></thead>
        <tbody>${eventRows || '<tr><td colspan="4" class="muted">Nothing logged yet.</td></tr>'}</tbody>
      </table></div>
    </section>`,
  };
}

export async function renderAi(ctx: PageCtx): Promise<PageResult> {
  const { basePath, config, query, ai } = ctx;
  if (!ai) {
    return {
      title: 'AI models',
      body: `<section class="card"><div class="empty">The AI layer is not available.</div></section>`,
    };
  }

  const settings = await ai.settings(true);
  const showAll = query.get('all') === '1';
  const [{ models, catalogError }, resolvedText, resolvedVision, resolvedAudio, budgetStatus] = await Promise.all([
    ai.availableModels({ costEfficientOnly: !showAll }),
    ai.resolveModel(settings, 'text').catch((e: unknown) => `unresolved (${e instanceof Error ? e.message : String(e)})`),
    ai.resolveModel(settings, 'vision').catch((e: unknown) => `unresolved (${e instanceof Error ? e.message : String(e)})`),
    ai.resolveModel(settings, 'audio').catch((e: unknown) => `unresolved (${e instanceof Error ? e.message : String(e)})`),
    checkAiBudget(ctx.db, config, settings, ctx.now),
  ]);
  const { guardrails, spend } = budgetStatus;
  const dailyPct =
    guardrails.dailyBudgetUsd > 0
      ? Math.min(100, Math.round((spend.todayUsd / guardrails.dailyBudgetUsd) * 100))
      : 0;
  const monthlyPct =
    guardrails.monthlyBudgetUsd > 0
      ? Math.min(100, Math.round((spend.monthUsd / guardrails.monthlyBudgetUsd) * 100))
      : 0;

  const byProvider = (p: 'gemini' | 'openrouter'): ModelOption[] => models.filter((m) => m.provider === p);

  const modelOptions = (selected: string, need: 'text' | 'vision' | 'audio'): string => {
    const groups = (['gemini', 'openrouter'] as const)
      .map((prov) => {
        const list = byProvider(prov).filter((m) =>
          need === 'vision' ? m.vision : need === 'audio' ? m.audio : true,
        );
        if (list.length === 0) return '';
        const opts = list
          .map(
            (m) =>
              `<option value="${escapeHtml(m.id)}"${m.id === selected ? ' selected' : ''}>${escapeHtml(m.label)} — in ${formatPricePerM(m.inPerM)} / out ${formatPricePerM(m.outPerM)}</option>`,
          )
          .join('');
        return `<optgroup label="${prov === 'gemini' ? 'Gemini (direct)' : 'OpenRouter'}">${opts}</optgroup>`;
      })
      .join('');
    const custom = selected && !models.some((m) => m.id === selected);
    return (
      `<option value=""${selected === '' ? ' selected' : ''}>Auto: cheapest model that can do it</option>` +
      groups +
      (custom
        ? `<optgroup label="Currently set"><option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option></optgroup>`
        : '')
    );
  };

  const engineOptions = PDF_ENGINES.map(
    (e) =>
      `<option value="${e}"${e === settings.pdfEngine ? ' selected' : ''}>${
        e === 'auto'
          ? 'Auto: the model reads the file, OCR only if it cannot (cheapest)'
          : e === 'native'
            ? 'Native: the model reads the file, billed as input tokens'
            : 'Mistral OCR: for scans, billed per page (most expensive)'
      }</option>`,
  ).join('');

  return {
    title: 'AI models',
    subtitle: 'Configure models, spend caps, and live voice harnesses',
    body: `
    <section class="card card-yellow">
      <div class="card-head">
        <h2>Two-Way Live Voice Agent</h2>
        <span class="pill ${config.GEMINI_API_KEY ? 'pill-green' : 'pill-amber'}">${config.GEMINI_API_KEY ? 'Ready' : 'Needs GEMINI_API_KEY'}</span>
      </div>
      <p class="small" style="margin:0">Live voice uses <code>${escapeHtml(config.GEMINI_LIVE_MODEL)}</code> with prebuilt voice <code>${escapeHtml(config.GEMINI_VOICE)}</code> over WebSocket <code>/v1/voice</code>. Harnesses: auto-disconnects after <strong>${guardrails.voiceIdleSeconds}s</strong> of silence (15s warning first), caps sessions at <strong>${guardrails.voiceMaxMinutes} min</strong> and <strong>${guardrails.voiceMaxToolsPerSession} tool calls</strong>, and pauses audio streaming during silence.</p>
    </section>
    <section class="card">
      <div class="card-head">
        <div>
          <h2>AI Budget &amp; Voice Harnesses</h2>
          <span class="muted small">Hard caps stop Voice (Mo), Chat, Task Drafting, and Proof Verification before exceeding your limit.</span>
        </div>
        <div class="group" style="display:flex;align-items:center;gap:8px">
          <span class="pill ${guardrails.paused ? 'pill-red' : budgetStatus.allowed ? 'pill-green' : 'pill-amber'}">${
            guardrails.paused
              ? 'AI PAUSED'
              : budgetStatus.allowed
                ? 'GUARDRAILS ACTIVE'
                : 'BUDGET CAP REACHED'
          }</span>
          <form method="post" action="${basePath}/ai/settings" style="margin:0">
            <input type="hidden" name="togglePause" value="${guardrails.paused ? '0' : '1'}">
            <button type="submit" class="btn ${guardrails.paused ? '' : 'danger'} small">${
              guardrails.paused ? 'Resume All AI' : 'Emergency Pause AI'
            }</button>
          </form>
        </div>
      </div>
      ${
        !budgetStatus.allowed && budgetStatus.reason
          ? `<div class="notice warn" role="status" style="margin-bottom:14px">${icon('alert')}<span>${escapeHtml(budgetStatus.reason)}</span></div>`
          : ''
      }
      <div class="stats" style="margin-bottom:12px">
        <div class="stat${guardrails.dailyBudgetUsd > 0 && spend.todayUsd >= guardrails.dailyBudgetUsd ? ' alert' : ''}">
          <span class="label">Today&apos;s AI spend</span>
          <span class="value">$${spend.todayUsd.toFixed(4)}</span>
          <span class="sub">${guardrails.dailyBudgetUsd > 0 ? `${dailyPct}% of $${guardrails.dailyBudgetUsd.toFixed(2)} daily cap` : 'Unlimited daily cap'}</span>
        </div>
        <div class="stat${guardrails.monthlyBudgetUsd > 0 && spend.monthUsd >= guardrails.monthlyBudgetUsd ? ' alert' : ''}">
          <span class="label">This month&apos;s AI spend</span>
          <span class="value">$${spend.monthUsd.toFixed(4)}</span>
          <span class="sub">${guardrails.monthlyBudgetUsd > 0 ? `${monthlyPct}% of $${guardrails.monthlyBudgetUsd.toFixed(2)} monthly cap` : 'Unlimited monthly cap'}</span>
        </div>
        <div class="stat">
          <span class="label">Voice (Mo) this month</span>
          <span class="value">$${spend.byKindMonth.voiceUsd.toFixed(4)}</span>
          <span class="sub">${guardrails.voiceIdleSeconds}s idle stop &middot; ${guardrails.voiceMaxMinutes}m max call</span>
        </div>
        <div class="stat">
          <span class="label">Drafts + Chat + Proofs</span>
          <span class="value">$${(spend.byKindMonth.draftUsd + spend.byKindMonth.chatUsd + spend.byKindMonth.verifyUsd + spend.byKindMonth.transcribeUsd).toFixed(4)}</span>
          <span class="sub">Draft $${spend.byKindMonth.draftUsd.toFixed(3)} &middot; Chat $${spend.byKindMonth.chatUsd.toFixed(3)} &middot; Proof $${spend.byKindMonth.verifyUsd.toFixed(3)}</span>
        </div>
      </div>
    </section>
    <section class="card">
      <div class="card-head">
        <h2>Provider, models &amp; limits</h2>
        <span class="pill ${settings.isDefault ? 'pill-gray' : 'pill-blue'}">${settings.isDefault ? 'Using env defaults' : 'Set from dashboard'}</span>
      </div>
      ${catalogError ? `<div class="notice warn" role="status">${icon('alert')}<span>OpenRouter catalog unavailable (${escapeHtml(catalogError)}). Gemini options still work.</span></div>` : ''}
      <form method="post" action="${basePath}/ai/settings" class="settings" data-busy>
        <label class="f">Provider
          <select name="provider">
            <option value="gemini"${settings.provider === 'gemini' ? ' selected' : ''}>Gemini (direct)</option>
            <option value="openrouter"${settings.provider === 'openrouter' ? ' selected' : ''}>OpenRouter (any model)</option>
          </select>
        </label>
        <label class="f">Text, elaboration &amp; links
          <select name="textModel">${modelOptions(settings.textModel, 'text')}</select>
          <span class="hint">Uses: ${escapeHtml(resolvedText)}</span>
        </label>
        <label class="f">Images and PDFs
          <select name="visionModel">${modelOptions(settings.visionModel, 'vision')}</select>
          <span class="hint">Uses: ${escapeHtml(resolvedVision)}</span>
        </label>
        <label class="f">Audio dictation
          <select name="audioModel">${modelOptions(settings.audioModel, 'audio')}</select>
          <span class="hint">Uses: ${escapeHtml(resolvedAudio)}</span>
        </label>
        <label class="f">PDF handling
          <select name="pdfEngine">${engineOptions}</select>
        </label>
        <label class="f">Longest answer, in tokens
          <input type="number" name="maxOutputTokens" min="50" max="8192" value="${settings.maxOutputTokens}">
        </label>
        <label class="f">Daily AI budget cap (USD)
          <input type="number" name="dailyBudgetUsd" min="0" max="10000" step="0.25" value="${guardrails.dailyBudgetUsd}">
          <span class="hint">Recommended: $2.00/day (0 = unlimited)</span>
        </label>
        <label class="f">Monthly AI budget cap (USD)
          <input type="number" name="monthlyBudgetUsd" min="0" max="100000" step="1" value="${guardrails.monthlyBudgetUsd}">
          <span class="hint">Recommended: $25.00/month (0 = unlimited)</span>
        </label>
        <label class="f">Voice silence auto-stop (seconds)
          <input type="number" name="voiceIdleSeconds" min="15" max="3600" step="15" value="${guardrails.voiceIdleSeconds}">
          <span class="hint">Warns 15s early and closes if user leaves Mo open</span>
        </label>
        <label class="f">Voice max session length (minutes)
          <input type="number" name="voiceMaxMinutes" min="1" max="120" step="1" value="${guardrails.voiceMaxMinutes}">
          <span class="hint">Hard cap per live audio connection</span>
        </label>
        <label class="f" style="display:flex;flex-direction:row;align-items:center;gap:8px;padding-top:20px">
          <input type="checkbox" name="aiPaused" value="1"${guardrails.paused ? ' checked' : ''} style="width:auto">
          <span>Pause all AI agents immediately</span>
        </label>
        <div class="inline-form">
          <button class="btn" type="submit">Save</button>
          <a class="btn quiet" href="${basePath}?tab=ai&amp;all=${showAll ? '0' : '1'}">${showAll ? 'Only cost-efficient models' : 'Show every model'}</a>
        </div>
      </form>
      <p class="muted small" style="margin-bottom:0">${models.length} model${models.length === 1 ? '' : 's'} listed.</p>
    </section>`,
  };
}

import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import { listOpenBlockedEpisodes } from '../db/repositories/blocked.js';
import { countNudgesSentSince, getNudgeSummariesForTasks } from '../db/repositories/nudges.js';
import { listPeopleWithLoad } from '../db/repositories/people.js';
import { listPendingReviewQueue } from '../db/repositories/proofs.js';
import { listCompletedTasksHistory, listOpenTasks } from '../db/repositories/tasks.js';
import {
  countErrorsSince,
  getLatestSweepRun,
  listRecentAppEvents,
} from '../db/repositories/telemetry.js';
import { getMonthlyGeminiUsage, listAuditVerdicts } from '../db/repositories/verdicts.js';
import {
  countWorkdaysBetween,
  getDayStartUtc,
  getLocalParts,
  getMonthStartUtc,
} from '../engine/dates.js';
import { computeTargetRung } from '../engine/ladder.js';
import type { AiRouter } from '../ai/router.js';
import { formatPricePerM, type ModelOption } from '../ai/types.js';
import { PDF_ENGINES } from '../ai/types.js';
import type { SocketHealthState } from '../slack/app.js';

export type DashboardTab =
  | 'board'
  | 'review'
  | 'history'
  | 'audit'
  | 'people'
  | 'health'
  | 'ai';

export function escapeHtml(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeExternalHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Mitigate spreadsheet formula injection when exported to Excel/Sheets
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export async function renderAuditCsv(db: SqlExecutor): Promise<string> {
  const entries = await listAuditVerdicts(db, 5000);
  const headers = [
    'verdict_id',
    'decided_at',
    'task_id',
    'task_title',
    'proof_id',
    'proof_kind',
    'slack_file_id',
    'sha256',
    'proof_url',
    'tier',
    'outcome',
    'meets_criteria',
    'confidence',
    'model',
    'tokens_in',
    'tokens_out',
    'estimated_cost_usd',
    'human_override',
    'overridden_by',
    'summary',
    'reasoning',
    'missing',
  ];

  const lines = [headers.join(',')];
  for (const e of entries) {
    lines.push(
      [
        e.id,
        e.decidedAt.toISOString(),
        e.taskId,
        e.taskTitle,
        e.proofId,
        e.proofKind,
        e.slackFileId,
        e.sha256,
        e.proofUrl,
        e.tier,
        e.outcome,
        e.meetsCriteria,
        e.confidence,
        e.model,
        e.tokensIn,
        e.tokensOut,
        e.estimatedCostUsd,
        e.humanOverride,
        e.overriddenBy,
        e.summary,
        e.reasoning,
        e.missing,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

function statusPillClass(status: string): string {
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

export async function renderDashboardHtml(deps: {
  config: AppConfig;
  db: SqlExecutor;
  token: string;
  tab: DashboardTab;
  query: URLSearchParams;
  ai?: AiRouter;
  socketHealth?: SocketHealthState;
  now?: Date;
}): Promise<string> {
  const now = deps.now ?? new Date();
  const { config, db, token, tab, query } = deps;
  const todayIso = getLocalParts(now, config.TZ).dateIso;
  const basePath = `/d/${encodeURIComponent(token)}`;

  const [reviewQueue, openTasks] = await Promise.all([
    listPendingReviewQueue(db),
    listOpenTasks(db),
  ]);

  const overdueCount = openTasks.filter((t) => t.dueDate && t.dueDate < todayIso).length;

  let bodyHtml = '';

  if (tab === 'board') {
    const blockedEpisodes = await listOpenBlockedEpisodes(db);
    const people = await listPeopleWithLoad(db, todayIso);
    const peopleById = new Map(people.map((p) => [p.slackUserId, p]));
    const nudgeMap = await getNudgeSummariesForTasks(
      db,
      openTasks.map((t) => ({ slackItemId: t.slackItemId, dueDate: t.dueDate })),
    );

    const groups = new Map<string, typeof openTasks>();
    for (const task of openTasks) {
      const key = task.ownerSlackId ?? 'UNASSIGNED';
      const arr = groups.get(key) ?? [];
      arr.push(task);
      groups.set(key, arr);
    }

    // Blocked work is the easiest thing to lose track of: it is off the due-date
    // ladder, so it needs somewhere visible that shows how long it has been stuck.
    let blockedCard = '';
    if (blockedEpisodes.length > 0) {
      const taskById = new Map(openTasks.map((t) => [t.slackItemId, t]));
      const rows = blockedEpisodes
        .map((ep) => {
          const task = taskById.get(ep.taskId);
          if (!task) return '';
          const since = getLocalParts(ep.blockedAt, config.TZ).dateIso;
          const days = countWorkdaysBetween(since, todayIso, config.TZ);
          const stale = days >= 10;
          return `<tr class="${stale ? 'row-overdue' : ''}">
            <td>${escapeHtml(task.title)}</td>
            <td>${task.ownerSlackId ? escapeHtml(task.ownerSlackId) : '<span class="muted">unassigned</span>'}</td>
            <td>${escapeHtml(since)}<div class="small muted">${days} working day${days === 1 ? '' : 's'}</div></td>
            <td>${escapeHtml(ep.reason ?? '')}</td>
            <td>${ep.checkinCount}</td>
            <td>${escapeHtml(ep.nextCheckinDate)}</td>
            <td>${
              ep.managerNotifiedAt
                ? '<span class="pill pill-red">raised</span>'
                : '<span class="pill pill-gray">owner only</span>'
            }</td>
          </tr>`;
        })
        .filter(Boolean)
        .join('');

      if (rows) {
        blockedCard = `
          <section class="card">
            <div class="card-head">
              <h3>Blocked</h3>
              <span class="small muted">Off the due-date ladder; checked back on every ${config.BLOCKED_CHECKIN_WORKDAYS} working days</span>
            </div>
            <table>
              <thead><tr><th>Task</th><th>Owner</th><th>Blocked since</th><th>Reason</th><th>Check-ins</th><th>Next check-in</th><th>Manager</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </section>`;
      }
    }

    if (groups.size === 0) {
      bodyHtml = `${blockedCard}<div class="card empty">No open tasks right now.</div>`;
    } else {
      const cards: string[] = [];
      for (const [ownerId, tasks] of groups.entries()) {
        const person = ownerId === 'UNASSIGNED' ? null : peopleById.get(ownerId);
        const ownerLabel =
          ownerId === 'UNASSIGNED'
            ? 'Unassigned'
            : person
              ? `${person.displayName} (${ownerId})`
              : ownerId;
        const leaveBadge =
          person?.onLeaveUntil && todayIso <= person.onLeaveUntil
            ? `<span class="pill pill-amber">On leave until ${escapeHtml(person.onLeaveUntil)}</span>`
            : '';

        const rows = tasks
          .map((t) => {
            const isOverdue = Boolean(t.dueDate && t.dueDate < todayIso && t.status !== 'Done');
            const summary = nudgeMap.get(t.slackItemId);
            const currentRung = t.dueDate ? computeTargetRung(t.dueDate, now, config.TZ) : 0;
            return `
              <tr class="${isOverdue ? 'row-overdue' : ''}">
                <td>
                  <strong>${escapeHtml(t.title)}</strong>
                  ${t.doneWhen ? `<div class="muted small">Done when: ${escapeHtml(t.doneWhen)}</div>` : ''}
                </td>
                <td>${escapeHtml(t.dueDate ?? '—')} ${isOverdue ? '<span class="pill pill-red">Overdue</span>' : ''}</td>
                <td><span class="pill ${statusPillClass(t.status)}">${escapeHtml(t.status)}</span></td>
                <td>Rung ${Math.max(summary?.highestRungSent ?? 0, currentRung)}</td>
                <td>${summary?.totalNudgesSent ?? 0}</td>
              </tr>`;
          })
          .join('');

        cards.push(`
          <section class="card">
            <div class="card-head">
              <h3>${escapeHtml(ownerLabel)} ${leaveBadge}</h3>
              <span class="muted">${tasks.length} open</span>
            </div>
            <table>
              <thead>
                <tr><th>Task</th><th>Due</th><th>Status</th><th>Rung</th><th>Nudges</th></tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </section>
        `);
      }
      bodyHtml = blockedCard + cards.join('');
    }
  } else if (tab === 'review') {
    if (reviewQueue.length === 0) {
      bodyHtml = `<div class="card empty">Review queue is clear — no submissions waiting on a human decision.</div>`;
    } else {
      bodyHtml = reviewQueue
        .map((item) => {
          const safeLink = safeExternalHref(item.proofUrl);
          const evidenceLine = safeLink
            ? `<a href="${escapeHtml(safeLink)}" target="_blank" rel="noreferrer">Open submitted link</a>`
            : item.slackFileId
              ? `Slack file: <code>${escapeHtml(item.originalFilename ?? item.slackFileId)}</code> (${escapeHtml(item.slackFileId)})`
              : 'Self-declared (no attachment/link)';

          return `
            <article class="card">
              <div class="card-head">
                <div>
                  <h3>${escapeHtml(item.taskTitle)}</h3>
                  <div class="muted small">Owner: ${escapeHtml(item.ownerName ?? item.ownerSlackId ?? 'Unassigned')} · Submitted by ${escapeHtml(item.submittedBy)} · ${escapeHtml(item.submittedAt.toISOString())}</div>
                </div>
                <span class="pill ${statusPillClass(item.verdictOutcome)}">${escapeHtml(item.verdictOutcome)} (${item.confidence !== null ? `${Math.round(item.confidence * 100)}%` : 'N/A'})</span>
              </div>
              <p><strong>Done when:</strong> ${escapeHtml(item.doneWhen ?? 'Not specified')}</p>
              <p><strong>AI summary:</strong> ${escapeHtml(item.summary)}</p>
              ${item.missing ? `<p><strong>Missing / unclear:</strong> ${escapeHtml(item.missing)}</p>` : ''}
              <p><strong>Evidence:</strong> ${evidenceLine}</p>
              <div class="review-actions">
                <form method="post" action="${basePath}/review/approve">
                  <input type="hidden" name="proofId" value="${item.proofId}" />
                  <button type="submit" class="btn btn-primary">Approve &amp; close</button>
                </form>
                <form method="post" action="${basePath}/review/send-back" class="inline-form">
                  <input type="hidden" name="proofId" value="${item.proofId}" />
                  <input type="text" name="note" required placeholder="Feedback note for owner..." class="input-inline" />
                  <button type="submit" class="btn btn-danger">Send back</button>
                </form>
              </div>
            </article>
          `;
        })
        .join('');
    }
  } else if (tab === 'history') {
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
          `<option value="${escapeHtml(p.slackUserId)}" ${ownerFilter === p.slackUserId ? 'selected' : ''}>${escapeHtml(p.displayName)}</option>`,
      )
      .join('');

    const rows = history
      .map((h) => {
        const safeUrl = safeExternalHref(h.proofLink);
        return `
          <tr>
            <td><strong>${escapeHtml(h.title)}</strong></td>
            <td>${escapeHtml(h.ownerName ?? h.ownerSlackId ?? 'Unassigned')}</td>
            <td>${escapeHtml(h.dueDate ?? '—')}</td>
            <td>${escapeHtml(h.verdictTier ?? '—')} ${h.humanOverride ? '<span class="pill pill-blue">Human</span>' : ''}</td>
            <td>${escapeHtml(h.verdictSummary ?? '—')}</td>
            <td>${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noreferrer">Link</a>` : '—'}</td>
            <td>${h.decidedAt ? escapeHtml(h.decidedAt.toISOString().slice(0, 10)) : '—'}</td>
          </tr>
        `;
      })
      .join('');

    bodyHtml = `
      <section class="card">
        <form method="get" action="${basePath}" class="filter-bar">
          <input type="hidden" name="tab" value="history" />
          <label>Owner <select name="owner"><option value="">All</option>${ownerOptions}</select></label>
          <label>From <input type="date" name="from" value="${escapeHtml(fromFilter)}" /></label>
          <label>To <input type="date" name="to" value="${escapeHtml(toFilter)}" /></label>
          <button type="submit" class="btn">Filter</button>
        </form>
        <table>
          <thead>
            <tr><th>Task</th><th>Owner</th><th>Due</th><th>Tier</th><th>Summary</th><th>Link</th><th>Closed</th></tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="7" class="muted">No completed tasks matched.</td></tr>'}</tbody>
        </table>
      </section>
    `;
  } else if (tab === 'audit') {
    const entries = await listAuditVerdicts(db, 200);
    const rows = entries
      .map((e) => {
        const safeUrl = safeExternalHref(e.proofUrl);
        const ref = safeUrl
          ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noreferrer">URL</a>`
          : e.slackFileId
            ? `<code>${escapeHtml(e.slackFileId)}</code>`
            : 'declared';
        return `
          <tr>
            <td class="small">${escapeHtml(e.decidedAt.toISOString().replace('T', ' ').slice(0, 19))}</td>
            <td><strong>${escapeHtml(e.taskTitle)}</strong><div class="muted small">Verdict #${e.id} · Proof #${e.proofId}</div></td>
            <td><span class="pill ${statusPillClass(e.outcome)}">${escapeHtml(e.outcome)}</span><div class="muted small">${escapeHtml(e.tier)}</div></td>
            <td>${escapeHtml(e.model ?? '—')}<div class="muted small">${e.tokensIn}+${e.tokensOut} tok</div></td>
            <td>${escapeHtml(e.summary)}<div class="muted small">${escapeHtml(e.reasoning)}</div></td>
            <td>${ref}${e.sha256 ? `<div class="muted small">sha256:${escapeHtml(e.sha256.slice(0, 12))}…</div>` : ''}</td>
            <td>${e.humanOverride ? `Yes (${escapeHtml(e.overriddenBy ?? '')})` : 'No'}</td>
          </tr>
        `;
      })
      .join('');

    bodyHtml = `
      <section class="card">
        <div class="card-head">
          <h3>Append-only Verdicts Audit Log</h3>
          <a href="${basePath}/audit.csv" class="btn btn-primary">Export CSV</a>
        </div>
        <table>
          <thead>
            <tr><th>Timestamp (UTC)</th><th>Task</th><th>Verdict</th><th>Model / Tokens</th><th>Summary &amp; Reasoning</th><th>Evidence</th><th>Override</th></tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="7" class="muted">No verdicts recorded yet.</td></tr>'}</tbody>
        </table>
      </section>
    `;
  } else if (tab === 'people') {
    const people = await listPeopleWithLoad(db, todayIso);
    const rows = people
      .map((p) => {
        const onLeave = Boolean(p.onLeaveUntil && todayIso <= p.onLeaveUntil);
        return `
          <tr>
            <td><strong>${escapeHtml(p.displayName)}</strong><div class="muted small">${escapeHtml(p.slackUserId)}</div></td>
            <td>${p.openTaskCount}</td>
            <td>${p.overdueTaskCount > 0 ? `<span class="pill pill-red">${p.overdueTaskCount}</span>` : '0'}</td>
            <td>${onLeave ? `<span class="pill pill-amber">Leave until ${escapeHtml(p.onLeaveUntil)}</span>` : '<span class="pill pill-green">Active</span>'}</td>
            <td>
              <form method="post" action="${basePath}/people/leave" class="inline-form">
                <input type="hidden" name="userId" value="${escapeHtml(p.slackUserId)}" />
                <input type="date" name="untilDate" value="${escapeHtml(p.onLeaveUntil ?? '')}" />
                <button type="submit" class="btn">Save leave</button>
                ${onLeave ? `<button type="submit" name="clear" value="1" class="btn">Resume</button>` : ''}
              </form>
            </td>
          </tr>
        `;
      })
      .join('');

    bodyHtml = `
      <section class="card">
        <div class="card-head">
          <h3>Team Load &amp; Leave Toggles</h3>
          <span class="muted">${people.length} active workspace members</span>
        </div>
        <table>
          <thead>
            <tr><th>Person</th><th>Open tasks</th><th>Overdue</th><th>Status</th><th>On-leave window</th></tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="5" class="muted">No people synced yet.</td></tr>'}</tbody>
        </table>
      </section>
    `;
  } else if (tab === 'health') {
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
        (ev) => `
        <tr>
          <td class="small">${escapeHtml(ev.createdAt.toISOString().replace('T', ' ').slice(0, 19))}</td>
          <td><span class="pill ${ev.level === 'error' ? 'pill-red' : ev.level === 'warn' ? 'pill-amber' : 'pill-gray'}">${escapeHtml(ev.level)}</span></td>
          <td><code>${escapeHtml(ev.category)}</code></td>
          <td>${escapeHtml(ev.message)}</td>
        </tr>
      `,
      )
      .join('');

    bodyHtml = `
      <section class="stats-grid">
        <div class="stat card">
          <div class="muted small">Last Sweep</div>
          <div class="stat-val">${latestSweep ? escapeHtml(latestSweep.status.toUpperCase()) : 'NONE'}</div>
          <div class="muted small">${sweepAgeMin !== null ? `${sweepAgeMin} min ago (${latestSweep?.tasksSeen ?? 0} seen)` : 'No sweep run yet'}</div>
        </div>
        <div class="stat card">
          <div class="muted small">Nudges Sent Today</div>
          <div class="stat-val">${nudgesToday}</div>
          <div class="muted small">Mode: ${config.DRY_RUN ? 'DRY_RUN' : 'LIVE'}</div>
        </div>
        <div class="stat card">
          <div class="muted small">Errors (24h)</div>
          <div class="stat-val">${errors24h}</div>
          <div class="muted small">Socket: ${deps.socketHealth?.connected ? 'Connected' : 'Disconnected'} (reconnects: ${deps.socketHealth?.reconnectCount ?? 0})</div>
        </div>
        <div class="stat card">
          <div class="muted small">Month AI Spend</div>
          <div class="stat-val">$${monthlyAi.estimatedCostUsd.toFixed(4)}</div>
          <div class="muted small">${monthlyAi.tokensIn.toLocaleString()} in / ${monthlyAi.tokensOut.toLocaleString()} out</div>
        </div>
      </section>
      <section class="card">
        <div class="card-head"><h3>Recent Service Events</h3></div>
        <table>
          <thead><tr><th>Time (UTC)</th><th>Level</th><th>Category</th><th>Message</th></tr></thead>
          <tbody>${eventRows || '<tr><td colspan="4" class="muted">No events logged yet.</td></tr>'}</tbody>
        </table>
      </section>
    `;
  }

  if (tab === 'ai') {
    if (!deps.ai) {
      bodyHtml = `<section class="card"><div class="empty">AI router unavailable.</div></section>`;
    } else {
      const settings = await deps.ai.settings(true);
      const showAll = query.get('all') === '1';
      const { models, catalogError } = await deps.ai.availableModels({
        costEfficientOnly: !showAll,
      });

      const resolvedText = await deps.ai
        .resolveModel(settings, 'text')
        .catch((e: unknown) => `unresolved (${e instanceof Error ? e.message : String(e)})`);
      const resolvedVision = await deps.ai
        .resolveModel(settings, 'vision')
        .catch((e: unknown) => `unresolved (${e instanceof Error ? e.message : String(e)})`);

      const byProvider = (p: 'gemini' | 'openrouter'): ModelOption[] =>
        models.filter((m) => m.provider === p);

      const modelOptions = (selected: string, visionOnly: boolean): string => {
        const groups = (['gemini', 'openrouter'] as const)
          .map((prov) => {
            const list = byProvider(prov).filter((m) => (visionOnly ? m.vision : true));
            if (list.length === 0) return '';
            const opts = list
              .map(
                (m) =>
                  `<option value="${escapeHtml(m.id)}" ${m.id === selected ? 'selected' : ''}>` +
                  `${escapeHtml(m.label)} — in ${formatPricePerM(m.inPerM)} / out ${formatPricePerM(
                    m.outPerM,
                  )}${m.vision ? ' · vision' : ''}</option>`,
              )
              .join('');
            return `<optgroup label="${prov === 'gemini' ? 'Gemini (direct)' : 'OpenRouter'}">${opts}</optgroup>`;
          })
          .join('');

        const customSelected = selected && !models.some((m) => m.id === selected);
        return (
          `<option value="" ${selected === '' ? 'selected' : ''}>Auto — cheapest capable model</option>` +
          groups +
          (customSelected
            ? `<optgroup label="Currently set (not in list)"><option value="${escapeHtml(
                selected,
              )}" selected>${escapeHtml(selected)}</option></optgroup>`
            : '')
        );
      };

      const engineOptions = PDF_ENGINES.map(
        (e) =>
          `<option value="${e}" ${e === settings.pdfEngine ? 'selected' : ''}>${
            e === 'auto'
              ? 'Auto — model native first, OCR only if it cannot read files (cheapest)'
              : e === 'native'
                ? 'Native — model reads the file itself, billed as input tokens'
                : 'Mistral OCR — for scans; billed per page, most expensive'
          }</option>`,
      ).join('');

      bodyHtml = `
        <section class="card">
          <div class="card-head">
            <h3>AI Provider &amp; Models</h3>
            <span class="pill ${settings.isDefault ? 'pill-gray' : 'pill-blue'}">${
              settings.isDefault ? 'using env defaults' : 'set from dashboard'
            }</span>
          </div>
          <p class="small muted">
            Pulse is model-agnostic: any model that returns schema-constrained JSON can assess proof,
            and a model is only handed an image or scanned PDF if it can read one. Changes apply to the
            next submission &mdash; no redeploy. Verdicts already recorded keep the model that decided them.
          </p>
          ${
            catalogError
              ? `<p class="small" style="color:var(--amber)">OpenRouter catalog unavailable (${escapeHtml(
                  catalogError,
                )}). Gemini options and any model id you have already set still work.</p>`
              : ''
          }
          <form method="post" action="${basePath}/ai/settings" class="ai-form">
            <label>Provider
              <select name="provider">
                <option value="gemini" ${settings.provider === 'gemini' ? 'selected' : ''}>Gemini (direct)</option>
                <option value="openrouter" ${settings.provider === 'openrouter' ? 'selected' : ''}>OpenRouter (any model)</option>
              </select>
            </label>
            <label>Text &amp; link model
              <select name="textModel">${modelOptions(settings.textModel, false)}</select>
              <span class="small muted">Resolves to: ${escapeHtml(resolvedText)}</span>
            </label>
            <label>Image &amp; PDF model <span class="small muted">(vision required)</span>
              <select name="visionModel">${modelOptions(settings.visionModel, true)}</select>
              <span class="small muted">Resolves to: ${escapeHtml(resolvedVision)}</span>
            </label>
            <label>PDF handling
              <select name="pdfEngine">${engineOptions}</select>
            </label>
            <label>Max output tokens
              <input class="input-inline" type="number" name="maxOutputTokens" min="50" max="4000"
                     value="${settings.maxOutputTokens}" />
              <span class="small muted">Keep low: the summary should be 2&ndash;3 sentences.</span>
            </label>
            <div class="review-actions">
              <button class="btn btn-primary" type="submit">Save</button>
              <a class="btn" href="${basePath}?tab=ai&amp;all=${showAll ? '0' : '1'}">${
                showAll ? 'Show cost-efficient models only' : 'Show all models, including costly ones'
              }</a>
            </div>
          </form>
          <p class="small muted">
            ${models.length} model${models.length === 1 ? '' : 's'} listed${
              showAll ? '' : ` at or under ${formatPricePerM(1)} input`
            }. Last changed: ${
              settings.updatedAt
                ? `${escapeHtml(settings.updatedAt.toISOString())}${
                    settings.updatedBy ? ` by ${escapeHtml(settings.updatedBy)}` : ''
                  }`
                : 'never'
            }.
          </p>
        </section>
      `;
    }
  }

  const navLink = (key: DashboardTab, label: string, badge?: number) =>
    `<a href="${basePath}?tab=${key}" class="nav-tab ${tab === key ? 'active' : ''}">${label}${badge ? ` <span class="badge">${badge}</span>` : ''}</a>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Project Pulse Dashboard</title>
  <style>
    :root { --bg:#f6f7f9; --card:#fff; --ink:#14181f; --muted:#5f6b7a; --line:#e3e7ee; --accent:#0b5fff; --green:#137333; --amber:#b06000; --red:#c5221f; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--ink); line-height:1.45; }
    header { background:#111827; color:#fff; padding:16px 24px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; }
    header h1 { margin:0; font-size:18px; }
    .mode-tag { font-size:12px; padding:3px 8px; border-radius:999px; background:#374151; }
    nav { background:#fff; border-bottom:1px solid var(--line); padding:0 24px; display:flex; flex-wrap:wrap; gap:6px; }
    .nav-tab { padding:12px 14px; text-decoration:none; color:var(--muted); font-weight:500; border-bottom:2px solid transparent; font-size:14px; }
    .nav-tab.active { color:var(--accent); border-bottom-color:var(--accent); }
    .badge { background:var(--red); color:#fff; border-radius:999px; padding:1px 6px; font-size:11px; margin-left:4px; }
    main { max-width:1160px; margin:22px auto; padding:0 18px; display:flex; flex-direction:column; gap:16px; }
    .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px; overflow-x:auto; }
    .card-head { display:flex; align-items:center; justify-content:space-between; margin-bottom:10px; gap:12px; }
    .card-head h3 { margin:0; font-size:16px; }
    .empty { color:var(--muted); text-align:center; padding:36px; }
    table { width:100%; border-collapse:collapse; font-size:14px; }
    th, td { text-align:left; padding:9px 10px; border-top:1px solid var(--line); vertical-align:top; }
    th { border-top:none; color:var(--muted); font-weight:600; font-size:12px; text-transform:uppercase; letter-spacing:.03em; }
    .row-overdue { background:#fff8f7; }
    .muted { color:var(--muted); }
    .small { font-size:12px; }
    .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:12px; font-weight:600; }
    .pill-green { background:#e6f4ea; color:var(--green); }
    .pill-amber { background:#fef7e0; color:var(--amber); }
    .pill-red { background:#fce8e6; color:var(--red); }
    .pill-blue { background:#e8f0fe; color:#1967d2; }
    .pill-gray { background:#eef1f5; color:#4b5563; }
    .btn { padding:7px 12px; border:1px solid var(--line); border-radius:6px; background:#fff; color:var(--ink); cursor:pointer; font-size:13px; text-decoration:none; display:inline-block; }
    .btn-primary { background:var(--accent); border-color:var(--accent); color:#fff; }
    .btn-danger { background:var(--red); border-color:var(--red); color:#fff; }
    .review-actions { display:flex; flex-wrap:wrap; gap:10px; margin-top:12px; align-items:center; }
    .inline-form { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
    .input-inline { padding:6px 10px; border:1px solid var(--line); border-radius:6px; min-width:240px; }
    .filter-bar { display:flex; flex-wrap:wrap; gap:12px; align-items:center; margin-bottom:14px; }
    .filter-bar input, .filter-bar select { padding:5px 8px; border:1px solid var(--line); border-radius:6px; }
    .stats-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:14px; }
    .stat-val { font-size:24px; font-weight:700; margin:4px 0; }
    .ai-form { display:flex; flex-direction:column; gap:14px; max-width:720px; }
    .ai-form label { display:flex; flex-direction:column; gap:4px; font-size:13px; font-weight:600; }
    .ai-form select { padding:7px 10px; border:1px solid var(--line); border-radius:6px; font-size:13px; }
    .ai-form .muted { font-weight:400; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>Project Pulse</h1>
      <div class="small muted" style="color:#9ca3af">Timezone: ${escapeHtml(config.TZ)} · Date: ${escapeHtml(todayIso)} · Open: ${openTasks.length} · Overdue: ${overdueCount}</div>
    </div>
    <span class="mode-tag">${config.DRY_RUN ? 'DRY RUN MODE' : 'LIVE MODE'}</span>
  </header>
  <nav>
    ${navLink('board', 'Live Board')}
    ${navLink('review', 'Review Queue', reviewQueue.length)}
    ${navLink('history', 'History')}
    ${navLink('audit', 'Audit Log')}
    ${navLink('people', 'People')}
    ${navLink('health', 'Health')}
    ${navLink('ai', 'AI Models')}
  </nav>
  <main>
    ${bodyHtml}
  </main>
</body>
</html>`;
}

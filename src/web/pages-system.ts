import { formatPricePerM, PDF_ENGINES, type ModelOption } from '../ai/types.js';
import { countNudgesSentSince } from '../db/repositories/nudges.js';
import { listPeopleWithLoad } from '../db/repositories/people.js';
import {
  countErrorsSince,
  getLatestSweepRun,
  listRecentAppEvents,
} from '../db/repositories/telemetry.js';
import { getMonthlyGeminiUsage, listAuditVerdicts } from '../db/repositories/verdicts.js';
import { getDayStartUtc, getMonthStartUtc } from '../engine/dates.js';
import type { PageCtx, PageResult } from './layout.js';
import { avatar, escapeHtml, icon, shortDate } from './theme.js';
import { safeExternalHref, statusPillClass } from './pages-work.js';

export async function renderAudit(ctx: PageCtx): Promise<PageResult> {
  const entries = await listAuditVerdicts(ctx.db, 200);
  const rows = entries
    .map((e) => {
      const safeUrl = safeExternalHref(e.proofUrl);
      const ref = safeUrl
        ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noreferrer noopener">Open link</a>`
        : e.slackFileId
          ? `<code>${escapeHtml(e.slackFileId)}</code>`
          : 'Self-declared';
      return `<tr>
        <td data-label="When" class="small num">${escapeHtml(e.decidedAt.toISOString().replace('T', ' ').slice(0, 16))}</td>
        <td data-label="Task"><div class="title">${escapeHtml(e.taskTitle)}</div><div class="sub">Verdict #${e.id} · proof #${e.proofId}</div></td>
        <td data-label="Verdict"><span class="pill ${statusPillClass(e.outcome)}">${escapeHtml(e.outcome.replace('_', ' '))}</span><div class="sub">${escapeHtml(e.tier)}</div></td>
        <td data-label="Model">${escapeHtml(e.model ?? '—')}<div class="sub">${e.tokensIn} in · ${e.tokensOut} out</div></td>
        <td data-label="Reasoning">${escapeHtml(e.summary)}<div class="sub">${escapeHtml(e.reasoning)}</div></td>
        <td data-label="Evidence">${ref}${e.sha256 ? `<div class="sub">sha256 ${escapeHtml(e.sha256.slice(0, 12))}…</div>` : ''}</td>
        <td data-label="Human">${e.humanOverride ? `Yes (${escapeHtml(e.overriddenBy ?? '')})` : 'No'}</td>
      </tr>`;
    })
    .join('');

  return {
    title: 'Audit log',
    subtitle: 'Every decision, with the evidence and the model behind it. Entries are never edited.',
    actions: `<a class="btn secondary" href="${ctx.basePath}/audit.csv">${icon('download', 16)}<span>Export CSV</span></a>`,
    body: `
    <section class="card">
      <div class="table-wrap"><table class="stack">
        <thead><tr><th>When (UTC)</th><th>Task</th><th>Verdict</th><th>Model</th><th>Reasoning</th><th>Evidence</th><th>Human</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7" class="muted">No decisions recorded yet.</td></tr>'}</tbody>
      </table></div>
    </section>`,
  };
}

export async function renderPeople(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, todayIso } = ctx;
  const people = await listPeopleWithLoad(db, todayIso);
  const rows = people
    .map((p) => {
      const onLeave = Boolean(p.onLeaveUntil && todayIso <= p.onLeaveUntil);
      return `<tr>
        <td data-label="Person"><span class="who">${avatar(p.displayName, p.slackUserId)}<span><span class="title">${escapeHtml(p.displayName)}</span></span></span></td>
        <td data-label="Open" class="num">${p.openTaskCount}</td>
        <td data-label="Overdue" class="num">${p.overdueTaskCount > 0 ? `<span class="pill pill-red">${p.overdueTaskCount}</span>` : '0'}</td>
        <td data-label="Status">${
          onLeave
            ? `<span class="pill pill-amber">Leave until ${escapeHtml(shortDate(p.onLeaveUntil!))}</span>`
            : '<span class="pill pill-green">Active</span>'
        }</td>
        <td data-label="On leave until">
          <form method="post" action="${basePath}/people/leave" class="inline-form">
            <input type="hidden" name="userId" value="${escapeHtml(p.slackUserId)}">
            <input type="date" name="untilDate" value="${escapeHtml(p.onLeaveUntil ?? '')}" aria-label="Leave ends for ${escapeHtml(p.displayName)}">
            <button type="submit" class="btn secondary small">Save</button>
            ${onLeave ? '<button type="submit" name="clear" value="1" class="btn quiet small">Resume</button>' : ''}
          </form>
        </td>
      </tr>`;
    })
    .join('');

  return {
    title: 'People',
    subtitle: `${people.length} active team members. Nobody on leave gets reminders.`,
    body: `
    <section class="card">
      <div class="table-wrap"><table class="stack">
        <thead><tr><th>Person</th><th>Open</th><th>Overdue</th><th>Status</th><th>On leave until</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="muted">No people synced yet. They appear after the first sweep.</td></tr>'}</tbody>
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
    subtitle: 'Is Pulse running, and what is it costing',
    body: `
    <div class="stats">
      ${stat('Last sweep', latestSweep ? escapeHtml(latestSweep.status.toUpperCase()) : 'None', sweepAgeMin !== null ? `${sweepAgeMin} min ago · ${latestSweep?.tasksSeen ?? 0} tasks seen` : 'No sweep has run yet', latestSweep?.status === 'error')}
      ${stat('Reminders today', String(nudgesToday), config.DRY_RUN ? 'Dry run: logged only' : 'Sent in Slack')}
      ${stat('Errors, 24h', String(errors24h), `Slack ${ctx.socketHealth?.connected ? 'connected' : 'disconnected'} · ${ctx.socketHealth?.reconnectCount ?? 0} reconnects`, errors24h > 0)}
      ${stat('AI spend this month', `$${monthlyAi.estimatedCostUsd.toFixed(4)}`, `${monthlyAi.tokensIn.toLocaleString('en-US')} in · ${monthlyAi.tokensOut.toLocaleString('en-US')} out`)}
    </div>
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
  const { basePath, query, ai } = ctx;
  if (!ai) {
    return {
      title: 'AI models',
      body: `<section class="card"><div class="empty">The AI layer is not available.</div></section>`,
    };
  }

  const settings = await ai.settings(true);
  const showAll = query.get('all') === '1';
  const [{ models, catalogError }, resolvedText, resolvedVision, resolvedAudio] = await Promise.all([
    ai.availableModels({ costEfficientOnly: !showAll }),
    ai.resolveModel(settings, 'text').catch((e: unknown) => `unresolved (${e instanceof Error ? e.message : String(e)})`),
    ai.resolveModel(settings, 'vision').catch((e: unknown) => `unresolved (${e instanceof Error ? e.message : String(e)})`),
    ai.resolveModel(settings, 'audio').catch((e: unknown) => `unresolved (${e instanceof Error ? e.message : String(e)})`),
  ]);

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
        ? `<optgroup label="Currently set (not in this list)"><option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option></optgroup>`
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
    subtitle: 'Pick what reads proof, drafts plans and types out recordings',
    body: `
    <section class="card">
      <div class="card-head">
        <h2>Provider and models</h2>
        <span class="pill ${settings.isDefault ? 'pill-gray' : 'pill-blue'}">${settings.isDefault ? 'Using defaults from setup' : 'Set from this page'}</span>
      </div>
      <p class="muted small" style="margin-top:0">Any model that can return structured JSON will work. A model only receives an image, PDF or recording if it can read one. Changes apply to the next request with no redeploy, and past decisions keep the model that made them.</p>
      ${catalogError ? `<div class="notice warn" role="status">${icon('alert')}<span>The OpenRouter catalog could not be loaded (${escapeHtml(catalogError)}). Gemini options and any model already set still work.</span></div>` : ''}
      <form method="post" action="${basePath}/ai/settings" class="settings" data-busy>
        <label class="f">Provider
          <select name="provider">
            <option value="gemini"${settings.provider === 'gemini' ? ' selected' : ''}>Gemini (direct)</option>
            <option value="openrouter"${settings.provider === 'openrouter' ? ' selected' : ''}>OpenRouter (any model)</option>
          </select>
        </label>
        <label class="f">Text and links
          <select name="textModel">${modelOptions(settings.textModel, 'text')}</select>
          <span class="hint">Drafting plans and checking links. Uses: ${escapeHtml(resolvedText)}</span>
        </label>
        <label class="f">Images and PDFs
          <select name="visionModel">${modelOptions(settings.visionModel, 'vision')}</select>
          <span class="hint">Must be able to see. Uses: ${escapeHtml(resolvedVision)}</span>
        </label>
        <label class="f">Voice
          <select name="audioModel">${modelOptions(settings.audioModel, 'audio')}</select>
          <span class="hint">Must accept audio. Types out recorded requests. Uses: ${escapeHtml(resolvedAudio)}</span>
        </label>
        <label class="f">PDF handling
          <select name="pdfEngine">${engineOptions}</select>
        </label>
        <label class="f">Longest answer, in tokens
          <input type="number" name="maxOutputTokens" min="50" max="4000" value="${settings.maxOutputTokens}">
          <span class="hint">Keep it low. A proof summary should be two or three sentences.</span>
        </label>
        <div class="inline-form">
          <button class="btn" type="submit">Save</button>
          <a class="btn quiet" href="${basePath}?tab=ai&amp;all=${showAll ? '0' : '1'}">${showAll ? 'Only cost-efficient models' : 'Show every model, including costly ones'}</a>
        </div>
      </form>
      <p class="muted small" style="margin-bottom:0">${models.length} model${models.length === 1 ? '' : 's'} listed${
        showAll ? '' : ` at or under ${formatPricePerM(1)} input`
      }. Last changed: ${
        settings.updatedAt
          ? `${escapeHtml(settings.updatedAt.toISOString().slice(0, 16).replace('T', ' '))} UTC${settings.updatedBy ? ` by ${escapeHtml(settings.updatedBy)}` : ''}`
          : 'never'
      }.</p>
    </section>`,
  };
}

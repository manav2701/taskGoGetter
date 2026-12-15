import { buildAssigneeAiWorkPrompt } from '../ai/assignee-prompt.js';
import { listOpenBlockedEpisodes } from '../db/repositories/blocked.js';
import { getNudgeSummariesForTasks } from '../db/repositories/nudges.js';
import { listPeopleWithLoad, type PersonWithLoad } from '../db/repositories/people.js';
import { listAllRecurringRules } from '../db/repositories/recurring.js';
import { listProofsForTask } from '../db/repositories/proofs.js';
import {
  deleteTaskCompletely,
  getTaskById,
  listCompletedTasksHistory,
  listMonthlyCompletionChecklist,
  listTaskComments,
  listTasksFiltered,
  type MonthlyCompletionChecklistItem,
} from '../db/repositories/tasks.js';
import { listTeamsWithMembers } from '../db/repositories/teams.js';
import { getLatestTaskVerdict, getLatestVerdictsForTasks } from '../db/repositories/verdicts.js';
import {
  countWorkdaysBetween,
  getLocalParts,
  MONTH_NAMES,
  monthDateBounds,
  parseYearMonth,
  shiftYearMonth,
} from '../engine/dates.js';
import { computeTargetRung } from '../engine/ladder.js';
import {
  COMPANIES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type ProofRecord,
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
  formatPersonName,
  icon,
  longDate,
  priorityBadge,
  scoreBadge,
  shortDate,
  summarizeDashboardRole,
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

function formatFileSize(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderSlackFilePreviewCard(input: {
  basePath: string;
  taskId: string;
  fileId: string;
  filename?: string | null;
  mimeType?: string | null;
  fileSizeBytes?: number | null;
}): string {
  const name = input.filename || input.fileId;
  const lowerName = name.toLowerCase();
  const mime = (input.mimeType ?? '').toLowerCase();
  const inlineUrl = `${input.basePath}/proof-file?taskId=${encodeURIComponent(input.taskId)}&fileId=${encodeURIComponent(input.fileId)}`;
  const downloadUrl = `${inlineUrl}&download=1`;
  const sizeStr = formatFileSize(input.fileSizeBytes);

  const isImg =
    mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(lowerName);
  const isPdf = mime === 'application/pdf' || /\.pdf$/i.test(lowerName);
  const isText =
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    /\.(txt|md|csv|json|log)$/i.test(lowerName);
  const isVideo = mime.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(lowerName);
  const isAudio = mime.startsWith('audio/') || /\.(mp3|wav|m4a|ogg)$/i.test(lowerName);

  let viewerHtml = `<div class="small muted">File attached cleanly in Slack. Click <strong>Open</strong> or <strong>Download</strong> to inspect full contents.</div>`;
  if (isImg) {
    viewerHtml = `<a href="${escapeHtml(inlineUrl)}" target="_blank" rel="noreferrer noopener"><img class="proof-img" src="${escapeHtml(inlineUrl)}" alt="${escapeHtml(name)}" loading="lazy"></a>`;
  } else if (isPdf) {
    viewerHtml = `<iframe class="proof-frame" src="${escapeHtml(inlineUrl)}" title="${escapeHtml(name)}"></iframe>`;
  } else if (isText) {
    viewerHtml = `<iframe class="proof-frame" style="height:240px" src="${escapeHtml(inlineUrl)}" title="${escapeHtml(name)}"></iframe>`;
  } else if (isVideo) {
    viewerHtml = `<video controls style="max-width:100%;max-height:360px" src="${escapeHtml(inlineUrl)}"></video>`;
  } else if (isAudio) {
    viewerHtml = `<audio controls style="width:100%" src="${escapeHtml(inlineUrl)}"></audio>`;
  }

  return `<div class="proof-preview-card">
    <div class="proof-preview-head">
      <span style="min-width:0;overflow:hidden;text-overflow:ellipsis">${escapeHtml(name)}${
        sizeStr ? ` <span class="muted small">(${escapeHtml(sizeStr)})</span>` : ''
      }</span>
      <span class="inline-form">
        <a class="btn secondary small" href="${escapeHtml(inlineUrl)}" target="_blank" rel="noreferrer noopener">Open</a>
        <a class="btn small" href="${escapeHtml(downloadUrl)}">${icon('download', 12)}<span>Download</span></a>
      </span>
    </div>
    ${viewerHtml}
  </div>`;
}

function renderSubmittedWorkGallery(input: {
  basePath: string;
  taskId: string;
  proofLink?: string | null;
  proofs: ProofRecord[];
  fallbackFileIds?: string[];
}): string {
  const fileCards: string[] = [];
  const seenFiles = new Set<string>();
  const urlItems: string[] = [];
  const seenUrls = new Set<string>();
  const notesHtml: string[] = [];

  for (const p of input.proofs) {
    if (p.slackFileId && !seenFiles.has(p.slackFileId)) {
      seenFiles.add(p.slackFileId);
      fileCards.push(
        renderSlackFilePreviewCard({
          basePath: input.basePath,
          taskId: input.taskId,
          fileId: p.slackFileId,
          filename: p.originalFilename,
          mimeType: p.mimeType,
          fileSizeBytes: p.fileSizeBytes,
        }),
      );
    }
    const safeUrl = safeExternalHref(p.url);
    if (safeUrl && !seenUrls.has(safeUrl)) {
      seenUrls.add(safeUrl);
      urlItems.push(
        `<div class="proof-note-box"><strong>Submitted link:</strong> <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noreferrer noopener">${escapeHtml(safeUrl)}</a></div>`,
      );
    }
    if (p.note?.trim()) {
      notesHtml.push(
        `<div class="proof-note-box"><strong>Submitted text / note</strong> <span class="muted small">(${escapeHtml(p.submittedAt.toISOString().slice(0, 16).replace('T', ' '))} UTC)</span>:<br>${escapeHtml(p.note.trim())}</div>`,
      );
    }
  }

  for (const fid of input.fallbackFileIds ?? []) {
    if (!seenFiles.has(fid)) {
      seenFiles.add(fid);
      fileCards.push(
        renderSlackFilePreviewCard({
          basePath: input.basePath,
          taskId: input.taskId,
          fileId: fid,
        }),
      );
    }
  }

  const safeTaskUrl = safeExternalHref(input.proofLink);
  if (safeTaskUrl && !seenUrls.has(safeTaskUrl)) {
    seenUrls.add(safeTaskUrl);
    urlItems.push(
      `<div class="proof-note-box"><strong>Submitted link:</strong> <a href="${escapeHtml(safeTaskUrl)}" target="_blank" rel="noreferrer noopener">${escapeHtml(safeTaskUrl)}</a></div>`,
    );
  }

  if (fileCards.length === 0 && urlItems.length === 0 && notesHtml.length === 0) {
    return '<p class="hint" style="margin:6px 0 0">Work proofs are uploaded directly in Slack (attach an image/PDF/file/link on the Slack List task or DM @pulse). Pulse renders the submitted work here and scores it out of 100.</p>';
  }

  return `${urlItems.join('')}${notesHtml.join('')}${
    fileCards.length > 0 ? `<div class="proof-preview-grid">${fileCards.join('')}</div>` : ''
  }`;
}

export async function renderTaskDetailHtml(input: {
  db: PageCtx['db'];
  basePath: string;
  taskId: string;
  backUrl: string;
  todayIso: string;
}): Promise<string> {
  const { db, basePath, taskId, backUrl, todayIso } = input;
  const [task, people, comments, latestVerdict, proofs, teams] = await Promise.all([
    getTaskById(db, taskId),
    listPeopleWithLoad(db, todayIso),
    listTaskComments(db, taskId),
    getLatestTaskVerdict(db, taskId),
    listProofsForTask(db, taskId),
    listTeamsWithMembers(db),
  ]);
  if (!task) {
    return '<div class="notice warn">Task not found.</div>';
  }

  const teamOpts = teams
    .map(
      (tm) =>
        `<option value="${tm.id}"${task.teamId === tm.id ? ' selected' : ''}>${escapeHtml(tm.name)}</option>`,
    )
    .join('');
  const activeTaskTeam = task.teamId ? teams.find((tm) => tm.id === task.teamId) ?? null : null;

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

  const ownerName = task.ownerSlackId
    ? people.find((p) => p.slackUserId === task.ownerSlackId)?.displayName ?? null
    : null;
  const aiWorkPrompt = buildAssigneeAiWorkPrompt(task, ownerName);

  return `
  <div style="display:flex;flex-direction:column;gap:16px">
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between">
      <div class="inline-form">
        ${companyBadge(task.company)}
        ${activeTaskTeam ? `<span class="pill pill-gray">Team: ${escapeHtml(activeTaskTeam.name)}</span>` : ''}
        ${priorityBadge(task.priority)}
        <span class="pill ${statusPillClass(task.status)}">${escapeHtml(task.status)}</span>
        ${latestVerdict ? scoreBadge(latestVerdict.aiScore, latestVerdict.confidence) : ''}
      </div>
      <div class="inline-form">
        <form method="post" action="${basePath}/tasks/remind" style="margin:0">
          <input type="hidden" name="taskId" value="${escapeHtml(task.slackItemId)}">
          <input type="hidden" name="back" value="${escapeHtml(backUrl)}">
          <button type="submit" class="btn secondary small"${!task.ownerSlackId ? ' disabled' : ''}>${icon('bell', 14)}<span>Send Reminder DM</span></button>
        </form>
        <button type="button" class="btn danger small" data-delete-trigger data-task-id="${escapeHtml(task.slackItemId)}" data-task-title="${escapeHtml(task.title)}" data-delete-action="${basePath}/tasks/delete" data-delete-back="${escapeHtml(backUrl)}">${icon('trash', 14)}<span>Delete Task</span></button>
      </div>
    </div>

    <form method="post" action="${basePath}/tasks/update" style="display:flex;flex-direction:column;gap:12px">
      <input type="hidden" name="taskId" value="${escapeHtml(task.slackItemId)}">
      <input type="hidden" name="back" value="${escapeHtml(backUrl)}">
      <label class="f">Title<input type="text" name="title" value="${escapeHtml(task.title)}" required maxlength="200"></label>
      <div class="dlg-grid">
        <label class="f">Company<select name="company"><option value="">General</option>${companyOpts}</select></label>
        <label class="f">Team<select name="teamId"><option value="">No team</option>${teamOpts}</select></label>
        <label class="f">Owner<select name="ownerSlackId"><option value="">Unassigned</option>${ownerOpts}</select></label>
        <label class="f">Due date<input type="date" name="dueDate" value="${escapeHtml(task.dueDate ?? '')}"></label>
        <label class="f">Due time<input type="time" name="dueTime" value="${escapeHtml(task.dueTime ?? '18:00')}"></label>
        <label class="f">Status<select name="status">${statusOpts}</select></label>
        <label class="f">Priority<select name="priority">${priOpts}</select></label>
      </div>
      <label class="f">Brief / Scope<textarea name="description" rows="2">${escapeHtml(task.description ?? '')}</textarea></label>
      <label class="f">Done when<textarea name="doneWhen" rows="2">${escapeHtml(task.doneWhen ?? '')}</textarea></label>
      <div><button type="submit" class="btn small">Update Task &amp; Sync to Slack</button></div>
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

    <div style="border-top:1px solid var(--line);padding-top:14px">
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
      <div style="margin-top:10px">
        ${renderSubmittedWorkGallery({
          basePath,
          taskId: task.slackItemId,
          proofLink: task.proofLink,
          proofs,
          fallbackFileIds: task.proofFileIds,
        })}
      </div>
    </div>

    <div style="border-top:1px solid var(--line);padding-top:14px;display:flex;flex-direction:column;gap:8px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
        <div>
          <strong style="font-size:14px">Prompt for Assignee&#39;s AI (Downloadable File + Work Transcript)</strong>
          <div class="muted small">Paste into ChatGPT, Claude, or Gemini so it outputs a downloadable file + full AI work transcript matching this exact brief.</div>
        </div>
        <button type="button" class="btn secondary small" data-copy="${escapeHtml(aiWorkPrompt)}">Copy AI Prompt</button>
      </div>
      <pre class="codebox" style="white-space:pre-wrap;max-height:220px;overflow-y:auto;margin:0">${escapeHtml(aiWorkPrompt)}</pre>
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
    t.dueDate
      ? computeTargetRung(t.dueDate, now, tz, { createdAt: t.createdAt, dueTime: t.dueTime })
      : 0,
  );
  const subs = t.subtasks ?? [];
  const subDone = subs.filter((s) => s.done).length;

  return `<tr class="${isOverdue ? 'row-overdue' : ''}">
    <td data-label="Task">
      <div class="title"><a href="${basePath}?tab=board&task=${encodeURIComponent(t.slackItemId)}" data-open-task="${escapeHtml(t.slackItemId)}">${escapeHtml(t.title)}</a></div>
      <div class="sub">${companyBadge(t.company)} ${priorityBadge(t.priority)} ${
        verdict ? scoreBadge(verdict.aiScore, verdict.confidence) : ''
      }${subs.length > 0 ? ` <span class="pill pill-gray">${subDone}/${subs.length} subtasks</span>` : ''}${
        (t.proofFileIds?.length ?? 0) > 0 || Boolean(t.proofLink)
          ? ` <a class="pill pill-blue" href="${basePath}?tab=board&task=${encodeURIComponent(t.slackItemId)}" data-open-task="${escapeHtml(t.slackItemId)}">View work</a>`
          : ''
      }</div>
      ${t.doneWhen ? `<div class="sub">Done when: ${escapeHtml(t.doneWhen)}</div>` : ''}
    </td>
    <td data-label="Owner"><span class="who">${avatar(owner?.displayName ?? '?', t.ownerSlackId ?? '', owner?.avatarUrl)}${escapeHtml(owner?.displayName ? formatPersonName(owner.displayName) : 'Unassigned')}</span></td>
    <td data-label="Due"><span class="tone-${due.tone}">${escapeHtml(due.text)}</span>${
      t.dueDate
        ? `<div class="sub">${escapeHtml(longDate(t.dueDate))}${t.dueTime ? ` at ${escapeHtml(t.dueTime)}` : ''}</div>`
        : ''
    }</td>
    <td data-label="Status"><span class="pill ${statusPillClass(t.status)}">${escapeHtml(t.status)}</span></td>
    <td data-label="Reminders">${
      step > 0 ? `Step ${step} of ${t.dueTime ? 5 : 4}` : '<span class="muted">Scheduled (50% / 85%)</span>'
    }<div class="sub">${summary?.totalNudgesSent ?? 0} sent</div></td>
    <td data-label="Actions">
      <div class="inline-form" style="gap:6px">
        <a class="btn secondary small" href="${basePath}?tab=board&amp;task=${encodeURIComponent(t.slackItemId)}" data-open-task="${escapeHtml(t.slackItemId)}">Edit</a>
        <button type="button" class="btn danger small" data-delete-trigger data-task-id="${escapeHtml(t.slackItemId)}" data-task-title="${escapeHtml(t.title)}" data-delete-action="${basePath}/tasks/delete" data-delete-back="${escapeHtml(`${basePath}?tab=board`)}">Delete</button>
      </div>
    </td>
  </tr>`;
}

export async function renderBoard(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, config, now, todayIso, query } = ctx;
  const view = query.get('view') === 'kanban' ? 'kanban' : 'list';
  const groupBy = query.get('group') === 'company' ? 'company' : query.get('group') === 'status' ? 'status' : 'owner';
  const filter = FILTERS.some((f) => f.key === query.get('filter')) ? query.get('filter')! : 'all';
  const companyFilter = query.get('company')?.trim() || '';
  const teamIdParam = Number(query.get('team') ?? '');
  const teamFilter = Number.isInteger(teamIdParam) && teamIdParam > 0 ? teamIdParam : 0;
  const searchQuery = query.get('q')?.trim() || '';
  const directTaskId = query.get('task')?.trim() || '';
  const confirmDeleteId = query.get('confirmDelete')?.trim() || '';

  const [tasks, people, blockedEpisodes, teams] = await Promise.all([
    listTasksFiltered(db, {
      company: companyFilter || undefined,
      teamId: teamFilter || undefined,
      includeDone: filter === 'done' || view === 'kanban',
      overdueOnly: filter === 'overdue',
      status: filter === 'blocked' ? 'Blocked' : undefined,
      todayIso,
      search: searchQuery || undefined,
      limit: 300,
    }),
    listPeopleWithLoad(db, todayIso),
    listOpenBlockedEpisodes(db),
    listTeamsWithMembers(db),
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
    if (teamFilter) p.set('team', String(teamFilter));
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
            <thead><tr><th>Task</th><th>Owner</th><th>Due</th><th>Status</th><th>Reminders</th><th>Actions</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>
        </section>`;
      })
      .join('');
  }

  const confirmDeleteTask = confirmDeleteId ? await getTaskById(db, confirmDeleteId) : null;
  const confirmDeleteBanner = confirmDeleteTask
    ? `<section class="card card-yellow" role="alertdialog" aria-label="Confirm delete">
        <div class="card-head">
          <div>
            <h2>Do you confirm to delete?</h2>
            <span class="muted small">Task: <strong>${escapeHtml(confirmDeleteTask.title)}</strong> &mdash; permanently removes it from Pulse and the Slack List.</span>
          </div>
          <div class="inline-form">
            <a class="btn secondary small" href="${boardLink({ confirmDelete: '' })}">Cancel</a>
            <form method="post" action="${basePath}/tasks/delete" style="margin:0">
              <input type="hidden" name="taskId" value="${escapeHtml(confirmDeleteTask.slackItemId)}">
              <input type="hidden" name="back" value="${escapeHtml(boardLink({ confirmDelete: '' }))}">
              <input type="hidden" name="confirmed" value="1">
              <button type="submit" class="btn danger small">Yes, Confirm Delete</button>
            </form>
          </div>
        </div>
      </section>`
    : '';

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

  const teamChips = teams.length > 0
    ? [
        `<a class="chip" href="${boardLink({ team: '' })}"${teamFilter === 0 ? ' aria-current="true"' : ''}>All teams</a>`,
        ...teams.map(
          (tm) =>
            `<a class="chip" href="${boardLink({ team: String(tm.id) })}"${
              teamFilter === tm.id ? ' aria-current="true"' : ''
            }>${escapeHtml(tm.name)}</a>`,
        ),
      ].join('')
    : '';

  const filterChips = FILTERS.map(
    (f) =>
      `<a class="chip" href="${boardLink({ filter: f.key })}"${
        filter === f.key ? ' aria-current="true"' : ''
      }>${f.label}</a>`,
  ).join('');

  const viewBar = `
  <div class="toolbar">
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
      <div class="chips">${companyChips}</div>
      ${teamChips ? `<div class="chips">${teamChips}</div>` : ''}
    </div>
    <div class="chips">
      <a class="chip" href="${boardLink({ view: 'list' })}"${view === 'list' ? ' aria-current="true"' : ''}>${icon('list', 14)}<span>List</span></a>
      <a class="chip" href="${boardLink({ view: 'kanban' })}"${view === 'kanban' ? ' aria-current="true"' : ''}>${icon('columns', 14)}<span>Kanban</span></a>
      ${
        view === 'list'
          ? `<a class="chip" href="${boardLink({ group: 'owner' })}"${groupBy === 'owner' ? ' aria-current="true"' : ''}>${icon('user', 14)}<span>By Owner</span></a>
             <a class="chip" href="${boardLink({ group: 'company' })}"${groupBy === 'company' ? ' aria-current="true"' : ''}>${icon('building', 14)}<span>By Company</span></a>
             <a class="chip" href="${boardLink({ group: 'status' })}"${groupBy === 'status' ? ' aria-current="true"' : ''}>${icon('flag', 14)}<span>By Status</span></a>`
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
      ${teamFilter ? `<input type="hidden" name="team" value="${teamFilter}">` : ''}
      <input type="text" name="q" value="${escapeHtml(searchQuery)}" placeholder="Search tasks…">
      <button type="submit" class="btn secondary small">${icon('search', 14)}<span>Search</span></button>
    </form>
  </div>`;

  return {
    title: 'Tasks',
    subtitle: `${visible.length} task${visible.length === 1 ? '' : 's'} shown · click any task to inspect details & Slack AI score`,
    actions: `<form method="post" action="${basePath}/tasks/sync-list?back=${encodeURIComponent(boardLink({}))}" style="margin:0"><button type="submit" class="btn yellow">${icon('check', 16)}<span>Sync Slack &amp; Check Proofs</span></button></form><a class="btn secondary" href="${basePath}?tab=calendar">${icon('calendar', 16)}<span>Calendar</span></a><a class="btn" href="${basePath}?tab=home#compose">${icon('plus', 16)}<span>Delegate</span></a>`,
    body: `${renderNotice(query, config)}${confirmDeleteBanner}${directDetailCard}${viewBar}${blockedCard}${contentHtml}`,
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
            const parts: string[] = [];
            if (safeLink) {
              parts.push(
                `<div class="proof-note-box"><strong>Submitted link:</strong> <a href="${escapeHtml(safeLink)}" target="_blank" rel="noreferrer noopener">${escapeHtml(safeLink)}</a></div>`,
              );
            }
            if (item.proofNote?.trim()) {
              parts.push(
                `<div class="proof-note-box"><strong>Submitted text / note:</strong><br>${escapeHtml(item.proofNote.trim())}</div>`,
              );
            }
            if (item.slackFileId) {
              parts.push(
                `<div class="proof-preview-grid">${renderSlackFilePreviewCard({
                  basePath,
                  taskId: item.taskId,
                  fileId: item.slackFileId,
                  filename: item.originalFilename,
                  mimeType: item.mimeType,
                  fileSizeBytes: item.fileSizeBytes,
                })}</div>`,
              );
            } else if (item.originalFilename) {
              parts.push(`Uploaded file <code>${escapeHtml(item.originalFilename)}</code>`);
            }
            const evidence = parts.length > 0 ? parts.join('') : 'Self-declared, with nothing attached';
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
                <a class="btn secondary small" href="${basePath}?tab=board&amp;task=${encodeURIComponent(item.taskId)}" data-open-task="${escapeHtml(item.taskId)}">Open Task</a>
              </div>
            </div>
            <dl class="evidence">
              <div><dt>Done when</dt><dd>${escapeHtml(item.doneWhen ?? 'Not specified')}</dd></div>
              <div><dt>What the AI saw</dt><dd>${escapeHtml(item.summary)}</dd></div>
              ${item.missing ? `<div><dt>Missing or unclear</dt><dd>${escapeHtml(item.missing)}</dd></div>` : ''}
              <div><dt>Submitted work (shown as-is)</dt><dd>${evidence}</dd></div>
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

export function renderMonthlyCompletionChecklistCard(input: {
  basePath: string;
  entries: MonthlyCompletionChecklistItem[];
  monthLabel: string;
  monthYm: string;
  prevHref?: string;
  nextHref?: string;
  compact?: boolean;
}): string {
  const { basePath, entries, monthLabel, prevHref, nextHref, compact } = input;
  const totalCompleted = entries.reduce((sum, e) => sum + e.completedCount, 0);
  const completedPeople = entries.filter((e) => e.completedCount > 0).length;

  const rows = entries
    .map((e) => {
      const doneBadge =
        e.completedCount > 0
          ? `<span class="pill pill-green">&#10003; ${e.completedCount} done</span>`
          : `<span class="pill pill-gray">&#9675; 0 yet</span>`;
      const taskItems = e.completedTasks
        .map(
          (t) =>
            `<li style="margin:3px 0"><strong>${escapeHtml(t.title)}</strong> <span class="muted small">(${escapeHtml(shortDate(t.completedDate))})</span>${
              t.aiScore !== null ? ` <span class="pill pill-blue">${Math.round(t.aiScore)}/100</span>` : ''
            }</li>`,
        )
        .join('');
      const tasksCell =
        e.completedTasks.length > 0
          ? `<details${e.completedTasks.length <= 2 ? ' open' : ''}>
              <summary class="small" style="cursor:pointer;font-weight:700">${e.completedCount} completed task${e.completedCount === 1 ? '' : 's'}</summary>
              <ul style="margin:6px 0 0;padding-left:18px;font-size:12.5px">${taskItems}</ul>
            </details>`
          : '<span class="muted small">No completed tasks recorded in this month yet</span>';

      return `<tr>
        <td data-label="Check">${doneBadge}</td>
        <td data-label="Person">
          <div class="who">${avatar(e.displayName, e.slackUserId, e.avatarUrl)}<div>
            <strong>${escapeHtml(formatPersonName(e.displayName))}</strong>
            <div class="sub">${e.companies.map((co) => escapeHtml(co)).join(' / ') || 'General'}${
              e.roleTitle ? ` &middot; ${escapeHtml(summarizeDashboardRole(e.roleTitle))}` : ''
            }</div>
          </div></div>
        </td>
        <td data-label="Completed"><strong class="num" style="font-size:18px">${e.completedCount}</strong> <span class="muted small">done</span></td>
        <td data-label="Open">${e.openCount} open</td>
        <td data-label="Avg Score">${
          e.avgAiScore !== null ? `<span class="pill pill-blue">${e.avgAiScore}/100</span>` : '<span class="muted">&mdash;</span>'
        }</td>
        <td data-label="Completed Tasks">${tasksCell}</td>
      </tr>`;
    })
    .join('');

  const navButtons =
    prevHref && nextHref
      ? `<div class="inline-form">
          <a class="btn secondary small" href="${prevHref}">&larr; Prev</a>
          <a class="btn secondary small" href="${nextHref}">Next &rarr;</a>
        </div>`
      : `<a class="btn secondary small" href="${basePath}?tab=history">Full Monthly History &rarr;</a>`;

  return `
  <section class="card" id="monthly-checklist">
    <div class="card-head">
      <div>
        <h2>Monthly Completion Checklist &mdash; ${escapeHtml(monthLabel)}</h2>
        <span class="muted small"><strong>${totalCompleted}</strong> task${totalCompleted === 1 ? '' : 's'} completed so far by <strong>${completedPeople}/${entries.length}</strong> active people${compact ? '' : ' across your organization'}</span>
      </div>
      ${navButtons}
    </div>
    <div class="table-wrap"><table class="stack">
      <thead><tr><th>Checklist</th><th>Person</th><th>Completed</th><th>Remaining</th><th>Avg AI Score</th><th>Completed Work This Month</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="muted">No active team members synced yet.</td></tr>'}</tbody>
    </table></div>
  </section>`;
}

export async function renderHistory(ctx: PageCtx): Promise<PageResult> {
  const { basePath, db, todayIso, query } = ctx;
  const ownerFilter = query.get('owner')?.trim() || '';
  const companyFilter = query.get('company')?.trim() || '';
  const teamIdParam = Number(query.get('team') ?? '');
  const teamFilter = Number.isInteger(teamIdParam) && teamIdParam > 0 ? teamIdParam : 0;
  const fromFilter = query.get('from')?.trim() || '';
  const toFilter = query.get('to')?.trim() || '';
  const { year, month } = parseYearMonth(query.get('month'), todayIso);
  const { ymStr, firstOfMonth, lastOfMonth } = monthDateBounds(year, month);
  const monthLabel = `${MONTH_NAMES[month - 1] ?? ymStr} ${year}`;
  const prevYm = shiftYearMonth(year, month, -1);
  const nextYm = shiftYearMonth(year, month, 1);

  const buildHistoryUrl = (extra: Record<string, string>): string => {
    const p = new URLSearchParams();
    p.set('tab', 'history');
    p.set('month', ymStr);
    if (ownerFilter) p.set('owner', ownerFilter);
    if (companyFilter) p.set('company', companyFilter);
    if (teamFilter) p.set('team', String(teamFilter));
    for (const [k, v] of Object.entries(extra)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    return `${basePath}?${p.toString()}`;
  };

  const [history, people, checklist, teams] = await Promise.all([
    listCompletedTasksHistory(db, {
      ownerSlackId: ownerFilter || undefined,
      company: companyFilter || undefined,
      teamId: teamFilter || undefined,
      fromDate: fromFilter || undefined,
      toDate: toFilter || undefined,
      limit: 150,
    }),
    listPeopleWithLoad(db, todayIso),
    listMonthlyCompletionChecklist(db, {
      fromDate: firstOfMonth,
      toDate: lastOfMonth,
      company: companyFilter || undefined,
      teamId: teamFilter || undefined,
    }),
    listTeamsWithMembers(db),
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

  const teamOptions = teams
    .map(
      (tm) =>
        `<option value="${tm.id}"${teamFilter === tm.id ? ' selected' : ''}>${escapeHtml(tm.name)}</option>`,
    )
    .join('');

  const checklistCard = renderMonthlyCompletionChecklistCard({
    basePath,
    entries: checklist,
    monthLabel,
    monthYm: ymStr,
    prevHref: buildHistoryUrl({
      month: `${prevYm.year}-${String(prevYm.month).padStart(2, '0')}`,
    }),
    nextHref: buildHistoryUrl({
      month: `${nextYm.year}-${String(nextYm.month).padStart(2, '0')}`,
    }),
  });

  const rows = history
    .map((h) => {
      const safeUrl = safeExternalHref(h.proofLink);
      return `<tr>
        <td data-label="Task"><div class="title">${escapeHtml(h.title)}</div><div class="sub">${companyBadge(h.company)} ${
          h.verdictAiScore !== null ? scoreBadge(h.verdictAiScore, null) : ''
        } ${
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
    subtitle: 'Monthly completion checklist per person & finished work archive',
    body: `
    ${checklistCard}
    <section class="card">
      <div class="card-head"><h2>Completed Task Log (${history.length})</h2></div>
      <form method="get" action="${basePath}" class="filter-bar">
        <input type="hidden" name="tab" value="history">
        <input type="hidden" name="month" value="${escapeHtml(ymStr)}">
        <label class="f">Company<select name="company"><option value="">All companies</option>${companyOptions}</select></label>
        ${teams.length > 0 ? `<label class="f">Team<select name="team"><option value="">All teams</option>${teamOptions}</select></label>` : ''}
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

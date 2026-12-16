import crypto from 'node:crypto';
import type { SqlExecutor } from '../db/pool.js';
import { normalizeCompanyName } from '../db/repositories/contacts.js';
import { getTaskDraft, markTaskDraftConsumed } from '../db/repositories/drafts.js';
import { upsertTasks } from '../db/repositories/tasks.js';
import { recordAppEvent } from '../db/repositories/telemetry.js';
import { isValidIsoDate, normalizeDueTime } from '../engine/dates.js';
import { buildAssignmentDmBlocks } from '../slack/blocks.js';
import type { PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import {
  TASK_PRIORITIES,
  type DraftTaskProposal,
  type TaskPriority,
  type TaskSubtask,
} from '../types/domain.js';

export interface PlanRowInput {
  title: string;
  ownerSlackId: string;
  dueDate: string;
  dueTime?: string | null;
  doneWhen: string;
  company?: string | null;
  teamId?: number | null;
  priority?: TaskPriority;
  description?: string;
  subtasks?: string[];
  skipped?: boolean;
}

export interface ValidatedPlanRow {
  title: string;
  ownerSlackId: string;
  dueDate: string;
  dueTime?: string | null;
  doneWhen: string;
  company: string | null;
  teamId?: number | null;
  priority: TaskPriority;
  description: string | null;
  subtasks: TaskSubtask[];
}

export interface ValidatedPlan {
  rows: ValidatedPlanRow[];
  proposals: DraftTaskProposal[];
  hasErrors: boolean;
}

export const MAX_PLAN_ROWS = 20;

function normalizePriority(raw: string | undefined): TaskPriority {
  if (raw && (TASK_PRIORITIES as readonly string[]).includes(raw)) {
    return raw as TaskPriority;
  }
  return 'normal';
}

export function buildSubtasksFromStrings(items: string[] | undefined): TaskSubtask[] {
  return (items ?? [])
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10)
    .map((title) => ({
      id: crypto.randomUUID().slice(0, 8),
      title: title.slice(0, 200),
      done: false,
    }));
}

export function validatePlanRows(
  input: PlanRowInput[],
  context: { todayIso: string; activeOwnerIds: Set<string> },
): ValidatedPlan {
  const rows: ValidatedPlanRow[] = [];
  const proposals: DraftTaskProposal[] = [];
  let hasErrors = false;

  for (const raw of input.slice(0, MAX_PLAN_ROWS)) {
    if (raw.skipped) continue;

    const title = raw.title.trim().slice(0, 200);
    const doneWhen = raw.doneWhen.trim().slice(0, 1000);
    const owner = raw.ownerSlackId.trim();
    const due = raw.dueDate.trim();
    const dueTime = normalizeDueTime(raw.dueTime) ?? '18:00';
    const company = normalizeCompanyName(raw.company);
    const priority = normalizePriority(raw.priority);
    const description = raw.description?.trim().slice(0, 2000) || null;
    const subtaskTitles = (raw.subtasks ?? []).map((s) => s.trim()).filter(Boolean);

    let ownerNote: string | null = null;
    if (!owner) ownerNote = 'Choose who this is for';
    else if (!context.activeOwnerIds.has(owner)) {
      ownerNote = 'That person is not in the active team list';
    }

    let dateNote: string | null = null;
    if (!due) dateNote = 'Pick a due date';
    else if (!isValidIsoDate(due)) dateNote = 'That is not a valid date';
    else if (due < context.todayIso) dateNote = `Pick ${context.todayIso} or later`;

    const rowOk = !ownerNote && !dateNote && Boolean(title) && Boolean(doneWhen);
    if (!rowOk) hasErrors = true;
    else {
      rows.push({
        title,
        ownerSlackId: owner,
        dueDate: due,
        dueTime,
        doneWhen,
        company,
        teamId: raw.teamId ?? null,
        priority,
        description,
        subtasks: buildSubtasksFromStrings(subtaskTitles),
      });
    }

    proposals.push({
      title,
      ownerHint: '',
      resolvedOwnerId: owner && context.activeOwnerIds.has(owner) ? owner : null,
      ownerMatchNote: ownerNote,
      dueDate: due && isValidIsoDate(due) ? due : null,
      dueTime,
      dateNote,
      doneWhen,
      company,
      priority,
      description: description ?? '',
      subtasks: subtaskTitles,
      confidence: 1,
    });
  }

  return { rows, proposals, hasErrors };
}

export interface CreatedTask {
  slackItemId: string;
  title: string;
  ownerSlackId: string;
  dueDate: string;
  dueTime?: string | null;
  company: string | null;
  teamId?: number | null;
  priority: TaskPriority;
}

export interface AssignResult {
  alreadyAssigned: boolean;
  created: CreatedTask[];
  failed: Array<{ title: string; error: string }>;
  ownersNotified: number;
}

export async function createAndNotifyTasks(deps: {
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  listId: string;
  rows: ValidatedPlanRow[];
  actorId: string;
  managerId?: string | null;
  contextTag: string;
  notifyOwners?: boolean;
}): Promise<{ created: CreatedTask[]; failed: Array<{ title: string; error: string }>; ownersNotified: number }> {
  const { db, slack, listRepo, listId, rows, actorId, contextTag } = deps;
  const created: CreatedTask[] = [];
  const failed: Array<{ title: string; error: string }> = [];

  for (const row of rows) {
    try {
      const itemId = await listRepo.createTaskRow(listId, {
        title: row.title,
        ownerSlackId: row.ownerSlackId,
        dueDate: row.dueDate,
        doneWhen: row.doneWhen,
        status: 'Not started',
        company: row.company,
        priority: row.priority,
      });

      await upsertTasks(db, [
        {
          slackListId: listId,
          slackItemId: itemId,
          title: row.title,
          ownerSlackId: row.ownerSlackId,
          dueDate: row.dueDate,
          dueTime: normalizeDueTime(row.dueTime) ?? '18:00',
          status: 'Not started',
          doneWhen: row.doneWhen,
          company: row.company,
          teamId: row.teamId ?? null,
          priority: row.priority,
          description: row.description,
          subtasks: row.subtasks,
          tags: row.company ? [row.company] : [],
          proofLink: null,
          proofFileIds: [],
          createdBy: actorId,
        },
      ]);

      await recordAppEvent(db, {
        level: 'info',
        category: 'task_created',
        message: `${actorId} created task "${row.title}" (${itemId}) -> ${row.ownerSlackId} (due ${row.dueDate}).`,
        meta: {
          taskId: itemId,
          title: row.title,
          ownerSlackId: row.ownerSlackId,
          dueDate: row.dueDate,
          company: row.company,
          teamId: row.teamId ?? null,
          priority: row.priority,
          actorId,
        },
      });

      created.push({
        slackItemId: itemId,
        title: row.title,
        ownerSlackId: row.ownerSlackId,
        dueDate: row.dueDate,
        dueTime: normalizeDueTime(row.dueTime) ?? '18:00',
        company: row.company,
        teamId: row.teamId ?? null,
        priority: row.priority,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failed.push({ title: row.title, error: message });
      await recordAppEvent(db, {
        level: 'error',
        category: 'assign_plan',
        message: `Could not create "${row.title}": ${message}`,
      });
    }
  }

  let ownersNotified = 0;
  if (deps.notifyOwners !== false && created.length > 0) {
    const byOwner = new Map<string, CreatedTask[]>();
    for (const task of created) {
      const list = byOwner.get(task.ownerSlackId) ?? [];
      list.push(task);
      byOwner.set(task.ownerSlackId, list);
    }

    const rowById = new Map<string, ValidatedPlanRow>();
    created.forEach((c, idx) => {
      const matching = rows.find((r) => r.title === c.title && r.ownerSlackId === c.ownerSlackId);
      if (matching) rowById.set(c.slackItemId, matching);
      void idx;
    });

    for (const [ownerId, tasks] of byOwner) {
      const lines = tasks
        .map((t) => {
          const co = t.company ? `[${t.company}] ` : '';
          const pri = t.priority !== 'normal' ? ` _(${t.priority.toUpperCase()})_` : '';
          const r = rowById.get(t.slackItemId);
          const timeStr = t.dueTime ? ` at ${t.dueTime}` : '';
          const brief = r?.description ? `\n    _${r.description}_` : '';
          const steps = r?.subtasks?.length
            ? `\n    Checklist: ${r.subtasks.map((s) => `• ${s.title}`).join('  ')}`
            : '';
          return `• ${co}*${t.title}*${pri} — due ${t.dueDate}${timeStr}${brief}${steps}\n    _Done when:_ ${r?.doneWhen ?? ''}`;
        })
        .join('\n');

      try {
        const dmText =
          `<@${actorId}> assigned you ${tasks.length === 1 ? 'a new task' : `${tasks.length} new tasks`}:\n` +
          `${lines}\n\n` +
          `When finished, upload your proof directly in Slack (attach a file/PDF or link to the Slack List row, or click *Mark done* in reminders) for AI scoring.`;
        await slack.postMessage({
          kind: 'dm',
          userId: ownerId,
          text: dmText,
          blocks: buildAssignmentDmBlocks(
            dmText,
            tasks.map((t) => ({ slackItemId: t.slackItemId, slackListId: listId, title: t.title })),
          ),
          contextLabel: contextTag,
        });
        ownersNotified += 1;
      } catch (error) {
        await recordAppEvent(db, {
          level: 'warn',
          category: 'assign_notify',
          message: `Could not tell ${ownerId} about their new tasks: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
      }
    }

    if (deps.managerId) {
      const digest = created
        .map(
          (t) =>
            `• ${t.company ? `[${t.company}] ` : ''}*${t.title}* -> <@${t.ownerSlackId}> (due ${t.dueDate})`,
        )
        .join('\n');
      await slack
        .postMessage({
          kind: 'dm',
          userId: deps.managerId,
          text: `:inbox_tray: *${created.length} task${created.length === 1 ? '' : 's'} delegated* (by <@${actorId}>):\n${digest}`,
          contextLabel: `${contextTag}:manager_digest`,
        })
        .catch(() => undefined);
    }
  }

  return { created, failed, ownersNotified };
}

/**
 * Notifies a team member in Slack when an existing task is reassigned to them
 * (via Mo voice/chat `update_task` or dashboard edit).
 */
export async function notifyReassignedTaskOwner(deps: {
  db: SqlExecutor;
  slack: PulseSlackClient;
  actorId: string;
  task: {
    slackListId: string;
    slackItemId: string;
    title: string;
    ownerSlackId: string;
    dueDate: string | null;
    dueTime?: string | null;
    doneWhen?: string | null;
    company?: string | null;
    priority?: TaskPriority | null;
    description?: string | null;
    subtasks?: TaskSubtask[] | null;
  };
}): Promise<boolean> {
  const { db, slack, actorId, task } = deps;
  const co = task.company ? `[${task.company}] ` : '';
  const pri = task.priority && task.priority !== 'normal' ? ` _(${task.priority.toUpperCase()})_` : '';
  const dueStr = task.dueDate
    ? `due ${task.dueDate}${task.dueTime ? ` at ${task.dueTime}` : ''}`
    : 'no due date';
  const brief = task.description ? `\n    _${task.description}_` : '';
  const steps = task.subtasks?.length
    ? `\n    Checklist: ${task.subtasks.map((s) => `• ${s.title}`).join('  ')}`
    : '';
  const doneStr = task.doneWhen ? `\n    _Done when:_ ${task.doneWhen}` : '';
  const dmText =
    `<@${actorId}> assigned you a task:\n` +
    `• ${co}*${task.title}*${pri} — ${dueStr}${brief}${steps}${doneStr}\n\n` +
    `When finished, upload your proof directly in Slack (attach a file/PDF or link to the Slack List row, or click *Mark done* in reminders) for AI scoring.`;

  try {
    await slack.postMessage({
      kind: 'dm',
      userId: task.ownerSlackId,
      text: dmText,
      blocks: buildAssignmentDmBlocks(dmText, [
        {
          slackItemId: task.slackItemId,
          slackListId: task.slackListId,
          title: task.title,
        },
      ]),
      contextLabel: `reassigned:${task.slackItemId}`,
    });
    return true;
  } catch (error) {
    await recordAppEvent(db, {
      level: 'warn',
      category: 'assign_notify',
      message: `Could not notify reassigned owner ${task.ownerSlackId} for ${task.slackItemId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    }).catch(() => undefined);
    return false;
  }
}

export async function assignDraftTasks(deps: {
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  draftId: string;
  rows: Array<
    Pick<PlanRowInput, 'title' | 'ownerSlackId' | 'dueDate' | 'dueTime' | 'doneWhen' | 'company' | 'priority'> & {
      description?: string | null;
      subtasks?: TaskSubtask[] | string[];
    }
  >;
  actorId: string;
  managerId?: string | null;
  notifyOwners?: boolean;
}): Promise<AssignResult> {
  const { db, slack, listRepo, draftId, rows, actorId } = deps;

  const draft = await getTaskDraft(db, draftId);
  if (!draft) return { alreadyAssigned: true, created: [], failed: [], ownersNotified: 0 };

  const claimed = await markTaskDraftConsumed(db, draftId);
  if (!claimed) return { alreadyAssigned: true, created: [], failed: [], ownersNotified: 0 };

  const draftTasks = draft.tasks ?? [];
  const normalizedRows: ValidatedPlanRow[] = rows.map((r, idx) => {
    const proposal = draftTasks[idx];
    const rawSub = r.subtasks ?? proposal?.subtasks;
    const subtasks: TaskSubtask[] = Array.isArray(rawSub)
      ? rawSub.map((s, sIdx) =>
          typeof s === 'string'
            ? { id: `st_${sIdx + 1}`, title: s, done: false }
            : s,
        )
      : [];
    return {
      title: r.title,
      ownerSlackId: r.ownerSlackId,
      dueDate: r.dueDate,
      dueTime: normalizeDueTime(r.dueTime ?? proposal?.dueTime) ?? '18:00',
      doneWhen: r.doneWhen,
      company: normalizeCompanyName(r.company ?? proposal?.company ?? null),
      priority: normalizePriority(r.priority ?? proposal?.priority),
      description: r.description ?? proposal?.description ?? null,
      subtasks,
    };
  });

  const res = await createAndNotifyTasks({
    db,
    slack,
    listRepo,
    listId: draft.listId,
    rows: normalizedRows,
    actorId,
    managerId: deps.managerId,
    contextTag: `assigned:${draftId}`,
    notifyOwners: deps.notifyOwners,
  });

  return { alreadyAssigned: false, ...res };
}

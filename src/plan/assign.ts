import type { SqlExecutor } from '../db/pool.js';
import { getTaskDraft, markTaskDraftConsumed } from '../db/repositories/drafts.js';
import { upsertTasks } from '../db/repositories/tasks.js';
import { recordAppEvent } from '../db/repositories/telemetry.js';
import { isValidIsoDate } from '../engine/dates.js';
import type { PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import type { DraftTaskProposal } from '../types/domain.js';

/**
 * Turning an approved plan into real work. The dashboard and the /pulse assign modal
 * both end here, so a task assigned from either place is created, recorded and
 * announced the same way.
 */

export interface PlanRowInput {
  title: string;
  ownerSlackId: string;
  dueDate: string;
  doneWhen: string;
  /** The manager removed this row from the plan. */
  skipped?: boolean;
}

export interface ValidatedPlan {
  /** Rows that will be created. */
  rows: Array<{ title: string; ownerSlackId: string; dueDate: string; doneWhen: string }>;
  /**
   * Every row, skipped ones removed, written back in draft form with a note on whatever
   * is wrong, so a failed approval can show the plan again with the problems marked.
   */
  proposals: DraftTaskProposal[];
  hasErrors: boolean;
}

export const MAX_PLAN_ROWS = 20;

export function validatePlanRows(
  input: PlanRowInput[],
  context: { todayIso: string; activeOwnerIds: Set<string> },
): ValidatedPlan {
  const rows: ValidatedPlan['rows'] = [];
  const proposals: DraftTaskProposal[] = [];
  let hasErrors = false;

  for (const raw of input.slice(0, MAX_PLAN_ROWS)) {
    if (raw.skipped) continue;

    const title = raw.title.trim().slice(0, 200);
    const doneWhen = raw.doneWhen.trim().slice(0, 1000);
    const owner = raw.ownerSlackId.trim();
    const due = raw.dueDate.trim();

    let ownerNote: string | null = null;
    if (!owner) ownerNote = 'Choose who this is for';
    else if (!context.activeOwnerIds.has(owner)) ownerNote = 'That person is not in the active team list';

    let dateNote: string | null = null;
    if (!due) dateNote = 'Pick a due date';
    else if (!isValidIsoDate(due)) dateNote = 'That is not a valid date';
    else if (due < context.todayIso) dateNote = `Pick ${context.todayIso} or later`;

    const rowOk = !ownerNote && !dateNote && Boolean(title) && Boolean(doneWhen);
    if (!rowOk) hasErrors = true;
    else rows.push({ title, ownerSlackId: owner, dueDate: due, doneWhen });

    proposals.push({
      title,
      ownerHint: '',
      resolvedOwnerId: owner && context.activeOwnerIds.has(owner) ? owner : null,
      ownerMatchNote: ownerNote,
      dueDate: due && isValidIsoDate(due) ? due : null,
      dateNote,
      doneWhen,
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
}

export interface AssignResult {
  /** Another request already approved this plan; nothing was created now. */
  alreadyAssigned: boolean;
  created: CreatedTask[];
  failed: Array<{ title: string; error: string }>;
  ownersNotified: number;
}

/**
 * Claim first, create second, the same order the reminder sweep uses: if the process
 * dies half way, some tasks may be missing but none can be created twice, and a double
 * click or a second tab cannot assign the plan a second time.
 */
export async function assignDraftTasks(deps: {
  db: SqlExecutor;
  slack: PulseSlackClient;
  listRepo: SlackListRepo;
  draftId: string;
  rows: ValidatedPlan['rows'];
  actorId: string;
  /** Tell each owner what they were given. Off for callers that confirm another way. */
  notifyOwners?: boolean;
}): Promise<AssignResult> {
  const { db, slack, listRepo, draftId, rows, actorId } = deps;

  const draft = await getTaskDraft(db, draftId);
  if (!draft) return { alreadyAssigned: true, created: [], failed: [], ownersNotified: 0 };

  const claimed = await markTaskDraftConsumed(db, draftId);
  if (!claimed) return { alreadyAssigned: true, created: [], failed: [], ownersNotified: 0 };

  const created: CreatedTask[] = [];
  const failed: AssignResult['failed'] = [];

  for (const row of rows) {
    try {
      const itemId = await listRepo.createTaskRow(draft.listId, {
        title: row.title,
        ownerSlackId: row.ownerSlackId,
        dueDate: row.dueDate,
        doneWhen: row.doneWhen,
        status: 'Not started',
      });

      await upsertTasks(db, [
        {
          slackListId: draft.listId,
          slackItemId: itemId,
          title: row.title,
          ownerSlackId: row.ownerSlackId,
          dueDate: row.dueDate,
          status: 'Not started',
          doneWhen: row.doneWhen,
          proofLink: null,
          proofFileIds: [],
          createdBy: actorId,
        },
      ]);

      created.push({
        slackItemId: itemId,
        title: row.title,
        ownerSlackId: row.ownerSlackId,
        dueDate: row.dueDate,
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

    for (const [ownerId, tasks] of byOwner) {
      const lines = tasks.map((t) => `• *${t.title}* — due ${t.dueDate}`).join('\n');
      try {
        await slack.postMessage({
          kind: 'dm',
          userId: ownerId,
          text:
            `<@${actorId}> gave you ${tasks.length === 1 ? 'a new task' : `${tasks.length} new tasks`}:\n` +
            `${lines}\n` +
            `It's in the Project Pulse list, with what "done" looks like. When it's finished, mark it done there and attach a link, file or screenshot as proof.`,
          contextLabel: `assigned:${draftId}`,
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
  }

  return { alreadyAssigned: false, created, failed, ownersNotified };
}

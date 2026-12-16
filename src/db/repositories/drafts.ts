import type { SqlExecutor } from '../pool.js';
import type { DraftTaskProposal } from '../../types/domain.js';

export async function saveTaskDraft(
  db: SqlExecutor,
  input: {
    id: string;
    createdBy: string;
    listId: string;
    prompt: string;
    tasks: DraftTaskProposal[];
  },
): Promise<void> {
  await db.query(
    `
    INSERT INTO task_drafts (id, created_by, list_id, prompt, tasks_json)
    VALUES ($1, $2, $3, $4, $5::jsonb)
    `,
    [input.id, input.createdBy, input.listId, input.prompt, JSON.stringify(input.tasks)],
  );
}

export async function getTaskDraft(
  db: SqlExecutor,
  id: string,
): Promise<{
  id: string;
  createdBy: string;
  listId: string;
  prompt: string;
  tasks: DraftTaskProposal[];
  consumedAt: Date | null;
} | null> {
  const res = await db.query<{
    id: string;
    created_by: string;
    list_id: string;
    prompt: string;
    tasks_json: DraftTaskProposal[] | string;
    consumed_at: Date | string | null;
  }>(
    `SELECT id, created_by, list_id, prompt, tasks_json, consumed_at
     FROM task_drafts WHERE id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) return null;
  const tasks =
    typeof row.tasks_json === 'string'
      ? (JSON.parse(row.tasks_json) as DraftTaskProposal[])
      : row.tasks_json;
  return {
    id: row.id,
    createdBy: row.created_by,
    listId: row.list_id,
    prompt: row.prompt,
    tasks,
    consumedAt: row.consumed_at ? new Date(row.consumed_at) : null,
  };
}

export async function markTaskDraftConsumed(db: SqlExecutor, id: string): Promise<boolean> {
  const res = await db.query(
    `UPDATE task_drafts SET consumed_at = NOW() WHERE id = $1 AND consumed_at IS NULL`,
    [id],
  );
  return (res.rowCount ?? 0) > 0;
}

export interface TaskDraftSummary {
  id: string;
  createdBy: string;
  prompt: string;
  taskCount: number;
  createdAt: Date;
  consumedAt: Date | null;
}

/** Newest plans first: those waiting for approval and those already assigned. */
export async function listRecentTaskDrafts(
  db: SqlExecutor,
  limit = 12,
): Promise<TaskDraftSummary[]> {
  const res = await db.query<{
    id: string;
    created_by: string;
    prompt: string;
    task_count: string | number;
    created_at: Date | string;
    consumed_at: Date | string | null;
  }>(
    `SELECT id, created_by, prompt, jsonb_array_length(tasks_json) AS task_count,
            created_at, consumed_at
     FROM task_drafts
     ORDER BY created_at DESC
     LIMIT $1`,
    [limit],
  );
  return res.rows.map((r) => ({
    id: r.id,
    createdBy: r.created_by,
    prompt: r.prompt,
    taskCount: Number(r.task_count),
    createdAt: new Date(r.created_at),
    consumedAt: r.consumed_at ? new Date(r.consumed_at) : null,
  }));
}

/** Saves the manager's edits to a plan that has not been approved yet. */
export async function updateTaskDraftTasks(
  db: SqlExecutor,
  id: string,
  tasks: DraftTaskProposal[],
): Promise<boolean> {
  const res = await db.query(
    `UPDATE task_drafts SET tasks_json = $2::jsonb WHERE id = $1 AND consumed_at IS NULL`,
    [id, JSON.stringify(tasks)],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Throws away a plan nobody approved. An approved plan is a record and stays. */
export async function discardTaskDraft(db: SqlExecutor, id: string): Promise<boolean> {
  const res = await db.query(`DELETE FROM task_drafts WHERE id = $1 AND consumed_at IS NULL`, [id]);
  return (res.rowCount ?? 0) > 0;
}

/** Looks up the most recent unconsumed draft created by a user within maxAgeMinutes. */
export async function getLatestUnconsumedDraftByUser(
  db: SqlExecutor,
  createdBy: string,
  maxAgeMinutes = 30,
): Promise<{
  id: string;
  createdBy: string;
  listId: string;
  prompt: string;
  tasks: DraftTaskProposal[];
  consumedAt: Date | null;
} | null> {
  const res = await db.query<{
    id: string;
    created_by: string;
    list_id: string;
    prompt: string;
    tasks_json: DraftTaskProposal[] | string;
    consumed_at: Date | string | null;
  }>(
    `SELECT id, created_by, list_id, prompt, tasks_json, consumed_at
     FROM task_drafts
     WHERE created_by = $1
       AND consumed_at IS NULL
       AND created_at >= NOW() - ($2 * INTERVAL '1 minute')
     ORDER BY created_at DESC
     LIMIT 1`,
    [createdBy, maxAgeMinutes],
  );
  const row = res.rows[0];
  if (!row) return null;
  const tasks =
    typeof row.tasks_json === 'string'
      ? (JSON.parse(row.tasks_json) as DraftTaskProposal[])
      : row.tasks_json;
  return {
    id: row.id,
    createdBy: row.created_by,
    listId: row.list_id,
    prompt: row.prompt,
    tasks,
    consumedAt: row.consumed_at ? new Date(row.consumed_at) : null,
  };
}

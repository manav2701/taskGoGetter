import type { SqlExecutor } from '../pool.js';
import type { TaskRecord, TaskStatus, UpsertTaskInput } from '../../types/domain.js';

interface TaskRow {
  slack_list_id: string;
  slack_item_id: string;
  title: string;
  owner_slack_id: string | null;
  due_date: string | Date | null;
  status: TaskStatus;
  done_when: string | null;
  proof_link: string | null;
  proof_file_ids: unknown;
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  archived: boolean;
}

function normalizeDate(val: string | Date | null): string | null {
  if (!val) return null;
  if (typeof val === 'string') return val.slice(0, 10);
  return val.toISOString().slice(0, 10);
}

function normalizeFileIds(val: unknown): string[] {
  if (Array.isArray(val)) return val.filter((v): v is string => typeof v === 'string');
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      return [];
    }
  }
  return [];
}

function mapTaskRow(row: TaskRow): TaskRecord {
  return {
    slackListId: row.slack_list_id,
    slackItemId: row.slack_item_id,
    title: row.title,
    ownerSlackId: row.owner_slack_id,
    dueDate: normalizeDate(row.due_date),
    status: row.status,
    doneWhen: row.done_when,
    proofLink: row.proof_link,
    proofFileIds: normalizeFileIds(row.proof_file_ids),
    createdBy: row.created_by,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    archived: row.archived,
  };
}

const TASK_COLUMNS = `
  slack_list_id, slack_item_id, title, owner_slack_id,
  TO_CHAR(due_date, 'YYYY-MM-DD') AS due_date,
  status, done_when, proof_link, proof_file_ids,
  created_by, created_at, updated_at, archived
`;

export async function upsertTasks(db: SqlExecutor, inputs: UpsertTaskInput[]): Promise<void> {
  if (inputs.length === 0) return;

  await db.transaction(async (tx) => {
    for (const item of inputs) {
      await tx.query(
        `
        INSERT INTO tasks (
          slack_list_id, slack_item_id, title, owner_slack_id,
          due_date, status, done_when, proof_link, proof_file_ids,
          created_by, updated_at, archived
        )
        VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9::jsonb, $10, NOW(), FALSE)
        ON CONFLICT (slack_item_id) DO UPDATE SET
          slack_list_id = EXCLUDED.slack_list_id,
          title = EXCLUDED.title,
          owner_slack_id = EXCLUDED.owner_slack_id,
          due_date = EXCLUDED.due_date,
          status = EXCLUDED.status,
          done_when = EXCLUDED.done_when,
          proof_link = COALESCE(EXCLUDED.proof_link, tasks.proof_link),
          proof_file_ids = CASE
            WHEN jsonb_array_length(EXCLUDED.proof_file_ids) > 0 THEN EXCLUDED.proof_file_ids
            ELSE tasks.proof_file_ids
          END,
          archived = FALSE,
          updated_at = NOW()
        `,
        [
          item.slackListId,
          item.slackItemId,
          item.title,
          item.ownerSlackId,
          item.dueDate,
          item.status,
          item.doneWhen,
          item.proofLink,
          JSON.stringify(item.proofFileIds),
          item.createdBy,
        ],
      );
    }
  });
}

export async function markMissingTasksArchived(
  db: SqlExecutor,
  slackListId: string,
  activeItemIds: string[],
): Promise<number> {
  if (activeItemIds.length === 0) {
    const res = await db.query(
      `UPDATE tasks SET archived = TRUE, updated_at = NOW()
       WHERE slack_list_id = $1 AND NOT archived`,
      [slackListId],
    );
    return res.rowCount ?? 0;
  }

  const res = await db.query(
    `UPDATE tasks SET archived = TRUE, updated_at = NOW()
     WHERE slack_list_id = $1
       AND NOT archived
       AND NOT (slack_item_id = ANY($2::text[]))`,
    [slackListId, activeItemIds],
  );
  return res.rowCount ?? 0;
}

export async function getTaskById(db: SqlExecutor, slackItemId: string): Promise<TaskRecord | null> {
  const res = await db.query<TaskRow>(
    `SELECT ${TASK_COLUMNS} FROM tasks WHERE slack_item_id = $1`,
    [slackItemId],
  );
  const row = res.rows[0];
  return row ? mapTaskRow(row) : null;
}

export async function listOpenTasks(db: SqlExecutor, slackListId?: string): Promise<TaskRecord[]> {
  const res = slackListId
    ? await db.query<TaskRow>(
        `SELECT ${TASK_COLUMNS} FROM tasks
         WHERE NOT archived AND status <> 'Done' AND slack_list_id = $1
         ORDER BY due_date ASC NULLS LAST, created_at ASC`,
        [slackListId],
      )
    : await db.query<TaskRow>(
        `SELECT ${TASK_COLUMNS} FROM tasks
         WHERE NOT archived AND status <> 'Done'
         ORDER BY due_date ASC NULLS LAST, created_at ASC`,
      );
  return res.rows.map(mapTaskRow);
}

export async function updateTaskLocalFields(
  db: SqlExecutor,
  slackItemId: string,
  patch: Partial<{
    ownerSlackId: string | null;
    dueDate: string | null;
    status: TaskStatus;
    proofLink: string | null;
    proofFileIds: string[];
  }>,
): Promise<void> {
  const sets: string[] = ['updated_at = NOW()'];
  const params: unknown[] = [];

  if (patch.ownerSlackId !== undefined) {
    params.push(patch.ownerSlackId);
    sets.push(`owner_slack_id = $${params.length}`);
  }
  if (patch.dueDate !== undefined) {
    params.push(patch.dueDate);
    sets.push(`due_date = $${params.length}::date`);
  }
  if (patch.status !== undefined) {
    params.push(patch.status);
    sets.push(`status = $${params.length}`);
  }
  if (patch.proofLink !== undefined) {
    params.push(patch.proofLink);
    sets.push(`proof_link = $${params.length}`);
  }
  if (patch.proofFileIds !== undefined) {
    params.push(JSON.stringify(patch.proofFileIds));
    sets.push(`proof_file_ids = $${params.length}::jsonb`);
  }

  params.push(slackItemId);
  await db.query(
    `UPDATE tasks SET ${sets.join(', ')} WHERE slack_item_id = $${params.length}`,
    params,
  );
}

export interface CompletedTaskHistoryItem {
  taskId: string;
  title: string;
  ownerSlackId: string | null;
  ownerName: string | null;
  dueDate: string | null;
  doneWhen: string | null;
  proofLink: string | null;
  verdictTier: string | null;
  verdictOutcome: string | null;
  verdictSummary: string | null;
  verdictModel: string | null;
  decidedAt: Date | null;
  humanOverride: boolean;
}

export async function listCompletedTasksHistory(
  db: SqlExecutor,
  filters: { ownerSlackId?: string; fromDate?: string; toDate?: string; limit?: number } = {},
): Promise<CompletedTaskHistoryItem[]> {
  const conditions = [`t.status = 'Done'`, `NOT t.archived`];
  const params: unknown[] = [];

  if (filters.ownerSlackId) {
    params.push(filters.ownerSlackId);
    conditions.push(`t.owner_slack_id = $${params.length}`);
  }
  if (filters.fromDate) {
    params.push(filters.fromDate);
    conditions.push(`COALESCE(lv.decided_at::date, t.updated_at::date) >= $${params.length}::date`);
  }
  if (filters.toDate) {
    params.push(filters.toDate);
    conditions.push(`COALESCE(lv.decided_at::date, t.updated_at::date) <= $${params.length}::date`);
  }

  const limit = filters.limit ?? 100;
  params.push(limit);

  const res = await db.query<{
    task_id: string;
    title: string;
    owner_slack_id: string | null;
    owner_name: string | null;
    due_date: string | null;
    done_when: string | null;
    proof_link: string | null;
    verdict_tier: string | null;
    verdict_outcome: string | null;
    verdict_summary: string | null;
    verdict_model: string | null;
    decided_at: Date | string | null;
    human_override: boolean | null;
  }>(
    `
    SELECT
      t.slack_item_id AS task_id,
      t.title,
      t.owner_slack_id,
      p.display_name AS owner_name,
      TO_CHAR(t.due_date, 'YYYY-MM-DD') AS due_date,
      t.done_when,
      t.proof_link,
      lv.tier AS verdict_tier,
      lv.outcome AS verdict_outcome,
      lv.summary AS verdict_summary,
      lv.model AS verdict_model,
      lv.decided_at,
      lv.human_override
    FROM tasks t
    LEFT JOIN people p ON p.slack_user_id = t.owner_slack_id
    LEFT JOIN LATERAL (
      SELECT tier, outcome, summary, model, decided_at, human_override
      FROM verdicts v
      WHERE v.task_id = t.slack_item_id
      ORDER BY v.decided_at DESC, v.id DESC
      LIMIT 1
    ) lv ON TRUE
    WHERE ${conditions.join(' AND ')}
    ORDER BY COALESCE(lv.decided_at, t.updated_at) DESC
    LIMIT $${params.length}
    `,
    params,
  );

  return res.rows.map((r) => ({
    taskId: r.task_id,
    title: r.title,
    ownerSlackId: r.owner_slack_id,
    ownerName: r.owner_name,
    dueDate: r.due_date,
    doneWhen: r.done_when,
    proofLink: r.proof_link,
    verdictTier: r.verdict_tier,
    verdictOutcome: r.verdict_outcome,
    verdictSummary: r.verdict_summary,
    verdictModel: r.verdict_model,
    decidedAt: r.decided_at ? new Date(r.decided_at) : null,
    humanOverride: Boolean(r.human_override),
  }));
}

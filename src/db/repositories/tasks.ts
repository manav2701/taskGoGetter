import type { SqlExecutor } from '../pool.js';
import type {
  TaskCommentRecord,
  TaskPriority,
  TaskRecord,
  TaskStatus,
  TaskSubtask,
  UpsertTaskInput,
} from '../../types/domain.js';

interface TaskRow {
  slack_list_id: string;
  slack_item_id: string;
  title: string;
  owner_slack_id: string | null;
  due_date: string | Date | null;
  due_time: string | null;
  status: TaskStatus;
  done_when: string | null;
  company: string | null;
  team_id: number | string | null;
  priority: string | null;
  description: string | null;
  subtasks: unknown;
  tags: unknown;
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

function normalizeJsonArray(val: unknown): unknown[] {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeStringArray(val: unknown): string[] {
  return normalizeJsonArray(val).filter((v): v is string => typeof v === 'string');
}

function normalizeSubtasks(val: unknown): TaskSubtask[] {
  const out: TaskSubtask[] = [];
  for (const item of normalizeJsonArray(val)) {
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      if (typeof obj.title === 'string' && obj.title.trim()) {
        out.push({
          id: typeof obj.id === 'string' && obj.id ? obj.id : `st_${out.length + 1}`,
          title: obj.title.trim(),
          done: Boolean(obj.done),
        });
      }
    }
  }
  return out;
}

function normalizePriority(val: string | null | undefined): TaskPriority {
  if (val === 'urgent' || val === 'high' || val === 'normal' || val === 'low') return val;
  return 'normal';
}

function mapTaskRow(row: TaskRow): TaskRecord {
  return {
    slackListId: row.slack_list_id,
    slackItemId: row.slack_item_id,
    title: row.title,
    ownerSlackId: row.owner_slack_id,
    dueDate: normalizeDate(row.due_date),
    dueTime: row.due_time ?? null,
    status: row.status,
    doneWhen: row.done_when,
    company: row.company ?? null,
    teamId: row.team_id !== null && row.team_id !== undefined ? Number(row.team_id) : null,
    priority: normalizePriority(row.priority),
    description: row.description ?? null,
    subtasks: normalizeSubtasks(row.subtasks),
    tags: normalizeStringArray(row.tags),
    proofLink: row.proof_link,
    proofFileIds: normalizeStringArray(row.proof_file_ids),
    createdBy: row.created_by,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    archived: row.archived,
  };
}

const TASK_COLUMNS = `
  slack_list_id, slack_item_id, title, owner_slack_id,
  TO_CHAR(due_date, 'YYYY-MM-DD') AS due_date,
  due_time,
  status, done_when, company, team_id, priority, description, subtasks, tags,
  proof_link, proof_file_ids,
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
          due_date, due_time, status, done_when, company, team_id, priority, description, subtasks, tags,
          proof_link, proof_file_ids, created_by, updated_at, archived
        )
        VALUES (
          $1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb,
          $15, $16::jsonb, $17, NOW(), FALSE
        )
        ON CONFLICT (slack_item_id) DO UPDATE SET
          slack_list_id = EXCLUDED.slack_list_id,
          title = EXCLUDED.title,
          owner_slack_id = EXCLUDED.owner_slack_id,
          due_date = EXCLUDED.due_date,
          due_time = COALESCE(EXCLUDED.due_time, tasks.due_time),
          status = EXCLUDED.status,
          done_when = EXCLUDED.done_when,
          company = COALESCE(EXCLUDED.company, tasks.company),
          team_id = COALESCE(EXCLUDED.team_id, tasks.team_id),
          priority = CASE WHEN $18 THEN EXCLUDED.priority ELSE tasks.priority END,
          description = COALESCE(EXCLUDED.description, tasks.description),
          subtasks = CASE
            WHEN jsonb_array_length(EXCLUDED.subtasks) > 0 THEN EXCLUDED.subtasks
            ELSE tasks.subtasks
          END,
          tags = CASE
            WHEN jsonb_array_length(EXCLUDED.tags) > 0 THEN EXCLUDED.tags
            ELSE tasks.tags
          END,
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
          item.dueTime ?? null,
          item.status,
          item.doneWhen,
          item.company ?? null,
          item.teamId ?? null,
          item.priority ?? 'normal',
          item.description ?? null,
          JSON.stringify(item.subtasks ?? []),
          JSON.stringify(item.tags ?? []),
          item.proofLink,
          JSON.stringify(item.proofFileIds),
          item.createdBy,
          item.priority !== undefined,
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

export async function listTasksFiltered(
  db: SqlExecutor,
  filters: {
    company?: string;
    teamId?: number;
    ownerSlackId?: string;
    status?: TaskStatus;
    priority?: TaskPriority;
    includeDone?: boolean;
    overdueOnly?: boolean;
    todayIso?: string;
    dueFrom?: string;
    dueTo?: string;
    search?: string;
    limit?: number;
  } = {},
): Promise<TaskRecord[]> {
  const conditions = ['NOT archived'];
  const params: unknown[] = [];

  if (!filters.includeDone && !filters.status) {
    conditions.push(`status <> 'Done'`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  if (filters.company) {
    params.push(filters.company);
    conditions.push(`LOWER(COALESCE(company, '')) = LOWER($${params.length})`);
  }
  if (filters.teamId && Number.isFinite(filters.teamId)) {
    params.push(filters.teamId);
    conditions.push(`team_id = $${params.length}`);
  }
  if (filters.ownerSlackId) {
    params.push(filters.ownerSlackId);
    conditions.push(`owner_slack_id = $${params.length}`);
  }
  if (filters.priority) {
    params.push(filters.priority);
    conditions.push(`priority = $${params.length}`);
  }
  if (filters.overdueOnly && filters.todayIso) {
    params.push(filters.todayIso);
    conditions.push(`due_date IS NOT NULL AND due_date < $${params.length}::date AND status <> 'Done'`);
  }
  if (filters.dueFrom) {
    params.push(filters.dueFrom);
    conditions.push(`due_date >= $${params.length}::date`);
  }
  if (filters.dueTo) {
    params.push(filters.dueTo);
    conditions.push(`due_date <= $${params.length}::date`);
  }
  if (filters.search?.trim()) {
    params.push(`%${filters.search.trim().toLowerCase()}%`);
    conditions.push(
      `(LOWER(title) LIKE $${params.length} OR LOWER(COALESCE(description, '')) LIKE $${params.length} OR LOWER(COALESCE(done_when, '')) LIKE $${params.length})`,
    );
  }

  const limit = Math.min(Math.max(filters.limit ?? 250, 1), 500);
  params.push(limit);

  const res = await db.query<TaskRow>(
    `SELECT ${TASK_COLUMNS} FROM tasks
     WHERE ${conditions.join(' AND ')}
     ORDER BY due_date ASC NULLS LAST,
       CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END ASC,
       created_at DESC
     LIMIT $${params.length}`,
    params,
  );
  return res.rows.map(mapTaskRow);
}

export async function updateTaskLocalFields(
  db: SqlExecutor,
  slackItemId: string,
  patch: Partial<{
    title: string;
    ownerSlackId: string | null;
    dueDate: string | null;
    dueTime: string | null;
    status: TaskStatus;
    doneWhen: string | null;
    company: string | null;
    teamId: number | null;
    priority: TaskPriority;
    description: string | null;
    subtasks: TaskSubtask[];
    tags: string[];
    proofLink: string | null;
    proofFileIds: string[];
  }>,
): Promise<void> {
  const sets: string[] = ['updated_at = NOW()'];
  const params: unknown[] = [];

  if (patch.title !== undefined) {
    params.push(patch.title);
    sets.push(`title = $${params.length}`);
  }
  if (patch.ownerSlackId !== undefined) {
    params.push(patch.ownerSlackId);
    sets.push(`owner_slack_id = $${params.length}`);
  }
  if (patch.dueDate !== undefined) {
    params.push(patch.dueDate);
    sets.push(`due_date = $${params.length}::date`);
  }
  if (patch.dueTime !== undefined) {
    params.push(patch.dueTime);
    sets.push(`due_time = $${params.length}`);
  }
  if (patch.status !== undefined) {
    params.push(patch.status);
    sets.push(`status = $${params.length}`);
  }
  if (patch.doneWhen !== undefined) {
    params.push(patch.doneWhen);
    sets.push(`done_when = $${params.length}`);
  }
  if (patch.company !== undefined) {
    params.push(patch.company);
    sets.push(`company = $${params.length}`);
  }
  if (patch.teamId !== undefined) {
    params.push(patch.teamId);
    sets.push(`team_id = $${params.length}`);
  }
  if (patch.priority !== undefined) {
    params.push(patch.priority);
    sets.push(`priority = $${params.length}`);
  }
  if (patch.description !== undefined) {
    params.push(patch.description);
    sets.push(`description = $${params.length}`);
  }
  if (patch.subtasks !== undefined) {
    params.push(JSON.stringify(patch.subtasks));
    sets.push(`subtasks = $${params.length}::jsonb`);
  }
  if (patch.tags !== undefined) {
    params.push(JSON.stringify(patch.tags));
    sets.push(`tags = $${params.length}::jsonb`);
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

export async function addTaskComment(
  db: SqlExecutor,
  input: { taskId: string; authorId?: string | null; authorName: string; body: string },
): Promise<TaskCommentRecord> {
  const res = await db.query<{
    id: number | string;
    task_id: string;
    author_id: string | null;
    author_name: string;
    body: string;
    created_at: Date | string;
  }>(
    `INSERT INTO task_comments (task_id, author_id, author_name, body)
     VALUES ($1, $2, $3, $4)
     RETURNING id, task_id, author_id, author_name, body, created_at`,
    [input.taskId, input.authorId ?? null, input.authorName, input.body],
  );
  const r = res.rows[0]!;
  return {
    id: Number(r.id),
    taskId: r.task_id,
    authorId: r.author_id,
    authorName: r.author_name,
    body: r.body,
    createdAt: new Date(r.created_at),
  };
}

export async function listTaskComments(
  db: SqlExecutor,
  taskId: string,
  limit = 50,
): Promise<TaskCommentRecord[]> {
  const res = await db.query<{
    id: number | string;
    task_id: string;
    author_id: string | null;
    author_name: string;
    body: string;
    created_at: Date | string;
  }>(
    `SELECT id, task_id, author_id, author_name, body, created_at
     FROM task_comments
     WHERE task_id = $1
     ORDER BY created_at ASC
     LIMIT $2`,
    [taskId, limit],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    taskId: r.task_id,
    authorId: r.author_id,
    authorName: r.author_name,
    body: r.body,
    createdAt: new Date(r.created_at),
  }));
}

export interface CompletedTaskHistoryItem {
  taskId: string;
  title: string;
  company: string | null;
  teamId: number | null;
  priority: TaskPriority;
  ownerSlackId: string | null;
  ownerName: string | null;
  dueDate: string | null;
  doneWhen: string | null;
  proofLink: string | null;
  verdictTier: string | null;
  verdictOutcome: string | null;
  verdictAiScore: number | null;
  verdictSummary: string | null;
  verdictModel: string | null;
  decidedAt: Date | null;
  humanOverride: boolean;
}

export async function deleteTaskCompletely(
  db: SqlExecutor,
  slackItemId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.query(`SELECT set_config('pulse.allow_verdict_delete', '1', true)`);
    await tx.query(`DELETE FROM verdicts WHERE task_id = $1`, [slackItemId]);
    await tx.query(`DELETE FROM proofs WHERE task_id = $1`, [slackItemId]);
    await tx.query(`DELETE FROM nudges WHERE task_id = $1`, [slackItemId]);
    await tx.query(`DELETE FROM blocked_episodes WHERE task_id = $1`, [slackItemId]);
    await tx.query(`DELETE FROM task_comments WHERE task_id = $1`, [slackItemId]);
    const res = await tx.query(`DELETE FROM tasks WHERE slack_item_id = $1`, [slackItemId]);
    return (res.rowCount ?? 0) > 0;
  });
}

export async function listCompletedTasksHistory(
  db: SqlExecutor,
  filters: {
    ownerSlackId?: string;
    company?: string;
    teamId?: number;
    fromDate?: string;
    toDate?: string;
    limit?: number;
  } = {},
): Promise<CompletedTaskHistoryItem[]> {
  const conditions = [`t.status = 'Done'`, `NOT t.archived`];
  const params: unknown[] = [];

  if (filters.ownerSlackId) {
    params.push(filters.ownerSlackId);
    conditions.push(`t.owner_slack_id = $${params.length}`);
  }
  if (filters.company) {
    params.push(filters.company);
    conditions.push(`LOWER(COALESCE(t.company, '')) = LOWER($${params.length})`);
  }
  if (filters.teamId && Number.isFinite(filters.teamId)) {
    params.push(filters.teamId);
    conditions.push(`t.team_id = $${params.length}`);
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
    company: string | null;
    team_id: number | string | null;
    priority: string | null;
    owner_slack_id: string | null;
    owner_name: string | null;
    due_date: string | null;
    done_when: string | null;
    proof_link: string | null;
    verdict_tier: string | null;
    verdict_outcome: string | null;
    verdict_ai_score: number | string | null;
    verdict_summary: string | null;
    verdict_model: string | null;
    decided_at: Date | string | null;
    human_override: boolean | null;
  }>(
    `
    SELECT
      t.slack_item_id AS task_id,
      t.title,
      t.company,
      t.team_id,
      t.priority,
      t.owner_slack_id,
      p.display_name AS owner_name,
      TO_CHAR(t.due_date, 'YYYY-MM-DD') AS due_date,
      t.done_when,
      t.proof_link,
      lv.tier AS verdict_tier,
      lv.outcome AS verdict_outcome,
      lv.ai_score AS verdict_ai_score,
      lv.summary AS verdict_summary,
      lv.model AS verdict_model,
      lv.decided_at,
      lv.human_override
    FROM tasks t
    LEFT JOIN people p ON p.slack_user_id = t.owner_slack_id
    LEFT JOIN LATERAL (
      SELECT tier, outcome, ai_score, summary, model, decided_at, human_override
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
    company: r.company ?? null,
    teamId: r.team_id !== null && r.team_id !== undefined ? Number(r.team_id) : null,
    priority: normalizePriority(r.priority),
    ownerSlackId: r.owner_slack_id,
    ownerName: r.owner_name,
    dueDate: r.due_date,
    doneWhen: r.done_when,
    proofLink: r.proof_link,
    verdictTier: r.verdict_tier,
    verdictOutcome: r.verdict_outcome,
    verdictAiScore:
      r.verdict_ai_score !== null && r.verdict_ai_score !== undefined
        ? Number(r.verdict_ai_score)
        : null,
    verdictSummary: r.verdict_summary,
    verdictModel: r.verdict_model,
    decidedAt: r.decided_at ? new Date(r.decided_at) : null,
    humanOverride: Boolean(r.human_override),
  }));
}

export interface MonthlyCompletionChecklistItem {
  slackUserId: string;
  displayName: string;
  email: string | null;
  avatarUrl: string | null;
  companies: string[];
  roleTitle: string | null;
  completedCount: number;
  openCount: number;
  avgAiScore: number | null;
  completedTasks: Array<{
    taskId: string;
    title: string;
    company: string | null;
    completedDate: string;
    aiScore: number | null;
  }>;
}

export async function listMonthlyCompletionChecklist(
  db: SqlExecutor,
  opts: {
    fromDate: string;
    toDate: string;
    company?: string;
    teamId?: number;
  },
): Promise<MonthlyCompletionChecklistItem[]> {
  const openConds = [`NOT archived`, `status <> 'Done'`, `owner_slack_id IS NOT NULL`];
  const openParams: unknown[] = [];
  if (opts.company) {
    openParams.push(opts.company);
    openConds.push(`LOWER(COALESCE(company, '')) = LOWER($${openParams.length})`);
  }
  if (opts.teamId && Number.isFinite(opts.teamId)) {
    openParams.push(opts.teamId);
    openConds.push(`team_id = $${openParams.length}`);
  }

  const [peopleRes, completedRows, openRes] = await Promise.all([
    db.query<{
      slack_user_id: string;
      display_name: string;
      email: string | null;
      avatar_url: string | null;
      companies: unknown;
      role_title: string | null;
    }>(
      `SELECT slack_user_id, display_name, email, avatar_url, companies, role_title
       FROM people
       WHERE active = TRUE
       ORDER BY LOWER(display_name) ASC`,
    ),
    listCompletedTasksHistory(db, {
      fromDate: opts.fromDate,
      toDate: opts.toDate,
      company: opts.company,
      teamId: opts.teamId,
      limit: 500,
    }),
    db.query<{ owner_slack_id: string; open_count: number | string }>(
      `SELECT owner_slack_id, COUNT(*)::int AS open_count
       FROM tasks
       WHERE ${openConds.join(' AND ')}
       GROUP BY owner_slack_id`,
      openParams,
    ),
  ]);

  const openByOwner = new Map<string, number>();
  for (const r of openRes.rows) {
    openByOwner.set(r.owner_slack_id, Number(r.open_count));
  }

  const completedByOwner = new Map<
    string,
    Array<{
      taskId: string;
      title: string;
      company: string | null;
      completedDate: string;
      aiScore: number | null;
    }>
  >();
  for (const c of completedRows) {
    if (!c.ownerSlackId) continue;
    const arr = completedByOwner.get(c.ownerSlackId) ?? [];
    arr.push({
      taskId: c.taskId,
      title: c.title,
      company: c.company,
      completedDate: (c.decidedAt ? c.decidedAt.toISOString().slice(0, 10) : opts.fromDate),
      aiScore: c.verdictAiScore,
    });
    completedByOwner.set(c.ownerSlackId, arr);
  }

  const items: MonthlyCompletionChecklistItem[] = [];
  for (const p of peopleRes.rows) {
    const companies = normalizeStringArray(p.companies);
    if (
      opts.company &&
      !companies.some((c) => c.toLowerCase() === opts.company!.toLowerCase()) &&
      !completedByOwner.has(p.slack_user_id) &&
      !openByOwner.has(p.slack_user_id)
    ) {
      continue;
    }
    const doneList = completedByOwner.get(p.slack_user_id) ?? [];
    const scored = doneList
      .map((d) => d.aiScore)
      .filter((s): s is number => s !== null && Number.isFinite(s));
    const avgAiScore =
      scored.length > 0
        ? Math.round(scored.reduce((sum, v) => sum + v, 0) / scored.length)
        : null;

    items.push({
      slackUserId: p.slack_user_id,
      displayName: p.display_name,
      email: p.email,
      avatarUrl: p.avatar_url,
      companies,
      roleTitle: p.role_title,
      completedCount: doneList.length,
      openCount: openByOwner.get(p.slack_user_id) ?? 0,
      avgAiScore,
      completedTasks: doneList,
    });
  }

  items.sort(
    (a, b) =>
      b.completedCount - a.completedCount ||
      b.openCount - a.openCount ||
      a.displayName.localeCompare(b.displayName),
  );
  return items;
}

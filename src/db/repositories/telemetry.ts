import type { SqlExecutor } from '../pool.js';

export interface SweepRunRecord {
  id: number;
  startedAt: Date;
  finishedAt: Date | null;
  status: 'running' | 'ok' | 'error';
  tasksSeen: number;
  nudgesSent: number;
  verdictsMade: number;
  errorCount: number;
  errorMessage: string | null;
  dryRun: boolean;
}

export async function startSweepRun(db: SqlExecutor, dryRun: boolean): Promise<number> {
  const res = await db.query<{ id: string | number }>(
    `INSERT INTO sweep_runs (status, dry_run) VALUES ('running', $1) RETURNING id`,
    [dryRun],
  );
  return Number(res.rows[0]!.id);
}

export async function finishSweepRun(
  db: SqlExecutor,
  runId: number,
  stats: {
    status: 'ok' | 'error';
    tasksSeen: number;
    nudgesSent: number;
    verdictsMade?: number;
    errorCount: number;
    errorMessage?: string | null;
  },
): Promise<void> {
  await db.query(
    `
    UPDATE sweep_runs
    SET finished_at = NOW(),
        status = $2,
        tasks_seen = $3,
        nudges_sent = $4,
        verdicts_made = $5,
        error_count = $6,
        error_message = $7
    WHERE id = $1
    `,
    [
      runId,
      stats.status,
      stats.tasksSeen,
      stats.nudgesSent,
      stats.verdictsMade ?? 0,
      stats.errorCount,
      stats.errorMessage ?? null,
    ],
  );
}

export async function getLatestSweepRun(db: SqlExecutor): Promise<SweepRunRecord | null> {
  const res = await db.query<{
    id: string | number;
    started_at: Date | string;
    finished_at: Date | string | null;
    status: 'running' | 'ok' | 'error';
    tasks_seen: number;
    nudges_sent: number;
    verdicts_made: number;
    error_count: number;
    error_message: string | null;
    dry_run: boolean;
  }>(
    `SELECT id, started_at, finished_at, status, tasks_seen, nudges_sent,
            verdicts_made, error_count, error_message, dry_run
     FROM sweep_runs ORDER BY started_at DESC LIMIT 1`,
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    id: Number(r.id),
    startedAt: new Date(r.started_at),
    finishedAt: r.finished_at ? new Date(r.finished_at) : null,
    status: r.status,
    tasksSeen: r.tasks_seen,
    nudgesSent: r.nudges_sent,
    verdictsMade: r.verdicts_made,
    errorCount: r.error_count,
    errorMessage: r.error_message,
    dryRun: r.dry_run,
  };
}

export async function recordAppEvent(
  db: SqlExecutor,
  input: {
    level: 'info' | 'warn' | 'error';
    category: string;
    message: string;
    meta?: Record<string, unknown>;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO app_events (level, category, message, meta) VALUES ($1, $2, $3, $4::jsonb)`,
    [input.level, input.category, input.message, JSON.stringify(input.meta ?? {})],
  );
}

export async function countErrorsSince(db: SqlExecutor, since: Date): Promise<number> {
  const res = await db.query<{ cnt: string | number }>(
    `SELECT COUNT(*) AS cnt FROM app_events WHERE level = 'error' AND created_at >= $1`,
    [since.toISOString()],
  );
  return Number(res.rows[0]?.cnt ?? 0);
}

export const AUDIT_ACTIVITY_CATEGORIES = [
  'task_created',
  'task_updated',
  'task_deleted',
  'teams',
  'rbac',
  'review_override',
] as const;

export interface AuditActivityEvent {
  id: number;
  level: string;
  category: string;
  message: string;
  meta: Record<string, unknown>;
  createdAt: Date;
}

export async function listAuditActivityEvents(
  db: SqlExecutor,
  opts: { category?: string; limit?: number } = {},
): Promise<AuditActivityEvent[]> {
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
  const categories = opts.category && (AUDIT_ACTIVITY_CATEGORIES as readonly string[]).includes(opts.category)
    ? [opts.category]
    : [...AUDIT_ACTIVITY_CATEGORIES];

  const res = await db.query<{
    id: string | number;
    level: string;
    category: string;
    message: string;
    meta: Record<string, unknown> | string;
    created_at: Date | string;
  }>(
    `SELECT id, level, category, message, meta, created_at
     FROM app_events
     WHERE category = ANY($1::text[])
     ORDER BY created_at DESC, id DESC
     LIMIT $2`,
    [categories, limit],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    level: r.level,
    category: r.category,
    message: r.message,
    meta: typeof r.meta === 'string' ? (JSON.parse(r.meta) as Record<string, unknown>) : r.meta,
    createdAt: new Date(r.created_at),
  }));
}

export async function listRecentAppEvents(
  db: SqlExecutor,
  limit = 40,
): Promise<
  Array<{
    id: number;
    level: string;
    category: string;
    message: string;
    meta: Record<string, unknown>;
    createdAt: Date;
  }>
> {
  const res = await db.query<{
    id: string | number;
    level: string;
    category: string;
    message: string;
    meta: Record<string, unknown> | string;
    created_at: Date | string;
  }>(
    `SELECT id, level, category, message, meta, created_at
     FROM app_events ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    level: r.level,
    category: r.category,
    message: r.message,
    meta: typeof r.meta === 'string' ? (JSON.parse(r.meta) as Record<string, unknown>) : r.meta,
    createdAt: new Date(r.created_at),
  }));
}

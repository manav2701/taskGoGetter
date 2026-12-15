import type { SqlExecutor } from '../pool.js';
import type { NudgeRecord, RungNumber } from '../../types/domain.js';

interface NudgeRow {
  id: number | string;
  task_id: string;
  rung: number;
  due_date_snapshot: string;
  sent_at: Date | string;
  slack_ts: string | null;
  channel_id: string | null;
  snoozed_until: Date | string | null;
  dry_run: boolean;
}

function mapNudgeRow(r: NudgeRow): NudgeRecord {
  return {
    id: Number(r.id),
    taskId: r.task_id,
    rung: r.rung as RungNumber,
    dueDateSnapshot: r.due_date_snapshot,
    sentAt: new Date(r.sent_at),
    slackTs: r.slack_ts,
    channelId: r.channel_id,
    snoozedUntil: r.snoozed_until ? new Date(r.snoozed_until) : null,
    dryRun: r.dry_run,
  };
}

export interface TaskNudgeSummary {
  sentRungsForDueDate: Set<RungNumber>;
  totalNudgesSent: number;
  highestRungSent: RungNumber;
  snoozedUntil: Date | null;
}

export async function getNudgeSummariesForTasks(
  db: SqlExecutor,
  tasks: Array<{ slackItemId: string; dueDate: string | null }>,
): Promise<Map<string, TaskNudgeSummary>> {
  const map = new Map<string, TaskNudgeSummary>();
  if (tasks.length === 0) return map;

  const taskIds = tasks.map((t) => t.slackItemId);
  const dueById = new Map(tasks.map((t) => [t.slackItemId, t.dueDate]));

  const res = await db.query<NudgeRow>(
    `SELECT id, task_id, rung, TO_CHAR(due_date_snapshot, 'YYYY-MM-DD') AS due_date_snapshot,
            sent_at, slack_ts, channel_id, snoozed_until, dry_run
     FROM nudges
     WHERE task_id = ANY($1::text[])
     ORDER BY sent_at DESC, id DESC`,
    [taskIds],
  );

  for (const taskId of taskIds) {
    map.set(taskId, {
      sentRungsForDueDate: new Set<RungNumber>(),
      totalNudgesSent: 0,
      highestRungSent: 0,
      snoozedUntil: null,
    });
  }

  for (const row of res.rows) {
    const summary = map.get(row.task_id);
    if (!summary) continue;

    if (row.rung >= 1 && row.rung <= 5) {
      summary.totalNudgesSent += 1;
      if (row.rung > summary.highestRungSent) {
        summary.highestRungSent = row.rung as RungNumber;
      }
      const currentDue = dueById.get(row.task_id);
      if (currentDue && row.due_date_snapshot === currentDue) {
        summary.sentRungsForDueDate.add(row.rung as RungNumber);
      }
    }

    if (row.snoozed_until) {
      const snoozeDate = new Date(row.snoozed_until);
      if (!summary.snoozedUntil || snoozeDate > summary.snoozedUntil) {
        summary.snoozedUntil = snoozeDate;
      }
    }
  }

  return map;
}

export async function recordNudgeIfAbsent(
  db: SqlExecutor,
  input: {
    taskId: string;
    rung: 1 | 2 | 3 | 4 | 5;
    dueDateSnapshot: string;
    slackTs: string | null;
    channelId: string | null;
    dryRun: boolean;
  },
): Promise<{ inserted: boolean; record: NudgeRecord | null }> {
  const res = await db.query<NudgeRow>(
    `
    INSERT INTO nudges (task_id, rung, due_date_snapshot, slack_ts, channel_id, dry_run)
    VALUES ($1, $2, $3::date, $4, $5, $6)
    ON CONFLICT (task_id, rung, due_date_snapshot) DO NOTHING
    RETURNING id, task_id, rung, TO_CHAR(due_date_snapshot, 'YYYY-MM-DD') AS due_date_snapshot,
              sent_at, slack_ts, channel_id, snoozed_until, dry_run
    `,
    [input.taskId, input.rung, input.dueDateSnapshot, input.slackTs, input.channelId, input.dryRun],
  );

  const row = res.rows[0];
  return row ? { inserted: true, record: mapNudgeRow(row) } : { inserted: false, record: null };
}

export async function findTaskIdByNudgeThread(
  db: SqlExecutor,
  channelId: string,
  threadTs: string,
): Promise<string | null> {
  const res = await db.query<{ task_id: string }>(
    `SELECT task_id FROM nudges
     WHERE channel_id = $1 AND slack_ts = $2
     ORDER BY sent_at DESC
     LIMIT 1`,
    [channelId, threadTs],
  );
  return res.rows[0]?.task_id ?? null;
}

/**
 * Claims a rung for a task BEFORE the DM is sent, so the Postgres unique constraint
 * (task_id, rung, due_date_snapshot) — not the cron tick — is what guarantees a rung
 * is delivered at most once. A redeploy mid-sweep can therefore drop a nudge, but can
 * never duplicate one. Call `recordNudgeDelivery` after a successful send and
 * `releaseNudgeClaim` if the send fails, so the next sweep can retry.
 */
export async function claimNudgeRung(
  db: SqlExecutor,
  input: {
    taskId: string;
    rung: 1 | 2 | 3 | 4 | 5;
    dueDateSnapshot: string;
    dryRun: boolean;
  },
): Promise<boolean> {
  const res = await db.query<{ id: number | string }>(
    `
    INSERT INTO nudges (task_id, rung, due_date_snapshot, dry_run)
    VALUES ($1, $2, $3::date, $4)
    ON CONFLICT (task_id, rung, due_date_snapshot) DO NOTHING
    RETURNING id
    `,
    [input.taskId, input.rung, input.dueDateSnapshot, input.dryRun],
  );
  return res.rows.length > 0;
}

export async function recordNudgeDelivery(
  db: SqlExecutor,
  input: {
    taskId: string;
    rung: 1 | 2 | 3 | 4 | 5;
    dueDateSnapshot: string;
    slackTs: string | null;
    channelId: string | null;
  },
): Promise<void> {
  await db.query(
    `
    UPDATE nudges
       SET slack_ts = $4, channel_id = $5, sent_at = NOW()
     WHERE task_id = $1 AND rung = $2 AND due_date_snapshot = $3::date
    `,
    [input.taskId, input.rung, input.dueDateSnapshot, input.slackTs, input.channelId],
  );
}

/** Undoes a claim whose send failed, so the rung is retried on the next sweep. */
export async function releaseNudgeClaim(
  db: SqlExecutor,
  input: { taskId: string; rung: 1 | 2 | 3 | 4 | 5; dueDateSnapshot: string },
): Promise<void> {
  await db.query(
    `DELETE FROM nudges
      WHERE task_id = $1 AND rung = $2 AND due_date_snapshot = $3::date AND slack_ts IS NULL`,
    [input.taskId, input.rung, input.dueDateSnapshot],
  );
}

export async function recordSnooze(
  db: SqlExecutor,
  input: {
    taskId: string;
    newDueDateSnapshot: string;
    snoozedUntil: Date;
    channelId?: string | null;
    slackTs?: string | null;
  },
): Promise<void> {
  await db.query(
    `
    INSERT INTO nudges (task_id, rung, due_date_snapshot, slack_ts, channel_id, snoozed_until, dry_run)
    VALUES ($1, 0, $2::date, $3, $4, $5, FALSE)
    ON CONFLICT (task_id, rung, due_date_snapshot) DO UPDATE SET
      snoozed_until = EXCLUDED.snoozed_until,
      sent_at = NOW(),
      slack_ts = COALESCE(EXCLUDED.slack_ts, nudges.slack_ts),
      channel_id = COALESCE(EXCLUDED.channel_id, nudges.channel_id)
    `,
    [
      input.taskId,
      input.newDueDateSnapshot,
      input.slackTs ?? null,
      input.channelId ?? null,
      input.snoozedUntil.toISOString(),
    ],
  );
}

export async function countNudgesSentSince(db: SqlExecutor, since: Date): Promise<number> {
  const res = await db.query<{ cnt: string | number }>(
    `SELECT COUNT(*) AS cnt FROM nudges WHERE rung >= 1 AND sent_at >= $1`,
    [since.toISOString()],
  );
  return Number(res.rows[0]?.cnt ?? 0);
}

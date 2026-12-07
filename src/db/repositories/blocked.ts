import type { SqlExecutor } from '../pool.js';

export interface BlockedEpisode {
  id: number;
  taskId: string;
  reason: string | null;
  blockedAt: Date;
  blockedBy: string | null;
  checkinCount: number;
  lastCheckinAt: Date | null;
  nextCheckinDate: string;
  managerNotifiedAt: Date | null;
}

interface BlockedEpisodeRow {
  id: number | string;
  task_id: string;
  reason: string | null;
  blocked_at: Date | string;
  blocked_by: string | null;
  checkin_count: number;
  last_checkin_at: Date | string | null;
  next_checkin_date: string;
  manager_notified_at: Date | string | null;
}

const EPISODE_COLUMNS = `
  id, task_id, reason, blocked_at, blocked_by, checkin_count, last_checkin_at,
  TO_CHAR(next_checkin_date, 'YYYY-MM-DD') AS next_checkin_date, manager_notified_at
`;

function mapEpisode(r: BlockedEpisodeRow): BlockedEpisode {
  return {
    id: Number(r.id),
    taskId: r.task_id,
    reason: r.reason,
    blockedAt: new Date(r.blocked_at),
    blockedBy: r.blocked_by,
    checkinCount: r.checkin_count,
    lastCheckinAt: r.last_checkin_at ? new Date(r.last_checkin_at) : null,
    nextCheckinDate: r.next_checkin_date,
    managerNotifiedAt: r.manager_notified_at ? new Date(r.manager_notified_at) : null,
  };
}

/**
 * Starts a stretch of being blocked, or refreshes the reason if one is already open.
 * The partial unique index means a second tap updates rather than duplicating.
 */
export async function openBlockedEpisode(
  db: SqlExecutor,
  input: {
    taskId: string;
    reason: string | null;
    blockedBy: string | null;
    nextCheckinDate: string;
  },
): Promise<BlockedEpisode> {
  const existing = await getOpenBlockedEpisode(db, input.taskId);
  if (existing) {
    const res = await db.query<BlockedEpisodeRow>(
      `UPDATE blocked_episodes
          SET reason = COALESCE($2, reason),
              blocked_by = COALESCE($3, blocked_by)
        WHERE id = $1
        RETURNING ${EPISODE_COLUMNS}`,
      [existing.id, input.reason, input.blockedBy],
    );
    return mapEpisode(res.rows[0]!);
  }

  const res = await db.query<BlockedEpisodeRow>(
    `INSERT INTO blocked_episodes (task_id, reason, blocked_by, next_checkin_date)
     VALUES ($1, $2, $3, $4::date)
     RETURNING ${EPISODE_COLUMNS}`,
    [input.taskId, input.reason, input.blockedBy, input.nextCheckinDate],
  );
  return mapEpisode(res.rows[0]!);
}

export async function getOpenBlockedEpisode(
  db: SqlExecutor,
  taskId: string,
): Promise<BlockedEpisode | null> {
  const res = await db.query<BlockedEpisodeRow>(
    `SELECT ${EPISODE_COLUMNS} FROM blocked_episodes
      WHERE task_id = $1 AND cleared_at IS NULL
      LIMIT 1`,
    [taskId],
  );
  const row = res.rows[0];
  return row ? mapEpisode(row) : null;
}

export async function listOpenBlockedEpisodes(db: SqlExecutor): Promise<BlockedEpisode[]> {
  const res = await db.query<BlockedEpisodeRow>(
    `SELECT ${EPISODE_COLUMNS} FROM blocked_episodes
      WHERE cleared_at IS NULL
      ORDER BY blocked_at ASC`,
  );
  return res.rows.map(mapEpisode);
}

/**
 * Claims a check-in before it is sent.
 *
 * The `next_checkin_date <= today` guard inside the UPDATE is what makes this safe:
 * only one caller can win, so two sweeps (or two instances) cannot both send. As with
 * nudges, a crash after the claim drops one check-in rather than sending it twice.
 */
export async function claimBlockedCheckin(
  db: SqlExecutor,
  input: { episodeId: number; todayIso: string; nextCheckinDate: string },
): Promise<BlockedEpisode | null> {
  const res = await db.query<BlockedEpisodeRow>(
    `UPDATE blocked_episodes
        SET checkin_count = checkin_count + 1,
            last_checkin_at = NOW(),
            next_checkin_date = $3::date
      WHERE id = $1
        AND cleared_at IS NULL
        AND next_checkin_date <= $2::date
      RETURNING ${EPISODE_COLUMNS}`,
    [input.episodeId, input.todayIso, input.nextCheckinDate],
  );
  const row = res.rows[0];
  return row ? mapEpisode(row) : null;
}

/** Pushes the next check-in out, e.g. when the owner says they are still stuck. */
export async function deferBlockedCheckin(
  db: SqlExecutor,
  input: { taskId: string; nextCheckinDate: string },
): Promise<void> {
  await db.query(
    `UPDATE blocked_episodes
        SET next_checkin_date = $2::date
      WHERE task_id = $1 AND cleared_at IS NULL`,
    [input.taskId, input.nextCheckinDate],
  );
}

export async function markManagerNotified(db: SqlExecutor, episodeId: number): Promise<void> {
  await db.query(
    `UPDATE blocked_episodes SET manager_notified_at = NOW()
      WHERE id = $1 AND manager_notified_at IS NULL`,
    [episodeId],
  );
}

/**
 * Ends the stretch of being blocked. Called when the owner taps Unblocked, and also by
 * the sweep when someone changes the status directly in the Slack List — the List is
 * the human-facing record, so a change there has to be honoured.
 */
export async function clearBlockedEpisode(
  db: SqlExecutor,
  input: { taskId: string; clearedBy: string | null },
): Promise<boolean> {
  const res = await db.query(
    `UPDATE blocked_episodes
        SET cleared_at = NOW(), cleared_by = $2
      WHERE task_id = $1 AND cleared_at IS NULL`,
    [input.taskId, input.clearedBy],
  );
  return (res.rowCount ?? 0) > 0;
}

/** How many separate stretches of being blocked this task has had. */
export async function countBlockedEpisodes(db: SqlExecutor, taskId: string): Promise<number> {
  const res = await db.query<{ cnt: string | number }>(
    `SELECT COUNT(*) AS cnt FROM blocked_episodes WHERE task_id = $1`,
    [taskId],
  );
  return Number(res.rows[0]?.cnt ?? 0);
}

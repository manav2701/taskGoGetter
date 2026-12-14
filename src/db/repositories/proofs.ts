import type { SqlExecutor } from '../pool.js';
import type { ProofKind, ProofRecord } from '../../types/domain.js';

interface ProofRow {
  id: number | string;
  task_id: string;
  kind: ProofKind;
  slack_file_id: string | null;
  sha256: string | null;
  original_filename: string | null;
  mime_type: string | null;
  file_size_bytes: string | number | null;
  url: string | null;
  note: string | null;
  submitted_by: string;
  submitted_at: Date | string;
  dm_channel_id: string | null;
  dm_thread_ts: string | null;
}

function mapProofRow(r: ProofRow): ProofRecord {
  return {
    id: Number(r.id),
    taskId: r.task_id,
    kind: r.kind,
    slackFileId: r.slack_file_id,
    sha256: r.sha256,
    originalFilename: r.original_filename,
    mimeType: r.mime_type,
    fileSizeBytes: r.file_size_bytes === null ? null : Number(r.file_size_bytes),
    url: r.url,
    note: r.note,
    submittedBy: r.submitted_by,
    submittedAt: new Date(r.submitted_at),
    dmChannelId: r.dm_channel_id,
    dmThreadTs: r.dm_thread_ts,
  };
}

export async function insertProof(
  db: SqlExecutor,
  input: {
    taskId: string;
    kind: ProofKind;
    slackFileId?: string | null;
    sha256?: string | null;
    originalFilename?: string | null;
    mimeType?: string | null;
    fileSizeBytes?: number | null;
    url?: string | null;
    note?: string | null;
    submittedBy: string;
    dmChannelId?: string | null;
    dmThreadTs?: string | null;
  },
): Promise<ProofRecord> {
  const res = await db.query<ProofRow>(
    `
    INSERT INTO proofs (
      task_id, kind, slack_file_id, sha256, original_filename,
      mime_type, file_size_bytes, url, note, submitted_by,
      dm_channel_id, dm_thread_ts
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
    RETURNING id, task_id, kind, slack_file_id, sha256, original_filename,
              mime_type, file_size_bytes, url, note, submitted_by, submitted_at,
              dm_channel_id, dm_thread_ts
    `,
    [
      input.taskId,
      input.kind,
      input.slackFileId ?? null,
      input.sha256 ?? null,
      input.originalFilename ?? null,
      input.mimeType ?? null,
      input.fileSizeBytes ?? null,
      input.url ?? null,
      input.note ?? null,
      input.submittedBy,
      input.dmChannelId ?? null,
      input.dmThreadTs ?? null,
    ],
  );
  return mapProofRow(res.rows[0]!);
}

export async function getProofById(db: SqlExecutor, id: number): Promise<ProofRecord | null> {
  const res = await db.query<ProofRow>(
    `SELECT id, task_id, kind, slack_file_id, sha256, original_filename,
            mime_type, file_size_bytes, url, note, submitted_by, submitted_at,
            dm_channel_id, dm_thread_ts
     FROM proofs WHERE id = $1`,
    [id],
  );
  return res.rows[0] ? mapProofRow(res.rows[0]) : null;
}

export async function listFileProofsForIntegrityCheck(
  db: SqlExecutor,
  limit = 100,
): Promise<ProofRecord[]> {
  const res = await db.query<ProofRow>(
    `SELECT p.id, p.task_id, p.kind, p.slack_file_id, p.sha256, p.original_filename,
            p.mime_type, p.file_size_bytes, p.url, p.note, p.submitted_by, p.submitted_at,
            p.dm_channel_id, p.dm_thread_ts
     FROM proofs p
     WHERE p.kind = 'file' AND p.slack_file_id IS NOT NULL AND p.sha256 IS NOT NULL
     ORDER BY p.submitted_at DESC
     LIMIT $1`,
    [limit],
  );
  return res.rows.map(mapProofRow);
}

export interface PendingReviewItem {
  proofId: number;
  taskId: string;
  taskTitle: string;
  doneWhen: string | null;
  dueDate: string | null;
  ownerSlackId: string | null;
  ownerName: string | null;
  proofKind: ProofKind;
  slackFileId: string | null;
  originalFilename: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  proofUrl: string | null;
  proofNote: string | null;
  submittedBy: string;
  submittedAt: Date;
  verdictId: number;
  verdictOutcome: string;
  meetsCriteria: string | null;
  confidence: number | null;
  aiScore: number | null;
  summary: string;
  reasoning: string;
  missing: string | null;
  model: string | null;
}

export async function listRecordedProofRefsForTask(
  db: SqlExecutor,
  taskId: string,
): Promise<{ fileIds: Set<string>; urls: Set<string> }> {
  const res = await db.query<{ slack_file_id: string | null; url: string | null }>(
    `SELECT slack_file_id, url FROM proofs WHERE task_id = $1`,
    [taskId],
  );
  const fileIds = new Set<string>();
  const urls = new Set<string>();
  for (const r of res.rows) {
    if (r.slack_file_id) fileIds.add(r.slack_file_id);
    if (r.url) urls.add(r.url.trim());
  }
  return { fileIds, urls };
}

export async function listProofsForTask(
  db: SqlExecutor,
  taskId: string,
): Promise<ProofRecord[]> {
  const res = await db.query<ProofRow>(
    `SELECT id, task_id, kind, slack_file_id, sha256, original_filename,
            mime_type, file_size_bytes, url, note, submitted_by, submitted_at,
            dm_channel_id, dm_thread_ts
     FROM proofs
     WHERE task_id = $1
     ORDER BY submitted_at DESC, id DESC
     LIMIT 30`,
    [taskId],
  );
  return res.rows.map(mapProofRow);
}

export async function listPendingReviewQueue(db: SqlExecutor): Promise<PendingReviewItem[]> {
  const res = await db.query<{
    proof_id: string | number;
    task_id: string;
    task_title: string;
    done_when: string | null;
    due_date: string | null;
    owner_slack_id: string | null;
    owner_name: string | null;
    proof_kind: ProofKind;
    slack_file_id: string | null;
    original_filename: string | null;
    mime_type: string | null;
    file_size_bytes: string | number | null;
    proof_url: string | null;
    proof_note: string | null;
    submitted_by: string;
    submitted_at: Date | string;
    verdict_id: string | number;
    verdict_outcome: string;
    meets_criteria: string | null;
    confidence: number | null;
    ai_score: number | null;
    summary: string;
    reasoning: string;
    missing: string | null;
    model: string | null;
  }>(
    `
    SELECT DISTINCT ON (p.id)
      p.id AS proof_id,
      p.task_id,
      t.title AS task_title,
      t.done_when,
      TO_CHAR(t.due_date, 'YYYY-MM-DD') AS due_date,
      t.owner_slack_id,
      pe.display_name AS owner_name,
      p.kind AS proof_kind,
      p.slack_file_id,
      p.original_filename,
      p.mime_type,
      p.file_size_bytes,
      p.url AS proof_url,
      p.note AS proof_note,
      p.submitted_by,
      p.submitted_at,
      v.id AS verdict_id,
      v.outcome AS verdict_outcome,
      v.meets_criteria,
      v.confidence,
      v.ai_score,
      v.summary,
      v.reasoning,
      v.missing,
      v.model
    FROM proofs p
    JOIN tasks t ON t.slack_item_id = p.task_id
    LEFT JOIN people pe ON pe.slack_user_id = t.owner_slack_id
    JOIN verdicts v ON v.proof_id = p.id
    WHERE NOT t.archived
      AND t.status = 'Submitted'
    ORDER BY p.id DESC, v.decided_at DESC, v.id DESC
    `,
  );

  return res.rows
    .filter((r) => r.verdict_outcome === 'needs_review' || r.verdict_outcome === 'unverified')
    .map((r) => ({
      proofId: Number(r.proof_id),
      taskId: r.task_id,
      taskTitle: r.task_title,
      doneWhen: r.done_when,
      dueDate: r.due_date,
      ownerSlackId: r.owner_slack_id,
      ownerName: r.owner_name,
      proofKind: r.proof_kind,
      slackFileId: r.slack_file_id,
      originalFilename: r.original_filename,
      mimeType: r.mime_type,
      fileSizeBytes: r.file_size_bytes === null ? null : Number(r.file_size_bytes),
      proofUrl: r.proof_url,
      proofNote: r.proof_note,
      submittedBy: r.submitted_by,
      submittedAt: new Date(r.submitted_at),
      verdictId: Number(r.verdict_id),
      verdictOutcome: r.verdict_outcome,
      meetsCriteria: r.meets_criteria,
      confidence: r.confidence,
      aiScore:
        r.ai_score !== null && r.ai_score !== undefined
          ? Number(r.ai_score)
          : r.confidence !== null
            ? Math.round(r.confidence * 100)
            : null,
      summary: r.summary,
      reasoning: r.reasoning,
      missing: r.missing,
      model: r.model,
    }));
}

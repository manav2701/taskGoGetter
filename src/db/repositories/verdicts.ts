import type { SqlExecutor } from '../pool.js';
import { getMonthlyAiUsageOutsideVerdicts } from './usage.js';
import type {
  MeetsCriteria,
  VerdictOutcome,
  VerdictRecord,
  VerdictTier,
} from '../../types/domain.js';

interface VerdictRow {
  id: number | string;
  proof_id: number | string;
  task_id: string;
  tier: VerdictTier;
  outcome: VerdictOutcome;
  meets_criteria: MeetsCriteria | null;
  confidence: number | null;
  ai_score: number | null;
  model: string | null;
  summary: string;
  reasoning: string;
  missing: string | null;
  tokens_in: number;
  tokens_out: number;
  estimated_cost_usd: string | number;
  decided_at: Date | string;
  human_override: boolean;
  overridden_by: string | null;
}

function mapVerdictRow(r: VerdictRow): VerdictRecord {
  return {
    id: Number(r.id),
    proofId: Number(r.proof_id),
    taskId: r.task_id,
    tier: r.tier,
    outcome: r.outcome,
    meetsCriteria: r.meets_criteria,
    confidence: r.confidence,
    aiScore:
      r.ai_score !== null && r.ai_score !== undefined
        ? Number(r.ai_score)
        : r.confidence !== null
          ? Math.round(r.confidence * 100)
          : null,
    model: r.model,
    summary: r.summary,
    reasoning: r.reasoning,
    missing: r.missing,
    tokensIn: Number(r.tokens_in),
    tokensOut: Number(r.tokens_out),
    estimatedCostUsd: Number(r.estimated_cost_usd),
    decidedAt: new Date(r.decided_at),
    humanOverride: r.human_override,
    overriddenBy: r.overridden_by,
  };
}

export async function appendVerdict(
  db: SqlExecutor,
  input: {
    proofId: number;
    taskId: string;
    tier: VerdictTier;
    outcome: VerdictOutcome;
    meetsCriteria?: MeetsCriteria | null;
    confidence?: number | null;
    aiScore?: number | null;
    model?: string | null;
    summary: string;
    reasoning: string;
    missing?: string | null;
    tokensIn?: number;
    tokensOut?: number;
    estimatedCostUsd?: number;
    humanOverride?: boolean;
    overriddenBy?: string | null;
  },
): Promise<VerdictRecord> {
  const computedScore =
    input.aiScore !== undefined && input.aiScore !== null
      ? Math.min(100, Math.max(0, Math.round(input.aiScore)))
      : input.confidence !== undefined && input.confidence !== null
        ? Math.min(100, Math.max(0, Math.round(input.confidence * 100)))
        : null;
  const res = await db.query<VerdictRow>(
    `
    INSERT INTO verdicts (
      proof_id, task_id, tier, outcome, meets_criteria, confidence, ai_score, model,
      summary, reasoning, missing, tokens_in, tokens_out, estimated_cost_usd,
      human_override, overridden_by
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
    RETURNING id, proof_id, task_id, tier, outcome, meets_criteria, confidence, ai_score, model,
              summary, reasoning, missing, tokens_in, tokens_out, estimated_cost_usd,
              decided_at, human_override, overridden_by
    `,
    [
      input.proofId,
      input.taskId,
      input.tier,
      input.outcome,
      input.meetsCriteria ?? null,
      input.confidence ?? null,
      computedScore,
      input.model ?? null,
      input.summary,
      input.reasoning,
      input.missing ?? null,
      input.tokensIn ?? 0,
      input.tokensOut ?? 0,
      input.estimatedCostUsd ?? 0,
      input.humanOverride ?? false,
      input.overriddenBy ?? null,
    ],
  );
  return mapVerdictRow(res.rows[0]!);
}

export interface VerdictAuditEntry extends VerdictRecord {
  taskTitle: string;
  proofKind: string;
  proofUrl: string | null;
  slackFileId: string | null;
  sha256: string | null;
  originalFilename: string | null;
}

export async function listAuditVerdicts(
  db: SqlExecutor,
  limit = 200,
): Promise<VerdictAuditEntry[]> {
  const res = await db.query<
    VerdictRow & {
      task_title: string;
      proof_kind: string;
      proof_url: string | null;
      slack_file_id: string | null;
      sha256: string | null;
      original_filename: string | null;
    }
  >(
    `
    SELECT v.id, v.proof_id, v.task_id, v.tier, v.outcome, v.meets_criteria, v.confidence, v.ai_score,
           v.model, v.summary, v.reasoning, v.missing, v.tokens_in, v.tokens_out,
           v.estimated_cost_usd, v.decided_at, v.human_override, v.overridden_by,
           t.title AS task_title,
           p.kind AS proof_kind,
           p.url AS proof_url,
           p.slack_file_id,
           p.sha256,
           p.original_filename
    FROM verdicts v
    JOIN tasks t ON t.slack_item_id = v.task_id
    JOIN proofs p ON p.id = v.proof_id
    ORDER BY v.decided_at DESC, v.id DESC
    LIMIT $1
    `,
    [limit],
  );

  return res.rows.map((r) => ({
    ...mapVerdictRow(r),
    taskTitle: r.task_title,
    proofKind: r.proof_kind,
    proofUrl: r.proof_url,
    slackFileId: r.slack_file_id,
    sha256: r.sha256,
    originalFilename: r.original_filename,
  }));
}

export async function getLatestTaskVerdict(
  db: SqlExecutor,
  taskId: string,
): Promise<VerdictAuditEntry | null> {
  const res = await db.query<
    VerdictRow & {
      task_title: string;
      proof_kind: string;
      proof_url: string | null;
      slack_file_id: string | null;
      sha256: string | null;
      original_filename: string | null;
    }
  >(
    `
    SELECT v.id, v.proof_id, v.task_id, v.tier, v.outcome, v.meets_criteria, v.confidence, v.ai_score,
           v.model, v.summary, v.reasoning, v.missing, v.tokens_in, v.tokens_out,
           v.estimated_cost_usd, v.decided_at, v.human_override, v.overridden_by,
           t.title AS task_title,
           p.kind AS proof_kind,
           p.url AS proof_url,
           p.slack_file_id,
           p.sha256,
           p.original_filename
    FROM verdicts v
    JOIN tasks t ON t.slack_item_id = v.task_id
    JOIN proofs p ON p.id = v.proof_id
    WHERE v.task_id = $1
    ORDER BY v.decided_at DESC, v.id DESC
    LIMIT 1
    `,
    [taskId],
  );
  const r = res.rows[0];
  return r
    ? {
        ...mapVerdictRow(r),
        taskTitle: r.task_title,
        proofKind: r.proof_kind,
        proofUrl: r.proof_url,
        slackFileId: r.slack_file_id,
        sha256: r.sha256,
        originalFilename: r.original_filename,
      }
    : null;
}

export async function getLatestVerdictsForTasks(
  db: SqlExecutor,
  taskIds: string[],
): Promise<Map<string, VerdictRecord>> {
  const map = new Map<string, VerdictRecord>();
  if (taskIds.length === 0) return map;
  const res = await db.query<VerdictRow>(
    `
    SELECT DISTINCT ON (task_id)
           id, proof_id, task_id, tier, outcome, meets_criteria, confidence, ai_score, model,
           summary, reasoning, missing, tokens_in, tokens_out, estimated_cost_usd,
           decided_at, human_override, overridden_by
    FROM verdicts
    WHERE task_id = ANY($1::text[])
    ORDER BY task_id, decided_at DESC, id DESC
    `,
    [taskIds],
  );
  for (const r of res.rows) {
    const v = mapVerdictRow(r);
    map.set(v.taskId, v);
  }
  return map;
}

export async function getMonthlyGeminiUsage(
  db: SqlExecutor,
  monthStart: Date,
): Promise<{ tokensIn: number; tokensOut: number; estimatedCostUsd: number; verdictCount: number }> {
  const res = await db.query<{
    tokens_in: string | number | null;
    tokens_out: string | number | null;
    cost: string | number | null;
    cnt: string | number;
  }>(
    `SELECT COALESCE(SUM(tokens_in), 0) AS tokens_in,
            COALESCE(SUM(tokens_out), 0) AS tokens_out,
            COALESCE(SUM(estimated_cost_usd), 0) AS cost,
            COUNT(*) AS cnt
     FROM verdicts
     WHERE decided_at >= $1`,
    [monthStart.toISOString()],
  );
  const row = res.rows[0];
  // Drafting and transcription are billed too; the figure shown is the whole month.
  const other = await getMonthlyAiUsageOutsideVerdicts(db, monthStart);
  return {
    tokensIn: Number(row?.tokens_in ?? 0) + other.tokensIn,
    tokensOut: Number(row?.tokens_out ?? 0) + other.tokensOut,
    estimatedCostUsd: Number(row?.cost ?? 0) + other.costUsd,
    verdictCount: Number(row?.cnt ?? 0),
  };
}

export async function countVerdictsSince(db: SqlExecutor, since: Date): Promise<number> {
  const res = await db.query<{ cnt: string | number }>(
    `SELECT COUNT(*) AS cnt FROM verdicts WHERE decided_at >= $1`,
    [since.toISOString()],
  );
  return Number(res.rows[0]?.cnt ?? 0);
}

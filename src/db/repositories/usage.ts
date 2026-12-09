import type { SqlExecutor } from '../pool.js';

export type AiUsageKind = 'draft' | 'transcribe';

export async function recordAiUsage(
  db: SqlExecutor,
  input: {
    kind: AiUsageKind;
    model: string;
    tokensIn: number;
    tokensOut: number;
    costUsd: number;
    createdBy?: string | null;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO ai_usage (kind, model, tokens_in, tokens_out, cost_usd, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      input.kind,
      input.model,
      input.tokensIn,
      input.tokensOut,
      input.costUsd,
      input.createdBy ?? null,
    ],
  );
}

export async function getMonthlyAiUsageOutsideVerdicts(
  db: SqlExecutor,
  monthStart: Date,
): Promise<{ tokensIn: number; tokensOut: number; costUsd: number }> {
  const res = await db.query<{
    tokens_in: string | number | null;
    tokens_out: string | number | null;
    cost: string | number | null;
  }>(
    `SELECT COALESCE(SUM(tokens_in), 0) AS tokens_in,
            COALESCE(SUM(tokens_out), 0) AS tokens_out,
            COALESCE(SUM(cost_usd), 0) AS cost
     FROM ai_usage
     WHERE created_at >= $1`,
    [monthStart.toISOString()],
  );
  const row = res.rows[0];
  return {
    tokensIn: Number(row?.tokens_in ?? 0),
    tokensOut: Number(row?.tokens_out ?? 0),
    costUsd: Number(row?.cost ?? 0),
  };
}

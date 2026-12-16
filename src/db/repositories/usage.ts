import type { AppConfig } from '../../config/env.js';
import { getDayStartUtc, getMonthStartUtc } from '../../engine/dates.js';
import type { SqlExecutor } from '../pool.js';
import { defaultAiSettings, getAiSettings, type AiSettings } from './settings.js';

export type AiUsageKind = 'draft' | 'transcribe' | 'chat' | 'voice' | 'verify';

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

export interface AiSpendSummary {
  todayUsd: number;
  monthUsd: number;
  byKindMonth: {
    voiceUsd: number;
    chatUsd: number;
    draftUsd: number;
    transcribeUsd: number;
    verifyUsd: number;
  };
}

export interface ResolvedAiGuardrails {
  paused: boolean;
  dailyBudgetUsd: number;
  monthlyBudgetUsd: number;
  voiceIdleSeconds: number;
  voiceMaxMinutes: number;
  voiceMaxToolsPerSession: number;
}

export class AiBudgetExceededError extends Error {
  readonly code: 'paused' | 'daily_limit' | 'monthly_limit';
  readonly dailySpentUsd: number;
  readonly monthlySpentUsd: number;
  readonly dailyLimitUsd: number;
  readonly monthlyLimitUsd: number;

  constructor(input: {
    code: 'paused' | 'daily_limit' | 'monthly_limit';
    message: string;
    dailySpentUsd: number;
    monthlySpentUsd: number;
    dailyLimitUsd: number;
    monthlyLimitUsd: number;
  }) {
    super(input.message);
    this.name = 'AiBudgetExceededError';
    this.code = input.code;
    this.dailySpentUsd = input.dailySpentUsd;
    this.monthlySpentUsd = input.monthlySpentUsd;
    this.dailyLimitUsd = input.dailyLimitUsd;
    this.monthlyLimitUsd = input.monthlyLimitUsd;
  }
}

export function resolveAiGuardrails(
  config: Pick<
    AppConfig,
    | 'AI_DAILY_BUDGET_USD'
    | 'AI_MONTHLY_BUDGET_USD'
    | 'VOICE_IDLE_TIMEOUT_SECONDS'
    | 'VOICE_MAX_SESSION_MINUTES'
    | 'VOICE_MAX_TOOLS_PER_SESSION'
  >,
  settings?: Partial<AiSettings> | null,
): ResolvedAiGuardrails {
  return {
    paused: Boolean(settings?.aiPaused),
    dailyBudgetUsd: settings?.dailyBudgetUsd ?? config.AI_DAILY_BUDGET_USD,
    monthlyBudgetUsd: settings?.monthlyBudgetUsd ?? config.AI_MONTHLY_BUDGET_USD,
    voiceIdleSeconds: settings?.voiceIdleSeconds ?? config.VOICE_IDLE_TIMEOUT_SECONDS,
    voiceMaxMinutes: settings?.voiceMaxMinutes ?? config.VOICE_MAX_SESSION_MINUTES,
    voiceMaxToolsPerSession: config.VOICE_MAX_TOOLS_PER_SESSION,
  };
}

export async function getAiSpendSummary(
  db: SqlExecutor,
  timeZone: string,
  now: Date = new Date(),
): Promise<AiSpendSummary> {
  const dayStart = getDayStartUtc(now, timeZone);
  const monthStart = getMonthStartUtc(now, timeZone);
  const windowStart = dayStart < monthStart ? dayStart : monthStart;

  const [usageRes, verdictRes] = await Promise.all([
    db.query<{
      kind: string;
      today_cost: string | number | null;
      month_cost: string | number | null;
    }>(
      `SELECT kind,
              COALESCE(SUM(CASE WHEN created_at >= $1 THEN cost_usd ELSE 0 END), 0) AS today_cost,
              COALESCE(SUM(CASE WHEN created_at >= $2 THEN cost_usd ELSE 0 END), 0) AS month_cost
       FROM ai_usage
       WHERE created_at >= $3
       GROUP BY kind`,
      [dayStart.toISOString(), monthStart.toISOString(), windowStart.toISOString()],
    ),
    db.query<{
      today_cost: string | number | null;
      month_cost: string | number | null;
    }>(
      `SELECT COALESCE(SUM(CASE WHEN decided_at >= $1 THEN estimated_cost_usd ELSE 0 END), 0) AS today_cost,
              COALESCE(SUM(CASE WHEN decided_at >= $2 THEN estimated_cost_usd ELSE 0 END), 0) AS month_cost
       FROM verdicts
       WHERE decided_at >= $3`,
      [dayStart.toISOString(), monthStart.toISOString(), windowStart.toISOString()],
    ),
  ]);

  let todayUsd = Number(verdictRes.rows[0]?.today_cost ?? 0);
  let monthUsd = Number(verdictRes.rows[0]?.month_cost ?? 0);
  const byKindMonth = {
    voiceUsd: 0,
    chatUsd: 0,
    draftUsd: 0,
    transcribeUsd: 0,
    verifyUsd: Number(verdictRes.rows[0]?.month_cost ?? 0),
  };

  for (const row of usageRes.rows) {
    const tCost = Number(row.today_cost ?? 0);
    const mCost = Number(row.month_cost ?? 0);
    todayUsd += tCost;
    monthUsd += mCost;
    if (row.kind === 'voice') byKindMonth.voiceUsd += mCost;
    else if (row.kind === 'chat') byKindMonth.chatUsd += mCost;
    else if (row.kind === 'draft') byKindMonth.draftUsd += mCost;
    else if (row.kind === 'transcribe') byKindMonth.transcribeUsd += mCost;
    else if (row.kind === 'verify') byKindMonth.verifyUsd += mCost;
  }

  return { todayUsd, monthUsd, byKindMonth };
}

export async function checkAiBudget(
  db: SqlExecutor,
  config: AppConfig,
  settings?: Partial<AiSettings> | null,
  now: Date = new Date(),
): Promise<{
  allowed: boolean;
  code: 'paused' | 'daily_limit' | 'monthly_limit' | null;
  reason: string | null;
  guardrails: ResolvedAiGuardrails;
  spend: AiSpendSummary;
}> {
  const effectiveSettings = settings ?? (await getAiSettings(db, defaultAiSettings(config)));
  const guardrails = resolveAiGuardrails(config, effectiveSettings);
  const spend = await getAiSpendSummary(db, config.TZ, now);

  if (guardrails.paused) {
    return {
      allowed: false,
      code: 'paused',
      reason: 'AI agents are currently paused in Guardrails (?tab=ai). Resume AI to continue.',
      guardrails,
      spend,
    };
  }
  if (guardrails.dailyBudgetUsd > 0 && spend.todayUsd >= guardrails.dailyBudgetUsd) {
    return {
      allowed: false,
      code: 'daily_limit',
      reason: `Daily AI spend limit ($${guardrails.dailyBudgetUsd.toFixed(2)}) reached ($${spend.todayUsd.toFixed(4)} spent today). Raise the limit in AI Models to continue.`,
      guardrails,
      spend,
    };
  }
  if (guardrails.monthlyBudgetUsd > 0 && spend.monthUsd >= guardrails.monthlyBudgetUsd) {
    return {
      allowed: false,
      code: 'monthly_limit',
      reason: `Monthly AI spend limit ($${guardrails.monthlyBudgetUsd.toFixed(2)}) reached ($${spend.monthUsd.toFixed(2)} spent this month). Raise the limit in AI Models to continue.`,
      guardrails,
      spend,
    };
  }
  return { allowed: true, code: null, reason: null, guardrails, spend };
}

export async function assertAiWithinBudget(
  db: SqlExecutor,
  config: AppConfig,
  settings?: Partial<AiSettings> | null,
  now: Date = new Date(),
): Promise<void> {
  const check = await checkAiBudget(db, config, settings, now);
  if (!check.allowed && check.code && check.reason) {
    throw new AiBudgetExceededError({
      code: check.code,
      message: check.reason,
      dailySpentUsd: check.spend.todayUsd,
      monthlySpentUsd: check.spend.monthUsd,
      dailyLimitUsd: check.guardrails.dailyBudgetUsd,
      monthlyLimitUsd: check.guardrails.monthlyBudgetUsd,
    });
  }
}

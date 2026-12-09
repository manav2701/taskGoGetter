import 'dotenv/config';
import { z } from 'zod';

const booleanStringSchema = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    const normalized = val.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  BASE_URL: z.string().url().optional(),

  // Slack
  SLACK_BOT_TOKEN: z.string().min(1, 'SLACK_BOT_TOKEN is required'),
  SLACK_APP_TOKEN: z.string().min(1, 'SLACK_APP_TOKEN is required'),
  SLACK_SIGNING_SECRET: z.string().min(1, 'SLACK_SIGNING_SECRET is required'),

  // Pulse targets
  PULSE_LIST_ID: z.string().min(1, 'PULSE_LIST_ID is required'),
  PULSE_LIST_IDS: z.string().optional(),
  PULSE_MANAGER_ID: z.string().min(1, 'PULSE_MANAGER_ID is required'),
  PULSE_CHANNEL_ID: z.string().optional(),
  PULSE_FALLBACK_ADMIN_ID: z.string().optional(),
  RUNG4_POST_TO_CHANNEL: booleanStringSchema.default(true),

  // Database
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_URL_UNPOOLED: z.string().optional(),

  // AI providers. Pulse is model-agnostic: either provider can serve every job, and
  // which concrete model is used is a dashboard setting (app_settings.ai) that falls
  // back to these values. A model only needs structured JSON output, plus vision when
  // it is handed an image or a scanned PDF.
  AI_PROVIDER: z.enum(['gemini', 'openrouter']).default('gemini'),
  AI_PDF_ENGINE: z.enum(['auto', 'native', 'mistral-ocr']).default('auto'),

  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL_CHEAP: z.string().default('gemini-3.1-flash-lite'),
  GEMINI_MODEL_CAPABLE: z.string().default('gemini-3.8-flash'),
  GEMINI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(350),

  OPENROUTER_API_KEY: z.string().optional(),
  // Empty means "auto": pick the cheapest model in the live OpenRouter catalog that
  // can do the job. Avoids pinning a model id that may be renamed or retired.
  OPENROUTER_MODEL_CHEAP: z.string().default(''),
  OPENROUTER_MODEL_VISION: z.string().default(''),
  OPENROUTER_MODEL_AUDIO: z.string().default(''),

  // Security & Dashboard
  DASHBOARD_SECRET: z
    .string()
    .min(16, 'DASHBOARD_SECRET must be at least 16 characters'),

  // Optional: lets a manager sign in to the dashboard directly, without asking Slack
  // for a link. Unset (or blank) leaves the Slack link as the only way in. It is a
  // shared secret, so it has to be long enough to resist guessing.
  DASHBOARD_ACCESS_CODE: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().min(12, 'DASHBOARD_ACCESS_CODE must be at least 12 characters').optional(),
  ),

  // Scheduler & Safety
  TZ: z.string().default('Asia/Dubai'),
  DRY_RUN: booleanStringSchema.default(true),
  SWEEP_CRON: z.string().default('*/15 * * * *'),
  DAILY_SELF_CHECK_HOUR: z.coerce.number().int().min(0).max(23).default(18),
  WEEKLY_ROLLUP_DAY: z.coerce.number().int().min(0).max(6).default(0),
  WEEKLY_ROLLUP_HOUR: z.coerce.number().int().min(0).max(23).default(9),
  DM_STAGGER_MS: z.coerce.number().int().min(0).default(1500),

  // Blocked tasks: how many working days of quiet before asking "still stuck?", and
  // how many check-ins in one stretch before the manager is told once.
  BLOCKED_CHECKIN_WORKDAYS: z.coerce.number().int().min(1).max(30).default(4),
  BLOCKED_MANAGER_NOTIFY_AFTER: z.coerce.number().int().min(1).max(10).default(2),

  // Optional
  GITHUB_TOKEN: z.string().optional(),
  PROOF_RETENTION_DAYS: z.coerce.number().int().min(0).default(0),
});

export type AppConfig = z.infer<typeof envSchema> & {
  listIds: string[];
  adminRecipientId: string;
};

export function parseConfig(rawEnv: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.parse(rawEnv);
  const extraIds = (parsed.PULSE_LIST_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const listIds = Array.from(new Set([parsed.PULSE_LIST_ID, ...extraIds]));

  return {
    ...parsed,
    listIds,
    adminRecipientId: parsed.PULSE_FALLBACK_ADMIN_ID || parsed.PULSE_MANAGER_ID,
  };
}

let cachedConfig: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (!cachedConfig) {
    cachedConfig = parseConfig(process.env);
  }
  return cachedConfig;
}

export function resetConfigCache(): void {
  cachedConfig = null;
}

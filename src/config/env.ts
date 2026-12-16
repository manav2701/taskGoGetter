import 'dotenv/config';
import { z } from 'zod';

const booleanStringSchema = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    const normalized = val.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  });

const optionalTrimmed = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().optional(),
);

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
  // Optional safety rail for live self-testing: when set (and DRY_RUN=false), outbound
  // DMs/reminders only go to this Slack user ID and channel posts are dry-logged.
  TEST_ONLY_USER_ID: optionalTrimmed,

  // Database
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_URL_UNPOOLED: z.string().optional(),

  // AI providers
  AI_PROVIDER: z.enum(['gemini', 'openrouter']).default('gemini'),
  AI_PDF_ENGINE: z.enum(['auto', 'native', 'mistral-ocr']).default('auto'),

  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL_CHEAP: z.string().default('gemini-3.1-flash-lite'),
  GEMINI_MODEL_CAPABLE: z.string().default('gemini-3.8-flash'),
  GEMINI_LIVE_MODEL: z.string().default('gemini-3.8-live'),
  GEMINI_VOICE: z.string().default('Puck'),
  GEMINI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(2048),
  AI_DAILY_BUDGET_USD: z.coerce.number().min(0).default(2.0),
  AI_MONTHLY_BUDGET_USD: z.coerce.number().min(0).default(25.0),
  VOICE_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().min(15).max(3600).default(90),
  VOICE_MAX_SESSION_MINUTES: z.coerce.number().int().min(1).max(120).default(10),
  VOICE_MAX_TOOLS_PER_SESSION: z.coerce.number().int().min(1).max(100).default(20),

  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_MODEL_CHEAP: z.string().default(''),
  OPENROUTER_MODEL_VISION: z.string().default(''),
  OPENROUTER_MODEL_AUDIO: z.string().default(''),

  // Security, Sessions & Google OAuth
  DASHBOARD_SECRET: z
    .string()
    .min(16, 'DASHBOARD_SECRET must be at least 16 characters'),
  GOOGLE_CLIENT_ID: optionalTrimmed,
  GOOGLE_CLIENT_SECRET: optionalTrimmed,
  ALLOWED_EMAIL_DOMAINS: z.string().default('fractur.co,fcpathway.com,esqyre.com'),
  ALLOWED_EMAILS: z.string().default(''),
  DASHBOARD_MANAGER_ONLY: booleanStringSchema.default(true),
  DASHBOARD_MANAGER_EMAILS: z.string().default(''),

  // Scheduler & Safety
  TZ: z.string().default('Asia/Dubai'),
  DRY_RUN: booleanStringSchema.default(true),
  SWEEP_CRON: z.string().default('*/15 * * * *'),
  DAILY_SELF_CHECK_HOUR: z.coerce.number().int().min(0).max(23).default(18),
  WEEKLY_ROLLUP_DAY: z.coerce.number().int().min(0).max(6).default(0),
  WEEKLY_ROLLUP_HOUR: z.coerce.number().int().min(0).max(23).default(9),
  DM_STAGGER_MS: z.coerce.number().int().min(0).default(1500),

  BLOCKED_CHECKIN_WORKDAYS: z.coerce.number().int().min(1).max(30).default(4),
  BLOCKED_MANAGER_NOTIFY_AFTER: z.coerce.number().int().min(1).max(10).default(2),

  // Optional
  GITHUB_TOKEN: z.string().optional(),
  PROOF_RETENTION_DAYS: z.coerce.number().int().min(0).default(0),
});

export type AppConfig = z.infer<typeof envSchema> & {
  listIds: string[];
  adminRecipientId: string;
  allowedEmailDomains: string[];
  allowedEmails: string[];
  dashboardManagerEmails: string[];
};

export function parseConfig(rawEnv: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.parse(rawEnv);
  const extraIds = (parsed.PULSE_LIST_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const listIds = Array.from(new Set([parsed.PULSE_LIST_ID, ...extraIds]));

  const allowedEmailDomains = Array.from(
    new Set(
      parsed.ALLOWED_EMAIL_DOMAINS.split(',')
        .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
        .filter(Boolean),
    ),
  );
  const allowedEmails = Array.from(
    new Set(
      parsed.ALLOWED_EMAILS.split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    ),
  );
  const dashboardManagerEmails = Array.from(
    new Set(
      parsed.DASHBOARD_MANAGER_EMAILS.split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    ),
  );

  return {
    ...parsed,
    listIds,
    adminRecipientId: parsed.PULSE_FALLBACK_ADMIN_ID || parsed.PULSE_MANAGER_ID,
    allowedEmailDomains,
    allowedEmails,
    dashboardManagerEmails,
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

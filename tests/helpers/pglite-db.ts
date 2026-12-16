import { PGlite } from '@electric-sql/pglite';
import type { AppConfig } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import type { QueryResult, SqlExecutor } from '../../src/db/pool.js';

export function wrapPGlite(pg: PGlite): SqlExecutor {
  const wrapClient = (client: Pick<PGlite, 'query' | 'exec'>): SqlExecutor => ({
    async query<R = Record<string, unknown>>(
      text: string,
      params?: unknown[],
    ): Promise<QueryResult<R>> {
      const res = await client.query<R>(text, params);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
    async exec(sql: string): Promise<void> {
      await client.exec(sql);
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return pg.transaction(async (tx) => {
        const inner = wrapClient(tx);
        return fn(inner);
      });
    },
  });

  return wrapClient(pg);
}

export async function createTestDb(): Promise<{ pg: PGlite; db: SqlExecutor }> {
  const pg = new PGlite();
  const db = wrapPGlite(pg);
  await runMigrations(db);
  return { pg, db };
}

export function createTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    NODE_ENV: 'test',
    PORT: 3000,
    BASE_URL: 'https://pulse.example.com',
    SLACK_BOT_TOKEN: 'xoxb-test-token',
    SLACK_APP_TOKEN: 'xapp-test-token',
    SLACK_SIGNING_SECRET: 'test-signing-secret',
    PULSE_LIST_ID: 'F_LIST_1',
    PULSE_LIST_IDS: undefined,
    PULSE_MANAGER_ID: 'U_MGR',
    PULSE_CHANNEL_ID: 'C_TEAM',
    PULSE_FALLBACK_ADMIN_ID: 'U_ADMIN',
    RUNG4_POST_TO_CHANNEL: true,
    TEST_ONLY_USER_ID: undefined,
    DATABASE_URL: 'postgresql://localhost/test',
    DATABASE_URL_UNPOOLED: undefined,
    AI_PROVIDER: 'gemini',
    AI_PDF_ENGINE: 'auto',
    GEMINI_API_KEY: 'test-gemini-key',
    GEMINI_MODEL_CHEAP: 'gemini-3.1-flash-lite',
    GEMINI_MODEL_CAPABLE: 'gemini-3.8-flash',
    GEMINI_LIVE_MODEL: 'gemini-3.8-live',
    GEMINI_VOICE: 'Puck',
    GEMINI_MAX_OUTPUT_TOKENS: 350,
    AI_DAILY_BUDGET_USD: 50,
    AI_MONTHLY_BUDGET_USD: 500,
    VOICE_IDLE_TIMEOUT_SECONDS: 90,
    VOICE_MAX_SESSION_MINUTES: 10,
    VOICE_MAX_TOOLS_PER_SESSION: 20,
    OPENROUTER_API_KEY: undefined,
    OPENROUTER_MODEL_CHEAP: '',
    OPENROUTER_MODEL_VISION: '',
    OPENROUTER_MODEL_AUDIO: '',
    DASHBOARD_SECRET: 'super-secret-dashboard-key-for-tests-only',
    GOOGLE_CLIENT_ID: 'test-google-client-id',
    GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
    ALLOWED_EMAIL_DOMAINS: 'fractur.co,fcpathway.com,esqyre.com',
    ALLOWED_EMAILS: '',
    DASHBOARD_MANAGER_ONLY: false,
    DASHBOARD_MANAGER_EMAILS: '',
    allowedEmailDomains: ['fractur.co', 'fcpathway.com', 'esqyre.com'],
    allowedEmails: [],
    dashboardManagerEmails: [],
    TZ: 'Asia/Dubai',
    DRY_RUN: false,
    SWEEP_CRON: '*/15 * * * *',
    DAILY_SELF_CHECK_HOUR: 18,
    WEEKLY_ROLLUP_DAY: 0,
    WEEKLY_ROLLUP_HOUR: 9,
    DM_STAGGER_MS: 0,
    BLOCKED_CHECKIN_WORKDAYS: 4,
    BLOCKED_MANAGER_NOTIFY_AFTER: 2,
    GITHUB_TOKEN: undefined,
    PROOF_RETENTION_DAYS: 0,
    listIds: ['F_LIST_1'],
    adminRecipientId: 'U_ADMIN',
    ...overrides,
  };
}

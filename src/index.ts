import { WebClient } from '@slack/web-api';
import { ZodError } from 'zod';
import { AiRouter } from './ai/router.js';
import { getConfig } from './config/env.js';
import { runMigrations } from './db/migrate.js';
import { createPgPool, PgExecutor } from './db/pool.js';
import { PulseScheduler } from './engine/scheduler.js';
import { TaskSweeper } from './engine/sweeper.js';
import { ProofPipeline } from './proof/pipeline.js';
import { createBoltApp } from './slack/app.js';
import { PulseSlackClient } from './slack/client.js';
import { SlackListRepo } from './slack/list-repo.js';
import { ListSchemaCache } from './slack/list-schema.js';
import { startHttpServer } from './web/server.js';

async function main(): Promise<void> {
  const config = getConfig();
  console.info(
    `[pulse] starting (env=${config.NODE_ENV}, tz=${config.TZ}, dryRun=${config.DRY_RUN}, lists=${config.listIds.join(',')})`,
  );

  // Run migrations on unpooled URL if available (Neon best practice), else DATABASE_URL
  const migrationPool = createPgPool(config.DATABASE_URL_UNPOOLED || config.DATABASE_URL);
  try {
    const applied = await runMigrations(new PgExecutor(migrationPool));
    if (applied.length > 0) {
      console.info(`[db] applied migrations: ${applied.join(', ')}`);
    }
  } finally {
    await migrationPool.end();
  }

  const pool = createPgPool(config.DATABASE_URL);
  const db = new PgExecutor(pool);
  const web = new WebClient(config.SLACK_BOT_TOKEN);
  const slack = new PulseSlackClient(web, {
    dryRun: config.DRY_RUN,
    staggerMs: config.DM_STAGGER_MS,
    db,
    testOnlyUserId: config.TEST_ONLY_USER_ID,
  });

  const schemaCache = new ListSchemaCache(web);
  for (const listId of config.listIds) {
    try {
      await schemaCache.getSchema(listId);
      console.info(`[slack-list] cached schema for ${listId}`);
    } catch (error) {
      console.warn(
        `[slack-list] startup schema warm-up failed for ${listId} (will retry on sweep):`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  const listRepo = new SlackListRepo(slack, schemaCache);

  // One router, any provider: the concrete model comes from app_settings (dashboard),
  // falling back to the AI_PROVIDER / *_MODEL_* env defaults.
  const ai = new AiRouter({ config, db });
  const aiSettings = await ai.settings();
  console.info(
    `[ai] provider=${aiSettings.provider} text=${aiSettings.textModel || 'auto'} vision=${
      aiSettings.visionModel || 'auto'
    } pdf=${aiSettings.pdfEngine}${aiSettings.isDefault ? ' (env defaults)' : ' (dashboard)'}`,
  );
  if (!ai.configured) {
    console.warn(
      '[ai] no provider key set (GEMINI_API_KEY / OPENROUTER_API_KEY); proof will route to manager review unassessed',
    );
  }

  const proofPipeline = new ProofPipeline({ config, db, slack, listRepo, ai });
  const sweeper = new TaskSweeper({ config, db, slack, listRepo, proofPipeline });

  const { app, socketHealth } = createBoltApp({
    config,
    db,
    slack,
    listRepo,
    ai,
    sweeper,
    proofPipeline,
  });

  const httpServer = await startHttpServer({
    config,
    db,
    slack,
    listRepo,
    ai,
    sweeper,
    proofPipeline,
    socketHealth,
  });

  await app.start();
  console.info('[bolt] Socket Mode connected');

  void sweeper.syncWorkspaceRosterIfStale(new Date(), true);
  void sweeper.syncListAndCheckSlackProofs().catch((err) => {
    console.warn('[startup] initial Slack List proof sync failed:', err instanceof Error ? err.message : String(err));
  });

  const scheduler = new PulseScheduler({ config, db, slack, sweeper });
  scheduler.start();
  console.info(`[scheduler] active (cron=${config.SWEEP_CRON}, tz=${config.TZ})`);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`[pulse] shutting down on ${signal}...`);
    scheduler.stop();
    await app.stop().catch(() => undefined);
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await pool.end().catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  // A misconfigured deploy is the most likely startup failure, and a raw ZodError dump
  // in the Render log is a poor way to learn which variable is missing.
  if (error instanceof ZodError) {
    console.error('[pulse] configuration error — the service cannot start:\n');
    for (const issue of error.issues) {
      const key = issue.path.join('.') || '(root)';
      console.error(`  • ${key}: ${issue.message}`);
    }
    console.error('\nSet these in Render → Environment (see .env.example), then redeploy.');
    process.exit(1);
  }

  console.error('[pulse] fatal startup error:', error);
  process.exit(1);
});

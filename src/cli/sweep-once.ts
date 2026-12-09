import 'dotenv/config';
import { WebClient } from '@slack/web-api';
import { getConfig } from '../config/env.js';
import { runMigrations } from '../db/migrate.js';
import { createPgPool, PgExecutor } from '../db/pool.js';
import { TaskSweeper } from '../engine/sweeper.js';
import { PulseSlackClient } from '../slack/client.js';
import { SlackListRepo } from '../slack/list-repo.js';
import { ListSchemaCache } from '../slack/list-schema.js';

async function main(): Promise<void> {
  const config = getConfig();
  const pool = createPgPool(config.DATABASE_URL);
  const db = new PgExecutor(pool);

  try {
    await runMigrations(db);
    const web = new WebClient(config.SLACK_BOT_TOKEN);
    const slack = new PulseSlackClient(web, {
      dryRun: config.DRY_RUN,
      staggerMs: config.DM_STAGGER_MS,
      db,
    });
    const listRepo = new SlackListRepo(slack, new ListSchemaCache(web));
    const sweeper = new TaskSweeper({ config, db, slack, listRepo });
    const result = await sweeper.runSweep();
    console.info('Sweep complete:', result);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

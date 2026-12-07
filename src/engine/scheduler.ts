import { Cron } from 'croner';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import type { PulseSlackClient } from '../slack/client.js';
import { sendDailySelfCheck, sendWeeklyRollup } from './digests.js';
import type { TaskSweeper } from './sweeper.js';

export class PulseScheduler {
  private jobs: Cron[] = [];

  constructor(
    private readonly deps: {
      config: AppConfig;
      db: SqlExecutor;
      slack: PulseSlackClient;
      sweeper: TaskSweeper;
    },
  ) {}

  start(): void {
    const { config, db, slack, sweeper } = this.deps;

    const sweepJob = new Cron(
      config.SWEEP_CRON,
      { timezone: config.TZ, protect: true },
      async () => {
        try {
          const result = await sweeper.runSweep();
          console.info(
            `[sweep] runId=${result.runId} seen=${result.tasksSeen} nudges=${result.nudgesSent} recurring=${result.recurringCreated} weekend=${result.skippedWeekend}`,
          );
        } catch (error) {
          console.error('[sweep] failed:', error);
        }
      },
    );

    // Sun-Thu daily self-check in Asia/Dubai (skips Fri=5, Sat=6)
    const dailyCron = `0 ${config.DAILY_SELF_CHECK_HOUR} * * 0-4`;
    const dailyJob = new Cron(
      dailyCron,
      { timezone: config.TZ, protect: true },
      async () => {
        try {
          await sendDailySelfCheck({ config, db, slack });
        } catch (error) {
          console.error('[daily-self-check] failed:', error);
        }
      },
    );

    const weeklyCron = `0 ${config.WEEKLY_ROLLUP_HOUR} * * ${config.WEEKLY_ROLLUP_DAY}`;
    const weeklyJob = new Cron(
      weeklyCron,
      { timezone: config.TZ, protect: true },
      async () => {
        try {
          await sendWeeklyRollup({ config, db, slack });
        } catch (error) {
          console.error('[weekly-rollup] failed:', error);
        }
      },
    );

    this.jobs = [sweepJob, dailyJob, weeklyJob];
  }

  stop(): void {
    for (const job of this.jobs) {
      job.stop();
    }
    this.jobs = [];
  }
}

import crypto from 'node:crypto';
import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import { listOpenBlockedEpisodes } from '../db/repositories/blocked.js';
import { countNudgesSentSince } from '../db/repositories/nudges.js';
import {
  listFileProofsForIntegrityCheck,
  listPendingReviewQueue,
} from '../db/repositories/proofs.js';
import { listCompletedTasksHistory, listOpenTasks } from '../db/repositories/tasks.js';
import { countErrorsSince, getLatestSweepRun, recordAppEvent } from '../db/repositories/telemetry.js';
import { countVerdictsSince, getMonthlyGeminiUsage } from '../db/repositories/verdicts.js';
import type { PulseSlackClient } from '../slack/client.js';
import { createSignedDashboardUrl } from '../web/auth.js';
import {
  addCalendarDays,
  countWorkdaysBetween,
  getDayStartUtc,
  getLocalParts,
  getMonthStartUtc,
} from './dates.js';

export async function checkProofHashesIntegrity(deps: {
  slack: PulseSlackClient;
  db: SqlExecutor;
  botToken: string;
}): Promise<{ checked: number; missingFiles: string[]; mismatchedHashes: string[] }> {
  const proofs = await listFileProofsForIntegrityCheck(deps.db, 20);
  const missingFiles: string[] = [];
  const mismatchedHashes: string[] = [];

  for (const proof of proofs) {
    if (!proof.slackFileId || !proof.sha256) continue;
    try {
      const info = await deps.slack.withRateLimitRetry('files.info', () =>
        deps.slack.web.files.info({ file: proof.slackFileId! }),
      );
      const urlPrivate = info.file?.url_private_download ?? info.file?.url_private;
      if (!urlPrivate || info.file?.mode === 'tombstone' || info.file?.file_access === 'file_not_found') {
        missingFiles.push(proof.slackFileId);
        continue;
      }
      const resp = await fetch(urlPrivate, {
        headers: { Authorization: `Bearer ${deps.botToken}` },
      });
      if (!resp.ok) {
        missingFiles.push(proof.slackFileId);
        continue;
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      const currentSha = crypto.createHash('sha256').update(buf).digest('hex');
      if (currentSha !== proof.sha256) {
        mismatchedHashes.push(proof.slackFileId);
      }
    } catch {
      missingFiles.push(proof.slackFileId);
    }
  }

  if (missingFiles.length > 0 || mismatchedHashes.length > 0) {
    await recordAppEvent(deps.db, {
      level: 'error',
      category: 'proof_retention_check',
      message: 'One or more proof files failed integrity/retention verification',
      meta: { missingFiles, mismatchedHashes },
    });
  }

  return { checked: proofs.length, missingFiles, mismatchedHashes };
}

export async function sendDailySelfCheck(deps: {
  config: AppConfig;
  db: SqlExecutor;
  slack: PulseSlackClient;
  now?: Date;
}): Promise<void> {
  const now = deps.now ?? new Date();
  const { config, db, slack } = deps;
  const dayStart = getDayStartUtc(now, config.TZ);
  const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const monthStart = getMonthStartUtc(now, config.TZ);

  const [
    latestSweep,
    nudgesToday,
    verdictsToday,
    errors24h,
    openTasks,
    monthlyAi,
    integrity,
    blockedEpisodes,
  ] = await Promise.all([
    getLatestSweepRun(db),
    countNudgesSentSince(db, dayStart),
    countVerdictsSince(db, dayStart),
    countErrorsSince(db, last24h),
    listOpenTasks(db),
    getMonthlyGeminiUsage(db, monthStart),
    checkProofHashesIntegrity({ slack, db, botToken: config.SLACK_BOT_TOKEN }),
    listOpenBlockedEpisodes(db),
  ]);

  // Blocked work is off the due-date ladder, so the digest is the one place it would
  // otherwise go unmentioned until someone opened the dashboard.
  const todayIso = getLocalParts(now, config.TZ).dateIso;
  const longestBlocked = blockedEpisodes
    .map((ep) =>
      countWorkdaysBetween(getLocalParts(ep.blockedAt, config.TZ).dateIso, todayIso, config.TZ),
    )
    .reduce((max, days) => Math.max(max, days), 0);
  const blockedLine =
    blockedEpisodes.length > 0
      ? `• Blocked: *${blockedEpisodes.length}* (longest ${longestBlocked} working days, ${blockedEpisodes.filter((e) => e.managerNotifiedAt).length} raised to you)`
      : null;

  const sweepAgeMinutes = latestSweep
    ? Math.round((now.getTime() - latestSweep.startedAt.getTime()) / 60_000)
    : null;
  const staleWarning =
    sweepAgeMinutes === null || sweepAgeMinutes > 35
      ? `\n:warning: *Stale sweep alert:* last sweep was ${sweepAgeMinutes === null ? 'never' : `${sweepAgeMinutes} min ago`}. Check heartbeat pinger on /healthz!`
      : '';

  const retentionAlert =
    integrity.missingFiles.length > 0 || integrity.mismatchedHashes.length > 0
      ? `\n:rotating_light: *Proof retention alert:* ${integrity.missingFiles.length} missing, ${integrity.mismatchedHashes.length} hash mismatch(es)!`
      : '';

  const dashUrl = createSignedDashboardUrl(config, { issuedAt: now });
  const dashLine = dashUrl ? `\n<${dashUrl}|Open Pulse Dashboard (24h link)>` : '';

  const text = [
    `*Pulse Daily Self-Check* (${getLocalParts(now, config.TZ).dateIso}, ${config.DRY_RUN ? 'DRY_RUN' : 'LIVE'})`,
    `• Tasks seen (open): *${openTasks.length}* (last sweep seen: ${latestSweep?.tasksSeen ?? 0})`,
    `• Nudges sent today: *${nudgesToday}*`,
    `• Verdicts today: *${verdictsToday}*`,
    `• Errors (last 24h): *${errors24h}*`,
    blockedLine,
    `• Last sweep: ${latestSweep ? `${latestSweep.status} (${sweepAgeMinutes}m ago)` : 'none yet'}`,
    `• Month AI usage: ${(monthlyAi.tokensIn + monthlyAi.tokensOut).toLocaleString()} tokens (~$${monthlyAi.estimatedCostUsd.toFixed(4)})`,
    staleWarning,
    retentionAlert,
    dashLine,
  ]
    .filter(Boolean)
    .join('\n');

  await slack.postMessage({
    kind: 'dm',
    userId: config.adminRecipientId,
    text,
    contextLabel: 'daily_self_check',
  });
}

export async function sendWeeklyRollup(deps: {
  config: AppConfig;
  db: SqlExecutor;
  slack: PulseSlackClient;
  now?: Date;
}): Promise<void> {
  const now = deps.now ?? new Date();
  const { config, db, slack } = deps;
  const todayIso = getLocalParts(now, config.TZ).dateIso;
  const sevenDaysAgoIso = addCalendarDays(todayIso, -7);
  const monthStart = getMonthStartUtc(now, config.TZ);

  const [completedThisWeek, openTasks, reviewQueue, monthlyAi] = await Promise.all([
    listCompletedTasksHistory(db, { fromDate: sevenDaysAgoIso, toDate: todayIso, limit: 200 }),
    listOpenTasks(db),
    listPendingReviewQueue(db),
    getMonthlyGeminiUsage(db, monthStart),
  ]);

  const overdueOpen = openTasks.filter((t) => t.dueDate && t.dueDate < todayIso);
  const blockedOpen = openTasks.filter((t) => t.status === 'Blocked');
  const dashUrl = createSignedDashboardUrl(config, { issuedAt: now });

  const topOverdue = overdueOpen
    .slice(0, 8)
    .map((t) => `  - *${t.title}* (${t.ownerSlackId ? `<@${t.ownerSlackId}>` : 'Unassigned'}, due ${t.dueDate})`)
    .join('\n');

  const text = [
    `*Pulse Weekly Rollup* (week ending ${todayIso})`,
    `• Completed in last 7 days: *${completedThisWeek.length}*`,
    `• Currently open: *${openTasks.length}* (${overdueOpen.length} overdue, ${blockedOpen.length} blocked)`,
    `• Awaiting manager review: *${reviewQueue.length}*`,
    `• Month-to-date AI spend: *$${monthlyAi.estimatedCostUsd.toFixed(4)}* (${monthlyAi.verdictCount} verdicts)`,
    overdueOpen.length > 0 ? `\n*Overdue tasks:*\n${topOverdue}` : '',
    dashUrl ? `\n<${dashUrl}|Open Pulse Dashboard (24h link)>` : '',
  ]
    .filter(Boolean)
    .join('\n');

  await slack.postMessage({
    kind: 'dm',
    userId: config.PULSE_MANAGER_ID,
    text,
    contextLabel: 'weekly_rollup',
  });
}

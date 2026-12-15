import type { AppConfig } from '../config/env.js';
import type { SqlExecutor } from '../db/pool.js';
import {
  claimBlockedCheckin,
  clearBlockedEpisode,
  listOpenBlockedEpisodes,
  markManagerNotified,
} from '../db/repositories/blocked.js';
import {
  claimNudgeRung,
  getNudgeSummariesForTasks,
  recordNudgeDelivery,
  releaseNudgeClaim,
} from '../db/repositories/nudges.js';
import { listActiveLeaveUserIdsOnDate } from '../db/repositories/leave.js';
import { getPeopleByIds } from '../db/repositories/people.js';
import { listRecordedProofRefsForTask } from '../db/repositories/proofs.js';
import {
  listActiveRecurringRules,
  markRecurringRuleGenerated,
} from '../db/repositories/recurring.js';
import {
  listOpenTasks,
  markMissingTasksArchived,
  upsertTasks,
} from '../db/repositories/tasks.js';
import {
  finishSweepRun,
  recordAppEvent,
  startSweepRun,
} from '../db/repositories/telemetry.js';
import type { ProofPipeline } from '../proof/pipeline.js';
import {
  buildBlockedCheckinBlocks,
  buildBlockedManagerAlertBlocks,
  buildFridayManagerSummaryBlocks,
  buildNudgeDmBlocks,
  buildRung4ChannelBlocks,
  buildRung4ManagerSummaryBlocks,
} from '../slack/blocks.js';
import type { OutboundMessageJob, PulseSlackClient } from '../slack/client.js';
import type { SlackListRepo } from '../slack/list-repo.js';
import { syncWorkspaceRoster, type SlackRosterSyncStatus } from '../slack/roster.js';
import type { RecurringRule, TaskRecord } from '../types/domain.js';
import {
  addCalendarDays,
  addWorkdays,
  countWorkdaysBetween,
  diffCalendarDays,
  getLocalParts,
  isFridayInZone,
  isWeekendInZone,
  localDateTimeToUtc,
} from './dates.js';
import { evaluateTaskEscalation, type EscalationRung } from './ladder.js';

export interface SweepResult {
  runId: number;
  tasksSeen: number;
  nudgesSent: number;
  recurringCreated: number;
  blockedCheckinsSent: number;
  blockedEpisodesCleared: number;
  skippedWeekend: boolean;
  errorCount: number;
}

export function computeNextRecurringOccurrence(
  rule: RecurringRule,
  todayIso: string,
  timeZone: string,
): string {
  if (rule.cadence === 'daily_workdays') {
    const noon = localDateTimeToUtc(todayIso, 12, 0, timeZone);
    return isWeekendInZone(noon, timeZone) ? addWorkdays(todayIso, 1, timeZone) : todayIso;
  }

  if (rule.cadence === 'weekly') {
    const targetDow = rule.dayOfWeek ?? 0;
    for (let offset = 0; offset <= 7; offset += 1) {
      const candidate = addCalendarDays(todayIso, offset);
      const local = getLocalParts(localDateTimeToUtc(candidate, 12, 0, timeZone), timeZone);
      if (local.weekday === targetDow) return candidate;
    }
    return todayIso;
  }

  // monthly
  const targetDom = rule.dayOfMonth ?? 1;
  const [y, m, d] = todayIso.split('-').map(Number);
  const thisMonthCandidate = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(
    Math.min(targetDom, new Date(Date.UTC(y!, m!, 0)).getUTCDate()),
  ).padStart(2, '0')}`;

  if (d! <= targetDom) {
    return thisMonthCandidate;
  }
  const nextMonthDate = new Date(Date.UTC(y!, m!, 1));
  const ny = nextMonthDate.getUTCFullYear();
  const nm = nextMonthDate.getUTCMonth() + 1;
  const daysInNextMonth = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}-${String(
    Math.min(targetDom, daysInNextMonth),
  ).padStart(2, '0')}`;
}

export class TaskSweeper {
  private inFlight = false;
  private lastRosterSyncAt = 0;
  /** DRY_RUN only: suppresses re-logging the same rung on every 15-minute sweep. */
  private readonly dryRunSentMemo = new Set<string>();

  constructor(
    private readonly deps: {
      config: AppConfig;
      db: SqlExecutor;
      slack: PulseSlackClient;
      listRepo: SlackListRepo;
      proofPipeline?: ProofPipeline;
    },
  ) {}

  async syncWorkspaceRosterIfStale(now: Date, force = false): Promise<SlackRosterSyncStatus | null> {
    const sixHoursMs = 6 * 60 * 60 * 1000;
    if (!force && now.getTime() - this.lastRosterSyncAt < sixHoursMs) return null;

    const status = await syncWorkspaceRoster({
      db: this.deps.db,
      slack: this.deps.slack,
      defaultTz: this.deps.config.TZ,
      now,
    });
    if (!status.error) {
      this.lastRosterSyncAt = now.getTime();
    }
    return status;
  }

  private async processRecurringRules(now: Date): Promise<number> {
    const tz = this.deps.config.TZ;
    if (isWeekendInZone(now, tz)) return 0;

    const todayIso = getLocalParts(now, tz).dateIso;
    const rules = await listActiveRecurringRules(this.deps.db);
    let created = 0;

    for (const rule of rules) {
      const nextDue = computeNextRecurringOccurrence(rule, todayIso, tz);
      const daysUntil = diffCalendarDays(todayIso, nextDue);
      if (daysUntil < 0 || daysUntil > rule.leadDays) continue;
      if (rule.lastGeneratedForDate === nextDue) continue;

      if (this.deps.config.DRY_RUN) {
        console.info(
          `[DRY_RUN] Would recreate recurring task "${rule.title}" (due ${nextDue}) in list ${rule.slackListId}`,
        );
        created += 1;
        continue;
      }

      const itemId = await this.deps.listRepo.createTaskRow(rule.slackListId, {
        title: rule.title,
        ownerSlackId: rule.ownerSlackId,
        dueDate: nextDue,
        doneWhen: rule.doneWhen,
        status: 'Not started',
      });
      await upsertTasks(this.deps.db, [
        {
          slackListId: rule.slackListId,
          slackItemId: itemId,
          title: rule.title,
          ownerSlackId: rule.ownerSlackId,
          dueDate: nextDue,
          status: 'Not started',
          doneWhen: rule.doneWhen,
          proofLink: null,
          proofFileIds: [],
          createdBy: rule.createdBy,
        },
      ]);
      await markRecurringRuleGenerated(this.deps.db, rule.id, nextDue);
      created += 1;
    }

    return created;
  }

  /**
   * Blocked tasks: go quiet, then check back.
   *
   * Tapping "Blocked" used to end every reminder for good, so a blocker that cleared
   * itself was never noticed. Instead, after BLOCKED_CHECKIN_WORKDAYS working days of
   * silence the owner gets one question — "still stuck?" — and after
   * BLOCKED_MANAGER_NOTIFY_AFTER check-ins in the same stretch the manager is told
   * once, because a blocker nobody can clear is the manager's problem, not the owner's.
   *
   * Nothing here is negative towards the owner, per the plan's second hard rule.
   */
  private async processBlockedTasks(
    now: Date,
    tasksById: Map<string, TaskRecord>,
  ): Promise<{ sent: number; cleared: number; errors: number }> {
    const { config, db, slack } = this.deps;
    const tz = config.TZ;
    const todayIso = getLocalParts(now, tz).dateIso;

    const [episodes, activeLeaveIds] = await Promise.all([
      listOpenBlockedEpisodes(db),
      listActiveLeaveUserIdsOnDate(db, todayIso),
    ]);
    let sent = 0;
    let cleared = 0;
    let errors = 0;

    for (const episode of episodes) {
      const task = tasksById.get(episode.taskId);

      // The Slack List is the human-facing record: if someone moved the row off
      // Blocked (or it is gone), the stretch is over whatever our table says.
      if (!task || task.status !== 'Blocked') {
        if (await clearBlockedEpisode(db, { taskId: episode.taskId, clearedBy: null })) {
          cleared += 1;
        }
        continue;
      }

      if (episode.nextCheckinDate > todayIso) continue;
      if (!task.ownerSlackId) continue;

      const owner = (await getPeopleByIds(db, [task.ownerSlackId])).get(task.ownerSlackId);
      if (owner && !owner.active) continue;
      if (activeLeaveIds.has(task.slackItemId) || activeLeaveIds.has(task.ownerSlackId)) continue;
      if (owner?.onLeaveUntil && todayIso <= owner.onLeaveUntil) continue;

      const nextDate = addWorkdays(todayIso, config.BLOCKED_CHECKIN_WORKDAYS, tz);

      if (config.DRY_RUN) {
        const memoKey = `blocked:${episode.id}:${episode.nextCheckinDate}`;
        if (this.dryRunSentMemo.has(memoKey)) continue;
        this.dryRunSentMemo.add(memoKey);
        console.info(
          `[DRY_RUN] Would send blocked check-in #${episode.checkinCount + 1} for "${task.title}" to ${task.ownerSlackId} (next ${nextDate})`,
        );
        sent += 1;
        continue;
      }

      // Claim before sending: the UPDATE's date guard means only one caller wins, so a
      // redeploy mid-sweep drops a check-in rather than sending it twice.
      const claimed = await claimBlockedCheckin(db, {
        episodeId: episode.id,
        todayIso,
        nextCheckinDate: nextDate,
      });
      if (!claimed) continue;

      const blockedSinceIso = getLocalParts(episode.blockedAt, tz).dateIso;
      const workingDaysBlocked = countWorkdaysBetween(blockedSinceIso, todayIso, tz);

      const res = await slack.postMessage({
        kind: 'dm',
        userId: task.ownerSlackId,
        text: `Still blocked? ${task.title} (flagged ${blockedSinceIso})`,
        blocks: buildBlockedCheckinBlocks({
          task,
          reason: episode.reason,
          blockedSinceIso,
          workingDaysBlocked,
          checkinNumber: claimed.checkinCount,
        }),
        contextLabel: `blocked_checkin:${task.slackItemId}:${claimed.checkinCount}`,
      });

      if (!res.ok) {
        errors += 1;
        continue;
      }
      sent += 1;

      if (
        claimed.checkinCount >= config.BLOCKED_MANAGER_NOTIFY_AFTER &&
        !claimed.managerNotifiedAt
      ) {
        await markManagerNotified(db, episode.id);
        await slack.postMessage({
          kind: 'dm',
          userId: config.PULSE_MANAGER_ID,
          text: `Blocker not clearing: ${task.title} (${workingDaysBlocked} working days)`,
          blocks: buildBlockedManagerAlertBlocks({
            task,
            reason: episode.reason,
            blockedSinceIso,
            workingDaysBlocked,
            checkinCount: claimed.checkinCount,
            ownerSlackId: task.ownerSlackId,
          }),
          contextLabel: `blocked_manager_alert:${task.slackItemId}`,
        });
      }
    }

    return { sent, cleared, errors };
  }

  /**
   * Pulls latest Slack List items into Postgres and automatically runs AI proof
   * verification (0-100 score + manager alert) for any unverified PDF/file/link
   * attached directly on a Slack List row.
   */
  async syncListAndCheckSlackProofs(): Promise<{
    tasksSeen: number;
    proofsChecked: number;
    errorCount: number;
  }> {
    const { config, db, listRepo, proofPipeline } = this.deps;
    let tasksSeen = 0;
    let proofsChecked = 0;
    let errorCount = 0;

    for (const listId of config.listIds) {
      const { items } = await listRepo.fetchAllItems(listId);
      tasksSeen += items.length;
      await upsertTasks(db, items);
      await markMissingTasksArchived(
        db,
        listId,
        items.map((i) => i.slackItemId),
      );

      if (!proofPipeline) continue;

      for (const item of items) {
        const hasProof = (item.proofFileIds?.length ?? 0) > 0 || Boolean(item.proofLink);
        if (!hasProof) continue;

        try {
          const recorded = await listRecordedProofRefsForTask(db, item.slackItemId);
          const unverifiedFileIds = (item.proofFileIds ?? []).filter(
            (id) => !recorded.fileIds.has(id),
          );
          const unverifiedUrl =
            item.proofLink && !recorded.urls.has(item.proofLink.trim())
              ? item.proofLink.trim()
              : null;

          if (unverifiedFileIds.length === 0 && !unverifiedUrl) continue;

          await proofPipeline.processSubmission({
            taskId: item.slackItemId,
            listId: item.slackListId,
            submittedBy: item.ownerSlackId ?? config.PULSE_MANAGER_ID,
            files: unverifiedFileIds.map((id) => ({ id })),
            url: unverifiedUrl,
            note: 'Attached directly on Slack List task',
            skipAckDm: true,
            preserveDoneStatus: item.status === 'Done',
          });
          proofsChecked += 1;
        } catch (err) {
          errorCount += 1;
          await recordAppEvent(db, {
            level: 'warn',
            category: 'slack_list_proof_scan',
            message: `Could not verify Slack attachment on "${item.title}": ${
              err instanceof Error ? err.message : String(err)
            }`,
          }).catch(() => undefined);
        }
      }
    }

    return { tasksSeen, proofsChecked, errorCount };
  }

  async runSweep(now = new Date()): Promise<SweepResult> {
    if (this.inFlight) {
      return {
        runId: 0,
        tasksSeen: 0,
        nudgesSent: 0,
        recurringCreated: 0,
        blockedCheckinsSent: 0,
        blockedEpisodesCleared: 0,
        skippedWeekend: false,
        errorCount: 0,
      };
    }

    this.inFlight = true;
    const { config, db, slack, listRepo } = this.deps;
    const runId = await startSweepRun(db, config.DRY_RUN);
    let tasksSeen = 0;
    let nudgesSent = 0;
    let recurringCreated = 0;
    let blockedCheckinsSent = 0;
    let blockedEpisodesCleared = 0;
    let errorCount = 0;

    try {
      await this.syncWorkspaceRosterIfStale(now);
      recurringCreated = await this.processRecurringRules(now);

      // 1 & 2. Poll each Slack List, upsert rows into Postgres, and immediately verify any new
      // Slack attachments / links BEFORE evaluating overdue escalations.
      const listSync = await this.syncListAndCheckSlackProofs();
      tasksSeen = listSync.tasksSeen;
      errorCount += listSync.errorCount;

      const localNow = getLocalParts(now, config.TZ);
      const todayIso = localNow.dateIso;
      const openTasks = await listOpenTasks(db);

      // Friday End-of-Week Manager Notification: alert manager of all incomplete tasks (overdue or due this week)
      if (isFridayInZone(now, config.TZ) && localNow.hour >= 12) {
        const weekEndIso = addCalendarDays(todayIso, 1);
        const incompleteThisWeek = openTasks.filter(
          (t) =>
            t.status !== 'Done' &&
            t.status !== 'Submitted' &&
            t.dueDate &&
            t.dueDate <= weekEndIso,
        );
        if (incompleteThisWeek.length > 0 && config.PULSE_MANAGER_ID) {
          const fridayKey = `friday_digest:${todayIso}`;
          let alreadySentFriday = false;
          if (config.DRY_RUN) {
            alreadySentFriday = this.dryRunSentMemo.has(fridayKey);
          } else {
            const existing = await db.query(
              `SELECT 1 FROM app_events WHERE category = 'friday_manager_digest' AND meta->>'dateIso' = $1 LIMIT 1`,
              [todayIso],
            );
            alreadySentFriday = existing.rows.length > 0;
          }
          if (!alreadySentFriday) {
            await slack.postMessage({
              kind: 'dm',
              userId: config.PULSE_MANAGER_ID,
              text: `Friday end-of-week incomplete tasks (${incompleteThisWeek.length})`,
              blocks: buildFridayManagerSummaryBlocks(incompleteThisWeek, todayIso),
              contextLabel: `friday_digest:${todayIso}`,
            });
            if (config.DRY_RUN) {
              this.dryRunSentMemo.add(fridayKey);
            } else {
              await recordAppEvent(db, {
                level: 'info',
                category: 'friday_manager_digest',
                message: `Sent Friday end-of-week incomplete tasks digest (${incompleteThisWeek.length} tasks).`,
                meta: { dateIso: todayIso, taskCount: incompleteThisWeek.length },
              });
            }
          }
        }
      }

      const hasTimedOpenToday = openTasks.some(
        (t) => Boolean(t.dueTime) && t.status !== 'Done' && t.status !== 'Submitted',
      );
      if (isWeekendInZone(now, config.TZ) && !hasTimedOpenToday) {
        await finishSweepRun(db, runId, {
          status: 'ok',
          tasksSeen,
          nudgesSent: 0,
          errorCount: 0,
        });
        return {
          runId,
          tasksSeen,
          nudgesSent: 0,
          recurringCreated,
          blockedCheckinsSent: 0,
          blockedEpisodesCleared: 0,
          skippedWeekend: true,
          errorCount: 0,
        };
      }

      // 3 & 4. Load open tasks + batch load owners + active leaves + nudge state
      const ownerIds = Array.from(
        new Set(openTasks.map((t) => t.ownerSlackId).filter((id): id is string => Boolean(id))),
      );
      const [peopleMap, activeLeaveIds, nudgeMap] = await Promise.all([
        getPeopleByIds(db, ownerIds),
        listActiveLeaveUserIdsOnDate(db, todayIso),
        getNudgeSummariesForTasks(
          db,
          openTasks.map((t) => ({ slackItemId: t.slackItemId, dueDate: t.dueDate })),
        ),
      ]);

      const pendingNudges: Array<{ task: TaskRecord; rung: EscalationRung; job: OutboundMessageJob }> =
        [];

      for (const task of openTasks) {
        const rawOwner = task.ownerSlackId ? peopleMap.get(task.ownerSlackId) : undefined;
        const owner =
          rawOwner &&
          task.ownerSlackId &&
          activeLeaveIds.has(task.ownerSlackId) &&
          (!rawOwner.onLeaveUntil || rawOwner.onLeaveUntil < todayIso)
            ? { ...rawOwner, onLeaveUntil: todayIso }
            : rawOwner;
        const nudgeSummary = nudgeMap.get(task.slackItemId);

        const evalResult = evaluateTaskEscalation({
          task,
          owner,
          nudgeSummary,
          now,
          timeZone: config.TZ,
        });

        if (!evalResult.eligible || evalResult.targetRung === 0) continue;

        const rung = evalResult.targetRung as EscalationRung;
        pendingNudges.push({
          task,
          rung,
          job: {
            kind: 'dm',
            userId: task.ownerSlackId!,
            text: `Pulse reminder (rung ${rung}): ${task.title} (due ${task.dueDate}${task.dueTime ? ` at ${task.dueTime}` : ''})`,
            blocks: buildNudgeDmBlocks(task, rung),
            contextLabel: `task:${task.slackItemId}:rung${rung}`,
          },
        });
      }

      // 5. Claim each rung in Postgres BEFORE sending, then staggered DM sends.
      // Claiming first is what makes the ladder idempotent: the unique constraint on
      // (task_id, rung, due_date_snapshot) decides whether a rung may be sent, so a
      // redeploy or a second instance mid-sweep cannot re-nudge the team. A crash
      // between claim and send drops that one nudge rather than duplicating it.
      const claimedNudges: typeof pendingNudges = [];
      for (const item of pendingNudges) {
        if (config.DRY_RUN) {
          // Dry run writes no claim rows, so flipping DRY_RUN off later does not
          // suppress the first real nudges. In-process memo stops the same rung being
          // logged again every 15 minutes while the dry-run week is being read.
          const memoKey = `${item.task.slackItemId}:${item.rung}:${item.task.dueDate}`;
          if (this.dryRunSentMemo.has(memoKey)) continue;
          this.dryRunSentMemo.add(memoKey);
          claimedNudges.push(item);
          continue;
        }

        const claimed = await claimNudgeRung(db, {
          taskId: item.task.slackItemId,
          rung: item.rung,
          dueDateSnapshot: item.task.dueDate!,
          dryRun: false,
        });
        if (claimed) claimedNudges.push(item);
      }

      if (claimedNudges.length > 0) {
        const results = await slack.sendStaggered(claimedNudges.map((n) => n.job));

        for (let i = 0; i < claimedNudges.length; i += 1) {
          const item = claimedNudges[i]!;
          const res = results[i];

          if (!res || !res.ok) {
            errorCount += 1;
            if (!config.DRY_RUN) {
              await releaseNudgeClaim(db, {
                taskId: item.task.slackItemId,
                rung: item.rung,
                dueDateSnapshot: item.task.dueDate!,
              });
            }
            continue;
          }

          if (!config.DRY_RUN) {
            await recordNudgeDelivery(db, {
              taskId: item.task.slackItemId,
              rung: item.rung,
              dueDateSnapshot: item.task.dueDate!,
              slackTs: res.ts,
              channelId: res.channelId,
            });
          }
          nudgesSent += 1;
        }
      }

      // Final +3d overdue escalation (Rung 5 for timed tasks, Rung 4 for untimed legacy rows):
      // channel posts + manager summary, only for newly claimed escalations.
      const finalEscalationTasks: TaskRecord[] = claimedNudges
        .filter((n) => (n.task.dueTime ? n.rung === 5 : n.rung === 4))
        .map((n) => n.task);
      if (finalEscalationTasks.length > 0) {
        const extraJobs: OutboundMessageJob[] = [];
        if (config.RUNG4_POST_TO_CHANNEL && config.PULSE_CHANNEL_ID) {
          for (const task of finalEscalationTasks) {
            extraJobs.push({
              kind: 'channel',
              channelId: config.PULSE_CHANNEL_ID,
              text: `Overdue task (3+ days): ${task.title}`,
              blocks: buildRung4ChannelBlocks(task),
              contextLabel: `rung4_channel:${task.slackItemId}`,
            });
          }
        }
        extraJobs.push({
          kind: 'dm',
          userId: config.PULSE_MANAGER_ID,
          text: `Final +3d overdue escalation summary: ${finalEscalationTasks.length} incomplete task(s)`,
          blocks: buildRung4ManagerSummaryBlocks(finalEscalationTasks),
          contextLabel: 'rung4_manager_summary',
        });

        await slack.sendStaggered(extraJobs);
      }

      // Blocked tasks sit outside the due-date ladder and get their own check-in pass.
      const blockedResult = await this.processBlockedTasks(
        now,
        new Map(openTasks.map((t) => [t.slackItemId, t])),
      );
      blockedCheckinsSent = blockedResult.sent;
      blockedEpisodesCleared = blockedResult.cleared;
      errorCount += blockedResult.errors;

      await finishSweepRun(db, runId, {
        status: errorCount > 0 ? 'error' : 'ok',
        tasksSeen,
        nudgesSent,
        errorCount,
      });

      return {
        runId,
        tasksSeen,
        nudgesSent,
        recurringCreated,
        blockedCheckinsSent,
        blockedEpisodesCleared,
        skippedWeekend: false,
        errorCount,
      };
    } catch (error) {
      errorCount += 1;
      const msg = error instanceof Error ? error.message : String(error);
      await finishSweepRun(db, runId, {
        status: 'error',
        tasksSeen,
        nudgesSent,
        errorCount,
        errorMessage: msg,
      });
      await recordAppEvent(db, {
        level: 'error',
        category: 'sweep',
        message: `Sweep failed: ${msg}`,
      });
      throw error;
    } finally {
      this.inFlight = false;
    }
  }
}

import crypto from 'node:crypto';
import type { App } from '@slack/bolt';
import { draftTasksFromPrompt } from '../../ai/draft-tasks.js';
import type { AiRouter } from '../../ai/router.js';
import type { AppConfig } from '../../config/env.js';
import type { SqlExecutor } from '../../db/pool.js';
import { saveTaskDraft } from '../../db/repositories/drafts.js';
import { getActiveRoster, setPersonOnLeaveUntil } from '../../db/repositories/people.js';
import {
  createRecurringRule,
  deactivateRecurringRule,
  listActiveRecurringRules,
} from '../../db/repositories/recurring.js';
import { listOpenTasks } from '../../db/repositories/tasks.js';
import { recordAppEvent } from '../../db/repositories/telemetry.js';
import { recordAiUsage } from '../../db/repositories/usage.js';
import { getLocalParts, isValidIsoDate } from '../../engine/dates.js';
import type { TaskSweeper } from '../../engine/sweeper.js';
import type { RecurringCadence } from '../../types/domain.js';
import { createSignedDashboardUrl } from '../../web/auth.js';
import { buildAssignConfirmModal } from '../blocks.js';
import type { PulseSlackClient } from '../client.js';

function isAuthorizedAdmin(userId: string, config: AppConfig): boolean {
  return userId === config.PULSE_MANAGER_ID || userId === config.adminRecipientId;
}

const HELP_TEXT = [
  '*Project Pulse commands*',
  '• `/pulse assign <text>` — Draft tasks using AI, confirm owners & due dates, and create in the Slack List',
  '• `/pulse list` (or `/pulse list mine`) — Show open tasks grouped by owner',
  '• `/pulse leave <YYYY-MM-DD|off> [@user]` — Set or clear on-leave status to pause nudges',
  '• `/pulse recurring list` — List active recurring task rules',
  '• `/pulse recurring add <daily|weekly|monthly> | <day> | <@owner> | <title> | <done when>` — Add a recurring rule',
  '• `/pulse recurring off <id>` — Disable a recurring rule',
  '• `/pulse dashboard` — Receive a 24h signed dashboard link (manager/admin)',
  '• `/pulse sweep` — Run a sync & escalation sweep immediately (manager/admin)',
].join('\n');

export function registerCommandHandlers(
  app: App,
  deps: {
    config: AppConfig;
    db: SqlExecutor;
    slack: PulseSlackClient;
    ai: AiRouter;
    sweeper: TaskSweeper;
  },
): void {
  const { config, db, slack, ai, sweeper } = deps;

  app.command('/pulse', async ({ command, ack, respond, client }) => {
    await ack();

    const rawText = command.text.trim();
    const [subRaw, ...restParts] = rawText.split(/\s+/);
    const sub = (subRaw || 'help').toLowerCase();
    const rest = restParts.join(' ').trim();

    try {
      if (sub === 'help') {
        await respond({ response_type: 'ephemeral', text: HELP_TEXT });
        return;
      }

      if (sub === 'list') {
        const mineOnly = rest.toLowerCase() === 'mine';
        const openTasks = await listOpenTasks(db);
        const filtered = mineOnly
          ? openTasks.filter((t) => t.ownerSlackId === command.user_id)
          : openTasks;

        if (filtered.length === 0) {
          await respond({
            response_type: 'ephemeral',
            text: mineOnly ? 'You have no open tasks in Pulse.' : 'No open tasks in Pulse.',
          });
          return;
        }

        const todayIso = getLocalParts(new Date(), config.TZ).dateIso;
        const grouped = new Map<string, typeof filtered>();
        for (const t of filtered) {
          const key = t.ownerSlackId ?? 'UNASSIGNED';
          const arr = grouped.get(key) ?? [];
          arr.push(t);
          grouped.set(key, arr);
        }

        const sections: string[] = [];
        for (const [ownerId, tasks] of grouped.entries()) {
          const header = ownerId === 'UNASSIGNED' ? '*Unassigned*' : `*<@${ownerId}>*`;
          const lines = tasks.map((t) => {
            const overdueFlag = t.dueDate && t.dueDate < todayIso ? ' :warning: *OVERDUE*' : '';
            return `  • ${t.title} — _${t.status}_ (due ${t.dueDate ?? 'N/A'})${overdueFlag}`;
          });
          sections.push(`${header}\n${lines.join('\n')}`);
        }

        await respond({
          response_type: 'ephemeral',
          text: sections.join('\n\n'),
        });
        return;
      }

      if (sub === 'assign') {
        if (!rest) {
          await respond({
            response_type: 'ephemeral',
            text: 'Usage: `/pulse assign Sarah needs to finish the vendor review by Thursday and Omar should prep the board deck for the 5th`',
          });
          return;
        }
        if (!ai.configured) {
          await respond({
            response_type: 'ephemeral',
            text: 'No AI provider is configured, so task drafting is unavailable. Set `GEMINI_API_KEY` or `OPENROUTER_API_KEY`.',
          });
          return;
        }

        // Open lightweight loading modal immediately before trigger_id expires
        const opened = await client.views.open({
          trigger_id: command.trigger_id,
          view: {
            type: 'modal',
            title: { type: 'plain_text', text: 'Drafting tasks...' },
            close: { type: 'plain_text', text: 'Cancel' },
            blocks: [
              {
                type: 'section',
                text: {
                  type: 'mrkdwn',
                  text: 'Drafting task proposals and resolving owners against the workspace roster...',
                },
              },
            ],
          },
        });

        await sweeper.syncWorkspaceRosterIfStale(new Date());
        const roster = await getActiveRoster(db);
        const drafted = await draftTasksFromPrompt({
          ai,
          promptText: rest,
          roster,
          timeZone: config.TZ,
        });

        await recordAiUsage(db, {
          kind: 'draft',
          model: (await ai.settings()).textModel || 'auto',
          tokensIn: drafted.tokensIn,
          tokensOut: drafted.tokensOut,
          costUsd: drafted.estimatedCostUsd,
          createdBy: command.user_id,
        }).catch(() => undefined);

        const draftId = crypto.randomUUID();
        await saveTaskDraft(db, {
          id: draftId,
          createdBy: command.user_id,
          listId: config.PULSE_LIST_ID,
          prompt: rest,
          tasks: drafted.proposals,
        });

        if (opened.view?.id) {
          await client.views.update({
            view_id: opened.view.id,
            view: buildAssignConfirmModal({
              draftId,
              tasks: drafted.proposals,
            }),
          });
        }
        return;
      }

      if (sub === 'dashboard') {
        if (!isAuthorizedAdmin(command.user_id, config)) {
          await respond({
            response_type: 'ephemeral',
            text: 'Dashboard links are restricted to the manager and configured fallback admin.',
          });
          return;
        }
        const url = createSignedDashboardUrl(config, { userId: command.user_id });
        if (!url) {
          await respond({
            response_type: 'ephemeral',
            text: '`BASE_URL` is not configured, so a public dashboard URL cannot be generated.',
          });
          return;
        }
        await respond({
          response_type: 'ephemeral',
          text: `Here is your 24-hour Pulse Dashboard link (keep private):\n<${url}|Open Pulse Dashboard>`,
        });
        return;
      }

      if (sub === 'leave') {
        const args = rest.split(/\s+/).filter(Boolean);
        const dateArg = args[0]?.toLowerCase();
        const userArg = args[1];
        let targetUser = command.user_id;
        if (userArg) {
          const match = userArg.match(/^<@([A-Z0-9]+)(?:\|[^>]+)?>$/i);
          if (match?.[1] && isAuthorizedAdmin(command.user_id, config)) {
            targetUser = match[1].toUpperCase();
          }
        }

        if (!dateArg || (dateArg !== 'off' && !isValidIsoDate(dateArg))) {
          await respond({
            response_type: 'ephemeral',
            text: 'Usage: `/pulse leave YYYY-MM-DD` or `/pulse leave off`',
          });
          return;
        }

        const until = dateArg === 'off' ? null : dateArg;
        await setPersonOnLeaveUntil(db, targetUser, until);
        await respond({
          response_type: 'ephemeral',
          text: until
            ? `Paused Pulse nudges for <@${targetUser}> through *${until}*.`
            : `Resumed Pulse nudges for <@${targetUser}>.`,
        });
        return;
      }

      if (sub === 'recurring') {
        const [rSubRaw, ...rRestParts] = rest.split(/\s+/);
        const rSub = (rSubRaw || 'list').toLowerCase();
        const rRest = rRestParts.join(' ').trim();

        if (rSub === 'list') {
          const rules = await listActiveRecurringRules(db);
          if (rules.length === 0) {
            await respond({ response_type: 'ephemeral', text: 'No active recurring task rules.' });
            return;
          }
          const lines = rules.map(
            (r) =>
              `• #${r.id} *${r.title}* (${r.cadence}) — ${r.ownerSlackId ? `<@${r.ownerSlackId}>` : 'Unassigned'} — _Done when:_ ${r.doneWhen}`,
          );
          await respond({ response_type: 'ephemeral', text: lines.join('\n') });
          return;
        }

        if (rSub === 'off') {
          const ruleId = Number(rRest);
          if (!Number.isInteger(ruleId) || ruleId <= 0) {
            await respond({ response_type: 'ephemeral', text: 'Usage: `/pulse recurring off <id>`' });
            return;
          }
          await deactivateRecurringRule(db, ruleId);
          await respond({ response_type: 'ephemeral', text: `Deactivated recurring rule #${ruleId}.` });
          return;
        }

        if (rSub === 'add') {
          const segs = rRest.split('|').map((s) => s.trim());
          if (segs.length < 5) {
            await respond({
              response_type: 'ephemeral',
              text: 'Usage: `/pulse recurring add <daily|weekly|monthly> | <0-6 or 1-31> | <@owner> | <title> | <done when>`',
            });
            return;
          }
          const cadenceInput = segs[0]!.toLowerCase();
          const cadence: RecurringCadence =
            cadenceInput === 'daily' || cadenceInput === 'daily_workdays'
              ? 'daily_workdays'
              : cadenceInput === 'weekly'
                ? 'weekly'
                : 'monthly';
          const dayNum = Number(segs[1]);
          const ownerMatch = segs[2]!.match(/<@([A-Z0-9]+)(?:\|[^>]+)?>/i);
          const ownerId = ownerMatch?.[1]?.toUpperCase() ?? null;
          const title = segs[3]!;
          const doneWhen = segs[4]!;

          const rule = await createRecurringRule(db, {
            slackListId: config.PULSE_LIST_ID,
            title,
            ownerSlackId: ownerId,
            doneWhen,
            cadence,
            dayOfWeek: cadence === 'weekly' && !Number.isNaN(dayNum) ? dayNum : null,
            dayOfMonth: cadence === 'monthly' && !Number.isNaN(dayNum) ? dayNum : null,
            createdBy: command.user_id,
          });
          await respond({
            response_type: 'ephemeral',
            text: `Created recurring rule #${rule.id}: *${rule.title}* (${rule.cadence}).`,
          });
          return;
        }
      }

      if (sub === 'sweep') {
        if (!isAuthorizedAdmin(command.user_id, config)) {
          await respond({
            response_type: 'ephemeral',
            text: 'Manual sweep is restricted to the manager and configured fallback admin.',
          });
          return;
        }
        const res = await sweeper.runSweep();
        await respond({
          response_type: 'ephemeral',
          text: `Sweep #${res.runId} complete: seen=${res.tasksSeen}, nudges=${res.nudgesSent}, recurring=${res.recurringCreated}, weekend=${res.skippedWeekend}`,
        });
        return;
      }

      await respond({ response_type: 'ephemeral', text: HELP_TEXT });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await recordAppEvent(db, {
        level: 'error',
        category: 'slash_command',
        message: `/pulse ${sub} failed: ${msg}`,
      });
      await respond({
        response_type: 'ephemeral',
        text: `Something went wrong running \`/pulse ${sub}\`: ${msg}`,
      });
    }
  });
}

import { z } from 'zod';
import { AiBudgetExceededError, recordAiUsage } from '../db/repositories/usage.js';
import { getLocalParts } from '../engine/dates.js';
import { executePulseTool, PULSE_TOOLS, type PulseToolContext } from '../tools/pulse-tools.js';
import { buildWorkspaceKnowledgePrompt } from './workspace-context.js';

const AssistantTurnSchema = z.object({
  mode: z.enum(['call_tool', 'reply']),
  tool_name: z.string().optional().default(''),
  tool_args_json: z.string().optional().default('{}'),
  reply: z.string().optional().default(''),
});

const FinalReplySchema = z.object({
  reply: z.string().min(1),
});

/**
 * Provider-agnostic conversational assistant for Slack DMs/@mentions and the web chat fallback
 * when Gemini Live voice is not active. Runs up to 3 tool steps using the shared Pulse tool
 * registry and summarizes clearly.
 */
export async function runPulseAssistantTurn(input: {
  ctx: PulseToolContext;
  message: string;
  channelLabel: 'web' | 'slack';
}): Promise<{
  reply: string;
  toolsUsed: Array<{ name: string; ok: boolean; summary: string }>;
}> {
  const { ctx, message, channelLabel } = input;
  if (!ctx.ai?.configured) {
    return {
      reply: 'No AI provider key is configured yet. Set GEMINI_API_KEY or OPENROUTER_API_KEY.',
      toolsUsed: [],
    };
  }

  const todayIso = getLocalParts(new Date(), ctx.config.TZ).dateIso;
  const workspaceContext = await buildWorkspaceKnowledgePrompt({
    db: ctx.db,
    timeZone: ctx.config.TZ,
    todayIso,
    actor: {
      slackUserId: ctx.actorSlackId,
      email: ctx.actorEmail,
      name: ctx.actorName,
    },
  }).catch(() => '');
  const toolCatalog = PULSE_TOOLS.map(
    (t) => `- ${t.name}: ${t.description} Schema: ${JSON.stringify(t.inputSchema)}`,
  ).join('\n');

  const systemInstruction = [
    `You are Mo, the task accountability & leave AI assistant for Project Pulse (AH Holdings across FCB Academy UAE, Esqyre, and Fractur).`,
    `Today in ${ctx.config.TZ} is ${todayIso}. Surface: ${channelLabel}.`,
    `Caller: ${ctx.actorName ?? ctx.actorEmail ?? ctx.actorSlackId ?? 'Team member'} (email: ${ctx.actorEmail ?? 'unknown'}). Recognize them by name, role, companies, and duties from CURRENT LOGGED-IN USER below, and map "me" / "myself" / "I" directly to them.`,
    `Use tools whenever the user asks to inspect, create, elaborate, update, remind, verify tasks, or check/manage Leave Tracker records.`,
    `MANDATORY DELEGATION CONFIRMATION RULE:`,
    `1. If the manager gave sparse details (missing who, target deliverable/scope, date, or SPECIFIC CLOCK TIME — including same-day deadlines like "today at 5pm"), ask 1-2 crisp follow-up questions before drafting or finalizing.`,
    `2. Always call assign_and_elaborate_tasks first to elaborate the task into concrete deliverables, subtasks, date + time, and Done-when criteria. It saves a draft (awaitingManagerConfirmation=true) and does NOT delegate yet.`,
    `3. Show the manager a clean, simple summary with: Main Task, Subtasks, Owner & Company, By When (Date + Time), and Done when — and ask them to confirm.`,
    `4. ONLY once the manager explicitly says yes / confirms, call confirm_and_delegate_draft(draftId) to send it live to Slack.`,
    `When calling a tool, set mode="call_tool", tool_name to the exact tool name, and tool_args_json to a valid JSON object string.`,
    `When you have the answer ready, set mode="reply" and give a crisp, plain-text (or Slack mrkdwn if surface=slack) answer.`,
    ``,
    workspaceContext,
    ``,
    `Available tools:`,
    toolCatalog,
  ]
    .filter(Boolean)
    .join('\n');

  const toolsUsed: Array<{ name: string; ok: boolean; summary: string }> = [];
  const observations: string[] = [];
  let totalIn = 0;
  let totalOut = 0;
  let totalCostUsd = 0;
  let usedModel = ctx.config.GEMINI_MODEL_CHEAP;

  try {
    for (let step = 0; step < 6; step += 1) {
      const prompt =
        observations.length === 0
          ? `User message: ${message}`
          : `User message: ${message}\n\nTool results so far:\n${observations.join('\n\n')}\n\nEither call another tool if needed or set mode="reply" with the final answer.`;

      const turn = await ctx.ai.run('text', {
        schemaName: 'pulse_assistant_turn',
        schema: AssistantTurnSchema,
        systemInstruction,
        prompt,
        maxOutputTokens: 2500,
        temperature: 0.15,
      });
      totalIn += turn.tokensIn;
      totalOut += turn.tokensOut;
      totalCostUsd += turn.estimatedCostUsd;
      usedModel = turn.model;

      if (turn.data.mode === 'reply' || !turn.data.tool_name) {
        return {
          reply: turn.data.reply.trim() || 'Done.',
          toolsUsed,
        };
      }

      let parsedArgs: Record<string, unknown> = {};
      try {
        const raw = JSON.parse(turn.data.tool_args_json || '{}');
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          parsedArgs = raw as Record<string, unknown>;
        }
      } catch {
        parsedArgs = {};
      }

      try {
        const result = await executePulseTool(
          { ...ctx, requireConfirmation: ctx.requireConfirmation ?? true },
          turn.data.tool_name,
          parsedArgs,
        );
        toolsUsed.push({ name: turn.data.tool_name, ok: true, summary: result.prose });
        observations.push(
          `Tool ${turn.data.tool_name} succeeded:\nSummary: ${result.prose}\nData: ${JSON.stringify(
            result.data,
          ).slice(0, 20_000)}`,
        );
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        toolsUsed.push({ name: turn.data.tool_name, ok: false, summary: errMsg });
        observations.push(`Tool ${turn.data.tool_name} failed: ${errMsg}`);
      }
    }

    const finalTurn = await ctx.ai.run('text', {
      schemaName: 'pulse_assistant_final',
      schema: FinalReplySchema,
      systemInstruction: `Summarize concisely for ${channelLabel} based strictly on the tool results.\n\n${workspaceContext}`,
      prompt: `User message: ${message}\n\nTool results:\n${observations.join('\n\n')}`,
      maxOutputTokens: 2000,
      temperature: 0.1,
    });
    totalIn += finalTurn.tokensIn;
    totalOut += finalTurn.tokensOut;
    totalCostUsd += finalTurn.estimatedCostUsd;
    usedModel = finalTurn.model;

    return {
      reply: finalTurn.data.reply.trim(),
      toolsUsed,
    };
  } catch (error) {
    if (error instanceof AiBudgetExceededError) {
      return {
        reply: error.message,
        toolsUsed,
      };
    }
    throw error;
  } finally {
    if (totalIn > 0 || totalOut > 0 || totalCostUsd > 0) {
      await recordAiUsage(ctx.db, {
        kind: 'chat',
        model: usedModel,
        tokensIn: totalIn,
        tokensOut: totalOut,
        costUsd: totalCostUsd,
        createdBy: ctx.actorSlackId ?? ctx.actorEmail ?? null,
      }).catch(() => undefined);
    }
  }
}

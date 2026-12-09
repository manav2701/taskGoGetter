import { z } from 'zod';
import { getLocalParts, isValidIsoDate } from '../engine/dates.js';
import type { DraftTaskProposal, PersonRecord } from '../types/domain.js';
import type { AiRouter } from './router.js';

export const DraftTasksSchema = z.object({
  tasks: z
    .array(
      z.object({
        title: z.string().min(1).describe('Short imperative task title'),
        owner_hint: z
          .string()
          .describe('Person name, handle, or email hint mentioned in prompt; empty if unspecified'),
        due_date: z
          .string()
          .describe('Resolved ISO date YYYY-MM-DD in Asia/Dubai, or empty string if unclear'),
        done_when: z
          .string()
          .min(1)
          .describe('Clear, observable definition of done for verifying completion'),
        confidence: z.number().min(0).max(1),
      }),
    )
    .min(1)
    .max(12),
});

export type RawDraftTasksOutput = z.infer<typeof DraftTasksSchema>;

function normalizeToken(s: string): string {
  return s.trim().toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ');
}

export function resolveOwnerFromRoster(
  ownerHint: string,
  roster: PersonRecord[],
): { userId: string | null; note: string | null } {
  const activeRoster = roster.filter((p) => p.active);
  const raw = ownerHint.trim();
  if (!raw) {
    return { userId: null, note: 'No owner mentioned; please choose an owner' };
  }

  // Handle Slack mention format <@U12345|name> or <@U12345> or direct U.../W... ID
  const mentionMatch =
    raw.match(/^<@([UW][A-Z0-9]+)(?:\|[^>]+)?>$/i) ?? raw.match(/^([UW][A-Z0-9]{6,})$/);
  if (mentionMatch?.[1]) {
    const id = mentionMatch[1].toUpperCase();
    const hit = activeRoster.find((p) => p.slackUserId === id);
    if (hit) return { userId: hit.slackUserId, note: null };
    return { userId: null, note: `Mentioned user ${id} not in active workspace roster` };
  }

  const normHint = normalizeToken(raw);

  // 1. Exact match on displayName, realName, or email local-part
  const exactMatches = activeRoster.filter((p) => {
    const dn = normalizeToken(p.displayName);
    const rn = normalizeToken(p.realName ?? '');
    const emailPrefix = normalizeToken((p.email ?? '').split('@')[0] ?? '');
    return dn === normHint || rn === normHint || (emailPrefix && emailPrefix === normHint);
  });

  if (exactMatches.length === 1) {
    return { userId: exactMatches[0]!.slackUserId, note: null };
  }
  if (exactMatches.length > 1) {
    return {
      userId: null,
      note: `Ambiguous owner "${raw}" matched ${exactMatches.length} people (${exactMatches
        .map((m) => m.displayName)
        .join(', ')})`,
    };
  }

  // 2. First-name or substring token match
  const partialMatches = activeRoster.filter((p) => {
    const dn = normalizeToken(p.displayName);
    const rn = normalizeToken(p.realName ?? '');
    const dnWords = dn.split(' ');
    const rnWords = rn.split(' ');
    return (
      dnWords.includes(normHint) ||
      rnWords.includes(normHint) ||
      dn.startsWith(normHint) ||
      rn.startsWith(normHint)
    );
  });

  if (partialMatches.length === 1) {
    return { userId: partialMatches[0]!.slackUserId, note: null };
  }
  if (partialMatches.length > 1) {
    return {
      userId: null,
      note: `Ambiguous owner "${raw}" matched ${partialMatches.length} people (${partialMatches
        .map((m) => m.displayName)
        .join(', ')})`,
    };
  }

  return { userId: null, note: `No workspace member matched "${raw}"` };
}

export function validateProposedDueDate(
  dueDateStr: string,
  todayIso: string,
): { dueDate: string | null; note: string | null } {
  const trimmed = dueDateStr.trim();
  if (!trimmed) {
    return { dueDate: null, note: 'No due date parsed; pick a future date' };
  }
  if (!isValidIsoDate(trimmed)) {
    return { dueDate: null, note: `Invalid date "${trimmed}"; pick a valid YYYY-MM-DD date` };
  }
  if (trimmed < todayIso) {
    return {
      dueDate: null,
      note: `Proposed date ${trimmed} is in the past (today is ${todayIso}); pick a future date`,
    };
  }
  return { dueDate: trimmed, note: null };
}

export async function draftTasksFromPrompt(input: {
  ai: AiRouter;
  promptText: string;
  roster: PersonRecord[];
  now?: Date;
  timeZone?: string;
}): Promise<{
  proposals: DraftTaskProposal[];
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
}> {
  const tz = input.timeZone ?? 'Asia/Dubai';
  const now = input.now ?? new Date();
  const local = getLocalParts(now, tz);
  const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const todayLabel = `${local.dateIso} (${weekdayNames[local.weekday]})`;

  const rosterHints = input.roster
    .filter((p) => p.active)
    .slice(0, 80)
    .map((p) => `${p.displayName}${p.realName && p.realName !== p.displayName ? ` (${p.realName})` : ''}`)
    .join(', ');

  const systemInstruction = [
    'You draft structured task proposals for a Slack task tracker.',
    `Current date in ${tz}: ${todayLabel}. Note: workweek is Sunday-Thursday; Friday and Saturday are the weekend.`,
    'Resolve relative dates like "Thursday", "tomorrow", "next week", or "the 5th" into YYYY-MM-DD relative to today.',
    'Do NOT invent Slack user IDs; put the person name/hint as spoken in owner_hint.',
    'Turn the request into a clean plan, but keep the intent of the request: never invent tasks, owners or dates that were not asked for. Leave owner_hint and due_date empty when the request does not say.',
    'Write every title as a short imperative that starts with a verb and stays under 80 characters. Keep names and deadlines out of the title; they have their own fields.',
    'If one sentence holds several separate pieces of work, split them into separate tasks.',
    'Write "done_when" as something the owner can prove by attaching a link, a file or a screenshot, for example "A link to the signed vendor review in the shared drive". Never use vague criteria such as "completed" or "finished".',
    rosterHints ? `Known workspace names (for hint matching only): ${rosterHints}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  // Drafting is plain text, so it runs on the cheap text model whatever the provider.
  const res = await input.ai.run('text', {
    schemaName: 'task_drafts',
    schema: DraftTasksSchema,
    systemInstruction,
    prompt: `Draft tasks from this request:\n\n${input.promptText}`,
    maxOutputTokens: 1200,
    temperature: 0.1,
  });

  const proposals: DraftTaskProposal[] = res.data.tasks.map((t) => {
    const ownerRes = resolveOwnerFromRoster(t.owner_hint, input.roster);
    const dateRes = validateProposedDueDate(t.due_date, local.dateIso);

    return {
      title: t.title.trim(),
      ownerHint: t.owner_hint.trim(),
      resolvedOwnerId: ownerRes.userId,
      ownerMatchNote: ownerRes.note,
      dueDate: dateRes.dueDate,
      dateNote: dateRes.note,
      doneWhen: t.done_when.trim(),
      confidence: t.confidence,
    };
  });

  return {
    proposals,
    tokensIn: res.tokensIn,
    tokensOut: res.tokensOut,
    estimatedCostUsd: res.estimatedCostUsd,
  };
}

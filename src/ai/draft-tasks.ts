import { z } from 'zod';
import { normalizeCompanyName } from '../db/repositories/contacts.js';
import { getLocalParts, isValidIsoDate, normalizeDueTime } from '../engine/dates.js';
import {
  COMPANIES,
  TASK_PRIORITIES,
  type ContactRecord,
  type DraftTaskProposal,
  type PersonRecord,
  type TaskPriority,
} from '../types/domain.js';
import type { AiRouter } from './router.js';

export const DraftTasksSchema = z.object({
  tasks: z
    .array(
      z.object({
        title: z.string().min(1).describe('Actionable imperative task title'),
        owner_hint: z
          .string()
          .describe('Person name, handle, or email hint mentioned in prompt; empty if unspecified'),
        due_date: z
          .string()
          .describe('Resolved ISO date YYYY-MM-DD in Asia/Dubai (same-day today is valid when due today), or empty string if unclear'),
        due_time: z
          .string()
          .optional()
          .default('')
          .describe('Optional deadline time in 24h HH:MM format in Asia/Dubai (e.g. "17:00" for 5pm). Use "18:00" if a date was given with no explicit clock time, or empty string if no date.'),
        company: z
          .string()
          .optional()
          .default('')
          .describe('One of: FCB Academy UAE, Esqyre, Fractur, or empty string if unclear'),
        priority: z
          .enum(['urgent', 'high', 'normal', 'low'])
          .optional()
          .default('normal'),
        description: z
          .string()
          .optional()
          .default('')
          .describe('Elaborated task scope, context, target volume, and execution guidance'),
        subtasks: z
          .array(z.string())
          .max(6)
          .optional()
          .default([])
          .describe('3 to 5 concrete checklist steps when the task benefits from elaboration'),
        was_elaborated: z
          .boolean()
          .optional()
          .default(false)
          .describe('True if a brief one-liner was expanded into concrete deliverables'),
        done_when: z
          .string()
          .min(1)
          .describe('Clear, quantitative, observable definition of done for verifying completion'),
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

function phoneticFold(s: string): string {
  return normalizeToken(s)
    .replace(/ph/g, 'f')
    .replace(/oo/g, 'u')
    .replace(/ee/g, 'i')
    .replace(/aa/g, 'a')
    .replace(/(.)\1+/g, '$1');
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) dp[j] = j;
  for (let i = 1; i <= m; i += 1) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const tmp = dp[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[n]!;
}

export function resolveOwnerFromRoster(
  ownerHint: string,
  roster: PersonRecord[],
  contacts: ContactRecord[] = [],
  actorSlackId?: string | null,
): { userId: string | null; note: string | null; inferredCompanies: string[] } {
  const activeRoster = roster.filter((p) => p.active);
  const raw = ownerHint.trim();
  if (!raw) {
    return {
      userId: null,
      note: 'No owner mentioned; please choose an owner',
      inferredCompanies: [],
    };
  }

  // First-person self references ("me", "myself", "i", "self") map directly to the signed-in caller
  const lowerRaw = raw.toLowerCase();
  if (actorSlackId && (lowerRaw === 'me' || lowerRaw === 'myself' || lowerRaw === 'i' || lowerRaw === 'self')) {
    const selfPerson = activeRoster.find((p) => p.slackUserId === actorSlackId);
    if (selfPerson) {
      return {
        userId: selfPerson.slackUserId,
        note: null,
        inferredCompanies: selfPerson.companies ?? [],
      };
    }
  }

  // Handle Slack mention format <@U12345|name> or <@U12345> or direct U.../W... ID
  const mentionMatch =
    raw.match(/^<@([UW][A-Z0-9]+)(?:\|[^>]+)?>$/i) ?? raw.match(/^([UW][A-Z0-9]{6,})$/);
  if (mentionMatch?.[1]) {
    const id = mentionMatch[1].toUpperCase();
    const hit = activeRoster.find((p) => p.slackUserId === id);
    if (hit) {
      return { userId: hit.slackUserId, note: null, inferredCompanies: hit.companies ?? [] };
    }
    return {
      userId: null,
      note: `Mentioned user ${id} not in active workspace roster`,
      inferredCompanies: [],
    };
  }

  const normHint = normalizeToken(raw);

  // 1. Exact match on displayName, realName, Slack handle, or email local-part
  const exactMatches = activeRoster.filter((p) => {
    const dn = normalizeToken(p.displayName);
    const rn = normalizeToken(p.realName ?? '');
    const handle = normalizeToken(p.handle ?? '');
    const emailPrefix = normalizeToken((p.email ?? '').split('@')[0] ?? '');
    const emailFull = normalizeToken(p.email ?? '');
    return (
      dn === normHint ||
      rn === normHint ||
      (handle && handle === normHint) ||
      emailFull === normHint ||
      (emailPrefix && emailPrefix === normHint)
    );
  });

  if (exactMatches.length === 1) {
    const p = exactMatches[0]!;
    return { userId: p.slackUserId, note: null, inferredCompanies: p.companies ?? [] };
  }
  if (exactMatches.length > 1) {
    return {
      userId: null,
      note: `Ambiguous owner "${raw}" matched ${exactMatches.length} people (${exactMatches
        .map((m) => m.displayName)
        .join(', ')})`,
      inferredCompanies: [],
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
    const p = partialMatches[0]!;
    return { userId: p.slackUserId, note: null, inferredCompanies: p.companies ?? [] };
  }
  if (partialMatches.length > 1) {
    return {
      userId: null,
      note: `Ambiguous owner "${raw}" matched ${partialMatches.length} people (${partialMatches
        .map((m) => m.displayName)
        .join(', ')})`,
      inferredCompanies: [],
    };
  }

  // 3. Phonetic match on full name, word tokens, or email local-part (handles "Anjum" -> "Anjoom")
  const foldedHint = phoneticFold(normHint);
  if (foldedHint.length >= 3) {
    const phoneticMatches = activeRoster.filter((p) => {
      const fields = [p.displayName, p.realName ?? '', p.handle ?? '', (p.email ?? '').split('@')[0] ?? ''];
      return fields.some((f) => {
        const folded = phoneticFold(f);
        if (!folded) return false;
        return folded === foldedHint || folded.split(' ').includes(foldedHint);
      });
    });
    if (phoneticMatches.length === 1) {
      const p = phoneticMatches[0]!;
      return { userId: p.slackUserId, note: null, inferredCompanies: p.companies ?? [] };
    }
  }

  // 4. Tight typo/STT edit-distance match on tokens of length >= 4 (only when unique best score)
  if (normHint.length >= 4 && !normHint.includes(' ')) {
    const maxDist = normHint.length >= 6 ? 2 : 1;
    let bestDist = Infinity;
    let bestPeople: PersonRecord[] = [];
    for (const p of activeRoster) {
      const tokens = [
        ...normalizeToken(p.displayName).split(' '),
        ...normalizeToken(p.realName ?? '').split(' '),
        normalizeToken((p.email ?? '').split('@')[0] ?? ''),
      ].filter((t) => t.length >= 3);
      let personMin = Infinity;
      for (const tok of tokens) {
        const d = Math.min(editDistance(normHint, tok), editDistance(foldedHint, phoneticFold(tok)));
        if (d < personMin) personMin = d;
      }
      if (personMin <= maxDist) {
        if (personMin < bestDist) {
          bestDist = personMin;
          bestPeople = [p];
        } else if (personMin === bestDist) {
          bestPeople.push(p);
        }
      }
    }
    if (bestPeople.length === 1) {
      const p = bestPeople[0]!;
      return { userId: p.slackUserId, note: null, inferredCompanies: p.companies ?? [] };
    }
  }

  // 5. Fallback: check contacts directory for a contact linked to a Slack user
  const contactMatches = contacts.filter((c) => {
    if (!c.active || !c.slackUserId) return false;
    const cn = normalizeToken(c.name);
    const ce = normalizeToken(c.email ?? '');
    return (
      cn === normHint ||
      ce === normHint ||
      cn.split(' ').includes(normHint) ||
      cn.startsWith(normHint)
    );
  });
  if (contactMatches.length === 1) {
    const c = contactMatches[0]!;
    const hit = activeRoster.find((p) => p.slackUserId === c.slackUserId);
    if (hit) {
      return {
        userId: hit.slackUserId,
        note: null,
        inferredCompanies: c.companies.length > 0 ? c.companies : (hit.companies ?? []),
      };
    }
  }

  return {
    userId: null,
    note: `No workspace member matched "${raw}"`,
    inferredCompanies: [],
  };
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

function normalizePriority(raw: string | undefined): TaskPriority {
  if (raw && (TASK_PRIORITIES as readonly string[]).includes(raw)) {
    return raw as TaskPriority;
  }
  return 'normal';
}

export async function draftTasksFromPrompt(input: {
  ai: AiRouter;
  promptText: string;
  roster: PersonRecord[];
  contacts?: ContactRecord[];
  defaultCompany?: string | null;
  defaultPriority?: TaskPriority;
  actor?: {
    slackUserId?: string | null;
    displayName?: string | null;
    email?: string | null;
  };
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
    .slice(0, 120)
    .map((p) => {
      const cos = p.companies?.length ? ` [${p.companies.join(', ')}]` : '';
      const role = [p.roleTitle, p.department].filter(Boolean).join(' / ');
      const roleStr = role ? ` - ${role}` : '';
      const contactInfo = [p.email, p.phone].filter(Boolean).join(', ');
      const real = p.realName && p.realName !== p.displayName ? ` (${p.realName})` : '';
      const cf = Object.values(p.customFields ?? {})
        .slice(0, 5)
        .map((f) => `${f.label}: ${f.value}`)
        .join(', ');
      return `${p.displayName}${real}${roleStr}${cos}${contactInfo ? ` <${contactInfo}>` : ''}${cf ? ` {${cf}}` : ''}`;
    })
    .join('; ');

  const contactHints = (input.contacts ?? [])
    .filter((c) => c.active)
    .slice(0, 100)
    .map((c) => {
      const cos = c.companies.length ? ` [${c.companies.join(', ')}]` : '';
      const role = c.roleTitle ? ` - ${c.roleTitle}` : '';
      return `${c.name}${role}${cos}`;
    })
    .join('; ');

  const systemInstruction = [
    'You are an executive operations chief-of-staff drafting structured, actionable tasks for a Slack + ClickUp-style tracker across three sister companies under one umbrella:',
    `Companies: ${COMPANIES.join(', ')}.`,
    `Current date & time in ${tz}: ${todayLabel} ${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}.`,
    ...(input.actor?.displayName || input.actor?.email
      ? [
          `CURRENT REQUESTER: ${input.actor.displayName ?? input.actor.email}${input.actor.email ? ` (${input.actor.email})` : ''}. When the prompt says "me", "myself", or "I", set owner_hint to "${input.actor.displayName ?? input.actor.email}".`,
        ]
      : []),
    'Resolve relative dates like "today", "Thursday", "tomorrow", "Friday", "next week", or "the 5th" into YYYY-MM-DD relative to today. Same-day deadlines ("today by 5pm", "in 3 hours") are valid with due_date = today and due_time = "HH:MM".',
    'Extract exact clock times (e.g. "by 4pm" -> due_time="16:00", "by 2:30 PM" -> "14:30", "by EOD" -> "18:00"). If a date is specified with no time, default due_time to "18:00".',
    'Do NOT invent Slack user IDs; put the person name/hint as spoken in owner_hint (leave empty if unspecified).',
    'Never invent an owner or due date that was not mentioned or implied.',
    '',
    'TASK ELABORATION RULE (CRITICAL):',
    '- If the manager gives a brief, high-level one-liner (for example: "find out contacts for sponsorships for FCB Academy" or "prepare outreach for Esqyre"), you MUST elaborate it into a concrete, thorough deliverable so the assignee knows exactly how much work is expected.',
    '- Example elaboration: "find out contacts for sponsorships for FCB Academy" -> title: "Research and compile 30 qualified sponsorship leads for FCB Academy UAE", company: "FCB Academy UAE", description: detailed brief covering target industries (UAE sports, F&B, automotive, retail), decision-maker roles (Marketing Director / Head of Partnerships), and contact details required; subtasks: 4 concrete steps; done_when: "Link to a shared spreadsheet with 30 verified sponsorship contacts including company, decision-maker name, role, email/LinkedIn, and recommended sponsorship tier."; was_elaborated: true.',
    '- However, if the request ITSELF is already detailed with explicit quantities, scope, and deliverables, keep the manager\'s exact scope and numbers without inflating or contradicting them (was_elaborated: false).',
    '',
    'COMPANY & PRIORITY:',
    `- Match each task to the right company (${COMPANIES.join(' | ')}) based on the prompt or the assignee's company affiliation; leave empty string if genuinely unknown.`,
    input.defaultCompany ? `- Default company context if not overridden in prompt: ${input.defaultCompany}.` : '',
    '- Set priority to urgent, high, normal, or low based on urgency cues.',
    '- Keep every title imperative (starts with a verb, under 110 chars, without embedding owner name or deadline).',
    '- If one sentence holds multiple distinct pieces of work or different owners/companies explicitly named in the request, split them into separate tasks.',
    '- SINGLE TASK RULE: Create ONE task for ONE requested deliverable. NEVER duplicate a task across multiple companies just because an assignee belongs to more than one company (e.g. Esqyre and Fractur). Only create multiple tasks when the manager explicitly asks for separate deliverables or separate company tasks.',
    '- Write "done_when" as concrete evidence the owner can attach (link, spreadsheet, deck, PDF, screenshot).',
    rosterHints ? `Known team members: ${rosterHints}` : '',
    contactHints ? `Additional business contacts: ${contactHints}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const res = await input.ai.run('text', {
    schemaName: 'task_drafts',
    schema: DraftTasksSchema,
    systemInstruction,
    prompt: `Draft tasks from this request:\n\n${input.promptText}`,
    maxOutputTokens: 4000,
    temperature: 0.2,
  });

  const proposals: DraftTaskProposal[] = res.data.tasks.map((t) => {
    const ownerRes = resolveOwnerFromRoster(
      t.owner_hint,
      input.roster,
      input.contacts,
      input.actor?.slackUserId,
    );
    const dateRes = validateProposedDueDate(t.due_date, local.dateIso);

    let company = normalizeCompanyName(t.company) ?? normalizeCompanyName(input.defaultCompany);
    if (!company && ownerRes.inferredCompanies.length === 1) {
      company = ownerRes.inferredCompanies[0]!;
    }

    const priority =
      t.priority && t.priority !== 'normal'
        ? normalizePriority(t.priority)
        : (input.defaultPriority ?? normalizePriority(t.priority));

    const rawTime = normalizeDueTime(t.due_time);
    const dueTime = rawTime ?? (dateRes.dueDate ? '18:00' : null);

    return {
      title: t.title.trim(),
      ownerHint: t.owner_hint.trim(),
      resolvedOwnerId: ownerRes.userId,
      ownerMatchNote: ownerRes.note,
      dueDate: dateRes.dueDate,
      dueTime,
      dateNote: dateRes.note,
      doneWhen: t.done_when.trim(),
      company: company ?? null,
      priority,
      description: t.description?.trim() ?? '',
      subtasks: (t.subtasks ?? []).map((s) => s.trim()).filter(Boolean),
      wasElaborated: Boolean(t.was_elaborated),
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

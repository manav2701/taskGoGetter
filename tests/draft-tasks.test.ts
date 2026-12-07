import { describe, expect, it } from 'vitest';
import {
  draftTasksFromPrompt,
  resolveOwnerFromRoster,
  validateProposedDueDate,
} from '../src/ai/draft-tasks.js';
import type { PersonRecord } from '../src/types/domain.js';
import { createFakeAiRouter } from './helpers/fake-ai.js';

const roster: PersonRecord[] = [
  {
    slackUserId: 'U01SARAH01',
    displayName: 'Sarah',
    realName: 'Sarah Ali',
    email: 'sarah.a@example.com',
    tz: 'Asia/Dubai',
    active: true,
    onLeaveUntil: null,
    updatedAt: new Date(),
  },
  {
    slackUserId: 'U01OMAR002',
    displayName: 'Omar',
    realName: 'Omar Khan',
    email: 'omar@example.com',
    tz: 'Asia/Dubai',
    active: true,
    onLeaveUntil: null,
    updatedAt: new Date(),
  },
  {
    slackUserId: 'U_ALI_1',
    displayName: 'Ali Hassan',
    realName: 'Ali Hassan',
    email: 'ali.h@example.com',
    tz: 'Asia/Dubai',
    active: true,
    onLeaveUntil: null,
    updatedAt: new Date(),
  },
  {
    slackUserId: 'U_ALI_2',
    displayName: 'Ali Zayed',
    realName: 'Ali Zayed',
    email: 'ali.z@example.com',
    tz: 'Asia/Dubai',
    active: true,
    onLeaveUntil: null,
    updatedAt: new Date(),
  },
];

describe('AI task drafting constraints', () => {
  it('resolves exact names and mentions, and flags ambiguous or missing owners', () => {
    expect(resolveOwnerFromRoster('Sarah', roster)).toEqual({
      userId: 'U01SARAH01',
      note: null,
    });
    expect(resolveOwnerFromRoster('<@U01OMAR002>', roster)).toEqual({
      userId: 'U01OMAR002',
      note: null,
    });

    const ambiguous = resolveOwnerFromRoster('Ali', roster);
    expect(ambiguous.userId).toBeNull();
    expect(ambiguous.note).toMatch(/ambiguous/i);

    const unknown = resolveOwnerFromRoster('Ghost', roster);
    expect(unknown.userId).toBeNull();
    expect(unknown.note).toMatch(/no workspace member/i);
  });

  it('rejects past and invalid proposed due dates', () => {
    expect(validateProposedDueDate('2026-12-06', '2026-12-07').dueDate).toBeNull();
    expect(validateProposedDueDate('2026-02-30', '2026-12-07').dueDate).toBeNull();
    expect(validateProposedDueDate('2026-12-10', '2026-12-07')).toEqual({
      dueDate: '2026-12-10',
      note: null,
    });
  });

  it('constrains Gemini proposals against real roster and calendar', async () => {
    const { ai, calls: aiCalls } = createFakeAiRouter({
      respond: () => ({
        tokensIn: 200,
        tokensOut: 80,
        estimatedCostUsd: 0.00017,
        data: {
          tasks: [
            {
              title: 'Finish vendor review',
              owner_hint: 'Sarah',
              due_date: '2026-12-10',
              done_when: 'Signed PDF uploaded',
              confidence: 0.92,
            },
            {
              title: 'Prep board deck',
              owner_hint: 'Ali', // ambiguous!
              due_date: '2026-12-01', // in the past relative to 2026-12-07!
              done_when: 'Deck link shared',
              confidence: 0.85,
            },
          ],
        },
      }),
    });

    const res = await draftTasksFromPrompt({
      ai,
      promptText: 'Sarah vendor review Thursday and Ali board deck',
      roster,
      now: new Date('2026-12-07T06:00:00Z'),
      timeZone: 'Asia/Dubai',
    });

    expect(res.proposals[0]?.resolvedOwnerId).toBe('U01SARAH01');
    expect(res.proposals[0]?.dueDate).toBe('2026-12-10');
    expect(res.proposals[1]?.resolvedOwnerId).toBeNull();
    expect(res.proposals[1]?.ownerMatchNote).toMatch(/ambiguous/i);
    expect(res.proposals[1]?.dueDate).toBeNull();
    expect(res.proposals[1]?.dateNote).toMatch(/past/i);
  });
});

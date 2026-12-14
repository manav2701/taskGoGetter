import { describe, expect, it } from 'vitest';
import {
  draftTasksFromPrompt,
  resolveOwnerFromRoster,
  validateProposedDueDate,
} from '../src/ai/draft-tasks.js';
import type { ContactRecord, PersonRecord } from '../src/types/domain.js';
import { createFakeAiRouter } from './helpers/fake-ai.js';

const roster: PersonRecord[] = [
  {
    slackUserId: 'U01SARAH01',
    displayName: 'Sarah',
    realName: 'Sarah Ali',
    email: 'sarah@fcpathway.com',
    tz: 'Asia/Dubai',
    active: true,
    onLeaveUntil: null,
    companies: ['FCB Academy UAE', 'Fracture'],
    updatedAt: new Date(),
  },
  {
    slackUserId: 'U01OMAR002',
    displayName: 'Omar',
    realName: 'Omar Khan',
    email: 'omar@esquire.com',
    tz: 'Asia/Dubai',
    active: true,
    onLeaveUntil: null,
    companies: ['Esquire'],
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

const contacts: ContactRecord[] = [
  {
    id: 1,
    name: 'Sarah Partnerships',
    email: 'partners@fcpathway.com',
    phone: '+971 50 111 2222',
    roleTitle: 'Head of Sponsorships',
    companies: ['FCB Academy UAE'],
    slackUserId: 'U01SARAH01',
    notes: null,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
];

describe('AI task drafting, elaboration & company matching', () => {
  it('resolves exact names, mentions, contacts fallback, and flags ambiguous/missing owners', () => {
    expect(resolveOwnerFromRoster('Sarah', roster, contacts)).toEqual({
      userId: 'U01SARAH01',
      note: null,
      inferredCompanies: ['FCB Academy UAE', 'Fracture'],
    });
    expect(resolveOwnerFromRoster('<@U01OMAR002>', roster, contacts)).toEqual({
      userId: 'U01OMAR002',
      note: null,
      inferredCompanies: ['Esquire'],
    });
    expect(resolveOwnerFromRoster('partners@fcpathway.com', roster, contacts)).toEqual({
      userId: 'U01SARAH01',
      note: null,
      inferredCompanies: ['FCB Academy UAE'],
    });

    const ambiguous = resolveOwnerFromRoster('Ali', roster, contacts);
    expect(ambiguous.userId).toBeNull();
    expect(ambiguous.note).toMatch(/ambiguous/i);

    const unknown = resolveOwnerFromRoster('Ghost', roster, contacts);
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

  it('elaborates brief one-liners, matches companies, and validates dates/owners', async () => {
    const { ai } = createFakeAiRouter({
      respond: () => ({
        tokensIn: 240,
        tokensOut: 140,
        estimatedCostUsd: 0.0002,
        data: {
          tasks: [
            {
              title: 'Research and compile 30 qualified sponsorship leads for FCB Academy UAE',
              owner_hint: 'Sarah',
              due_date: '2026-12-10',
              company: 'FCB Academy',
              priority: 'high',
              description: 'Cover UAE sports, automotive, F&B, and retail decision-makers.',
              subtasks: [
                'Shortlist 30 target brands',
                'Find Marketing Director emails & LinkedIn',
                'Assign sponsorship tier fit',
              ],
              was_elaborated: true,
              done_when: 'Shared Google Sheet with 30 verified sponsorship leads',
              confidence: 0.94,
            },
            {
              title: 'Prep Esquire pitch deck',
              owner_hint: 'Omar',
              due_date: '2026-12-01', // past relative to 2026-12-07!
              company: '',
              priority: 'normal',
              description: '',
              subtasks: [],
              was_elaborated: false,
              done_when: 'Deck link shared',
              confidence: 0.85,
            },
          ],
        },
      }),
    });

    const res = await draftTasksFromPrompt({
      ai,
      promptText: 'Sarah find sponsorship contacts for FCB Academy and Omar prep deck',
      roster,
      contacts,
      now: new Date('2026-12-07T06:00:00Z'),
      timeZone: 'Asia/Dubai',
    });

    expect(res.proposals[0]?.resolvedOwnerId).toBe('U01SARAH01');
    expect(res.proposals[0]?.company).toBe('FCB Academy UAE');
    expect(res.proposals[0]?.priority).toBe('high');
    expect(res.proposals[0]?.wasElaborated).toBe(true);
    expect(res.proposals[0]?.subtasks).toHaveLength(3);
    expect(res.proposals[0]?.dueDate).toBe('2026-12-10');

    // Omar belongs exclusively to Esquire, so company infers automatically!
    expect(res.proposals[1]?.resolvedOwnerId).toBe('U01OMAR002');
    expect(res.proposals[1]?.company).toBe('Esquire');
    expect(res.proposals[1]?.dueDate).toBeNull();
    expect(res.proposals[1]?.dateNote).toMatch(/past/i);
  });
});

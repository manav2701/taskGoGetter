import { describe, expect, it } from 'vitest';
import { computeTargetRung, evaluateTaskEscalation } from '../src/engine/ladder.js';
import { localDateTimeToUtc } from '../src/engine/dates.js';
import type { PersonRecord, RungNumber, TaskRecord } from '../src/types/domain.js';

function makeTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    slackListId: 'F_LIST_1',
    slackItemId: 'Rec1',
    title: 'Draft Q4 compliance summary',
    ownerSlackId: 'U_SARAH',
    dueDate: '2026-12-10', // Thursday
    status: 'Not started',
    doneWhen: 'In shared drive covering 3 sections',
    proofLink: null,
    proofFileIds: [],
    createdBy: 'U_MGR',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    archived: false,
    ...overrides,
  };
}

const activeOwner: PersonRecord = {
  slackUserId: 'U_SARAH',
  displayName: 'Sarah',
  realName: 'Sarah Ali',
  email: 'sarah@example.com',
  tz: 'Asia/Dubai',
  active: true,
  onLeaveUntil: null,
  updatedAt: new Date(),
};

describe('Deterministic escalation ladder', () => {
  it('computes exact rung thresholds in Asia/Dubai', () => {
    const due = '2026-12-10';
    expect(computeTargetRung(due, localDateTimeToUtc('2026-12-08', 15, 59, 'Asia/Dubai'))).toBe(0);
    expect(computeTargetRung(due, localDateTimeToUtc('2026-12-08', 16, 0, 'Asia/Dubai'))).toBe(1);
    expect(computeTargetRung(due, localDateTimeToUtc('2026-12-10', 8, 59, 'Asia/Dubai'))).toBe(1);
    expect(computeTargetRung(due, localDateTimeToUtc('2026-12-10', 9, 0, 'Asia/Dubai'))).toBe(2);
    expect(computeTargetRung(due, localDateTimeToUtc('2026-12-11', 9, 0, 'Asia/Dubai'))).toBe(3);
    expect(computeTargetRung(due, localDateTimeToUtc('2026-12-13', 9, 0, 'Asia/Dubai'))).toBe(4);
  });

  it('skips Friday and Saturday', () => {
    const friday = localDateTimeToUtc('2026-12-11', 10, 0, 'Asia/Dubai');
    const saturday = localDateTimeToUtc('2026-12-12', 10, 0, 'Asia/Dubai');
    expect(
      evaluateTaskEscalation({
        task: makeTask(),
        owner: activeOwner,
        nudgeSummary: undefined,
        now: friday,
        timeZone: 'Asia/Dubai',
      }),
    ).toEqual({ eligible: false, targetRung: 0, skipReason: 'weekend' });
    expect(
      evaluateTaskEscalation({
        task: makeTask(),
        owner: activeOwner,
        nudgeSummary: undefined,
        now: saturday,
        timeZone: 'Asia/Dubai',
      }),
    ).toEqual({ eligible: false, targetRung: 0, skipReason: 'weekend' });
  });

  it('skips Done and Submitted as closed, and Blocked as its own case', () => {
    const dueMorning = localDateTimeToUtc('2026-12-10', 9, 5, 'Asia/Dubai');

    for (const status of ['Done', 'Submitted'] as const) {
      const res = evaluateTaskEscalation({
        task: makeTask({ status }),
        owner: activeOwner,
        nudgeSummary: undefined,
        now: dueMorning,
        timeZone: 'Asia/Dubai',
      });
      expect(res.eligible).toBe(false);
      expect(res.skipReason).toBe('status_closed');
    }

    // Blocked leaves the due-date ladder but is reported separately, because the sweep
    // still checks back on it — it is not finished work.
    const blocked = evaluateTaskEscalation({
      task: makeTask({ status: 'Blocked' }),
      owner: activeOwner,
      nudgeSummary: undefined,
      now: dueMorning,
      timeZone: 'Asia/Dubai',
    });
    expect(blocked.eligible).toBe(false);
    expect(blocked.skipReason).toBe('blocked');
  });

  it('skips owners on leave and resumes after leave ends', () => {
    const dueMorning = localDateTimeToUtc('2026-12-10', 9, 5, 'Asia/Dubai');
    const onLeaveOwner: PersonRecord = { ...activeOwner, onLeaveUntil: '2026-12-10' };

    const skipped = evaluateTaskEscalation({
      task: makeTask(),
      owner: onLeaveOwner,
      nudgeSummary: undefined,
      now: dueMorning,
      timeZone: 'Asia/Dubai',
    });
    expect(skipped).toEqual({ eligible: false, targetRung: 0, skipReason: 'owner_on_leave' });

    const resumed = evaluateTaskEscalation({
      task: makeTask({ dueDate: '2026-12-13' }),
      owner: onLeaveOwner,
      nudgeSummary: undefined,
      now: localDateTimeToUtc('2026-12-13', 9, 5, 'Asia/Dubai'),
      timeZone: 'Asia/Dubai',
    });
    expect(resumed).toEqual({ eligible: true, targetRung: 2 });
  });

  it('skips tasks within snooze window and prevents duplicate nudges at same rung', () => {
    const dueMorning = localDateTimeToUtc('2026-12-10', 9, 5, 'Asia/Dubai');
    const snoozed = evaluateTaskEscalation({
      task: makeTask(),
      owner: activeOwner,
      nudgeSummary: {
        sentRungsForDueDate: new Set<RungNumber>(),
        totalNudgesSent: 0,
        highestRungSent: 0,
        snoozedUntil: localDateTimeToUtc('2026-12-10', 12, 0, 'Asia/Dubai'),
      },
      now: dueMorning,
      timeZone: 'Asia/Dubai',
    });
    expect(snoozed.skipReason).toBe('snoozed');

    const alreadySent = evaluateTaskEscalation({
      task: makeTask(),
      owner: activeOwner,
      nudgeSummary: {
        sentRungsForDueDate: new Set<RungNumber>([2]),
        totalNudgesSent: 1,
        highestRungSent: 2,
        snoozedUntil: null,
      },
      now: dueMorning,
      timeZone: 'Asia/Dubai',
    });
    expect(alreadySent.skipReason).toBe('already_nudged');
  });
});

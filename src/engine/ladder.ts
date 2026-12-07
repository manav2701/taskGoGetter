import type { PersonRecord, RungNumber, TaskRecord } from '../types/domain.js';
import type { TaskNudgeSummary } from '../db/repositories/nudges.js';
import { addCalendarDays, getLocalParts, isWeekendInZone, localDateTimeToUtc } from './dates.js';

export type EscalationRung = 1 | 2 | 3 | 4;

export interface RungEvaluation {
  eligible: boolean;
  targetRung: RungNumber;
  skipReason?:
    | 'weekend'
    | 'status_closed'
    | 'blocked'
    | 'missing_owner'
    | 'missing_due_date'
    | 'owner_inactive'
    | 'owner_on_leave'
    | 'snoozed'
    | 'before_rung_1'
    | 'already_nudged';
}

export function computeTargetRung(
  dueDateIso: string,
  now: Date,
  timeZone = 'Asia/Dubai',
): 0 | EscalationRung {
  const rung4At = localDateTimeToUtc(addCalendarDays(dueDateIso, 3), 9, 0, timeZone);
  if (now >= rung4At) return 4;

  const rung3At = localDateTimeToUtc(addCalendarDays(dueDateIso, 1), 9, 0, timeZone);
  if (now >= rung3At) return 3;

  const rung2At = localDateTimeToUtc(dueDateIso, 9, 0, timeZone);
  if (now >= rung2At) return 2;

  const rung1At = localDateTimeToUtc(addCalendarDays(dueDateIso, -2), 16, 0, timeZone);
  if (now >= rung1At) return 1;

  return 0;
}

export function evaluateTaskEscalation(input: {
  task: TaskRecord;
  owner: PersonRecord | undefined;
  nudgeSummary: TaskNudgeSummary | undefined;
  now: Date;
  timeZone: string;
}): RungEvaluation {
  const { task, owner, nudgeSummary, now, timeZone } = input;

  if (isWeekendInZone(now, timeZone)) {
    return { eligible: false, targetRung: 0, skipReason: 'weekend' };
  }

  if (task.status === 'Done' || task.status === 'Submitted') {
    return { eligible: false, targetRung: 0, skipReason: 'status_closed' };
  }

  // Blocked leaves the due-date ladder — nagging someone who is genuinely stuck is
  // useless — but it is NOT the end of the story: the sweep runs a separate check-in
  // pass over blocked tasks so a blocker that clears itself gets noticed.
  if (task.status === 'Blocked') {
    return { eligible: false, targetRung: 0, skipReason: 'blocked' };
  }

  if (!task.ownerSlackId) {
    return { eligible: false, targetRung: 0, skipReason: 'missing_owner' };
  }

  if (!task.dueDate) {
    return { eligible: false, targetRung: 0, skipReason: 'missing_due_date' };
  }

  if (owner && !owner.active) {
    return { eligible: false, targetRung: 0, skipReason: 'owner_inactive' };
  }

  const todayIso = getLocalParts(now, timeZone).dateIso;
  if (owner?.onLeaveUntil && todayIso <= owner.onLeaveUntil) {
    return { eligible: false, targetRung: 0, skipReason: 'owner_on_leave' };
  }

  if (nudgeSummary?.snoozedUntil && now < nudgeSummary.snoozedUntil) {
    return { eligible: false, targetRung: 0, skipReason: 'snoozed' };
  }

  const targetRung = computeTargetRung(task.dueDate, now, timeZone);
  if (targetRung === 0) {
    return { eligible: false, targetRung: 0, skipReason: 'before_rung_1' };
  }

  if (nudgeSummary?.sentRungsForDueDate.has(targetRung)) {
    return { eligible: false, targetRung, skipReason: 'already_nudged' };
  }

  return { eligible: true, targetRung };
}

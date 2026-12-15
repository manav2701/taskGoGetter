import type { PersonRecord, RungNumber, TaskRecord } from '../types/domain.js';
import type { TaskNudgeSummary } from '../db/repositories/nudges.js';
import {
  addCalendarDays,
  getLocalParts,
  isWeekendInZone,
  localDateTimeToUtc,
  parseTimeHHMM,
} from './dates.js';

export type EscalationRung = 1 | 2 | 3 | 4 | 5;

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

export interface TimedLadderThresholds {
  halfwayAt: Date; // 50% time elapsed
  almostDueAt: Date; // 85% time elapsed (capped by due-day morning for multi-day tasks)
  dueAt: Date; // exact deadline date + dueTime
  overdue1dAt: Date; // +1 day overdue
  overdue3dAt: Date; // +3 days overdue (final)
  isSameDay: boolean;
}

export function computeTimedLadderThresholds(input: {
  createdAt: Date;
  dueDate: string;
  dueTime?: string | null;
  timeZone?: string;
}): TimedLadderThresholds {
  const tz = input.timeZone ?? 'Asia/Dubai';
  const parsedTime = parseTimeHHMM(input.dueTime) ?? { hour: 18, minute: 0 };
  const dueAt = localDateTimeToUtc(input.dueDate, parsedTime.hour, parsedTime.minute, tz);

  const startMs = Math.min(input.createdAt.getTime(), dueAt.getTime() - 60_000);
  const spanMs = Math.max(60_000, dueAt.getTime() - startMs);

  const halfwayAt = new Date(startMs + Math.round(spanMs * 0.5));
  const raw85At = new Date(startMs + Math.round(spanMs * 0.85));

  const createdDateIso = getLocalParts(new Date(startMs), tz).dateIso;
  const isSameDay = createdDateIso === input.dueDate;

  let almostDueAt = raw85At;
  if (!isSameDay) {
    // On multi-day tasks, ensure at least a day-of reminder even if 85% falls later in the afternoon
    const morningHour = Math.min(9, parsedTime.hour);
    const dueMorning = localDateTimeToUtc(input.dueDate, morningHour, 0, tz);
    if (dueMorning.getTime() < almostDueAt.getTime() && dueMorning.getTime() > halfwayAt.getTime()) {
      almostDueAt = dueMorning;
    }
  }

  const overdue1dAt = new Date(dueAt.getTime() + 86_400_000);
  const overdue3dAt = new Date(dueAt.getTime() + 3 * 86_400_000);

  return {
    halfwayAt,
    almostDueAt,
    dueAt,
    overdue1dAt,
    overdue3dAt,
    isSameDay,
  };
}

export function computeTargetRung(
  dueDateIso: string,
  now: Date,
  timeZone = 'Asia/Dubai',
  opts?: { createdAt?: Date; dueTime?: string | null },
): 0 | EscalationRung {
  if (opts?.dueTime) {
    const t = computeTimedLadderThresholds({
      createdAt: opts.createdAt ?? localDateTimeToUtc(addCalendarDays(dueDateIso, -2), 9, 0, timeZone),
      dueDate: dueDateIso,
      dueTime: opts.dueTime,
      timeZone,
    });
    if (now >= t.overdue3dAt) return 5;
    if (now >= t.overdue1dAt) return 4;
    if (now >= t.dueAt) return 3;
    if (now >= t.almostDueAt) return 2;
    if (now >= t.halfwayAt) return 1;
    return 0;
  }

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
  const localNow = getLocalParts(now, timeZone);

  if (task.dueTime) {
    // Timed tasks still send Friday & same-day reminders; pause Saturday unless due Saturday
    if (localNow.weekday === 6 && task.dueDate !== localNow.dateIso) {
      return { eligible: false, targetRung: 0, skipReason: 'weekend' };
    }
  } else if (isWeekendInZone(now, timeZone)) {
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

  if (owner?.onLeaveUntil && localNow.dateIso <= owner.onLeaveUntil) {
    return { eligible: false, targetRung: 0, skipReason: 'owner_on_leave' };
  }

  if (nudgeSummary?.snoozedUntil && now < nudgeSummary.snoozedUntil) {
    return { eligible: false, targetRung: 0, skipReason: 'snoozed' };
  }

  const targetRung = computeTargetRung(task.dueDate, now, timeZone, {
    createdAt: task.createdAt,
    dueTime: task.dueTime,
  });
  if (targetRung === 0) {
    return { eligible: false, targetRung: 0, skipReason: 'before_rung_1' };
  }

  if (nudgeSummary?.sentRungsForDueDate.has(targetRung)) {
    return { eligible: false, targetRung, skipReason: 'already_nudged' };
  }

  return { eligible: true, targetRung };
}

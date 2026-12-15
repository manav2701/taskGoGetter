export interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sun, 1 = Mon, ..., 5 = Fri, 6 = Sat
  dateIso: string; // YYYY-MM-DD
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getLocalParts(date: Date, timeZone = 'Asia/Dubai'): LocalDateTimeParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const byType = new Map(parts.map((p) => [p.type, p.value]));

  const year = Number(byType.get('year'));
  const month = Number(byType.get('month'));
  const day = Number(byType.get('day'));
  let hour = Number(byType.get('hour'));
  if (hour === 24) hour = 0;
  const minute = Number(byType.get('minute'));
  const second = Number(byType.get('second'));
  const weekdayStr = byType.get('weekday') ?? 'Sun';
  const weekday = WEEKDAY_MAP[weekdayStr] ?? 0;

  const dateIso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

  return { year, month, day, hour, minute, second, weekday, dateIso };
}

export function isWeekendInZone(date: Date, timeZone = 'Asia/Dubai'): boolean {
  const { weekday } = getLocalParts(date, timeZone);
  // Plan section 6: "Timezone Asia/Dubai. Skips Friday and Saturday."
  return weekday === 5 || weekday === 6;
}

export function isFridayInZone(date: Date, timeZone = 'Asia/Dubai'): boolean {
  return getLocalParts(date, timeZone).weekday === 5;
}

export function normalizeDueTime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{1,2}):(\d{2})(?:\s*(am|pm))?$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const ampm = match[3]?.toLowerCase();
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function parseTimeHHMM(raw: string | null | undefined): { hour: number; minute: number } | null {
  const norm = normalizeDueTime(raw);
  if (!norm) return null;
  const [h, m] = norm.split(':').map(Number);
  return { hour: h!, minute: m! };
}

export function addCalendarDays(dateIso: string, deltaDays: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function addWorkdays(dateIso: string, workdays: number, timeZone = 'Asia/Dubai'): string {
  // A non-finite or fractional count would never reach 0 and would spin forever,
  // hanging the sweep. Fail loudly instead: this runs unattended every 15 minutes.
  if (!Number.isInteger(workdays)) {
    throw new TypeError(`addWorkdays requires an integer number of workdays, got ${workdays}`);
  }

  let cursor = dateIso;
  let remaining = workdays;
  const step = workdays >= 0 ? 1 : -1;
  while (remaining !== 0) {
    cursor = addCalendarDays(cursor, step);
    const noonUtc = localDateTimeToUtc(cursor, 12, 0, timeZone);
    if (!isWeekendInZone(noonUtc, timeZone)) {
      remaining -= step;
    }
  }
  return cursor;
}

/**
 * Working days between two dates, excluding the weekend in `timeZone`.
 * Used to say "blocked for 6 working days" rather than counting idle weekends.
 */
export function countWorkdaysBetween(
  fromDateIso: string,
  toDateIso: string,
  timeZone = 'Asia/Dubai',
): number {
  const total = diffCalendarDays(fromDateIso, toDateIso);
  if (total <= 0) return 0;

  let count = 0;
  for (let i = 1; i <= total; i += 1) {
    const day = addCalendarDays(fromDateIso, i);
    const noonUtc = localDateTimeToUtc(day, 12, 0, timeZone);
    if (!isWeekendInZone(noonUtc, timeZone)) count += 1;
  }
  return count;
}

export function diffCalendarDays(fromDateIso: string, toDateIso: string): number {
  const [fy, fm, fd] = fromDateIso.split('-').map(Number);
  const [ty, tm, td] = toDateIso.split('-').map(Number);
  const a = Date.UTC(fy!, fm! - 1, fd!);
  const b = Date.UTC(ty!, tm! - 1, td!);
  return Math.round((b - a) / 86_400_000);
}

/**
 * Converts a local wall-clock date + hour/minute in `timeZone` into a UTC Date.
 * Uses iterative offset resolution so it works cleanly for Asia/Dubai (+04:00) and other zones.
 */
export function localDateTimeToUtc(
  dateIso: string,
  hour: number,
  minute: number,
  timeZone = 'Asia/Dubai',
): Date {
  const [y, m, d] = dateIso.split('-').map(Number);
  const utcGuess = Date.UTC(y!, m! - 1, d!, hour, minute, 0, 0);

  const probe = new Date(utcGuess);
  const local = getLocalParts(probe, timeZone);
  const localAsUtc = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    0,
    0,
  );
  const offsetMs = localAsUtc - utcGuess;
  const corrected = new Date(utcGuess - offsetMs);

  // Second pass handles any rare DST boundary edge
  const check = getLocalParts(corrected, timeZone);
  const checkAsUtc = Date.UTC(check.year, check.month - 1, check.day, check.hour, check.minute, 0, 0);
  const diff2 = checkAsUtc - utcGuess;
  return diff2 === 0 ? corrected : new Date(corrected.getTime() - diff2);
}

export function getMonthStartUtc(now: Date, timeZone = 'Asia/Dubai'): Date {
  const local = getLocalParts(now, timeZone);
  const firstDay = `${String(local.year).padStart(4, '0')}-${String(local.month).padStart(2, '0')}-01`;
  return localDateTimeToUtc(firstDay, 0, 0, timeZone);
}

export function getDayStartUtc(now: Date, timeZone = 'Asia/Dubai'): Date {
  const local = getLocalParts(now, timeZone);
  return localDateTimeToUtc(local.dateIso, 0, 0, timeZone);
}

export function isValidIsoDate(val: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const [y, m, d] = val.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m! - 1 &&
    dt.getUTCDate() === d
  );
}

export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

export const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export function parseYearMonth(raw: string | null, fallbackIso: string): { year: number; month: number } {
  if (raw && /^\d{4}-\d{2}$/.test(raw)) {
    const [y, m] = raw.split('-').map(Number);
    if (y && m && m >= 1 && m <= 12) return { year: y, month: m };
  }
  const [fy, fm] = fallbackIso.split('-').map(Number);
  return { year: fy ?? 2026, month: fm ?? 1 };
}

export function formatYearMonth(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

export function shiftYearMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const d = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

export function isoWeekday(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).getUTCDay();
}

export function monthDateBounds(year: number, month: number): {
  ymStr: string;
  firstOfMonth: string;
  lastOfMonth: string;
  daysInMonth: number;
} {
  const ymStr = formatYearMonth(year, month);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    ymStr,
    firstOfMonth: `${ymStr}-01`,
    lastOfMonth: `${ymStr}-${String(daysInMonth).padStart(2, '0')}`,
    daysInMonth,
  };
}

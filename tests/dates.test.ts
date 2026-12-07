import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  addWorkdays,
  diffCalendarDays,
  getLocalParts,
  isValidIsoDate,
  isWeekendInZone,
  localDateTimeToUtc,
} from '../src/engine/dates.js';

describe('Asia/Dubai date & calendar arithmetic', () => {
  it('converts UTC instants to Asia/Dubai (+04:00) wall clock correctly', () => {
    // 2026-12-06 is Sunday; 21:00 UTC is 2026-12-07 01:00 Asia/Dubai
    const dt = new Date('2026-12-06T21:00:00Z');
    const local = getLocalParts(dt, 'Asia/Dubai');
    expect(local.dateIso).toBe('2026-12-07');
    expect(local.hour).toBe(1);
    expect(local.minute).toBe(0);
    expect(local.weekday).toBe(1); // Monday
  });

  it('skips Friday and Saturday as weekend in Asia/Dubai', () => {
    // 2026-12-10 Thu, 2026-12-11 Fri, 2026-12-12 Sat, 2026-12-13 Sun
    expect(isWeekendInZone(localDateTimeToUtc('2026-12-10', 10, 0, 'Asia/Dubai'), 'Asia/Dubai')).toBe(false);
    expect(isWeekendInZone(localDateTimeToUtc('2026-12-11', 10, 0, 'Asia/Dubai'), 'Asia/Dubai')).toBe(true);
    expect(isWeekendInZone(localDateTimeToUtc('2026-12-12', 10, 0, 'Asia/Dubai'), 'Asia/Dubai')).toBe(true);
    expect(isWeekendInZone(localDateTimeToUtc('2026-12-13', 10, 0, 'Asia/Dubai'), 'Asia/Dubai')).toBe(false);
  });

  it('adds workdays skipping Friday and Saturday', () => {
    // Thursday 2026-12-10 + 1 workday -> Sunday 2026-12-13
    expect(addWorkdays('2026-12-10', 1, 'Asia/Dubai')).toBe('2026-12-13');
    // Sunday 2026-12-13 + 1 workday -> Monday 2026-12-14
    expect(addWorkdays('2026-12-13', 1, 'Asia/Dubai')).toBe('2026-12-14');
  });

  it('computes localDateTimeToUtc accurately', () => {
    const utc = localDateTimeToUtc('2026-12-07', 9, 0, 'Asia/Dubai');
    expect(utc.toISOString()).toBe('2026-12-07T05:00:00.000Z');
  });

  it('handles calendar arithmetic and ISO date validation', () => {
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(diffCalendarDays('2026-12-07', '2026-12-10')).toBe(3);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-12-07')).toBe(true);
  });
});

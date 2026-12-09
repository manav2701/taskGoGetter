import { describe, expect, it } from 'vitest';
import { validatePlanRows } from '../src/plan/assign.js';
import { accessCodeMatches } from '../src/web/auth.js';
import { RateLimiter } from '../src/web/rate-limit.js';

const ctx = { todayIso: '2026-12-09', activeOwnerIds: new Set(['U1']) };

describe('validatePlanRows', () => {
  it('accepts a complete row', () => {
    const r = validatePlanRows(
      [{ title: 'Ship it', ownerSlackId: 'U1', dueDate: '2026-12-12', doneWhen: 'A link', skipped: false }],
      ctx,
    );
    expect(r.hasErrors).toBe(false);
    expect(r.rows).toHaveLength(1);
  });

  it('flags unknown owners, past dates and blank fields', () => {
    const r = validatePlanRows(
      [{ title: '', ownerSlackId: 'U9', dueDate: '2020-01-01', doneWhen: '', skipped: false }],
      ctx,
    );
    expect(r.hasErrors).toBe(true);
  });

  it('ignores skipped rows', () => {
    const r = validatePlanRows(
      [{ title: '', ownerSlackId: '', dueDate: '', doneWhen: '', skipped: true }],
      ctx,
    );
    expect(r.proposals).toHaveLength(0);
  });
});

describe('access code and rate limit', () => {
  it('matches only the exact code', () => {
    expect(accessCodeMatches('abcdefghijkl', 'abcdefghijkl')).toBe(true);
    expect(accessCodeMatches('abcdefghijkm', 'abcdefghijkl')).toBe(false);
  });
  it('limits attempts', () => {
    const l = new RateLimiter(2, 60_000);
    expect(l.take('a')).toBe(true);
    expect(l.take('a')).toBe(true);
    expect(l.take('a')).toBe(false);
    expect(l.take('b')).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { formatDelta, formatDuration, fromDay, parseDelta, parseDuration, toDay } from '../../src/core/duration';

describe('parseDuration', () => {
  it('reads days, weeks, months (30 days) and years (365)', () => {
    expect(parseDuration('6w')).toBe(42);
    expect(parseDuration('10d')).toBe(10);
    expect(parseDuration('2m')).toBe(60);
    expect(parseDuration('1y')).toBe(365);
    expect(parseDuration(' 3 W ')).toBe(21);
  });

  it('refuses anything else', () => {
    for (const bad of ['6', '0w', '-1w', '+1w', '1.5w', 'w', '6 weeks', '', '6h']) expect(parseDuration(bad)).toBeNull();
    expect(parseDuration(42)).toBeNull(); // a bare YAML number has no unit
    expect(parseDuration(null)).toBeNull();
  });
});

describe('formatDuration and formatDelta', () => {
  it('writes whole weeks as weeks, the rest as days', () => {
    expect(formatDuration(42)).toBe('6w');
    expect(formatDuration(10)).toBe('10d');
    expect(formatDuration(0)).toBe('0d');
    expect(formatDuration(-7)).toBe('-1w');
  });

  it('signs a change with a plus or a real minus, and reads it back', () => {
    expect(formatDelta(21)).toBe('+3w');
    expect(formatDelta(-7)).toBe('−1w');
    expect(formatDelta(0)).toBe('+0d');
    for (const days of [21, -7, 0, 3, -10]) expect(parseDelta(formatDelta(days))).toBe(days);
    expect(parseDelta('-2d')).toBe(-2); // an ASCII hyphen too
    expect(parseDelta('3w')).toBeNull();
  });
});

describe('toDay and fromDay', () => {
  it('round-trips dates, and reads the date part of a date-time', () => {
    expect(fromDay(toDay('2026-12-06')!)).toBe('2026-12-06');
    expect(toDay('2026-07-20T18:00:00')).toBe(toDay('2026-07-20'));
    expect(toDay('2027-01-01')! - toDay('2026-12-31')!).toBe(1);
    expect(toDay('2026-03-30')! - toDay('2026-03-28')!).toBe(2); // across a DST change: still whole days
  });

  it('refuses what is not a real date', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '06/12/2026', '', 'soon']) expect(toDay(bad)).toBeNull();
    expect(toDay(undefined)).toBeNull();
  });
});

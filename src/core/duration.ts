/**
 * Durations and calendar days for the timeline (plan `2026-12-06-strategy-timeline.md`, T1).
 *
 * A duration is written `<n>d`, `<n>w`, `<n>m` or `<n>y` (a month is 30 days, a year 365), and is read as
 * a whole number of days. A calendar day is a number: days since 1970-01-01, in UTC, so adding a duration
 * is plain addition and no time zone or daylight-saving change can shift a date.
 */

const UNIT_DAYS = { d: 1, w: 7, m: 30, y: 365 } as const;
const DURATION = /^\s*(\d+)\s*([dwmy])\s*$/i;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/;
const MS_PER_DAY = 86_400_000;

/** `'6w'` → 42. Null for anything else: a bare number, a zero, an unknown unit, a sign. */
export function parseDuration(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = DURATION.exec(value);
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n * UNIT_DAYS[match[2].toLowerCase() as keyof typeof UNIT_DAYS];
}

/** A valid duration as written, tidied: `' 6 W '` → `'6w'`. */
export function compactDuration(value: string): string {
  return value.replace(/\s+/g, '').toLowerCase();
}

/**
 * The estimate a form prefills from a deadline: `deadline − today` as a duration, or empty when there is no deadline
 * or it isn't after today (timeline T3).
 */
export function estimateFromDeadline(deadline: string, today: string): string {
  const [end, start] = [toDay(deadline), toDay(today)];
  return end !== null && start !== null && end > start ? formatDuration(end - start) : '';
}

/** 42 → `'6w'`, 10 → `'10d'`: weeks when whole, else days. Negative durations keep their sign (`-1w`). */
export function formatDuration(days: number): string {
  const sign = days < 0 ? '-' : '';
  const abs = Math.abs(Math.round(days));
  return abs % 7 === 0 && abs > 0 ? `${sign}${abs / 7}w` : `${sign}${abs}d`;
}

/** A change of `days` as the log lines write it: `+3w`, `−1w` (a real minus sign), `+0d`. */
export function formatDelta(days: number): string {
  return days < 0 ? `−${formatDuration(-days)}` : `+${formatDuration(days)}`;
}

/** `'+3w'` or `'−1w'` (or `-1w`) → days, as `formatDelta` writes them. Null when it isn't one. */
export function parseDelta(value: string): number | null {
  const match = /^\s*([+\-−])\s*(\d+\s*[dwmy])\s*$/i.exec(value);
  if (!match) return null;
  const days = /^0+\s*[dwmy]$/i.test(match[2].trim()) ? 0 : parseDuration(match[2]);
  if (days === null) return null;
  return match[1] === '+' ? days : -days;
}

/** `'2026-12-06'` (or a date-time starting with one) → its day number. Null when it isn't a real date. */
export function toDay(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = ISO_DAY.exec(value.trim());
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const ms = Date.UTC(y, m - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null; // 2026-02-30
  return Math.round(ms / MS_PER_DAY);
}

/** A day number → `'YYYY-MM-DD'`. */
export function fromDay(day: number): string {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

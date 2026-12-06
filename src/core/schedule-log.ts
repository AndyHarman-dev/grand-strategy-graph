/**
 * The schedule lines of a note's `## Log` (timeline plan, "Schema additions"): what a reschedule wrote, so the
 * statistics (Phase T6) can tell the first plan from the last. Each line carries the old values, so the first
 * plan is the "from" side of the first line, or the note's current values when there is none.
 *
 *   - 2026-12-06: Rescheduled +3w (moved): started 2026-06-01 → 2026-06-22.
 *   - 2026-12-06: Rescheduled +3w (cascade from [[B-3 Sell pottery at weekend markets]]): started 2027-01-18 → 2027-02-08.
 *   - 2026-12-06: Moved alone −1w: started 2026-06-22 → 2026-06-15.
 *   - 2026-12-06: Estimate 28w → 30w.
 *   - 2026-12-06: Reschedule undone.
 *   - 2026-12-06: Deadline 2026-12-01 → 2027-01-15.        (a deadline set on purpose, T6)
 *   - 2026-12-06: Killed. Activating [[B-2 …]].             (a status line; `Won.` likewise)
 *
 * A reschedule that also changed the estimate adds ` Estimate 6w → 8w.` to its line. The graph is built from
 * frontmatter alone, so bodies are read on demand; this module only parses and formats. Pure.
 */
import { formatDelta, parseDelta } from './duration';
import { sectionText } from './writes';

export type ScheduleKind = 'moved' | 'cascade' | 'alone' | 'estimate' | 'undone' | 'deadline' | 'status';

/** Values a line names, as written (dates `YYYY-MM-DD`, estimates as durations). */
export interface ScheduleValues {
  started?: string;
  estimate?: string;
  deadline?: string;
}

export interface ScheduleEntry {
  /** The line's date, `YYYY-MM-DD`. */
  date: string;
  kind: ScheduleKind;
  /** How far the start moved, in days (moved, cascade, alone); null otherwise. */
  delta: number | null;
  from: ScheduleValues;
  to: ScheduleValues;
  /** For a cascade: the link path of the note whose move caused it (`[[…]]` stripped). */
  cause: string | null;
  /** For a status line. */
  status: 'won' | 'killed' | null;
}

/** What a writer gives `formatScheduleText`: an entry without its date. */
export type ScheduleChange = Omit<ScheduleEntry, 'date'>;

const LINE = /^\s*-\s+(\d{4}-\d{2}-\d{2}):\s*(.*?)\s*$/;
const ARROW = '\\s*(?:→|->)\\s*';
const DATE = '(\\d{4}-\\d{2}-\\d{2})';
const DUR = '(\\d+\\s*[dwmy])';
const DELTA = '([+\\-−]\\s*\\d+\\s*[dwmy])';
const ESTIMATE_PART = `(?:\\s+Estimate\\s+${DUR}${ARROW}${DUR}\\.)?`;

const RESCHEDULED = new RegExp(`^Rescheduled\\s+${DELTA}\\s+\\((moved|cascade from \\[\\[([^\\]]+)\\]\\])\\):\\s+started\\s+${DATE}${ARROW}${DATE}\\.${ESTIMATE_PART}$`, 'i');
const ALONE = new RegExp(`^Moved alone\\s+${DELTA}:\\s+started\\s+${DATE}${ARROW}${DATE}\\.${ESTIMATE_PART}$`, 'i');
const ESTIMATE = new RegExp(`^Estimate\\s+${DUR}${ARROW}${DUR}\\.$`, 'i');
const DEADLINE = new RegExp(`^Deadline\\s+${DATE}${ARROW}${DATE}\\.$`, 'i');
const UNDONE = /^Reschedule undone\.?$/i;
const STATUS = /^(Won|Killed)\b/i;

const compact = (duration: string) => duration.replace(/\s+/g, '').toLowerCase();

/** One log text (the part after `- YYYY-MM-DD: `) as an entry, or null when it isn't a schedule line. */
export function parseScheduleText(date: string, text: string): ScheduleEntry | null {
  const base = { date, delta: null, from: {}, to: {}, cause: null, status: null };
  const withEstimate = (values: ScheduleValues, estimate: string | undefined) => (estimate ? { ...values, estimate: compact(estimate) } : values);
  let m: RegExpExecArray | null;
  if ((m = RESCHEDULED.exec(text))) {
    const cascade = m[2].toLowerCase() !== 'moved';
    return {
      ...base,
      kind: cascade ? 'cascade' : 'moved',
      delta: parseDelta(m[1]),
      cause: cascade ? m[3].trim() : null,
      from: withEstimate({ started: m[4] }, m[6]),
      to: withEstimate({ started: m[5] }, m[7]),
    };
  }
  if ((m = ALONE.exec(text))) {
    return { ...base, kind: 'alone', delta: parseDelta(m[1]), from: withEstimate({ started: m[2] }, m[4]), to: withEstimate({ started: m[3] }, m[5]) };
  }
  if ((m = ESTIMATE.exec(text))) return { ...base, kind: 'estimate', from: { estimate: compact(m[1]) }, to: { estimate: compact(m[2]) } };
  if ((m = DEADLINE.exec(text))) return { ...base, kind: 'deadline', from: { deadline: m[1] }, to: { deadline: m[2] } };
  if (UNDONE.test(text)) return { ...base, kind: 'undone' };
  if ((m = STATUS.exec(text))) return { ...base, kind: 'status', status: m[1].toLowerCase() as 'won' | 'killed' };
  return null;
}

/** Every schedule line under the note's `## Log`, in the order written. Other log lines are skipped. */
export function parseScheduleLog(body: string): ScheduleEntry[] {
  const log = sectionText(body, '## Log');
  if (log === null) return [];
  const out: ScheduleEntry[] = [];
  for (const line of log.split('\n')) {
    const m = LINE.exec(line);
    if (!m) continue;
    const entry = parseScheduleText(m[1], m[2]);
    if (entry) out.push(entry);
  }
  return out;
}

const estimateSuffix = (from: ScheduleValues, to: ScheduleValues) =>
  from.estimate !== undefined && to.estimate !== undefined && from.estimate !== to.estimate ? ` Estimate ${from.estimate} → ${to.estimate}.` : '';

/**
 * The log text for a change (without the `- date: ` prefix; `logLine` adds it). `parseScheduleText` reads it
 * back to the same entry. Status lines are written by the status intents themselves, not here.
 */
export function formatScheduleText(change: ScheduleChange): string {
  const { from, to } = change;
  const started = `started ${from.started} → ${to.started}.`;
  switch (change.kind) {
    case 'moved':
      return `Rescheduled ${formatDelta(change.delta ?? 0)} (moved): ${started}${estimateSuffix(from, to)}`;
    case 'cascade':
      return `Rescheduled ${formatDelta(change.delta ?? 0)} (cascade from [[${change.cause}]]): ${started}${estimateSuffix(from, to)}`;
    case 'alone':
      return `Moved alone ${formatDelta(change.delta ?? 0)}: ${started}${estimateSuffix(from, to)}`;
    case 'estimate':
      return `Estimate ${from.estimate} → ${to.estimate}.`;
    case 'deadline':
      return `Deadline ${from.deadline} → ${to.deadline}.`;
    case 'undone':
      return 'Reschedule undone.';
    case 'status':
      return change.status === 'won' ? 'Won.' : 'Killed.';
  }
}

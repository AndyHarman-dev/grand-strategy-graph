/**
 * Statistics over closed bets (timeline plan, Phase T6): how often deadlines are hit, how late when late, the personal
 * multiplier (median actual ÷ estimate), how often bets are rescheduled, and the same per quarter closed. Pure: the
 * graph and the bets' schedule log entries in (`schedule-log.ts`, read from the notes by the caller), numbers out.
 *
 * A closed bet is `won` or `killed` with a valid `started` and an end. The end is `ended`, else the date of its status
 * log line, else its deadline (T15), as on the timeline. Each bet is measured against its **first plan**: the estimate
 * and the deadline before any logged change (the "from" side of the first line that names one), else the note's values.
 */
import { formatDuration, fromDay, toDay } from './duration';
import { parseScheduleLog, type ScheduleEntry } from './schedule-log';
import type { Graph, GraphNode } from './schema';
import { estimateOf, LOCKED_STATUSES, type EndSource } from './timeline';

export interface BetStat {
  key: string;
  status: 'won' | 'killed';
  start: number;
  end: number;
  endSource: Exclude<EndSource, 'planned'>;
  /** The first plan's estimate, in days. */
  estimate: number;
  /** Days from start to end (at least 1). */
  actual: number;
  /** actual ÷ estimate. */
  ratio: number;
  /** The first plan's deadline, or null when it never had one. */
  deadline: number | null;
  /** Ended on or before the first deadline; null without a deadline. */
  hit: boolean | null;
  /** Days past the first deadline when late; null when on time or without a deadline. */
  slip: number | null;
  /** Reschedule lines (moved, cascade, alone) less the undone ones. */
  reschedules: number;
  /** Of those, the cascade lines. */
  cascades: number;
  /** `YYYY-Qn` of the end. */
  quarter: string;
}

export interface QuarterStat {
  quarter: string;
  closed: number;
  /** Closed bets that had a deadline. */
  withDeadline: number;
  hit: number;
  multiplier: number | null;
  medianSlip: number | null;
}

export interface Stats {
  bets: BetStat[];
  /** Hit ÷ bets with a deadline; null when none had one. */
  deadlinesHit: { hit: number; total: number; share: number | null };
  /** Median days late, over the late bets. */
  medianSlip: number | null;
  /** Median actual ÷ estimate. */
  multiplier: number | null;
  /** Mean reschedules per closed bet. */
  reschedulesPerBet: number | null;
  /** Cascade reschedules ÷ all reschedules. */
  cascadeShare: number | null;
  /** In order, from the first quarter a bet closed in to the last (quarters with none included). */
  quarters: QuarterStat[];
}

/** The fewest closed bets before the multiplier is offered as a hint next to Estimate. */
export const MULTIPLIER_HINT_MIN = 5;

export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function quarterOf(day: number): string {
  const [y, m] = fromDay(day).split('-').map(Number);
  return `${y}-Q${Math.floor((m - 1) / 3) + 1}`;
}

function nextQuarter(quarter: string): string {
  const [y, q] = quarter.split('-Q').map(Number);
  return q === 4 ? `${y + 1}-Q1` : `${y}-Q${q + 1}`;
}

function endOf(node: GraphNode, entries: readonly ScheduleEntry[], deadline: number | null): { day: number; source: BetStat['endSource'] } | null {
  const ended = toDay(node.ended);
  if (ended !== null) return { day: ended, source: 'ended' };
  const line = [...entries].reverse().find((e) => e.kind === 'status' && e.status === node.status);
  const logged = line ? toDay(line.date) : null;
  if (logged !== null) return { day: logged, source: 'log' };
  if (deadline !== null) return { day: deadline, source: 'deadline' };
  return null;
}

/** One closed bet measured, or null when it isn't closed or can't be placed (no start, no end). */
export function betStat(node: GraphNode, entries: readonly ScheduleEntry[] = []): BetStat | null {
  if (node.type !== 'bet' || !LOCKED_STATUSES.includes(node.status ?? '')) return null;
  const start = toDay(node.started);
  if (start === null) return null;
  const firstEstimate = entries.find((e) => e.from.estimate !== undefined)?.from.estimate;
  const firstDeadline = entries.find((e) => e.kind === 'deadline' && e.from.deadline !== undefined)?.from.deadline;
  const deadline = toDay(firstDeadline) ?? toDay(node.deadline);
  // An estimate that came from `deadline − started` is the first deadline's, not the extended one's.
  const estimate = estimateOf({ ...node, estimate: firstEstimate ?? node.estimate, deadline: firstDeadline ?? node.deadline }).days;
  // The end falls back on the deadline as it stands (what the timeline draws), not the first one.
  const end = endOf(node, entries, toDay(node.deadline));
  if (!end) return null;
  const actual = Math.max(1, end.day - start);
  const count = (kinds: string[]) => entries.filter((e) => kinds.includes(e.kind)).length;
  const reschedules = Math.max(0, count(['moved', 'cascade', 'alone']) - count(['undone']));
  return {
    key: node.key,
    status: node.status as BetStat['status'],
    start,
    end: end.day,
    endSource: end.source,
    estimate,
    actual,
    ratio: actual / estimate,
    deadline,
    hit: deadline === null ? null : end.day <= deadline,
    slip: deadline !== null && end.day > deadline ? end.day - deadline : null,
    reschedules,
    cascades: Math.min(reschedules, count(['cascade'])),
    quarter: quarterOf(end.day),
  };
}

function summary(bets: readonly BetStat[]) {
  const withDeadline = bets.filter((b) => b.hit !== null);
  const hit = withDeadline.filter((b) => b.hit).length;
  return {
    withDeadline: withDeadline.length,
    hit,
    multiplier: median(bets.map((b) => b.ratio)),
    medianSlip: median(bets.flatMap((b) => (b.slip === null ? [] : [b.slip]))),
  };
}

export function computeStats(graph: Graph, logs: ReadonlyMap<string, readonly ScheduleEntry[]> = new Map()): Stats {
  const bets = graph.nodes.flatMap((n) => betStat(n, logs.get(n.key)) ?? []).sort((a, b) => a.end - b.end || a.key.localeCompare(b.key));
  const all = summary(bets);
  const reschedules = bets.reduce((sum, b) => sum + b.reschedules, 0);
  const quarters: QuarterStat[] = [];
  if (bets.length) {
    const last = bets[bets.length - 1].quarter;
    for (let q = bets[0].quarter; ; q = nextQuarter(q)) {
      const these = bets.filter((b) => b.quarter === q);
      const s = summary(these);
      quarters.push({ quarter: q, closed: these.length, withDeadline: s.withDeadline, hit: s.hit, multiplier: s.multiplier, medianSlip: s.medianSlip });
      if (q === last) break;
    }
  }
  return {
    bets,
    deadlinesHit: { hit: all.hit, total: all.withDeadline, share: all.withDeadline ? all.hit / all.withDeadline : null },
    medianSlip: all.medianSlip,
    multiplier: all.multiplier,
    reschedulesPerBet: bets.length ? reschedules / bets.length : null,
    cascadeShare: reschedules ? bets.reduce((sum, b) => sum + b.cascades, 0) / reschedules : null,
    quarters,
  };
}

/**
 * The hint the bet modal shows next to Estimate (T6), once there are `MULTIPLIER_HINT_MIN` closed bets: how long bets
 * really take against their estimate. Null before that, or when they take what was estimated (within 5%).
 */
export function multiplierHint(stats: Stats): string | null {
  if (stats.bets.length < MULTIPLIER_HINT_MIN || stats.multiplier === null) return null;
  const m = stats.multiplier;
  if (Math.abs(m - 1) < 0.05) return `Your closed bets took about what you estimated (median of ${stats.bets.length}).`;
  return `Your closed bets took ${m.toFixed(1)}× their estimate (median of ${stats.bets.length}): a 4w guess has meant about ${formatDuration(Math.round(28 * m))}.`;
}

/** Buckets for the estimate-accuracy chart (actual ÷ estimate). */
export const RATIO_BUCKETS: readonly { label: string; below: number }[] = [
  { label: '< 0.75×', below: 0.75 },
  { label: '0.75–1×', below: 1 },
  { label: '1–1.25×', below: 1.25 },
  { label: '1.25–1.5×', below: 1.5 },
  { label: '1.5–2×', below: 2 },
  { label: '≥ 2×', below: Infinity },
];

/** Buckets for "how late, when late" (days past the first deadline). */
export const SLIP_BUCKETS: readonly { label: string; below: number }[] = [
  { label: '≤ 1w', below: 8 },
  { label: '1–4w', below: 29 },
  { label: '1–3m', below: 91 },
  { label: '> 3m', below: Infinity },
];

export function bucketCounts(values: readonly number[], buckets: readonly { label: string; below: number }[]): number[] {
  const counts = buckets.map(() => 0);
  for (const v of values) counts[buckets.findIndex((b) => v < b.below)]++;
  return counts;
}

/** The bets whose logs the stats and the timeline read: closed ones (their end) and extended ones (the earlier deadline). */
export const LOGGED_STATUSES: ReadonlySet<string> = new Set(['won', 'killed', 'extended']);

/**
 * Read those bets' schedule logs through `readNote`, in parallel. A note that can't be read counts as having no log
 * lines, so the fallbacks apply to it.
 */
export async function readScheduleLogs(graph: Graph, readNote: (path: string) => Promise<string>): Promise<Map<string, ScheduleEntry[]>> {
  const wanted = graph.nodes.filter((n) => n.type === 'bet' && LOGGED_STATUSES.has(n.status ?? ''));
  const read = await Promise.all(wanted.map((n) => readNote(n.path).then((text) => [n.key, parseScheduleLog(text)] as const, () => null)));
  return new Map(read.filter((r) => r !== null));
}

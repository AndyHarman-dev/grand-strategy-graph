/**
 * The strategy as a timeline (plan `2026-12-06-strategy-timeline.md`, Phase T1): pure data from a built graph,
 * which the renderer (T4) turns into pixels and the cascade (T2) moves. Nothing here writes or reads the clock.
 *
 * - **Bets** are bars from `started` to the planned end (`started + estimate`); the estimate falls back to
 *   `deadline − started` (T15), else 4 weeks. A won or killed bet is locked and ends at `ended`, else the date of
 *   the log line that recorded its status, else its deadline (T15). An unfinished bet running past its planned end
 *   has an actual end of today. A bet without `started` is unscheduled (T9): 4 weeks (or its estimate) right after
 *   its prerequisites end, or from today when it has none.
 * - **Milestones** take no row (T2): a date in their band's header, the latest end of what comes before them, else
 *   their `target`, else (undated) the end of their band's last bar.
 * - **Links** are finish → start (T3): `requires`, `next`, a bet or milestone serving a milestone, and a milestone
 *   serving the bets that start from it (D17). A link is flagged when the later bet, running, starts before the earlier
 *   note ends.
 * - **Bands** are the routes (T7): one per fixed point by id, holding every bet and milestone whose `serves` chain
 *   reaches it (a note on two routes goes in the lowest id's), then a last "No route" band.
 * - **Rows** are packed greedily by start within a band (T8); a `next` sequel keeps its predecessor's row when free.
 * - **Markers**: assumptions on their host bars at `verify-by` (T11), fixed points in their band's header (T1).
 *   The current position is not drawn: it is the today line (T10).
 */
import { naturalCompare } from './review-walk';
import { parseDuration, toDay } from './duration';
import type { ScheduleEntry } from './schedule-log';
import type { Graph, GraphNode } from './schema';

/** How long an unscheduled bet, or one with neither estimate nor deadline, is drawn (T9). */
export const DEFAULT_ESTIMATE_DAYS = 28;

export const LOCKED_STATUSES: readonly string[] = ['won', 'killed'];
/** Bets that have really started: only they are held to a start before their prerequisites end. */
export const RUNNING_STATUSES: readonly string[] = ['active', 'extended'];

export interface TimelineOptions {
  /** Today as `YYYY-MM-DD`. Injected so the core never reads the clock. */
  today: string;
  /**
   * Schedule lines per node key, when the bodies have been read (the stats panel does, T6). Used for a closed bet's
   * end (the status line, T15) and an extended bet's deadline before the extension. Optional: without them the
   * fallbacks apply.
   */
  logs?: ReadonlyMap<string, readonly ScheduleEntry[]>;
}

/** Where a bet's estimate came from. */
export type EstimateSource = 'estimate' | 'deadline' | 'default';

/** Where a closed bet's end came from (T15). */
export type EndSource = 'ended' | 'log' | 'deadline' | 'planned';

export interface TimelineBet {
  key: string;
  node: GraphNode;
  /** First day of the bar (day number, see `duration.ts`): `started`, or the unscheduled placement. */
  start: number;
  /** Planned duration in days. */
  estimate: number;
  estimateSource: EstimateSource;
  /** `start + estimate`. */
  plannedEnd: number;
  /**
   * When the bet actually ended (a locked bet), or today for an unfinished bet past its planned end; null otherwise.
   */
  actualEnd: number | null;
  endSource: EndSource | null;
  deadline: number | null;
  /** An extended bet's deadline before the last extension, when its log says (a `Deadline … → …` line). */
  previousDeadline: number | null;
  /** Won or killed: never moved by a reschedule. */
  locked: boolean;
  /** No valid `started` (T9): drawn dashed and can't be dragged. */
  unscheduled: boolean;
  /** Band key (a fixed point's key, or `NO_ROUTE`). */
  band: string;
  row: number;
}

export interface TimelineMilestone {
  key: string;
  node: GraphNode;
  date: number;
  /** `derived` from what comes before it, its `target`, or `undated` (after its band's last bar, drawn dashed). */
  dateSource: 'derived' | 'target' | 'undated';
  band: string;
}

export interface TimelineLink {
  /** `${from}>${to}` (node keys). */
  key: string;
  from: string;
  to: string;
  /** The edge kinds that make it (a `requires` and its `serves` twin are one link). */
  kinds: ('requires' | 'next' | 'serves')[];
  /** The later note (a running bet: active or extended) starts before the earlier one ends. */
  flagged: boolean;
}

export interface AssumptionMarker {
  /** The assumption's key. */
  key: string;
  /** The bet it sits on. */
  bet: string;
  day: number;
  status: string | null;
}

export const NO_ROUTE = '';

export interface TimelineBand {
  /** The fixed point's key, or `NO_ROUTE`. */
  key: string;
  fixedPoint: GraphNode | null;
  /** Bet keys, by row then start. */
  bets: string[];
  /** Milestone keys, by date. */
  milestones: string[];
  rows: number;
}

export interface Timeline {
  today: number;
  bets: Map<string, TimelineBet>;
  milestones: Map<string, TimelineMilestone>;
  links: TimelineLink[];
  assumptions: AssumptionMarker[];
  /** Fixed-point bands by id, then "No route" when it holds anything. */
  bands: TimelineBand[];
  /** Links left out because they close a cycle of `requires`/`next` (reported, never followed). */
  cycles: { from: string; to: string }[];
  /** First and last day anything is drawn on (today included). */
  span: { start: number; end: number };
  /** The logs it was built with, so a preview (`cascade`) is built from the same ones. */
  logs?: ReadonlyMap<string, readonly ScheduleEntry[]>;
}

/**
 * A bet's planned duration in days: its `estimate`, else `deadline − started` (T15), else `DEFAULT_ESTIMATE_DAYS`.
 * The inspector and the reschedule dialog use it to turn a new estimate into a change.
 */
export function estimateOf(node: GraphNode): { days: number; source: EstimateSource } {
  const written = parseDuration(node.estimate);
  if (written !== null) return { days: written, source: 'estimate' };
  const [started, deadline] = [toDay(node.started), toDay(node.deadline)];
  if (started !== null && deadline !== null && deadline > started) return { days: deadline - started, source: 'deadline' };
  return { days: DEFAULT_ESTIMATE_DAYS, source: 'default' };
}

const labelOf = (n: GraphNode) => n.id ?? n.basename;
const byLabel = (a: GraphNode, b: GraphNode) => naturalCompare(labelOf(a), labelOf(b)) || naturalCompare(a.key, b.key);
const onTimeAxis = (n: GraphNode | undefined): n is GraphNode => !!n && (n.type === 'bet' || n.type === 'milestone');

export function buildTimeline(graph: Graph, { today, logs }: TimelineOptions): Timeline {
  const todayDay = toDay(today);
  if (todayDay === null) throw new Error(`Not a date: ${today}`);
  const nodes = new Map(graph.nodes.map((n) => [n.key, n]));

  // ---- links (T3) and serves parents (for bands)
  const linkMap = new Map<string, TimelineLink>();
  const addLink = (from: string, to: string, kind: TimelineLink['kinds'][number]) => {
    const key = `${from}>${to}`;
    const link = linkMap.get(key) ?? { key, from, to, kinds: [], flagged: false };
    if (!link.kinds.includes(kind)) link.kinds.push(kind);
    linkMap.set(key, link);
  };
  const servesUp = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to) continue;
    if (edge.kind === 'serves') servesUp.set(from.key, [...(servesUp.get(from.key) ?? []), to.key]);
    if (!onTimeAxis(from) || !onTimeAxis(to)) continue;
    if (edge.kind === 'requires') addLink(to.key, from.key, 'requires');
    else if (edge.kind === 'next') addLink(from.key, to.key, 'next');
    else if (edge.kind === 'serves' && (to.type === 'milestone' || from.type === 'milestone')) addLink(from.key, to.key, 'serves');
  }
  const links = [...linkMap.values()].sort((a, b) => naturalCompare(a.from, b.from) || naturalCompare(a.to, b.to));
  const before = new Map<string, string[]>();
  for (const link of links) before.set(link.to, [...(before.get(link.to) ?? []), link.from]);

  // ---- bands (T7): the lowest fixed point each note's serves chain reaches
  const fixedPoints = graph.nodes.filter((n) => n.type === 'fixed-point').sort(byLabel);
  const fpRank = new Map(fixedPoints.map((fp, i) => [fp.key, i]));
  const bandOf = (start: string): string => {
    const seen = new Set([start]);
    const queue = [start];
    let best: string | null = null;
    for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
      for (const parent of servesUp.get(key) ?? []) {
        if (seen.has(parent)) continue;
        seen.add(parent);
        const node = nodes.get(parent);
        if (node?.type === 'fixed-point') {
          if (best === null || fpRank.get(parent)! < fpRank.get(best)!) best = parent;
        } else if (onTimeAxis(node)) queue.push(parent);
      }
    }
    return best ?? NO_ROUTE;
  };

  // ---- spans: scheduled bets stand alone; unscheduled bets and milestones follow what comes before them
  const bets = new Map<string, TimelineBet>();
  const milestones = new Map<string, TimelineMilestone>();
  const cycles: { from: string; to: string }[] = [];
  const state = new Map<string, 'visiting' | 'done'>();

  // A cycle of links (say two bets that require each other) is reported, and its closing link never followed.
  {
    const colour = new Map<string, 'grey' | 'black'>();
    const dfs = (key: string) => {
      colour.set(key, 'grey');
      for (const link of links) {
        if (link.from !== key) continue;
        const c = colour.get(link.to);
        if (c === 'grey') cycles.push({ from: link.from, to: link.to });
        else if (!c) dfs(link.to);
      }
      colour.set(key, 'black');
    };
    for (const node of [...graph.nodes].sort(byLabel)) if (onTimeAxis(node) && !colour.has(node.key)) dfs(node.key);
  }

  const endOf = (key: string): number | null => {
    const bet = bets.get(key);
    if (bet) return bet.actualEnd ?? bet.plannedEnd;
    const milestone = milestones.get(key);
    return milestone && milestone.dateSource !== 'undated' ? milestone.date : null;
  };
  /** The latest end of what comes before `key`, visiting it first. Null when nothing before it has an end. */
  const latestBefore = (key: string): number | null => {
    let latest: number | null = null;
    for (const from of before.get(key) ?? []) {
      if (state.get(from) === 'visiting') continue; // a cycle: reported above
      visit(from);
      const end = endOf(from);
      if (end !== null && (latest === null || end > latest)) latest = end;
    }
    return latest;
  };

  const closedEnd = (node: GraphNode, deadline: number | null): { day: number; source: EndSource } | null => {
    const ended = toDay(node.ended);
    if (ended !== null) return { day: ended, source: 'ended' };
    const statusLine = [...(logs?.get(node.key) ?? [])].reverse().find((e) => e.kind === 'status' && e.status === node.status);
    const logged = statusLine ? toDay(statusLine.date) : null;
    if (logged !== null) return { day: logged, source: 'log' };
    if (deadline !== null) return { day: deadline, source: 'deadline' };
    return null;
  };

  const visit = (key: string): void => {
    if (state.has(key)) return;
    const node = nodes.get(key);
    if (!onTimeAxis(node)) return;
    state.set(key, 'visiting');
    const band = bandOf(key);
    if (node.type === 'bet') {
      const started = toDay(node.started);
      const deadline = toDay(node.deadline);
      const unscheduled = started === null;
      const { days: estimate, source: estimateSource } = estimateOf(node);
      const start = started ?? latestBefore(key) ?? todayDay;
      const plannedEnd = start + estimate;
      const locked = node.status !== null && LOCKED_STATUSES.includes(node.status);
      let actualEnd: number | null = null;
      let endSource: EndSource | null = null;
      if (locked) {
        const end = closedEnd(node, deadline) ?? { day: plannedEnd, source: 'planned' as const };
        [actualEnd, endSource] = [Math.max(end.day, start), end.source];
      } else if (!unscheduled && node.status !== 'dormant' && todayDay > plannedEnd) {
        [actualEnd, endSource] = [todayDay, null];
      }
      let previousDeadline: number | null = null;
      if (node.status === 'extended') {
        const moved = [...(logs?.get(key) ?? [])].reverse().find((e) => e.kind === 'deadline');
        previousDeadline = toDay(moved?.from.deadline);
      }
      bets.set(key, { key, node, start, estimate, estimateSource, plannedEnd, actualEnd, endSource, deadline, previousDeadline, locked, unscheduled, band, row: 0 });
    } else {
      const derived = latestBefore(key);
      const target = toDay(node.target);
      if (derived !== null) milestones.set(key, { key, node, date: derived, dateSource: 'derived', band });
      else if (target !== null) milestones.set(key, { key, node, date: target, dateSource: 'target', band });
      else {
        milestones.set(key, { key, node, date: todayDay, dateSource: 'undated', band }); // placed with its band, below
      }
    }
    state.set(key, 'done');
  };
  for (const node of [...graph.nodes].sort(byLabel)) visit(node.key);

  // ---- flagged links: the later bet, running (active or extended), starts before the earlier note ends. A dormant
  // bet's `started` is only the day it was written (the plugin writes it at creation), so it isn't held to it.
  for (const link of links) {
    const to = bets.get(link.to);
    if (!to || to.unscheduled || !RUNNING_STATUSES.includes(to.node.status ?? '')) continue;
    const end = endOf(link.from);
    link.flagged = end !== null && to.start < end;
  }

  // ---- bands and rows (T8)
  const bandKeys = [...fixedPoints.map((fp) => fp.key), NO_ROUTE];
  const bands: TimelineBand[] = [];
  const sequelOf = new Map<string, string>(); // sequel → predecessor
  for (const link of links) if (link.kinds.includes('next')) sequelOf.set(link.to, link.from);
  for (const bandKey of bandKeys) {
    const inBand = [...bets.values()].filter((b) => b.band === bandKey).sort((a, b) => a.start - b.start || byLabel(a.node, b.node));
    const rows: [number, number][][] = [];
    const extent = (b: TimelineBet): [number, number] => [b.start, Math.max(b.plannedEnd, b.actualEnd ?? -Infinity, b.deadline ?? -Infinity, b.start + 1)];
    const free = (row: number, [s, e]: [number, number]) => (rows[row] ?? []).every(([rs, re]) => re <= s || rs >= e);
    const placed = new Set<string>();
    for (const bet of inBand) {
      const span = extent(bet);
      const predecessor = bets.get(sequelOf.get(bet.key) ?? '');
      let row = predecessor && placed.has(predecessor.key) && free(predecessor.row, span) ? predecessor.row : -1;
      if (row < 0) {
        row = 0;
        while (!free(row, span)) row++;
      }
      (rows[row] ??= []).push(span);
      bet.row = row;
      placed.add(bet.key);
    }
    const bandMilestones = [...milestones.values()].filter((m) => m.band === bandKey);
    for (const m of bandMilestones) {
      if (m.dateSource !== 'undated') continue;
      const last = Math.max(...inBand.map((b) => b.actualEnd ?? b.plannedEnd), ...bandMilestones.filter((o) => o.dateSource !== 'undated').map((o) => o.date));
      m.date = Number.isFinite(last) ? last : todayDay;
    }
    if (bandKey === NO_ROUTE && !inBand.length && !bandMilestones.length) continue;
    bands.push({
      key: bandKey,
      fixedPoint: nodes.get(bandKey) ?? null,
      bets: [...inBand].sort((a, b) => a.row - b.row || a.start - b.start).map((b) => b.key),
      milestones: bandMilestones.sort((a, b) => a.date - b.date || byLabel(a.node, b.node)).map((m) => m.key),
      rows: rows.length,
    });
  }

  // ---- assumption markers (T11)
  const assumptions: AssumptionMarker[] = [];
  for (const edge of graph.edges) {
    if (edge.kind !== 'assumption' || !bets.has(edge.from)) continue;
    const a = nodes.get(edge.to);
    const day = toDay(a?.verifyBy);
    if (a && day !== null) assumptions.push({ key: a.key, bet: edge.from, day, status: a.status });
  }

  const days = [todayDay];
  for (const b of bets.values()) days.push(b.start, b.plannedEnd, b.actualEnd ?? b.start, b.deadline ?? b.start);
  for (const m of milestones.values()) days.push(m.date);
  for (const a of assumptions) days.push(a.day);

  return {
    today: todayDay,
    bets,
    milestones,
    links,
    assumptions,
    bands,
    cycles,
    span: { start: Math.min(...days), end: Math.max(...days) },
    ...(logs ? { logs } : {}),
  };
}

/**
 * What a reschedule moves (timeline plan, Phase T2). The renderer's live preview and the `reschedule` intent both
 * call `cascade`, so what is shown while dragging is what gets written.
 *
 * - Moving a bet's start by Δ, or its estimate by Δe, moves every note after it (finish → start links, T3) by
 *   Δ + Δe, both ways (T5). Only `started` moves, and `estimate` when it changes; the deadline never does (T6).
 * - With `alone`, only the bet itself moves.
 * - Won and killed bets never move, and the cascade doesn't go past them: what follows a finished bet waited for it,
 *   and it is done. Unscheduled bets (no `started`) and milestones are not written: their dates follow from what
 *   comes before them, so they are reported as `derived`.
 * - A bet whose estimate came from `deadline − started` (T15) gets that estimate written when it moves: otherwise
 *   its planned end would stay on the deadline instead of moving.
 *
 * Pure. Day numbers as in `duration.ts`.
 */
import { formatDuration, fromDay } from './duration';
import type { Graph, GraphNode } from './schema';
import { buildTimeline, type Timeline, type TimelineLink } from './timeline';

export interface CascadeRequest {
  /** The bet that is moved (graph key). */
  key: string;
  /** Days its start moves. */
  deltaStart: number;
  /** Days its estimate changes (the end handle). */
  deltaEstimate: number;
  /** Move this bet only, not what follows it. */
  alone: boolean;
}

export interface ScheduleValue {
  /** `YYYY-MM-DD`. */
  started: string;
  /** As a duration (`6w`), or null when the field isn't written (the default or derived estimate stays). */
  estimate: string | null;
}

export interface CascadeMove {
  key: string;
  /** `moved` (the bet itself), `alone` (itself, with `alone`), `cascade` (after it), `derived` (a milestone or an unscheduled bet: nothing written). */
  cause: 'moved' | 'alone' | 'cascade' | 'derived';
  /** Days the start moves. */
  delta: number;
  /** Values before and after; null for a derived move. `from.estimate` is the field as written (null when absent). */
  from: ScheduleValue | null;
  to: ScheduleValue | null;
  /** The estimate in effect before and after, as durations (for the log line and the preview). */
  estimate: { from: string; to: string } | null;
}

export interface CascadeResult {
  /** The moved bet first, then what follows it in topological order. */
  moves: CascadeMove[];
  /** Notes after the moved bet that stay where they are because they are won or killed. */
  locked: string[];
  /** Links the move would flag that aren't flagged now (`starts-before-prerequisite`). */
  newSmells: TimelineLink[];
  /** The timeline as it will be after the move: the live preview. */
  preview: Timeline;
}

export interface CascadeError {
  error: string;
}

const label = (node: GraphNode) => node.id ?? node.basename;

export function cascade(graph: Graph, timeline: Timeline, request: CascadeRequest, today: string): CascadeResult | CascadeError {
  const { key, deltaStart, deltaEstimate, alone } = request;
  const bar = timeline.bets.get(key);
  const node = graph.nodes.find((n) => n.key === key);
  if (!node) return { error: `The note ${key} is not on the graph any more.` };
  if (node.type !== 'bet' || !bar) return { error: `${label(node)} is a ${node.type}: only a bet can be rescheduled.` };
  if (bar.locked) return { error: `${label(node)} is ${node.status}: a finished bet stays where it ended.` };
  if (bar.unscheduled) return { error: `${label(node)} has no start date yet: set its started date first.` };
  if (!Number.isInteger(deltaStart) || !Number.isInteger(deltaEstimate)) return { error: 'A reschedule moves by whole days.' };
  if (bar.estimate + deltaEstimate < 1) return { error: `${label(node)} can't be shorter than a day.` };

  const moves: CascadeMove[] = [];
  const locked: string[] = [];
  const written = (k: string, delta: number, dEstimate: number, cause: CascadeMove['cause']): CascadeMove => {
    const b = timeline.bets.get(k)!;
    const keepsEstimate = b.estimateSource === 'deadline' && delta !== 0; // see the header
    const newEstimate = b.estimate + dEstimate;
    const writesEstimate = dEstimate !== 0 || keepsEstimate;
    return {
      key: k,
      cause,
      delta,
      from: { started: fromDay(b.start), estimate: b.node.estimate },
      to: { started: fromDay(b.start + delta), estimate: writesEstimate ? formatDuration(newEstimate) : b.node.estimate },
      estimate: { from: formatDuration(b.estimate), to: formatDuration(newEstimate) },
    };
  };

  moves.push(written(key, deltaStart, deltaEstimate, alone ? 'alone' : 'moved'));
  const shift = deltaStart + deltaEstimate;
  if (!alone && shift !== 0) {
    // Topological order over the links after `key` (cycle-closing links left out), stopping at finished bets.
    const cyclic = new Set(timeline.cycles.map((c) => `${c.from}>${c.to}`));
    const after = new Map<string, string[]>();
    for (const link of timeline.links) if (!cyclic.has(link.key)) after.set(link.from, [...(after.get(link.from) ?? []), link.to]);
    const reach = new Set<string>();
    const stack = [key];
    for (let k = stack.pop(); k !== undefined; k = stack.pop()) {
      for (const next of after.get(k) ?? []) {
        if (reach.has(next) || next === key) continue;
        if (timeline.bets.get(next)?.locked) {
          if (!locked.includes(next)) locked.push(next);
          continue;
        }
        reach.add(next);
        stack.push(next);
      }
    }
    const indegree = new Map([...reach].map((k) => [k, 0]));
    for (const k of reach) for (const next of after.get(k) ?? []) if (reach.has(next)) indegree.set(next, indegree.get(next)! + 1);
    const order: string[] = [];
    const ready = [...reach].filter((k) => indegree.get(k) === 0).sort();
    while (ready.length) {
      const k = ready.shift()!;
      order.push(k);
      for (const next of (after.get(k) ?? []).filter((n) => reach.has(n)).sort()) {
        indegree.set(next, indegree.get(next)! - 1);
        if (indegree.get(next) === 0) ready.push(next);
      }
    }
    for (const k of order) {
      const b = timeline.bets.get(k);
      if (b && !b.unscheduled) moves.push(written(k, shift, 0, 'cascade'));
      else moves.push({ key: k, cause: 'derived', delta: shift, from: null, to: null, estimate: null });
    }
    locked.sort();
  }

  // The preview: the same graph with the moved values, laid out again.
  const patched = new Map(moves.filter((m) => m.to).map((m) => [m.key, m.to!]));
  const previewGraph: Graph = {
    ...graph,
    nodes: graph.nodes.map((n) => {
      const to = patched.get(n.key);
      return to ? { ...n, started: to.started, estimate: to.estimate } : n;
    }),
  };
  const preview = buildTimeline(previewGraph, { today, logs: timeline.logs });
  const flaggedNow = new Set(timeline.links.filter((l) => l.flagged).map((l) => l.key));
  const newSmells = preview.links.filter((l) => l.flagged && !flaggedNow.has(l.key));

  // A derived note's real shift is whatever the preview gives it.
  for (const m of moves) {
    if (m.cause !== 'derived') continue;
    const before = timeline.milestones.get(m.key)?.date ?? timeline.bets.get(m.key)?.start;
    const later = preview.milestones.get(m.key)?.date ?? preview.bets.get(m.key)?.start;
    if (before !== undefined && later !== undefined) m.delta = later - before;
  }
  return { moves, locked, newSmells, preview };
}

export const isCascadeError = (value: CascadeResult | CascadeError): value is CascadeError => 'error' in value;

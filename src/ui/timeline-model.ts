/**
 * The timeline's geometry (plan `2026-12-06-strategy-timeline.md`, T4): dates, zoom and viewport in, pixels out, plus
 * snapping and zoom maths. Pure, so it is unit-tested; `<StrategyTimeline>` only draws what this returns.
 *
 * Coordinates: x is screen pixels from the left edge of the drawing; y is pixels from the top of the bands (the ruler
 * is drawn above them, and `scrollY` moves the bands under it).
 */
import { fromDay } from '../core/duration';
import { NO_ROUTE, type Timeline, type TimelineBet } from '../core/timeline';

export const RULER_H = 44;
export const BAND_HEAD_H = 30;
export const ROW_H = 34;
export const BAR_H = 22;
export const BAND_PAD = 10;
/** An empty band still shows a row's height, so its header has room. */
export const EMPTY_BAND_H = 14;
/** The end handle: the last pixels of a bar resize it. */
export const END_HANDLE_PX = 8;
/** A bar narrower than this has its label beside it, not inside. */
export const LABEL_INSIDE_PX = 80;
export const MIN_PX_PER_DAY = 0.08;
export const MAX_PX_PER_DAY = 40;

export interface TimelineView {
  /** Zoom: pixels per day. */
  pxPerDay: number;
  /** The day (fractional) at the left edge. */
  x0: number;
  /** How far the bands are scrolled up, in pixels. */
  scrollY: number;
  width: number;
  height: number;
}

export const ZOOM_PRESETS: readonly { label: string; pxPerDay: number }[] = [
  { label: 'Weeks', pxPerDay: 28 },
  { label: 'Month', pxPerDay: 10 },
  { label: 'Quarter', pxPerDay: 3.2 },
  { label: 'Year', pxPerDay: 1.1 },
  { label: '3 years', pxPerDay: 0.36 },
  { label: '10 years', pxPerDay: 0.11 },
];

export const xOf = (day: number, view: Pick<TimelineView, 'pxPerDay' | 'x0'>) => (day - view.x0) * view.pxPerDay;
export const dayAt = (x: number, view: Pick<TimelineView, 'pxPerDay' | 'x0'>) => view.x0 + x / view.pxPerDay;

const clampZoom = (px: number) => Math.min(MAX_PX_PER_DAY, Math.max(MIN_PX_PER_DAY, px));

/** Zoom by `factor`, keeping the day under `x` where it is (Ctrl/⌘+scroll zooms time only). */
export function zoomAround(view: TimelineView, factor: number, x: number): TimelineView {
  const day = dayAt(x, view);
  const pxPerDay = clampZoom(view.pxPerDay * factor);
  return { ...view, pxPerDay, x0: day - x / pxPerDay };
}

/** A preset zoom, keeping the day in the middle of the view in the middle. */
export function zoomTo(view: TimelineView, pxPerDay: number): TimelineView {
  return zoomAround({ ...view }, clampZoom(pxPerDay) / view.pxPerDay, view.width / 2);
}

/** The first view: everything drawn fits the width, with some air. */
export function fitView(timeline: Timeline, width: number, height: number): TimelineView {
  const { start, end } = timeline.span;
  const pad = Math.max(7, (end - start) * 0.04);
  const pxPerDay = clampZoom(Math.max(1, width - 40) / (end - start + 2 * pad));
  return { pxPerDay, x0: start - pad, scrollY: 0, width, height };
}

/** The view panned so `day` sits at a third of the width (the Today button, a revealed bar). */
export function panToDay(view: TimelineView, day: number): TimelineView {
  return { ...view, x0: day - view.width / 3 / view.pxPerDay };
}

/** What a drag snaps to at this zoom: days, then weeks, then months (30 days). */
export function snapUnit(pxPerDay: number): number {
  return pxPerDay >= 10 ? 1 : pxPerDay >= 1.5 ? 7 : 30;
}

export const snap = (days: number, unit: number) => Math.round(days / unit) * unit || 0;

// ------------------------------------------------------------------ bands and rows

export interface BandLayout {
  key: string;
  label: string;
  /** The fixed point's id for the chip, null for "No route". */
  chip: string | null;
  top: number;
  height: number;
  rows: number;
}

export interface RowsLayout {
  bands: BandLayout[];
  /** Bet key → the top of its row. */
  rowTop: Map<string, number>;
  height: number;
}

/** Bands stacked, header then rows, from y = 0. */
export function layoutRows(timeline: Timeline, titleOf: (key: string) => string): RowsLayout {
  const bands: BandLayout[] = [];
  const rowTop = new Map<string, number>();
  let y = 0;
  for (const band of timeline.bands) {
    const height = BAND_HEAD_H + (band.rows ? band.rows * ROW_H : EMPTY_BAND_H) + BAND_PAD;
    const fp = band.fixedPoint;
    bands.push({ key: band.key, label: band.key === NO_ROUTE ? 'No route' : fp ? titleOf(fp.key) : band.key, chip: fp ? fp.id ?? fp.basename : null, top: y, height, rows: band.rows });
    for (const key of band.bets) rowTop.set(key, y + BAND_HEAD_H + timeline.bets.get(key)!.row * ROW_H);
    y += height;
  }
  return { bands, rowTop, height: y };
}

// ------------------------------------------------------------------ bars

export interface BarGeometry {
  key: string;
  x: number;
  /** The whole drawn extent: start to the later of planned and actual end. */
  w: number;
  y: number;
  /** Elapsed: from the start to today (or the end, for a closed bet). */
  elapsedW: number;
  /** Past the estimate (amber hatching): planned end → actual end. */
  overrun: { x: number; w: number } | null;
  /** Past the deadline (red hatching). */
  late: { x: number; w: number } | null;
  deadlineX: number | null;
  previousDeadlineX: number | null;
  /** Where the label starts: kept inside the visible part of a long bar while panning. */
  labelX: number;
  labelInside: boolean;
}

export function barGeometry(bet: TimelineBet, top: number, view: TimelineView, today: number): BarGeometry {
  const x = xOf(bet.start, view);
  const end = Math.max(bet.plannedEnd, bet.actualEnd ?? -Infinity);
  const w = Math.max(3, xOf(end, view) - x);
  const plannedX = xOf(bet.plannedEnd, view);
  const elapsedEnd = bet.locked ? end : bet.unscheduled || bet.node.status === 'dormant' ? bet.start : Math.min(today, end);
  const elapsedW = Math.max(0, Math.min(w, xOf(elapsedEnd, view) - x));
  const overrun = bet.actualEnd !== null && bet.actualEnd > bet.plannedEnd ? { x: plannedX, w: xOf(bet.actualEnd, view) - plannedX } : null;
  let late: BarGeometry['late'] = null;
  if (bet.deadline !== null && end > bet.deadline) {
    const from = xOf(Math.max(bet.deadline, bet.start), view);
    late = { x: from, w: x + w - from };
  }
  const labelInside = w >= LABEL_INSIDE_PX;
  const labelX = labelInside ? Math.min(Math.max(x, 0) + 6, x + w - 40) : x + w + 6;
  return {
    key: bet.key,
    x,
    w,
    y: top + (ROW_H - BAR_H) / 2,
    elapsedW,
    overrun,
    late,
    deadlineX: bet.deadline === null ? null : xOf(bet.deadline, view),
    previousDeadlineX: bet.previousDeadline === null ? null : xOf(bet.previousDeadline, view),
    labelX,
    labelInside,
  };
}

/** Where a link starts or ends: the middle of a bar's end or start, or a milestone in its band's header. */
export function linkPath(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const r = (n: number) => Math.round(n * 10) / 10;
  if (to.x >= from.x + 12) {
    const mid = from.x + 6;
    return `M${r(from.x)},${r(from.y)} H${r(mid)} V${r(to.y)} H${r(to.x)}`;
  }
  // The later note starts before the earlier ends (a flagged link): out, down, and back to its start.
  return `M${r(from.x)},${r(from.y)} h6 V${r(to.y)} H${r(to.x)}`;
}

// ------------------------------------------------------------------ the ruler

export interface Tick {
  day: number;
  x: number;
  label: string;
}

export type TickUnit = 'day' | 'week' | 'month' | 'quarter' | 'year';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function tickUnit(pxPerDay: number): TickUnit {
  return pxPerDay >= 20 ? 'day' : pxPerDay >= 5 ? 'week' : pxPerDay >= 1.2 ? 'month' : pxPerDay >= 0.4 ? 'quarter' : 'year';
}

const ymd = (day: number) => {
  const [y, m, d] = fromDay(day).split('-').map(Number);
  return { y, m: m - 1, d };
};
const dayOf = (y: number, m: number, d = 1) => Math.round(Date.UTC(y, m, d) / 86_400_000);

/** The ruler's two rows: the unit row (days, weeks, …) and the context row above it (month, year, decade). */
export function ticks(view: TimelineView): { unit: TickUnit; units: Tick[]; context: Tick[] } {
  const unit = tickUnit(view.pxPerDay);
  const first = Math.floor(dayAt(0, view)) - 1;
  const last = Math.ceil(dayAt(view.width, view)) + 1;
  const units: Tick[] = [];
  const context: Tick[] = [];
  const push = (list: Tick[], day: number, label: string) => list.push({ day, x: xOf(day, view), label });
  const start = ymd(first);
  if (unit === 'day' || unit === 'week') {
    for (let day = first; day <= last; day++) {
      const { d } = ymd(day);
      const monday = (((day + 3) % 7) + 7) % 7 === 0; // 1970-01-05 (day 4) was a Monday
      if (unit === 'day' || monday) push(units, day, String(d));
    }
  }
  if (unit === 'month' || unit === 'quarter') {
    for (let y = start.y, m = start.m; dayOf(y, m) <= last; m === 11 ? ((m = 0), y++) : m++) {
      if (unit === 'month' || m % 3 === 0) push(units, dayOf(y, m), unit === 'month' ? MONTHS[m] : `Q${m / 3 + 1}`);
    }
  }
  if (unit === 'year') for (let y = start.y; dayOf(y, 0) <= last; y++) push(units, dayOf(y, 0), String(y));
  // The context row: the month (days, weeks), the year (months, quarters), the decade (years).
  if (unit === 'day' || unit === 'week') {
    for (let y = start.y, m = start.m; dayOf(y, m) <= last; m === 11 ? ((m = 0), y++) : m++) push(context, dayOf(y, m), `${MONTHS_LONG[m]} ${y}`);
  } else if (unit === 'month' || unit === 'quarter') {
    for (let y = start.y; dayOf(y, 0) <= last; y++) push(context, dayOf(y, 0), String(y));
  } else {
    for (let y = Math.floor(start.y / 10) * 10; dayOf(y, 0) <= last; y += 10) push(context, dayOf(y, 0), `${y}s`);
  }
  return { unit, units, context };
}

/** A context label stays readable at the left edge while its period is in view (pinned like the route labels). */
export function pinnedContextX(tick: Tick, next: Tick | undefined): number {
  const x = Math.max(tick.x, 0) + 4;
  return next ? Math.min(x, next.x - 80) : x;
}

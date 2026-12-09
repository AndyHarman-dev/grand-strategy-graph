import { describe, expect, it } from 'vitest';
import { toDay as parseDay } from '../../src/core/duration';
import { parseScheduleLog } from '../../src/core/schedule-log';
import { buildTimeline, type TimelineBet } from '../../src/core/timeline';
import {
  BAND_HEAD_H,
  BAND_PAD,
  BAR_H,
  dayAt,
  fitView,
  layoutRows,
  linkPath,
  MAX_PX_PER_DAY,
  MIN_PX_PER_DAY,
  panToDay,
  pinnedContextX,
  ROW_H,
  snap,
  snapUnit,
  tickUnit,
  ticks,
  barGeometry,
  xOf,
  zoomAround,
  zoomTo,
  type TimelineView,
} from '../../src/ui/timeline-model';
import { timelineVault } from '../../tools/timeline-vault';
import { graphOf } from '../support/v2';

const toDay = (date: string) => parseDay(date)!;
const view = (over: Partial<TimelineView> = {}): TimelineView => ({ pxPerDay: 2, x0: 1000, scrollY: 0, width: 800, height: 600, ...over });

describe('timeline geometry', () => {
  it('maps days to pixels and back', () => {
    const v = view();
    expect(xOf(1000, v)).toBe(0);
    expect(xOf(1100, v)).toBe(200);
    expect(dayAt(200, v)).toBe(1100);
    expect(dayAt(xOf(1234.5, v), v)).toBeCloseTo(1234.5);
  });

  it('zooms around the pointer, keeping the day under it, within the limits', () => {
    const v = view();
    const z = zoomAround(v, 2, 300);
    expect(z.pxPerDay).toBe(4);
    expect(dayAt(300, z)).toBeCloseTo(dayAt(300, v));
    expect(zoomAround(v, 1e6, 0).pxPerDay).toBe(MAX_PX_PER_DAY);
    expect(zoomAround(v, 1e-6, 0).pxPerDay).toBe(MIN_PX_PER_DAY);
  });

  it('a preset zoom keeps the middle of the view in the middle', () => {
    const v = view();
    const z = zoomTo(v, 10);
    expect(z.pxPerDay).toBe(10);
    expect(dayAt(400, z)).toBeCloseTo(dayAt(400, v));
  });

  it('pans a day to a third of the width', () => {
    const v = panToDay(view(), 2000);
    expect(xOf(2000, v)).toBeCloseTo(800 / 3);
  });

  it('snaps to days, weeks, then months as it zooms out', () => {
    expect(snapUnit(28)).toBe(1);
    expect(snapUnit(10)).toBe(1);
    expect(snapUnit(3.2)).toBe(7);
    expect(snapUnit(1.1)).toBe(30);
    expect(snap(4, 7)).toBe(7);
    expect(snap(3, 7)).toBe(0);
    expect(snap(-4, 7)).toBe(-7);
    expect(Object.is(snap(-0.2, 1), 0)).toBe(true); // never -0, which would read as a change
  });

  it('draws a right-angled link, and one that doubles back when the later bar starts first', () => {
    expect(linkPath({ x: 10, y: 20 }, { x: 100, y: 60 })).toBe('M10,20 H16 V60 H100');
    expect(linkPath({ x: 100, y: 20 }, { x: 50, y: 60 })).toBe('M100,20 h6 V60 H50');
  });
});

describe('the ruler', () => {
  it('picks its unit from the zoom', () => {
    expect([28, 10, 3.2, 1.1, 0.36, 0.11].map(tickUnit)).toEqual(['day', 'week', 'month', 'quarter', 'year', 'year']);
  });

  it('labels weeks on Mondays, under their month', () => {
    const t = ticks({ ...view(), pxPerDay: 10, x0: toDay('2026-12-01') });
    expect(t.unit).toBe('week');
    expect(t.units.slice(0, 2).map((u) => u.label)).toEqual(['30', '7']); // Mondays 2026-11-30 and 2026-12-07
    expect(t.context.map((c) => c.label)).toEqual(['November 2026', 'December 2026', 'January 2027', 'February 2027']);
  });

  it('labels quarters under their year', () => {
    const t = ticks({ ...view(), pxPerDay: 1.1, x0: toDay('2026-01-01'), width: 900 });
    expect(t.unit).toBe('quarter');
    expect(t.units.map((u) => u.label).slice(0, 5)).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'Q1']);
    // The context row starts a day early, so the year before is there (off screen) to pin.
    expect(t.context.map((c) => c.label)).toEqual(['2025', '2026', '2027', '2028']);
    expect(t.units[0].x).toBeCloseTo(0);
  });

  it('labels years under their decade', () => {
    const t = ticks({ ...view(), pxPerDay: 0.11, x0: toDay('2025-06-01'), width: 900 });
    expect(t.units[0].label).toBe('2025');
    expect(t.context[0].label).toBe('2020s');
  });

  it('pins a context label to the left edge until the next one pushes it', () => {
    expect(pinnedContextX({ day: 0, x: -300, label: '2026' }, { day: 0, x: 500, label: '2027' })).toBe(4);
    expect(pinnedContextX({ day: 0, x: -300, label: '2026' }, { day: 0, x: 50, label: '2027' })).toBe(-30);
    expect(pinnedContextX({ day: 0, x: 120, label: '2026' }, undefined)).toBe(124);
  });
});

describe('over the timeline vault', async () => {
  const files = timelineVault();
  const graph = await graphOf(files);
  // The logs, as the timeline view reads them from the notes: B-3's earlier deadline, B-8's end.
  const logs = new Map(graph.nodes.map((n) => [n.key, parseScheduleLog(files[n.path] ?? '')] as const));
  const timeline = buildTimeline(graph, { today: '2026-12-01', logs });
  const today = toDay('2026-12-01');

  it('fits the whole span in the width', () => {
    const v = fitView(timeline, 1400, 800);
    expect(xOf(timeline.span.start, v)).toBeGreaterThan(0);
    expect(xOf(timeline.span.end, v)).toBeLessThan(1400);
  });

  it('stacks bands, header then rows', () => {
    const rows = layoutRows(timeline, (key) => key);
    expect(rows.bands.map((b) => [b.key, b.label, b.chip, b.top])).toEqual([
      ['FP-1', 'FP-1', 'FP-1', 0],
      ['FP-2', 'FP-2', 'FP-2', BAND_HEAD_H + 3 * ROW_H + BAND_PAD],
      [rows.bands[2].key, 'No route', null, 2 * BAND_HEAD_H + 5 * ROW_H + 2 * BAND_PAD],
    ]);
    expect(rows.rowTop.get('B-1')).toBe(BAND_HEAD_H);
    expect(rows.rowTop.get('B-3')).toBe(BAND_HEAD_H + timeline.bets.get('B-3')!.row * ROW_H);
    expect(rows.height).toBe(rows.bands[2].top + rows.bands[2].height);
  });

  const geo = (key: string, v = view({ pxPerDay: 1, x0: toDay('2026-01-01') })) => barGeometry(timeline.bets.get(key)!, 100, v, today);

  it('fills an active bar up to today and centres it in its row', () => {
    const g = geo('B-2'); // started 2026-07-06, 25 weeks, deadline 2026-12-31
    expect(g.x).toBe(toDay('2026-07-06') - toDay('2026-01-01'));
    expect(g.w).toBe(175);
    expect(g.elapsedW).toBe(today - toDay('2026-07-06'));
    expect(g.y).toBe(100 + (ROW_H - BAR_H) / 2);
    expect(g.overrun).toBeNull();
    expect(g.late).toBeNull();
    expect(g.deadlineX).toBe(toDay('2026-12-31') - toDay('2026-01-01'));
  });

  it('hatches a bar past its planned end, and the part past its deadline', () => {
    const b4 = geo('B-4'); // planned past its deadline
    expect(b4.late).not.toBeNull();
    expect(b4.late!.x + b4.late!.w).toBeCloseTo(b4.x + b4.w);
    const b3 = geo('B-3'); // extended: running past its estimate, with the earlier deadline shown
    expect(b3.overrun).not.toBeNull();
    expect(b3.previousDeadlineX).not.toBeNull();
  });

  it('fills a finished bar whole, and a dormant or unscheduled one not at all', () => {
    expect(geo('B-1').elapsedW).toBe(geo('B-1').w);
    expect(geo('B-7').elapsedW).toBe(0);
    expect(geo('B-9').elapsedW).toBe(0);
  });

  it('puts a short bar’s label beside it, and keeps a long bar’s in view while panning', () => {
    const short = { ...timeline.bets.get('B-2')!, estimate: 20, plannedEnd: timeline.bets.get('B-2')!.start + 20 } satisfies TimelineBet;
    const g = barGeometry(short, 0, view({ pxPerDay: 1, x0: short.start }), today);
    expect(g.labelInside).toBe(false);
    expect(g.labelX).toBe(g.x + g.w + 6);
    const panned = geo('B-2', view({ pxPerDay: 1, x0: toDay('2026-08-01') }));
    expect(panned.x).toBeLessThan(0);
    expect(panned.labelX).toBe(6);
  });
});

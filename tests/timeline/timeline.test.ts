import { describe, expect, it } from 'vitest';
import { fromDay, toDay } from '../../src/core/duration';
import { parseScheduleText } from '../../src/core/schedule-log';
import { buildTimeline, NO_ROUTE, type Timeline } from '../../src/core/timeline';
import { graphOf, md, migratedTestVault } from '../support/v2';

const TODAY = '2026-10-01';
const timelineOf = async (files: Record<string, string>, opts: Partial<Parameters<typeof buildTimeline>[1]> = {}) =>
  buildTimeline(await graphOf(files), { today: TODAY, ...opts });

const fp = (id: string, fm: Record<string, unknown> = {}) => ({ [`Strategy/${id}.md`]: md({ id, type: 'fixed-point', ...fm }) });
const bet = (id: string, fm: Record<string, unknown> = {}) => ({
  [`Strategy/${id}.md`]: md({ id, type: 'bet', status: 'active', serves: ['[[FP-1]]'], ...fm }),
});
const milestone = (id: string, fm: Record<string, unknown> = {}) => ({
  [`Strategy/${id}.md`]: md({ id, type: 'milestone', status: 'open', serves: ['[[FP-1]]'], ...fm }),
});

const EARLY = { today: '2026-08-01' }; // before the bars start, so no active bet is running late

/** A bar as dates, for readable expectations. */
const bar = (t: Timeline, key: string) => {
  const b = t.bets.get(key)!;
  return {
    start: fromDay(b.start),
    plannedEnd: fromDay(b.plannedEnd),
    actualEnd: b.actualEnd === null ? null : fromDay(b.actualEnd),
    row: b.row,
    band: b.band,
  };
};

describe('bars', () => {
  it('run from started for the estimate, which falls back to deadline − started, then 4 weeks', async () => {
    const t = await timelineOf({
      ...fp('FP-1'),
      ...bet('B-1', { started: '2026-09-01', estimate: '6w', deadline: '2026-12-31' }),
      ...bet('B-2', { started: '2026-09-01', deadline: '2026-11-01' }),
      ...bet('B-3', { started: '2026-09-20' }),
    });
    expect(bar(t, 'B-1')).toMatchObject({ start: '2026-09-01', plannedEnd: '2026-10-13' });
    expect(t.bets.get('B-1')!.estimateSource).toBe('estimate');
    expect(bar(t, 'B-2')).toMatchObject({ plannedEnd: '2026-11-01' });
    expect(t.bets.get('B-2')!.estimateSource).toBe('deadline');
    expect(bar(t, 'B-3')).toMatchObject({ plannedEnd: '2026-10-18' });
    expect(t.bets.get('B-3')!.estimateSource).toBe('default');
  });

  it('gives an unfinished bet past its planned end an actual end of today, and a dormant one none', async () => {
    const t = await timelineOf({
      ...fp('FP-1'),
      ...bet('B-1', { started: '2026-08-01', estimate: '2w' }),
      ...bet('B-2', { started: '2026-08-01', estimate: '2w', status: 'dormant' }),
      ...bet('B-3', { started: '2026-09-25', estimate: '2w' }),
    });
    expect(bar(t, 'B-1').actualEnd).toBe(TODAY);
    expect(bar(t, 'B-2').actualEnd).toBeNull();
    expect(bar(t, 'B-3').actualEnd).toBeNull();
  });

  it('treats a bad estimate as missing (the graph warns about it)', async () => {
    const files = { ...fp('FP-1'), ...bet('B-1', { started: '2026-09-01', deadline: '2026-09-15', estimate: 'six weeks' }) };
    const t = await timelineOf(files);
    expect(t.bets.get('B-1')).toMatchObject({ estimate: 14, estimateSource: 'deadline' });
    expect((await graphOf(files)).issues.map((i) => `${i.code} ${i.field}`)).toEqual(['invalid-duration estimate']);
  });
});

describe('closed bets (T15)', () => {
  const closed = (fm: Record<string, unknown>) => ({ ...fp('FP-1'), ...bet('B-1', { started: '2026-06-01', estimate: '8w', status: 'killed', ...fm }) });

  it('end at `ended`, are locked, and never run to today', async () => {
    const t = await timelineOf(closed({ ended: '2026-07-10', deadline: '2026-09-01' }));
    expect(t.bets.get('B-1')).toMatchObject({ locked: true, endSource: 'ended' });
    expect(bar(t, 'B-1').actualEnd).toBe('2026-07-10');
  });

  it('else at the date of the log line that recorded the status', async () => {
    const logs = new Map([['B-1', [parseScheduleText('2026-07-20', 'Killed. Activating [[B-2]].')!]]]);
    const t = await timelineOf(closed({ deadline: '2026-09-01' }), { logs });
    expect(t.bets.get('B-1')!.endSource).toBe('log');
    expect(bar(t, 'B-1').actualEnd).toBe('2026-07-20');
  });

  it('else at the deadline, else at the planned end', async () => {
    const withDeadline = await timelineOf(closed({ deadline: '2026-09-01' }));
    expect([withDeadline.bets.get('B-1')!.endSource, bar(withDeadline, 'B-1').actualEnd]).toEqual(['deadline', '2026-09-01']);
    const bare = await timelineOf(closed({}));
    expect([bare.bets.get('B-1')!.endSource, bar(bare, 'B-1').actualEnd]).toEqual(['planned', '2026-07-27']);
  });

  it('ignores a status line for another status', async () => {
    const logs = new Map([['B-1', [parseScheduleText('2026-07-20', 'Won.')!]]]);
    const t = await timelineOf(closed({ deadline: '2026-09-01' }), { logs });
    expect(t.bets.get('B-1')!.endSource).toBe('deadline');
  });
});

describe('the deadline before an extension', () => {
  it('comes from the last Deadline line of an extended bet', async () => {
    const logs = new Map([['B-1', [
      parseScheduleText('2026-09-01', 'Deadline 2026-09-15 → 2026-10-15.')!,
      parseScheduleText('2026-10-01', 'Deadline 2026-10-15 → 2026-11-15.')!,
    ]]]);
    const files = { ...fp('FP-1'), ...bet('B-1', { started: '2026-08-01', deadline: '2026-11-15', status: 'extended' }) };
    expect(fromDay((await timelineOf(files, { logs })).bets.get('B-1')!.previousDeadline!)).toBe('2026-10-15');
    expect((await timelineOf(files)).bets.get('B-1')!.previousDeadline).toBeNull();
  });
});

describe('unscheduled bets (T9)', () => {
  it('start right after their prerequisites end, or today, for 4 weeks (or their estimate)', async () => {
    const t = await timelineOf({
      ...fp('FP-1'),
      ...bet('B-1', { started: '2026-09-01', estimate: '6w' }),
      ...bet('B-2', { requires: ['[[B-1]]'] }),
      ...bet('B-3', { estimate: '2w' }),
    });
    expect(t.bets.get('B-2')!.unscheduled).toBe(true);
    expect(bar(t, 'B-2')).toMatchObject({ start: '2026-10-13', plannedEnd: '2026-11-10' });
    expect(bar(t, 'B-3')).toMatchObject({ start: TODAY, plannedEnd: '2026-10-15' });
  });

  it('follow a predecessor through next', async () => {
    const t = await timelineOf({ ...fp('FP-1'), ...bet('B-1', { started: '2026-09-01', estimate: '2w', next: '[[B-2]]' }), ...bet('B-2', { status: 'dormant' }) }, EARLY);
    expect(bar(t, 'B-2').start).toBe('2026-09-15');
  });
});

describe('milestones (T2)', () => {
  it('are dated by the latest end of what comes before them', async () => {
    const t = await timelineOf({
      ...fp('FP-1'),
      ...bet('B-1', { started: '2026-09-01', estimate: '2w' }),
      ...bet('B-2', { started: '2026-09-01', estimate: '4w' }),
      ...milestone('M-1', { requires: ['[[B-1]]', '[[B-2]]'], target: '2027-01-01' }),
    }, EARLY);
    expect(t.milestones.get('M-1')).toMatchObject({ dateSource: 'derived', band: 'FP-1' });
    expect(fromDay(t.milestones.get('M-1')!.date)).toBe('2026-09-29');
  });

  it('count a bet that serves them, and date what serves from them', async () => {
    const t = await timelineOf({
      ...fp('FP-1'),
      ...bet('B-1', { started: '2026-09-01', estimate: '2w', serves: ['[[M-1]]'] }),
      ...milestone('M-1', { serves: ['[[B-2]]'] }),
      ...bet('B-2'),
    }, EARLY);
    expect(fromDay(t.milestones.get('M-1')!.date)).toBe('2026-09-15');
    expect(bar(t, 'B-2').start).toBe('2026-09-15');
    expect(t.links.map((l) => l.key)).toEqual(['B-1>M-1', 'M-1>B-2']);
  });

  it('use their target when nothing comes before them, else sit after their band\'s last bar', async () => {
    const t = await timelineOf({
      ...fp('FP-1'),
      ...fp('FP-2'),
      ...bet('B-1', { started: '2026-09-01', estimate: '8w' }),
      ...milestone('M-1', { target: '2027-03-01' }),
      ...milestone('M-2'),
      ...milestone('M-3', { serves: ['[[FP-2]]'] }),
    });
    expect(t.milestones.get('M-1')).toMatchObject({ dateSource: 'target' });
    expect(fromDay(t.milestones.get('M-1')!.date)).toBe('2027-03-01');
    expect(t.milestones.get('M-2')).toMatchObject({ dateSource: 'undated' });
    expect(fromDay(t.milestones.get('M-2')!.date)).toBe('2027-03-01'); // the band's latest date, M-1's target
    expect(fromDay(t.milestones.get('M-3')!.date)).toBe(TODAY); // an empty band: today
  });

  it('take no row', async () => {
    const t = await timelineOf({ ...fp('FP-1'), ...milestone('M-1', { target: '2027-03-01' }) });
    expect(t.bands[0]).toMatchObject({ key: 'FP-1', rows: 0, milestones: ['M-1'], bets: [] });
  });
});

describe('bands (T7) and rows (T8)', () => {
  it('pack overlapping bars into rows by start, and reuse a free row', async () => {
    const t = await timelineOf({
      ...fp('FP-1'),
      ...bet('B-1', { started: '2026-09-01', estimate: '4w' }),
      ...bet('B-2', { started: '2026-09-10', estimate: '4w' }),
      ...bet('B-3', { started: '2026-10-01', estimate: '4w' }),
      ...bet('B-4', { started: '2026-09-15', estimate: '1w' }),
    });
    expect(['B-1', 'B-2', 'B-3', 'B-4'].map((k) => bar(t, k).row)).toEqual([0, 1, 0, 2]);
    expect(t.bands[0]).toMatchObject({ rows: 3, bets: ['B-1', 'B-3', 'B-2', 'B-4'] });
  });

  it('keep the deadline flag inside the row', async () => {
    const t = await timelineOf({
      ...fp('FP-1'),
      ...bet('B-1', { started: '2026-09-01', estimate: '1w', deadline: '2026-10-01' }),
      ...bet('B-2', { started: '2026-09-20', estimate: '1w' }),
    });
    expect(bar(t, 'B-2').row).toBe(1);
  });

  it('give a next sequel its predecessor\'s row when free', async () => {
    const t = await timelineOf({
      ...fp('FP-1'),
      ...bet('B-1', { started: '2026-09-01', estimate: '6w' }),
      ...bet('B-2', { started: '2026-09-05', estimate: '2w', next: '[[B-3]]' }),
      ...bet('B-3', { started: '2026-09-20', estimate: '2w', status: 'dormant' }),
    }, EARLY);
    expect([bar(t, 'B-2').row, bar(t, 'B-3').row]).toEqual([1, 1]); // row 0 is free from 2026-10-13 only
    const free = await timelineOf({
      ...fp('FP-1'),
      ...bet('B-1', { started: '2026-09-01', estimate: '1w' }),
      ...bet('B-2', { started: '2026-09-05', estimate: '2w', next: '[[B-3]]' }),
      ...bet('B-3', { started: '2026-09-20', estimate: '2w', status: 'dormant' }),
    }, EARLY);
    expect([bar(free, 'B-2').row, bar(free, 'B-3').row]).toEqual([1, 1]); // row 0 is free too, but the sequel keeps B-2's
  });

  it('put a note on two routes in the lowest fixed point\'s band, by id', async () => {
    const t = await timelineOf({
      ...fp('FP-10'),
      ...fp('FP-2'),
      ...bet('B-1', { started: '2026-09-01', serves: ['[[FP-10]]', '[[B-2]]'] }),
      ...bet('B-2', { started: '2026-09-01', serves: ['[[FP-2]]'] }),
    });
    expect(t.bands.map((b) => b.key)).toEqual(['FP-2', 'FP-10']);
    expect(bar(t, 'B-1').band).toBe('FP-2');
  });

  it('put notes that reach no fixed point in a last "No route" band, left out when empty', async () => {
    const t = await timelineOf({ ...fp('FP-1'), ...bet('B-1', { started: '2026-09-01' }), ...bet('B-2', { started: '2026-09-01', serves: null }) });
    expect(t.bands.map((b) => b.key)).toEqual(['FP-1', NO_ROUTE]);
    expect(t.bands[1]).toMatchObject({ fixedPoint: null, bets: ['B-2'] });
    expect((await timelineOf({ ...fp('FP-1'), ...bet('B-1', { started: '2026-09-01' }) })).bands.map((b) => b.key)).toEqual(['FP-1']);
  });

  it('keep a fixed point\'s band even when nothing is on it, and draw no current position', async () => {
    const t = await timelineOf({ ...fp('FP-1'), ...fp('FP-2'), ['Strategy/CP.md']: md({ id: 'CP', type: 'current-position' }) });
    expect(t.bands.map((b) => [b.key, b.rows])).toEqual([['FP-1', 0], ['FP-2', 0]]);
    expect(t.today).toBe(toDay(TODAY));
  });
});

describe('links (T3)', () => {
  it('are finish → start, a requires and its serves twin one link, and flagged when a running bet starts too early', async () => {
    const t = await timelineOf({
      ...fp('FP-1'),
      ...bet('B-1', { started: '2026-09-01', estimate: '4w', serves: ['[[FP-1]]', '[[B-2]]'] }),
      ...bet('B-2', { started: '2026-09-15', requires: ['[[B-1]]'] }),
      ...bet('B-3', { started: '2026-09-29', requires: ['[[B-1]]'] }),
      ...bet('B-4', { started: '2026-09-02', requires: ['[[B-1]]'], status: 'dormant' }),
    }, EARLY);
    expect(t.links.map((l) => [l.key, l.kinds.join('+'), l.flagged])).toEqual([
      ['B-1>B-2', 'requires', true],
      ['B-1>B-3', 'requires', false], // starts the day B-1 ends
      ['B-1>B-4', 'requires', false], // dormant: its started is only its creation date
    ]);
  });

  it('leave out a bet serving a bet (it contributes, it doesn\'t precede) and fixed points', async () => {
    const t = await timelineOf({
      ...fp('FP-1', { requires: ['[[B-1]]'] }),
      ...bet('B-1', { started: '2026-09-01' }),
      ...bet('B-2', { started: '2026-09-01', serves: ['[[B-1]]'] }),
    });
    expect(t.links).toEqual([]);
  });

  it('terminate on a requires cycle and report it', async () => {
    const t = await timelineOf({
      ...fp('FP-1'),
      ...bet('B-1', { requires: ['[[B-2]]'] }),
      ...bet('B-2', { requires: ['[[B-1]]'] }),
      ...milestone('M-1', { requires: ['[[M-2]]'] }),
      ...milestone('M-2', { requires: ['[[M-1]]'] }),
    });
    expect(t.cycles).toEqual([{ from: 'B-2', to: 'B-1' }, { from: 'M-2', to: 'M-1' }]);
    expect(t.bets.get('B-1')!.unscheduled).toBe(true);
    expect(t.milestones.size).toBe(2);
  });
});

describe('assumption markers (T11)', () => {
  it('sit on each host bar at verify-by, in the assumption\'s status', async () => {
    const t = await timelineOf({
      ...fp('FP-1', { assumptions: ['[[A-1]]'] }),
      ...bet('B-1', { started: '2026-09-01', assumptions: ['[[A-1]]', '[[A-2]]'] }),
      ...bet('B-2', { started: '2026-09-01', assumptions: ['[[A-1]]'] }),
      ['Strategy/A-1.md']: md({ id: 'A-1', type: 'assumption', status: 'unverified', 'verify-by': '2026-11-01T09:00:00' }),
      ['Strategy/A-2.md']: md({ id: 'A-2', type: 'assumption', status: 'unverified' }),
    });
    expect(t.assumptions.map((a) => [a.key, a.bet, fromDay(a.day), a.status])).toEqual([
      ['A-1', 'B-1', '2026-11-01', 'unverified'],
      ['A-1', 'B-2', '2026-11-01', 'unverified'],
    ]);
  });
});

describe('the migrated test vault', () => {
  it('draws every bet, in its route', async () => {
    const t = buildTimeline(await graphOf(migratedTestVault()), { today: '2026-10-20' });
    expect(t.bands.map((b) => [b.key, b.bets])).toEqual([
      ['FP-1', ['B-1', 'B-2', 'B-5']], // B-2 (started 07-05) packs before B-5 (07-10)
      ['FP-2', ['B-6', 'B-3', 'B-4', 'B-8']],
      [NO_ROUTE, ['B-7']],
    ]);
    expect(bar(t, 'B-3').actualEnd).toBe('2026-10-20'); // active past its deadline-derived plan
    expect(t.links.filter((l) => l.flagged).map((l) => l.key)).toEqual(['B-3>B-4', 'B-5>B-4']);
    expect(fromDay(t.span.start)).toBe('2026-07-01');
  });
});

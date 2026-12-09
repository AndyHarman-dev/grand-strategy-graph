import { describe, expect, it } from 'vitest';
import { toDay } from '../../src/core/duration';
import { parseScheduleLog } from '../../src/core/schedule-log';
import { bucketCounts, computeStats, median, multiplierHint, quarterOf, RATIO_BUCKETS, readScheduleLogs, SLIP_BUCKETS } from '../../src/core/stats';
import { graphOf, md } from '../support/v2';

const fp = { 'Strategy/FP-1.md': md({ id: 'FP-1', type: 'fixed-point' }) };
const bet = (id: string, fm: Record<string, unknown>, log: string[] = []) => ({
  [`Strategy/${id}.md`]: md({ id, type: 'bet', serves: ['[[FP-1]]'], ...fm }) + (log.length ? `\n## Log\n${log.map((l) => `- ${l}`).join('\n')}\n` : ''),
});

/**
 * Known answers (days):
 * - B-1 won on time: 28 of 28 planned → ×1, hit.
 * - B-2 won 14 days late: first estimate 4w (its log raised it to 6w), 41 days → ×41/28; one cascade reschedule.
 * - B-3 killed, no `ended`: ends on its "Killed." line (49 days of 60 = the first deadline − start, no estimate); its first
 *   deadline (2026-05-01, from the log) was hit; a reschedule that was undone counts for nothing.
 * - B-4 killed with no `ended` and no log: ends on its deadline (T15), so hit; 91 of 56 days.
 * - B-7 won, no deadline: 101 days of 14; not in the deadline share.
 * - B-5 (no `started`) and B-6 (active) are not closed bets.
 */
const files: Record<string, string> = {
  ...fp,
  ...bet('B-1', { status: 'won', started: '2026-01-05', estimate: '4w', deadline: '2026-02-15', ended: '2026-02-02' }),
  ...bet('B-2', { status: 'won', started: '2026-01-05', estimate: '6w', deadline: '2026-02-01', ended: '2026-02-15' }, [
    '2026-01-02: Rescheduled +1w (cascade from [[B-1]]): started 2025-12-29 → 2026-01-05.',
    '2026-01-20: Estimate 4w → 6w.',
  ]),
  ...bet('B-3', { status: 'killed', started: '2026-03-02', deadline: '2026-06-01' }, [
    '2026-03-10: Rescheduled +1w (moved): started 2026-03-02 → 2026-03-09.',
    '2026-03-10: Reschedule undone.',
    '2026-04-01: Deadline 2026-05-01 → 2026-06-01.',
    '2026-04-20: Killed. Nothing to activate.',
  ]),
  ...bet('B-4', { status: 'killed', started: '2026-07-01', estimate: '8w', deadline: '2026-09-30' }),
  ...bet('B-5', { status: 'won', deadline: '2026-05-01', ended: '2026-05-01' }),
  ...bet('B-6', { status: 'active', started: '2026-02-01', estimate: '2w' }),
  ...bet('B-7', { status: 'won', started: '2026-10-01', estimate: '2w', ended: '2027-01-10' }),
};

async function statsOf(f: Record<string, string>) {
  const graph = await graphOf(f);
  const logs = await readScheduleLogs(graph, async (path) => f[path]);
  return computeStats(graph, logs);
}

describe('statistics (T6)', () => {
  it('measures each closed bet against its first plan', async () => {
    const s = await statsOf(files);
    expect(s.bets.map((b) => [b.key, b.endSource, b.estimate, b.actual, b.hit, b.slip, b.reschedules, b.cascades, b.quarter])).toEqual([
      ['B-1', 'ended', 28, 28, true, null, 0, 0, '2026-Q1'],
      ['B-2', 'ended', 28, 41, false, 14, 1, 1, '2026-Q1'],
      ['B-3', 'log', 60, 49, true, null, 0, 0, '2026-Q2'],
      ['B-4', 'deadline', 56, 91, true, null, 0, 0, '2026-Q3'],
      ['B-7', 'ended', 14, 101, null, null, 0, 0, '2027-Q1'],
    ]);
    expect(s.bets.find((b) => b.key === 'B-3')!.deadline).toBe(toDay('2026-05-01'));
  });

  it('sums them up: deadlines hit, slip, the multiplier, reschedules', async () => {
    const s = await statsOf(files);
    expect(s.deadlinesHit).toEqual({ hit: 3, total: 4, share: 0.75 });
    expect(s.medianSlip).toBe(14);
    expect(s.multiplier).toBeCloseTo(41 / 28);
    expect(s.reschedulesPerBet).toBeCloseTo(0.2);
    expect(s.cascadeShare).toBe(1);
  });

  it('gives every quarter from the first close to the last, empty ones included', async () => {
    const s = await statsOf(files);
    expect(s.quarters.map((q) => [q.quarter, q.closed, q.withDeadline, q.hit])).toEqual([
      ['2026-Q1', 2, 2, 1],
      ['2026-Q2', 1, 1, 1],
      ['2026-Q3', 1, 1, 1],
      ['2026-Q4', 0, 0, 0],
      ['2027-Q1', 1, 0, 0],
    ]);
    expect(s.quarters[0].multiplier).toBeCloseTo((1 + 41 / 28) / 2);
    expect(s.quarters[0].medianSlip).toBe(14);
    expect(s.quarters[3].multiplier).toBeNull();
  });

  it('is empty, not wrong, with no closed bets', async () => {
    const s = await statsOf({ ...fp, ...bet('B-6', { status: 'active', started: '2026-02-01' }) });
    expect(s).toMatchObject({ bets: [], deadlinesHit: { hit: 0, total: 0, share: null }, medianSlip: null, multiplier: null, reschedulesPerBet: null, cascadeShare: null, quarters: [] });
  });

  it('reads only the logs it needs, and treats an unreadable note as having none', async () => {
    const graph = await graphOf(files);
    const asked: string[] = [];
    const logs = await readScheduleLogs(graph, async (path) => {
      asked.push(path);
      if (path.includes('B-3')) throw new Error('gone');
      return files[path];
    });
    expect(asked.sort()).toEqual(['B-1', 'B-2', 'B-3', 'B-4', 'B-5', 'B-7'].map((id) => `Strategy/${id}.md`));
    expect(logs.has('B-3')).toBe(false);
    // Without its log, B-3 ends on its deadline and its first deadline is the one written.
    const b3 = computeStats(graph, logs).bets.find((b) => b.key === 'B-3')!;
    expect([b3.endSource, b3.hit]).toEqual(['deadline', true]);
    expect(parseScheduleLog(files['Strategy/B-2.md'])).toHaveLength(2);
  });

  it('has small helpers that behave', () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(quarterOf(toDay('2026-04-01')!)).toBe('2026-Q2');
    expect(quarterOf(toDay('2026-12-31')!)).toBe('2026-Q4');
    expect(bucketCounts([0.5, 1, 1.3, 2, 9], RATIO_BUCKETS)).toEqual([1, 0, 1, 1, 0, 2]);
    expect(bucketCounts([7, 8, 28, 29, 200], SLIP_BUCKETS)).toEqual([1, 2, 1, 1]);
  });

  it('offers the multiplier as a hint from five closed bets', async () => {
    const s = await statsOf(files);
    expect(s.bets).toHaveLength(5);
    expect(multiplierHint(s)).toBe('Your closed bets took 1.5× their estimate (median of 5): a 4w guess has meant about 41d.');
    expect(multiplierHint({ ...s, bets: s.bets.slice(0, 4) })).toBeNull();
    expect(multiplierHint({ ...s, multiplier: 1.02 })).toBe('Your closed bets took about what you estimated (median of 5).');
  });
});

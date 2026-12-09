import { describe, expect, it } from 'vitest';
import { fromDay } from '../../src/core/duration';
import { findSmells } from '../../src/core/smells';
import { buildTimeline, NO_ROUTE } from '../../src/core/timeline';
import { timelineVault } from '../../tools/timeline-vault';
import { graphOf } from '../support/v2';

/** The dev page's `?vault=timeline` (T4): every case it is meant to show is really in it. */
describe('the timeline vault', () => {
  it('builds a clean graph', async () => {
    expect((await graphOf(timelineVault())).issues).toEqual([]);
  });

  it('shows each case it was written for', async () => {
    const graph = await graphOf(timelineVault());
    const t = buildTimeline(graph, { today: '2026-12-01' });
    expect(t.bands.map((b) => [b.key, b.bets, b.milestones])).toEqual([
      ['FP-1', ['B-1', 'B-2', 'B-3', 'B-4'], ['M-1', 'M-2']],
      ['FP-2', ['B-8', 'B-5', 'B-7', 'B-6'], ['M-3']], // B-7 can't share B-6's row: B-6's deadline flag runs past B-7's start
      [NO_ROUTE, ['B-9'], []],
    ]);
    expect(t.links.filter((l) => l.flagged).map((l) => l.key)).toEqual(['B-5>B-6']);
    expect(t.bets.get('B-7')!.unscheduled).toBe(true);
    expect(t.milestones.get('M-3')!.dateSource).toBe('target');
    expect(fromDay(t.milestones.get('M-1')!.date)).toBe('2026-06-20');
    const smells = findSmells(graph, { today: '2026-12-01' }).filter((s) => ['starts-before-prerequisite', 'planned-past-deadline', 'active-without-start'].includes(s.code));
    expect(smells.map((s) => `${s.code} ${s.node}`)).toEqual(['planned-past-deadline B-4', 'starts-before-prerequisite B-6', 'active-without-start B-9']);
  });
});

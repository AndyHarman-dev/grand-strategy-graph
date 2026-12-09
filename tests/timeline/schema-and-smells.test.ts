import { describe, expect, it } from 'vitest';
import { findSmells } from '../../src/core/smells';
import { graphOf, md } from '../support/v2';

const issuesOf = async (files: Record<string, string>) => (await graphOf(files)).issues.map((i) => `${i.code} ${i.field}`);
const fp = { 'Strategy/FP-1.md': md({ id: 'FP-1', type: 'fixed-point' }) };

describe('schedule fields in the graph (T1)', () => {
  it('reads started, estimate and ended on a bet, and target on a milestone', async () => {
    const graph = await graphOf({
      ...fp,
      'Strategy/B-1.md': md({ id: 'B-1', type: 'bet', status: 'won', started: '2026-06-01', estimate: '6w', ended: '2026-07-20', serves: ['[[FP-1]]'] }),
      'Strategy/M-1.md': md({ id: 'M-1', type: 'milestone', status: 'open', target: '2027-03-01', serves: ['[[FP-1]]'] }),
    });
    expect(graph.issues).toEqual([]);
    const by = Object.fromEntries(graph.nodes.map((n) => [n.key, n]));
    expect(by['B-1']).toMatchObject({ started: '2026-06-01', estimate: '6w', ended: '2026-07-20', target: null });
    expect(by['M-1']).toMatchObject({ started: null, estimate: null, ended: null, target: '2027-03-01' });
  });

  it('warns about bad dates and durations', async () => {
    expect(await issuesOf({
      ...fp,
      'Strategy/B-1.md': md({ id: 'B-1', type: 'bet', status: 'won', started: 'June', estimate: '6', ended: 'later', serves: ['[[FP-1]]'] }),
      'Strategy/M-1.md': md({ id: 'M-1', type: 'milestone', status: 'open', target: 'spring', serves: ['[[FP-1]]'] }),
    })).toEqual(['invalid-date started', 'invalid-date ended', 'invalid-duration estimate', 'invalid-date target']);
  });

  it('ignores the fields on other types, with field-not-allowed (started alone was never checked)', async () => {
    expect(await issuesOf({
      ...fp,
      'Strategy/M-1.md': md({ id: 'M-1', type: 'milestone', status: 'open', estimate: '2w', ended: '2026-01-01', started: '2026-01-01', serves: ['[[FP-1]]'] }),
      'Strategy/B-1.md': md({ id: 'B-1', type: 'bet', status: 'active', started: '2026-01-01', target: '2026-03-01', serves: ['[[FP-1]]'] }),
      'Strategy/A-1.md': md({ id: 'A-1', type: 'assumption', status: 'unverified', estimate: '1w' }),
    })).toEqual(['field-not-allowed estimate', 'field-not-allowed target', 'field-not-allowed estimate', 'field-not-allowed ended']);
  });

  it('treats empty fields as absent', async () => {
    expect(await issuesOf({ ...fp, 'Strategy/B-1.md': md({ id: 'B-1', type: 'bet', status: 'active', started: '2026-01-01', estimate: null, ended: '', serves: ['[[FP-1]]'] }) })).toEqual([]);
  });
});

describe('timeline smells (T1)', () => {
  const TIMELINE_CODES = ['starts-before-prerequisite', 'active-without-start', 'planned-past-deadline'];
  const smellsOf = async (files: Record<string, string>, today = '2026-08-01') =>
    findSmells(await graphOf({ ...fp, ...files }), { today }).filter((s) => TIMELINE_CODES.includes(s.code)).map((s) => `${s.code} ${s.node}`);
  const bet = (id: string, fm: Record<string, unknown>) => ({ [`Strategy/${id}.md`]: md({ id, type: 'bet', status: 'active', serves: ['[[FP-1]]'], ...fm }) });

  it('starts-before-prerequisite: a running bet that starts before what it requires ends, naming it', async () => {
    const files = {
      ...bet('B-1', { started: '2026-09-01', estimate: '4w' }),
      ...bet('B-2', { started: '2026-09-15', requires: ['[[B-1]]'] }),
      ...bet('B-3', { started: '2026-09-15', requires: ['[[B-1]]'], status: 'extended' }),
      ...bet('B-4', { started: '2026-09-29', requires: ['[[B-1]]'] }),
      ...bet('B-5', { started: '2026-09-15', requires: ['[[B-1]]'], status: 'won' }),
    };
    expect(await smellsOf(files)).toEqual(['starts-before-prerequisite B-2', 'starts-before-prerequisite B-3']);
    const smell = findSmells(await graphOf({ ...fp, ...files }), { today: '2026-08-01' }).find((s) => s.node === 'B-2')!;
    expect(smell.related).toEqual(['B-1']);
    expect(smell.message).toBe('B-2 starts (2026-09-15) before B-1 ends.');
  });

  it('active-without-start: an active bet with no valid started, and only an active one', async () => {
    expect(await smellsOf({
      ...bet('B-1', {}),
      ...bet('B-2', { started: 'soon' }),
      ...bet('B-3', { status: 'dormant' }),
      ...bet('B-4', { status: 'won', deadline: '2026-01-01' }),
    })).toEqual(['active-without-start B-1', 'active-without-start B-2']);
  });

  it('planned-past-deadline: an unfinished bet whose estimate runs past its deadline', async () => {
    const smells = findSmells(await graphOf({
      ...fp,
      ...bet('B-1', { started: '2026-09-01', estimate: '8w', deadline: '2026-10-01' }),
      ...bet('B-2', { started: '2026-09-01', estimate: '4w', deadline: '2026-10-01' }),
      ...bet('B-3', { started: '2026-09-01', deadline: '2026-10-01' }), // no estimate: planned end is the deadline
      ...bet('B-4', { started: '2026-09-01', estimate: '8w', deadline: '2026-10-01', status: 'killed' }),
      ...bet('B-5', { started: '2026-09-01', estimate: '8w', deadline: '2026-10-01', status: 'dormant' }),
    }), { today: '2026-08-01' });
    expect(smells.filter((s) => s.code === 'planned-past-deadline').map((s) => s.node)).toEqual(['B-1', 'B-5']);
    expect(smells[0].message).toBe('B-1 is planned to end 2026-10-27, 26d after its deadline (2026-10-01).');
  });
});

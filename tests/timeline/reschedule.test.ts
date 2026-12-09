import { describe, expect, it } from 'vitest';
import { cascade, isCascadeError, type CascadeResult } from '../../src/core/cascade';
import { fromDay } from '../../src/core/duration';
import { planIntent, type Intent } from '../../src/core/edits';
import { buildGraph } from '../../src/core/graph';
import { MemoryAdapter } from '../../src/core/memory-adapter';
import { MemoryVault } from '../../src/core/memory-vault';
import { isPlanError } from '../../src/core/plan';
import { buildTimeline } from '../../src/core/timeline';
import { runWrites } from '../../src/core/writes';
import { md } from '../support/v2';

const TODAY = '2026-08-01'; // before every bar below, so nothing is running late

const fp = { 'Strategy/FP-1.md': md({ id: 'FP-1', type: 'fixed-point' }) };
const note = (id: string, fm: Record<string, unknown>) => ({
  [`Strategy/${id}.md`]: md({ id, type: 'bet', status: 'active', serves: ['[[FP-1]]'], ...fm }, '\n## Log\n- 2026-07-01: Created.\n'),
});
const ms = (id: string, fm: Record<string, unknown>) => ({ [`Strategy/${id}.md`]: md({ id, type: 'milestone', status: 'open', serves: ['[[FP-1]]'], ...fm }) });

/** B-1 (6w) → B-2 (4w) → M-1 → B-3 (2w); B-4 (killed) after B-1; B-5 after B-4. */
const chain = () => ({
  ...fp,
  ...note('B-1', { started: '2026-09-01', estimate: '6w', deadline: '2026-10-20' }),
  ...note('B-2', { started: '2026-10-13', estimate: '4w', requires: ['[[B-1]]'] }),
  ...ms('M-1', { requires: ['[[B-2]]'] }),
  ...note('B-3', { started: '2026-11-10', estimate: '2w', requires: ['[[M-1]]'] }),
  ...note('B-4', { started: '2026-10-13', estimate: '1w', requires: ['[[B-1]]'], status: 'killed', ended: '2026-10-20' }),
  ...note('B-5', { started: '2026-10-27', estimate: '1w', requires: ['[[B-4]]'] }),
});

async function setup(files: Record<string, string>) {
  const vault = new MemoryVault(files);
  const graph = async () => buildGraph(await new MemoryAdapter(vault.files).readNotes());
  const run = async (intent: Intent) => {
    const plan = planIntent(intent, { graph: await graph(), vault, today: TODAY });
    if (isPlanError(plan)) return { error: plan.error } as const;
    expect((await runWrites(plan.writes, vault)).error).toBeNull();
    return { plan } as const;
  };
  const preview = async (key: string, deltaStart: number, deltaEstimate = 0, alone = false) => {
    const g = await graph();
    const result = cascade(g, buildTimeline(g, { today: TODAY }), { key, deltaStart, deltaEstimate, alone }, TODAY);
    if (isCascadeError(result)) throw new Error(result.error);
    return result;
  };
  const fm = async (key: string) => (await graph()).nodes.find((n) => n.key === key)!;
  const body = (id: string) => vault.files[`Strategy/${id}.md`];
  return { vault, graph, run, preview, fm, body };
}

const moved = (r: CascadeResult) => r.moves.map((m) => `${m.key} ${m.cause} ${m.delta}`);

describe('cascade', () => {
  it('moves the chain after a bet by Δ, through a milestone, skipping a killed bet and what follows it', async () => {
    const { preview } = await setup(chain());
    const r = await preview('B-1', 21);
    expect(moved(r)).toEqual(['B-1 moved 21', 'B-2 cascade 21', 'M-1 derived 21', 'B-3 cascade 21']);
    expect(r.locked).toEqual(['B-4']);
    expect(r.newSmells).toEqual([]);
  });

  it('moves it back by −Δ the same way (T5: both ways)', async () => {
    const { preview } = await setup(chain());
    expect(moved(await preview('B-1', -7))).toEqual(['B-1 moved -7', 'B-2 cascade -7', 'M-1 derived -7', 'B-3 cascade -7']);
  });

  it('pushes the chain by an estimate change too, and moves only the bet when alone', async () => {
    const { preview } = await setup(chain());
    expect(moved(await preview('B-1', 0, 14))).toEqual(['B-1 moved 0', 'B-2 cascade 14', 'M-1 derived 14', 'B-3 cascade 14']);
    const alone = await preview('B-1', 14, 0, true);
    expect(moved(alone)).toEqual(['B-1 alone 14']);
    expect(alone.newSmells.map((l) => l.key)).toEqual(['B-1>B-2']); // B-2 now starts before B-1 ends
  });

  it('moves a bet fed by two prerequisites once, after both', async () => {
    const { preview } = await setup({
      ...fp,
      ...note('B-1', { started: '2026-09-01', estimate: '2w' }),
      ...note('B-2', { started: '2026-09-01', estimate: '2w', requires: ['[[B-1]]'] }),
      ...note('B-3', { started: '2026-09-29', estimate: '1w', requires: ['[[B-1]]', '[[B-2]]'] }),
    });
    expect(moved(await preview('B-1', 7))).toEqual(['B-1 moved 7', 'B-2 cascade 7', 'B-3 cascade 7']);
  });

  it('gives the preview the moved bars, and leaves the deadline where it was (T6)', async () => {
    const { preview } = await setup(chain());
    const r = await preview('B-1', 21);
    const b1 = r.preview.bets.get('B-1')!;
    expect([fromDay(b1.start), fromDay(b1.plannedEnd), fromDay(b1.deadline!)]).toEqual(['2026-09-22', '2026-11-03', '2026-10-20']);
    expect(fromDay(r.preview.milestones.get('M-1')!.date)).toBe('2026-12-01');
  });

  it('refuses finished, unscheduled and non-bet notes, and a zero-length estimate', async () => {
    const { graph } = await setup({ ...chain(), ...note('B-9', {}) });
    const g = await graph();
    const t = buildTimeline(g, { today: TODAY });
    const err = (key: string, dS = 7, dE = 0) => {
      const r = cascade(g, t, { key, deltaStart: dS, deltaEstimate: dE, alone: false }, TODAY);
      return isCascadeError(r) ? r.error : null;
    };
    expect(err('B-4')).toContain('finished bet');
    expect(err('B-9')).toContain('no start date');
    expect(err('M-1')).toContain('only a bet');
    expect(err('B-1', 0, -42)).toContain('shorter than a day');
  });
});

describe('the reschedule intent', () => {
  it('writes started and one log line per moved note, never the deadline, in the plan\'s words', async () => {
    const { run, fm, body } = await setup(chain());
    const before = (await fm('B-1')).frontmatter.deadline;
    const result = await run({ kind: 'reschedule', key: 'B-1', deltaStart: 21, deltaEstimate: 0, alone: false });
    expect(result.plan!.notice).toBe('B-1 rescheduled +3w · 3 notes.');
    expect((await fm('B-1')).started).toBe('2026-09-22');
    expect((await fm('B-1')).frontmatter.deadline).toBe(before);
    expect((await fm('B-3')).started).toBe('2026-12-01');
    expect(body('B-1')).toContain('- 2026-08-01: Rescheduled +3w (moved): started 2026-09-01 → 2026-09-22.');
    expect(body('B-2')).toContain('- 2026-08-01: Rescheduled +3w (cascade from [[B-1]]): started 2026-10-13 → 2026-11-03.');
    expect(body('M-1')).not.toContain('Rescheduled'); // derived: nothing written
    expect(body('B-4')).not.toContain('Rescheduled'); // killed
    expect((await fm('B-1')).estimate).toBe('6w'); // unchanged, not rewritten
  });

  it('writes what the preview showed', async () => {
    const { run, graph, preview } = await setup(chain());
    const r = await preview('B-1', -7, 7);
    await run({ kind: 'reschedule', key: 'B-1', deltaStart: -7, deltaEstimate: 7, alone: false });
    const after = buildTimeline(await graph(), { today: TODAY });
    for (const [key, bar] of r.preview.bets) expect([after.bets.get(key)!.start, after.bets.get(key)!.plannedEnd], key).toEqual([bar.start, bar.plannedEnd]);
    for (const [key, m] of r.preview.milestones) expect(after.milestones.get(key)!.date, key).toBe(m.date);
  });

  it('logs an estimate change, alone and with a move', async () => {
    const { run, fm, body } = await setup(chain());
    expect((await run({ kind: 'reschedule', key: 'B-1', deltaStart: 0, deltaEstimate: 14, alone: true })).plan!.notice).toBe('B-1 estimate 6w → 8w.');
    expect((await fm('B-1')).estimate).toBe('8w');
    expect(body('B-1')).toContain('- 2026-08-01: Estimate 6w → 8w.');
    await run({ kind: 'reschedule', key: 'B-1', deltaStart: -7, deltaEstimate: 7, alone: true });
    expect(body('B-1')).toContain('- 2026-08-01: Moved alone −1w: started 2026-09-01 → 2026-08-25. Estimate 8w → 9w.');
  });

  it('writes the estimate of a bet whose estimate came from its deadline, so its end moves and the deadline stays', async () => {
    const { run, fm, body } = await setup({ ...fp, ...note('B-1', { started: '2026-09-01', deadline: '2026-10-13' }) });
    await run({ kind: 'reschedule', key: 'B-1', deltaStart: 7, deltaEstimate: 0, alone: false });
    expect(await fm('B-1')).toMatchObject({ started: '2026-09-08', estimate: '6w', deadline: '2026-10-13' });
    expect(body('B-1')).toContain('- 2026-08-01: Rescheduled +1w (moved): started 2026-09-01 → 2026-09-08.');
  });

  it('plans nothing for a zero move, and refuses what cascade refuses', async () => {
    const { run } = await setup(chain());
    expect((await run({ kind: 'reschedule', key: 'B-1', deltaStart: 0, deltaEstimate: 0, alone: false })).plan!.writes).toEqual([]);
    expect((await run({ kind: 'reschedule', key: 'B-4', deltaStart: 7, deltaEstimate: 0, alone: false })).error).toContain('finished bet');
  });
});

describe('undo (restore-schedule, T13)', () => {
  it('writes the previous values back and logs it on each note', async () => {
    const { run, vault, fm, body } = await setup({ ...fp, ...note('B-1', { started: '2026-09-01', deadline: '2026-10-13' }), ...note('B-2', { started: '2026-10-13', estimate: '2w', requires: ['[[B-1]]'] }) });
    const result = await run({ kind: 'reschedule', key: 'B-1', deltaStart: 7, deltaEstimate: 0, alone: false });
    const undo = result.plan!.undo!;
    expect(undo).toEqual([
      { key: 'B-1', started: '2026-09-01', estimate: null },
      { key: 'B-2', started: '2026-10-13', estimate: '2w' },
    ]);
    expect((await run({ kind: 'restore-schedule', values: undo })).plan!.notice).toBe('Reschedule undone · 2 notes.');
    expect(await fm('B-1')).toMatchObject({ started: '2026-09-01', estimate: null });
    expect(await fm('B-2')).toMatchObject({ started: '2026-10-13', estimate: '2w' });
    expect(body('B-1').trimEnd().endsWith('- 2026-08-01: Reschedule undone.')).toBe(true);
    expect(vault.files['Strategy/B-1.md']).toContain('estimate:'); // emptied, as set-field does, not removed
  });

  it('restores an estimate the graph flags, as it was written (an undo puts back what was replaced)', async () => {
    const { run, fm } = await setup({ ...fp, ...note('B-1', { started: '2026-09-01', estimate: '6 weeks', deadline: '2026-10-02' }) });
    const result = await run({ kind: 'reschedule', key: 'B-1', deltaStart: 7, deltaEstimate: 0, alone: false });
    expect(await fm('B-1')).toMatchObject({ started: '2026-09-08', estimate: '31d' });
    expect((await run({ kind: 'restore-schedule', values: result.plan!.undo! })).error).toBeUndefined();
    expect(await fm('B-1')).toMatchObject({ started: '2026-09-01', estimate: '6 weeks' });
  });

  it('refuses bad values', async () => {
    const { run } = await setup(chain());
    expect((await run({ kind: 'restore-schedule', values: [{ key: 'B-1', started: 'soon', estimate: null }] })).error).toContain('not a date');
    expect((await run({ kind: 'restore-schedule', values: [{ key: 'M-1', started: '2026-09-01', estimate: null }] })).error).toContain('only a bet');
  });
});

describe('status changes keep `ended` and `started` (T2)', () => {
  it('won or killed sets ended and logs the status; leaving it empties ended', async () => {
    const { run, fm, body } = await setup(chain());
    await run({ kind: 'set-status', key: 'B-1', status: 'won' });
    expect((await fm('B-1')).ended).toBe(TODAY);
    expect(body('B-1')).toContain('- 2026-08-01: Won.');
    await run({ kind: 'set-status', key: 'B-1', status: 'extended' });
    expect((await fm('B-1')).ended).toBeNull();
    await run({ kind: 'set-status', key: 'B-1', status: 'killed' });
    expect((await fm('B-1')).ended).toBe(TODAY);
    expect(body('B-1')).toContain('- 2026-08-01: Killed.');
  });

  it('won ↔ killed keeps the day it ended and logs the new status only', async () => {
    const { run, fm, body } = await setup({ ...fp, ...note('B-1', { started: '2026-06-01', status: 'won', ended: '2026-07-01' }) });
    const result = await run({ kind: 'set-status', key: 'B-1', status: 'killed' });
    expect(result.plan!.writes.map((w) => (w.kind === 'set-field' ? w.field : w.kind))).toEqual(['status', 'append-log']);
    expect((await fm('B-1')).ended).toBe('2026-07-01');
    expect(body('B-1')).toContain('- 2026-08-01: Killed.');
  });

  it('leaving won or killed writes no ended key a note never had', async () => {
    const { run } = await setup({ ...fp, ...note('B-1', { started: '2026-09-01', status: 'won' }) });
    const result = await run({ kind: 'set-status', key: 'B-1', status: 'active' });
    expect(result.plan!.writes.map((w) => w.kind === 'set-field' && w.field)).toEqual(['status']);
  });

  it('dormant to active starts the bet today; other changes leave started alone', async () => {
    const { run, fm } = await setup({ ...fp, ...note('B-1', { started: '2026-06-01', status: 'dormant' }), ...note('B-2', { started: '2026-06-01' }) });
    await run({ kind: 'set-status', key: 'B-1', status: 'active' });
    expect((await fm('B-1')).started).toBe(TODAY);
    await run({ kind: 'set-status', key: 'B-2', status: 'extended' });
    expect((await fm('B-2')).started).toBe('2026-06-01');
  });

  it('kill → activate next sets ended on the bet and started on the sequel', async () => {
    const { run, fm } = await setup({ ...fp, ...note('B-1', { started: '2026-06-01', next: '[[B-2]]' }), ...note('B-2', { started: '2026-06-01', status: 'dormant' }) });
    await run({ kind: 'kill-activate-next', key: 'B-1' });
    expect(await fm('B-1')).toMatchObject({ status: 'killed', ended: TODAY });
    expect(await fm('B-2')).toMatchObject({ status: 'active', started: TODAY });
  });
});

describe('set-date', () => {
  it('logs a replaced deadline, with no cascade, and not a first or cleared one', async () => {
    const { run, fm, body } = await setup(chain());
    const plan = (await run({ kind: 'set-date', key: 'B-1', value: '2026-11-15' })).plan!;
    expect(plan.writes.map((w) => w.kind)).toEqual(['set-field', 'append-log']);
    expect(body('B-1')).toContain('- 2026-08-01: Deadline 2026-10-20 → 2026-11-15.');
    expect((await fm('B-2')).started).toBe('2026-10-13');
    expect((await run({ kind: 'set-date', key: 'B-2', value: '2026-12-01' })).plan!.writes.map((w) => w.kind)).toEqual(['set-field']);
    expect((await run({ kind: 'set-date', key: 'B-1', value: '' })).plan!.writes.map((w) => w.kind)).toEqual(['set-field']);
  });
});

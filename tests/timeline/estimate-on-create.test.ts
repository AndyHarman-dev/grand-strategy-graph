import { describe, expect, it } from 'vitest';
import { planBet } from '../../src/core/actions';
import { estimateFromDeadline } from '../../src/core/duration';
import { planIntent } from '../../src/core/edits';
import { buildGraph } from '../../src/core/graph';
import { MemoryAdapter } from '../../src/core/memory-adapter';
import { MemoryVault } from '../../src/core/memory-vault';
import { isPlanError } from '../../src/core/plan';
import { md } from '../support/v2';

const TODAY = '2026-10-01';
const form = (estimate?: string) => ({ title: 'Kiln', x: 'a', y: 'b', z: 'c', deadline: '', servesFiles: [], assumptionRows: [], ...(estimate === undefined ? {} : { estimate }) });
const created = (plan: ReturnType<typeof planBet>) => {
  if (isPlanError(plan)) throw new Error(plan.error);
  return plan.writes.find((w) => w.kind === 'create')!.content as string;
};

describe('estimate on a new bet (T3)', () => {
  it('is written after started, tidied', () => {
    expect(created(planBet(new MemoryVault({}), form(' 6 W '), TODAY))).toContain('started: 2026-10-01\nestimate: 6w\ndeadline:');
  });

  it('writes no key when empty or missing, as before', () => {
    for (const estimate of [undefined, '', '  ']) expect(created(planBet(new MemoryVault({}), form(estimate), TODAY))).not.toContain('estimate');
  });

  it('refuses what is not a duration, creating nothing', () => {
    const plan = planBet(new MemoryVault({}), form('six weeks'), TODAY);
    expect(isPlanError(plan) && plan.error).toContain('is not a duration');
  });

  it('comes through the graph\'s quick-create (new-bet intent), and builds a clean graph', async () => {
    const vault = new MemoryVault({ 'Strategy/Fixed Points/FP-1.md': md({ id: 'FP-1', type: 'fixed-point' }) });
    const graph = buildGraph(await new MemoryAdapter(vault.files).readNotes());
    const plan = planIntent({ kind: 'new-bet', form: { title: 'Kiln', x: 'a', y: '', z: 'c', deadline: '2026-12-01', estimate: '8w' }, serves: ['FP-1'] }, { graph, vault, today: TODAY });
    if (isPlanError(plan)) throw new Error(plan.error);
    const note = plan.writes.find((w) => w.kind === 'create')!;
    expect(note.kind === 'create' && note.content).toContain('estimate: 8w');
    const after = buildGraph(await new MemoryAdapter({ ...vault.files, [note.path]: (note as { content: string }).content }).readNotes());
    expect(after.issues).toEqual([]);
    expect(after.nodes.find((n) => n.id === 'B-1')).toMatchObject({ estimate: '8w', started: TODAY });
  });

  it('is prefilled from the deadline: deadline − today', () => {
    expect(estimateFromDeadline('2026-11-12', TODAY)).toBe('6w');
    expect(estimateFromDeadline('2026-10-11', TODAY)).toBe('10d');
    expect(estimateFromDeadline('2026-10-01', TODAY)).toBe(''); // not after today
    expect(estimateFromDeadline('', TODAY)).toBe('');
  });
});

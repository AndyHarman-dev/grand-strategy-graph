import { TFile, type App } from 'obsidian';
import { buildGraph } from '../core/graph';
import { computeStats, multiplierHint, readScheduleLogs } from '../core/stats';
import { ObsidianAdapter } from './adapter';

/**
 * The bet modal's multiplier hint (timeline T6), from the vault as it is: the graph from the metadata cache, the
 * closed bets' logs read from their notes. Null when there are too few closed bets, or anything fails (it is a hint).
 */
export async function loadMultiplierHint(app: App): Promise<string | null> {
  try {
    const graph = buildGraph(await new ObsidianAdapter(app).readNotes());
    const logs = await readScheduleLogs(graph, async (path) => {
      const file = app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) throw new Error(`Not a note: ${path}`);
      return app.vault.cachedRead(file);
    });
    return multiplierHint(computeStats(graph, logs));
  } catch (error) {
    console.warn('strategy-bet-creator: no estimate hint', error);
    return null;
  }
}

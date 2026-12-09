import type { Intent } from '../core/edits';
import type { EditOutcome } from '../core/perform';
import type { Graph, GraphNode } from '../core/schema';
import { toDay } from '../core/duration';
import { LOCKED_STATUSES } from '../core/timeline';
import type { MenuItem, QuickCreateKind } from './GraphMenus';

export interface NoteMenuContext {
  graph: Graph;
  /** Null when the graph is read-only: only the open items are offered. */
  perform: ((intent: Intent) => Promise<EditOutcome>) | null;
  onOpenNote?: (path: string, newTab: boolean) => void;
  /** Open the small creation form for a note linked to this one. */
  ask: (request: QuickCreateKind, anchor: string) => void;
  /** Open the Reschedule… dialog on a bet (T4). Absent: not offered. */
  reschedule?: (key: string) => void;
  /** The phone's "Move alone…": the reschedule sheet with Move alone chosen (T5). Absent: not offered. */
  moveAlone?: (key: string) => void;
  /** The phone's actions sheet: no split, and killing asks first. */
  phone?: boolean;
}

/**
 * A note's menu: the graph's and the timeline's right-click menu, and the phone's actions sheet. On a phone the note
 * opens in the graph's place only (no split), and killing a bet asks first (`confirm`).
 */
export function noteMenuItems(n: GraphNode, { graph, perform, onOpenNote, ask, reschedule, moveAlone, phone = false }: NoteMenuContext): MenuItem[] {
  const items: MenuItem[] = [];
  const asking = (request: QuickCreateKind) => () => ask(request, n.key);
  if (perform) {
    const sequel = graph.edges.find((e) => e.kind === 'next' && e.from === n.key);
    const sequelNode = sequel && graph.nodes.find((g) => g.key === sequel.to);
    if (n.type === 'bet' && reschedule) {
      const why = LOCKED_STATUSES.includes(n.status ?? '')
        ? `This bet is ${n.status}: it stays where it ended`
        : toDay(n.started) === null
          ? 'No start date yet: set Started in the inspector'
          : undefined;
      items.push({ label: 'Reschedule…', disabled: why, run: () => reschedule(n.key) });
      if (moveAlone) items.push({ label: 'Move alone…', disabled: why, run: () => moveAlone(n.key) });
    }
    if (n.type === 'bet') {
      items.push({
        label: 'New sequel bet',
        disabled: sequel ? 'This bet already has a next sequel' : undefined,
        run: asking({ kind: 'bet', heading: 'New sequel bet', serves: [], sequelOf: n.key }),
      });
    }
    if (n.type === 'bet' || n.type === 'milestone' || n.type === 'fixed-point') {
      items.push({ label: 'New bet serving this', run: asking({ kind: 'bet', heading: 'New bet serving this', serves: [n.key] }) });
      items.push({ label: 'Add assumption', run: asking({ kind: 'assumption', heading: 'Add assumption', dependents: [n.key] }) });
    }
    if (n.type === 'bet') {
      const why = !sequelNode
        ? 'No next sequel to activate'
        : n.status === 'killed' || n.status === 'won'
          ? `This bet is already ${n.status}`
          : sequelNode.status !== 'dormant'
            ? `${sequelNode.id ?? sequelNode.basename} is not dormant`
            : undefined;
      items.push({
        label: 'Kill → activate next',
        disabled: why,
        danger: true,
        confirm: sequelNode ? `Kill ${n.id ?? n.basename} and activate ${sequelNode.id ?? sequelNode.basename}?` : undefined,
        run: () => void perform({ kind: 'kill-activate-next', key: n.key }),
      });
    }
    if (n.type === 'assumption') {
      items.push({
        label: 'Mark falsified',
        disabled: n.status === 'falsified' ? 'Already falsified' : undefined,
        run: () => void perform({ kind: 'falsify', key: n.key }),
      });
    }
  }
  if (onOpenNote) {
    items.push({ label: 'Open note', run: () => onOpenNote(n.path, false) });
    if (!phone) items.push({ label: 'Open in split', run: () => onOpenNote(n.path, true) });
  }
  return items;
}

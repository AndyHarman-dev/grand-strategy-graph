import { StrictMode, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Intent } from '../core/edits';
import type { GraphState } from '../core/graph-session';
import type { GsOp, GsPosition } from '../core/gsmap';
import type { EditOutcome } from '../core/perform';
import type { Graph } from '../core/schema';
import { StrategyGraph } from './StrategyGraph';
import { StrategyTimeline } from './StrategyTimeline';

/** What the graph tab shows (T4): the graph, or the same notes on a timeline. */
export type StrategyViewKind = 'graph' | 'timeline';

export interface GraphHost {
  /** Positions dragged on the graph, by note id. Returns false when they can't be saved. */
  move(updates: Record<string, GsPosition>): boolean;
  /** Change a free card, frame or link (Phase 7). Returns false when the `.gsmap` can't be written. */
  editMap?(op: GsOp): boolean;
  /** Forget every saved position, so the whole graph is laid out automatically again. Returns false when that can't be saved. */
  resetPositions(): boolean;
  openNote?(path: string, newTab: boolean): void;
  /** The pointer entered a note's node: show its preview (Obsidian's page preview). */
  hoverNote?(event: MouseEvent, el: HTMLElement, path: string): void;
  /** Perform an edit asked for on the graph (Phase 6). Absent: the graph is read-only. */
  edit?(intent: Intent): Promise<EditOutcome>;
  /** A note's text, for the inspector's fields. */
  readNote?(path: string): Promise<string>;
  /** Render a note like Obsidian does into `el`, for the inspector. Returns the cleanup. Absent: the inspector shows the text. */
  renderNote?(el: HTMLElement, path: string): () => void;
  /** Today as `YYYY-MM-DD` (the overdue smell). Defaults to the browser's local date. */
  today?(): string;
  /** Ask for a note (Obsidian's note picker) and call back with its path: "Add note card…". */
  pickNote?(onPick: (path: string) => void): void;
  /** The notes a drag dropped on the graph carries (from the file explorer), by path; empty when none. */
  droppedNotes?(event: DragEvent): string[];
  /** The phone layout (D22): `Platform.isPhone` in Obsidian, `?phone=1` on the dev page. Tablets keep the desktop layout. */
  phone?: boolean;
  /** Which view the tab opened on last time on this device (T4). Absent: the graph, and no switch is offered. */
  view?(): StrategyViewKind;
  /** The switch was used: remember it on this device (never in `.gsmap`). */
  setView?(view: StrategyViewKind): void;
}

export interface MountedGraph {
  render(state: GraphState, reveal?: { key: string; nonce: number } | null): void;
  /** Show the graph or the timeline, as the switch does. */
  setView(view: StrategyViewKind): void;
  unmount(): void;
}

export interface MountOptions {
  /** Replaces the automatic layout (ELK). The dev page uses it to show a failing layout. */
  autoLayout?: (graph: Graph) => Promise<Record<string, GsPosition>>;
}

/** Mount the graph into an element. The Obsidian view and the dev page both use this. */
export function mountGraph(el: HTMLElement, host: GraphHost, options: MountOptions = {}): MountedGraph {
  const root = createRoot(el);
  const onMove = (updates: Record<string, GsPosition>) => void host.move(updates);
  const onResetPositions = () => void host.resetPositions();
  const onOpenNote = host.openNote?.bind(host);
  const onHoverNote = host.hoverNote?.bind(host);
  const onEdit = host.edit?.bind(host);
  const onEditMap = host.editMap?.bind(host);
  const readNote = host.readNote?.bind(host);
  const renderNote = host.renderNote?.bind(host);
  const pickNote = host.pickNote?.bind(host);
  const droppedNotes = host.droppedNotes?.bind(host);
  let last: { state: GraphState; reveal: { key: string; nonce: number } | null } | null = null;
  let requested: { view: StrategyViewKind; nonce: number } | null = null;
  // The switch exists where the host remembers it: buttons in the toolbar on a desktop, an item under ⋯ on a phone (T5).
  const switchable = host.view !== undefined;
  const phone = host.phone === true;
  const initialView: StrategyViewKind = switchable ? host.view!() : 'graph';
  const onView = (view: StrategyViewKind) => host.setView?.(view);
  const draw = () => {
    if (!last) return;
    const { state, reveal } = last;
    if (!state.graph) {
      root.render(<div className="gs-graph gs-graph-loading">Reading the strategy notes…</div>);
      return;
    }
    const graph = state.graph;
    root.render(
      <StrictMode>
        <StrategyView
          initial={initialView}
          requested={requested}
          switchable={switchable}
          onView={onView}
          phone={phone}
          graph={(toggle, switchTo) => (
            <StrategyGraph
              graph={graph}
              positions={state.map?.positions ?? EMPTY}
              viewport={state.map?.viewport}
              onMove={state.map ? onMove : null}
              onResetPositions={state.map ? onResetPositions : null}
              onOpenNote={onOpenNote}
              onHoverNote={onHoverNote}
              onEdit={onEdit}
              cards={state.map?.cards}
              frames={state.map?.frames}
              links={state.map?.links}
              onEditMap={state.map ? onEditMap : null}
              readNote={readNote}
              renderNote={renderNote}
              pickNote={pickNote}
              droppedNotes={droppedNotes}
              today={host.today?.()}
              reveal={reveal}
              notices={state.notices}
              autoLayout={options.autoLayout}
              phone={phone}
              viewToggle={toggle}
              onShowTimeline={switchTo ? () => switchTo('timeline') : undefined}
            />
          )}
          timeline={(toggle, switchTo) => (
            <StrategyTimeline
              graph={graph}
              today={host.today?.()}
              onEdit={onEdit}
              onOpenNote={onOpenNote}
              onHoverNote={onHoverNote}
              readNote={readNote}
              renderNote={renderNote}
              reveal={reveal}
              viewToggle={toggle}
              phone={phone}
              onShowGraph={switchTo ? () => switchTo('graph') : undefined}
            />
          )}
        />
      </StrictMode>
    );
  };
  return {
    render(state, reveal = null) {
      last = { state, reveal };
      draw();
    },
    setView(view) {
      requested = { view, nonce: (requested?.nonce ?? 0) + 1 };
      draw();
    },
    unmount() {
      root.unmount();
    },
  };
}

/** The graph or the timeline, with the switch between them handed to whichever shows (it draws it in its toolbar). */
function StrategyView({
  initial,
  requested,
  switchable,
  phone,
  onView,
  graph,
  timeline,
}: {
  initial: StrategyViewKind;
  requested: { view: StrategyViewKind; nonce: number } | null;
  switchable: boolean;
  phone: boolean;
  onView: (view: StrategyViewKind) => void;
  /** The view, given the toolbar's switch (desktop) and a way to switch (null when the host can't remember the choice). */
  graph: (toggle: ReactNode, switchTo: ((view: StrategyViewKind) => void) | null) => ReactNode;
  timeline: (toggle: ReactNode, switchTo: ((view: StrategyViewKind) => void) | null) => ReactNode;
}) {
  const [view, setView] = useState<StrategyViewKind>(initial);
  const [seen, setSeen] = useState<number | null>(null);
  if (requested && requested.nonce !== seen) {
    setSeen(requested.nonce);
    if (requested.view !== view) setView(requested.view);
  }
  const choose = (next: StrategyViewKind) => {
    if (next === view) return;
    setView(next);
    onView(next);
  };
  const toggle = switchable && !phone ? <ViewToggle view={view} onChange={choose} /> : null;
  const switchTo = switchable ? choose : null;
  return <>{view === 'timeline' && switchable ? timeline(toggle, switchTo) : graph(toggle, switchTo)}</>;
}

/** Graph | Timeline (T4). */
function ViewToggle({ view, onChange }: { view: StrategyViewKind; onChange: (view: StrategyViewKind) => void }) {
  return (
    <div className="gs-view-toggle" role="group" aria-label="View">
      {(['graph', 'timeline'] as const).map((kind) => (
        <button key={kind} className="gs-toolbar-button" aria-pressed={view === kind} onClick={() => onChange(kind)}>
          {kind === 'graph' ? 'Graph' : 'Timeline'}
        </button>
      ))}
    </div>
  );
}

const EMPTY: Record<string, GsPosition> = {};

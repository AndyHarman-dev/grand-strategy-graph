import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { cascade, isCascadeError } from '../core/cascade';
import { formatDelta, formatDuration, fromDay } from '../core/duration';
import type { Intent } from '../core/edits';
import type { EditOutcome } from '../core/perform';
import { reviewWalk, type WalkStep } from '../core/review-walk';
import { parseScheduleLog, type ScheduleEntry } from '../core/schedule-log';
import type { Graph, GraphNode } from '../core/schema';
import { findSmells, type Smell } from '../core/smells';
import { buildTimeline, type Timeline, type TimelineBet } from '../core/timeline';
import { PopupMenu, QuickCreate, Toast, type MenuItem, type QuickCreateKind } from './GraphMenus';
import { Inspector } from './Inspector';
import { localToday, titleOf } from './model';
import { noteMenuItems } from './note-menu';
import { RescheduleDialog } from './Reschedule';
import { ReviewWalk, SmellsPanel } from './ReviewPanels';
import {
  BAND_HEAD_H,
  BAND_PAD,
  BAR_H,
  END_HANDLE_PX,
  RULER_H,
  ROW_H,
  ZOOM_PRESETS,
  barGeometry,
  fitView,
  layoutRows,
  linkPath,
  panToDay,
  pinnedContextX,
  snap,
  snapUnit,
  ticks,
  xOf,
  zoomAround,
  zoomTo,
  type TimelineView,
} from './timeline-model';

export interface StrategyTimelineProps {
  graph: Graph;
  /** Today as `YYYY-MM-DD`: the today line (T10) and the smells. Defaults to the local date. */
  today?: string;
  /** Perform an edit. Absent: read-only (nothing drags, no menu edits). */
  onEdit?: (intent: Intent) => Promise<EditOutcome>;
  onOpenNote?: (path: string, newTab: boolean) => void;
  onHoverNote?: (event: MouseEvent, el: HTMLElement, path: string) => void;
  readNote?: (path: string) => Promise<string>;
  renderNote?: (el: HTMLElement, path: string) => () => void;
  /** Pan to and select this note; a new `nonce` repeats the request. */
  reveal?: { key: string; nonce: number } | null;
  /** The Graph | Timeline switch, drawn first in the toolbar. */
  viewToggle?: ReactNode;
}

/** A drag under way: the bar, what part of it, and how far it has moved (snapped days). */
interface Drag {
  key: string;
  part: 'move' | 'end';
  deltaStart: number;
  deltaEstimate: number;
  alone: boolean;
}

const DRAG_THRESHOLD = 3;
const idOf = (n: GraphNode) => n.id ?? n.basename;
const textWidth = (text: string) => text.length * 6.6;

/**
 * The strategy as a timeline (plan `2026-12-06-strategy-timeline.md`, T4): bands per route, bars per bet, milestones
 * and fixed points in the band headers, finish → start links, assumption markers and the today line. Its own SVG
 * renderer (T12) over the pure layout in `timeline-model.ts`. It never writes `.gsmap`: only reschedules, through
 * `onEdit`, which the notes then show.
 *
 * Desktop gestures: scroll pans (both ways), Ctrl/⌘+scroll zooms time only, dragging empty space pans. Dragging a bar
 * reschedules it with what follows it (Ctrl/⌘ while dragging: alone); its last pixels change the estimate. A click
 * selects (the inspector), a double-click opens the note, a right-click the note's menu.
 */
export function StrategyTimeline({ graph, today: todayProp, onEdit, onOpenNote, onHoverNote, readNote, renderNote, reveal, viewToggle }: StrategyTimelineProps) {
  const today = todayProp ?? localToday();
  // Finished and extended bets' logs say when they ended and what the deadline was before (T15): read them
  // from the notes, and draw with the fallbacks until they are in.
  const [logs, setLogs] = useState<ReadonlyMap<string, readonly ScheduleEntry[]> | undefined>(undefined);
  useEffect(() => {
    if (!readNote) return;
    let live = true;
    const wanted = graph.nodes.filter((n) => n.type === 'bet' && LOGGED_STATUSES.has(n.status ?? ''));
    void Promise.all(wanted.map((n) => readNote(n.path).then((text) => [n.key, parseScheduleLog(text)] as const, () => null))).then((read) => {
      if (!live) return;
      const next = new Map(read.filter((r) => r !== null));
      setLogs((was) => (was && sameLogs(was, next) ? was : next));
    });
    return () => {
      live = false;
    };
  }, [graph, readNote]);
  const timeline = useMemo(() => buildTimeline(graph, { today, logs }), [graph, today, logs]);
  const smells = useMemo(() => findSmells(graph, { today }), [graph, today]);
  const smellsByNode = useMemo(() => {
    const by = new Map<string, Smell[]>();
    for (const s of smells) by.set(s.node, [...(by.get(s.node) ?? []), s]);
    return by;
  }, [smells]);
  const nodeOf = useCallback((key: string) => graph.nodes.find((n) => n.key === key), [graph]);

  // ---- editing and the toast with Undo (T13)
  const [outcome, setOutcome] = useState<(EditOutcome & { id: number }) | null>(null);
  const outcomeId = useRef(0);
  const perform = useMemo(() => {
    if (!onEdit) return null;
    return async (intent: Intent): Promise<EditOutcome> => {
      const result = await onEdit(intent).catch((error: unknown): EditOutcome => ({ ok: false, message: error instanceof Error ? error.message : String(error) }));
      setOutcome({ ...result, id: ++outcomeId.current });
      return result;
    };
  }, [onEdit]);
  const dismissOutcome = useCallback(() => setOutcome(null), []);
  const undo = outcome?.ok && outcome.undo && perform ? { label: 'Undo', run: () => void perform({ kind: 'restore-schedule', values: outcome.undo! }) } : null;

  // ---- the view
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<TimelineView | null>(null);
  const rows = useMemo(() => layoutRows(timeline, (key) => titleOf(nodeOf(key)!)), [timeline, nodeOf]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      if (!width || !height) return;
      setView((v) => (v ? { ...v, width, height } : fitView(timeline, width, height)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // The first fit is from the first timeline; later ones keep the user's view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const clampScroll = useCallback((v: TimelineView) => ({ ...v, scrollY: Math.min(Math.max(0, v.scrollY), Math.max(0, rows.height - (v.height - RULER_H) + 40)) }), [rows.height]);

  // Scroll pans, Ctrl/⌘+scroll zooms time around the pointer. React's wheel listener is passive, so this one is the DOM's.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest('.gs-tl-overlay, .gs-toast')) return;
      event.preventDefault();
      const left = el.getBoundingClientRect().left;
      setView((v) => {
        if (!v) return v;
        if (event.ctrlKey || event.metaKey) return zoomAround(v, Math.exp(-event.deltaY * 0.002), event.clientX - left);
        const dx = event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX;
        const dy = event.shiftKey && !event.deltaX ? 0 : event.deltaY;
        return clampScroll({ ...v, x0: v.x0 + dx / v.pxPerDay, scrollY: v.scrollY + dy });
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [clampScroll]);

  // ---- selection, menu, dialogs, walk
  const [selected, setSelected] = useState<string | null>(null);
  const [closedKey, setClosedKey] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; label: string; items: MenuItem[] } | null>(null);
  const [create, setCreate] = useState<{ request: QuickCreateKind; anchor: string } | null>(null);
  const [rescheduling, setRescheduling] = useState<string | null>(null);
  const [dialogPreview, setDialogPreview] = useState<Timeline | null>(null);
  const [walkKey, setWalkKey] = useState<string | null>(null);
  const select = useCallback((key: string | null) => {
    setSelected(key);
    setClosedKey(null);
  }, []);

  /** Pan so a note shows (a bar, a milestone, a fixed point's band, an assumption's host bar) and select it. */
  const focus = useCallback(
    (key: string): boolean => {
      const node = nodeOf(key);
      if (!node) return false;
      let day: number | null = null;
      let y: number | null = null;
      const bar = timeline.bets.get(key) ?? timeline.bets.get(timeline.assumptions.find((a) => a.key === key)?.bet ?? '');
      const milestone = timeline.milestones.get(key);
      if (bar) [day, y] = [bar.start, rows.rowTop.get(bar.key) ?? null];
      else if (milestone) [day, y] = [milestone.date, rows.bands.find((b) => b.key === milestone.band)?.top ?? null];
      else if (node.type === 'fixed-point') y = rows.bands.find((b) => b.key === key)?.top ?? null;
      setView((v) => {
        if (!v) return v;
        let next = v;
        if (day !== null) {
          const x = xOf(day, v);
          if (x < 40 || x > v.width - 120) next = panToDay(next, day);
        }
        if (y !== null) {
          const top = y - next.scrollY;
          if (top < 0 || top > next.height - RULER_H - ROW_H * 2) next = clampScroll({ ...next, scrollY: y - 20 });
        }
        return next;
      });
      select(key);
      return true;
    },
    [nodeOf, timeline, rows, clampScroll, select]
  );
  const lastReveal = useRef<number | null>(null);
  useEffect(() => {
    if (!reveal || !view || lastReveal.current === reveal.nonce) return;
    lastReveal.current = reveal.nonce;
    focus(reveal.key);
  }, [reveal, view, focus]);
  const stepWalk = useCallback(
    (step: WalkStep) => {
      setWalkKey(step.id);
      focus(step.node);
    },
    [focus]
  );
  const startWalk = useCallback(() => {
    const first = reviewWalk(graph)[0];
    if (!first) return setWalkKey('');
    stepWalk(first);
  }, [graph, stepWalk]);

  // ---- dragging a bar (reschedule) and panning
  const [drag, setDrag] = useState<Drag | null>(null);
  const gesture = useRef<
    | { kind: 'pan'; x: number; y: number; from: TimelineView; moved: boolean }
    | { kind: 'bar'; key: string; part: 'move' | 'end'; x: number; y: number; moved: boolean; draggable: boolean }
    | null
  >(null);
  const dragPreview = useMemo(() => {
    if (!drag || (drag.deltaStart === 0 && drag.deltaEstimate === 0)) return null;
    const result = cascade(graph, timeline, { key: drag.key, deltaStart: drag.deltaStart, deltaEstimate: drag.deltaEstimate, alone: drag.alone }, today);
    return isCascadeError(result) ? null : result;
  }, [drag, graph, timeline, today]);
  const shown = dragPreview?.preview ?? dialogPreview ?? timeline;
  // An outside label stops before the next bar in its row (rows are shared by bars that don't overlap).
  const nextInRow = useMemo(() => {
    const byRow = new Map<number, TimelineBet[]>();
    for (const bar of shown.bets.values()) {
      const top = rows.rowTop.get(bar.key);
      if (top !== undefined) byRow.set(top, [...(byRow.get(top) ?? []), bar]);
    }
    const next = new Map<string, number>();
    for (const bars of byRow.values()) {
      bars.sort((p, q) => p.start - q.start);
      for (let i = 0; i + 1 < bars.length; i++) next.set(bars[i].key, bars[i + 1].start);
    }
    return next;
  }, [shown, rows]);
  const moved = useMemo(() => {
    const keys = new Set<string>();
    if (shown === timeline) return keys;
    for (const [key, bar] of shown.bets) {
      const was = timeline.bets.get(key);
      if (was && (was.start !== bar.start || was.plannedEnd !== bar.plannedEnd)) keys.add(key);
    }
    return keys;
  }, [shown, timeline]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || !view) return;
      const target = event.target as Element;
      if (target.closest('.gs-tl-overlay, .gs-toast')) return;
      setMenu(null);
      (event.currentTarget as HTMLElement).focus({ preventScroll: true });
      const barEl = target.closest<SVGGElement>('[data-bar]');
      if (barEl) {
        const key = barEl.dataset.bar!;
        const bar = timeline.bets.get(key);
        const draggable = !!perform && !!bar && !bar.locked && !bar.unscheduled;
        gesture.current = { kind: 'bar', key, part: target.closest('[data-part=end]') ? 'end' : 'move', x: event.clientX, y: event.clientY, moved: false, draggable };
      } else {
        gesture.current = { kind: 'pan', x: event.clientX, y: event.clientY, from: view, moved: false };
      }
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [view, timeline, perform]
  );
  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const g = gesture.current;
      if (!g || !view) return;
      const [dx, dy] = [event.clientX - g.x, event.clientY - g.y];
      if (!g.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      g.moved = true;
      if (g.kind === 'pan') {
        setView(clampScroll({ ...g.from, x0: g.from.x0 - dx / g.from.pxPerDay, scrollY: g.from.scrollY - dy }));
        return;
      }
      if (!g.draggable) return;
      const days = snap(dx / view.pxPerDay, snapUnit(view.pxPerDay));
      const bar = timeline.bets.get(g.key)!;
      const alone = event.ctrlKey || event.metaKey;
      setDrag(g.part === 'end' ? { key: g.key, part: 'end', deltaStart: 0, deltaEstimate: Math.max(days, 1 - bar.estimate), alone } : { key: g.key, part: 'move', deltaStart: days, deltaEstimate: 0, alone });
    },
    [view, timeline, clampScroll]
  );
  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const g = gesture.current;
      gesture.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      if (!g) return;
      if (!g.moved) {
        select(g.kind === 'bar' ? g.key : null);
        return;
      }
      if (g.kind !== 'bar' || !drag) return;
      setDrag(null);
      if ((drag.deltaStart || drag.deltaEstimate) && perform) {
        void perform({ kind: 'reschedule', key: drag.key, deltaStart: drag.deltaStart, deltaEstimate: drag.deltaEstimate, alone: drag.alone });
      }
    },
    [drag, perform, select]
  );
  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
      if ((event.target as HTMLElement).closest('input, textarea, select')) return;
      if (event.key === 'Escape') {
        if (drag) {
          gesture.current = null;
          setDrag(null);
        } else select(null);
        setMenu(null);
      }
    },
    [drag, select]
  );
  const openMenu = useCallback(
    (event: ReactMouseEvent, key: string) => {
      event.preventDefault();
      const node = nodeOf(key);
      const rect = box.current?.getBoundingClientRect();
      if (!node || !rect) return;
      select(key);
      const items = noteMenuItems(node, {
        graph,
        perform,
        onOpenNote,
        ask: (request, anchor) => setCreate({ request, anchor }),
        reschedule: (k) => {
          setCreate(null);
          setRescheduling(k);
        },
      });
      if (items.length) setMenu({ at: { x: event.clientX - rect.left, y: event.clientY - rect.top }, label: `Actions for ${idOf(node)}`, items });
    },
    [nodeOf, graph, perform, onOpenNote, select]
  );

  const inspected = walkKey === null && selected !== null && selected !== closedKey ? nodeOf(selected) ?? null : null;

  return (
    <div className="gs-graph gs-timeline" tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="gs-tl-toolbar gs-toolbar">
        {viewToggle}
        <SmellsPanel graph={graph} smells={smells} onFocus={focus} />
        <button className="gs-toolbar-button" onClick={() => (walkKey === null ? startWalk() : setWalkKey(null))} aria-pressed={walkKey !== null}>
          Review walk
        </button>
        <div className="gs-tl-zoom" role="group" aria-label="Zoom">
          {ZOOM_PRESETS.map((preset) => (
            <button
              key={preset.label}
              className="gs-toolbar-button"
              aria-pressed={!!view && Math.abs(view.pxPerDay / preset.pxPerDay - 1) < 0.01}
              onClick={() => setView((v) => (v ? zoomTo(v, preset.pxPerDay) : v))}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <button className="gs-toolbar-button" onClick={() => setView((v) => (v ? panToDay(v, timeline.today) : v))}>
          Today
        </button>
      </div>
      <div
        className={`gs-tl-canvas${drag ? ' is-dragging' : ''}`}
        ref={box}
        tabIndex={-1}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onContextMenu={(event) => event.preventDefault()}
      >
        {view && (
          <svg className="gs-tl-svg" width={view.width} height={view.height} role="img" aria-label="Strategy timeline">
            <defs>
              <pattern id="gs-tl-hatch-overrun" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="6" height="6" className="gs-tl-hatch-bg gs-tl-hatch-bg--overrun" />
                <line x1="0" y1="0" x2="0" y2="6" className="gs-tl-hatch-line gs-tl-hatch-line--overrun" />
              </pattern>
              <pattern id="gs-tl-hatch-late" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="6" height="6" className="gs-tl-hatch-bg gs-tl-hatch-bg--late" />
                <line x1="0" y1="0" x2="0" y2="6" className="gs-tl-hatch-line gs-tl-hatch-line--late" />
              </pattern>
              <marker id="gs-tl-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L8,4 L0,8 z" className="gs-tl-arrowhead" />
              </marker>
              <marker id="gs-tl-arrow-bad" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L8,4 L0,8 z" className="gs-tl-arrowhead is-flagged" />
              </marker>
            </defs>
            <g transform={`translate(0, ${RULER_H - view.scrollY})`}>
              <Bands timeline={shown} rows={rows} view={view} nodeOf={nodeOf} selected={selected} onSelect={select} onMenu={openMenu} />
              <Links timeline={shown} rows={rows} view={view} />
              {[...moved].map((key) => {
                const was = timeline.bets.get(key)!;
                const geo = barGeometry(was, rows.rowTop.get(key)!, view, timeline.today);
                return <rect key={`ghost:${key}`} className="gs-tl-ghost" data-ghost={key} x={geo.x} y={geo.y} width={geo.w} height={BAR_H} rx={4} />;
              })}
              {[...shown.bets.values()].map((bar) => (
                <Bar
                  key={bar.key}
                  bar={bar}
                  nextStart={nextInRow.get(bar.key) ?? null}
                  top={rows.rowTop.get(bar.key)!}
                  view={view}
                  today={timeline.today}
                  selected={selected === bar.key}
                  moved={moved.has(bar.key)}
                  draggable={!!perform && !bar.locked && !bar.unscheduled}
                  flagged={shown.links.some((l) => l.to === bar.key && l.flagged)}
                  smells={smellsByNode.get(bar.key) ?? []}
                  onOpen={onOpenNote}
                  onHover={onHoverNote}
                  onMenu={openMenu}
                />
              ))}
              {shown.assumptions.map((a) => {
                const bar = shown.bets.get(a.bet);
                const top = rows.rowTop.get(a.bet);
                if (!bar || top === undefined) return null;
                const [x, y] = [xOf(a.day, view), top + ROW_H / 2];
                const node = nodeOf(a.key);
                return (
                  <path
                    key={`${a.key}@${a.bet}`}
                    className={`gs-tl-assumption gs-status--${a.status ?? 'none'}${selected === a.key ? ' is-selected' : ''}`}
                    data-assumption={a.key}
                    d={`M${x},${y - 7} L${x + 7},${y} L${x},${y + 7} L${x - 7},${y} z`}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => select(a.key)}
                    onDoubleClick={() => node && onOpenNote?.(node.path, false)}
                    onContextMenu={(event) => openMenu(event, a.key)}
                  >
                    <title>{node ? `${idOf(node)} ${titleOf(node)} · verify by ${fromDay(a.day)} · ${a.status ?? ''}` : a.key}</title>
                  </path>
                );
              })}
            </g>
            <line className="gs-tl-today" x1={xOf(timeline.today, view)} x2={xOf(timeline.today, view)} y1={RULER_H} y2={view.height} />
            <Ruler view={view} today={timeline.today} />
          </svg>
        )}
        {drag && dragPreview && (
          <div className="gs-tl-drag-hint gs-tl-overlay" role="status">
            {drag.part === 'end'
              ? `Estimate ${formatDuration(timeline.bets.get(drag.key)!.estimate)} → ${formatDuration(timeline.bets.get(drag.key)!.estimate + drag.deltaEstimate)}`
              : `${formatDelta(drag.deltaStart)}${drag.alone ? ' alone' : ''}`}
            {dragPreview.moves.length > 1 && ` · ${dragPreview.moves.length} notes`}
            {dragPreview.newSmells.length > 0 && <span className="gs-tl-drag-smell"> · {dragPreview.newSmells.length} new smell{dragPreview.newSmells.length > 1 ? 's' : ''}</span>}
          </div>
        )}
        {inspected && (
          <div className="gs-inspector-panel gs-tl-overlay">
            <Inspector graph={graph} node={inspected} perform={perform} readNote={readNote} renderNote={renderNote} onOpenNote={onOpenNote} onClose={() => setClosedKey(inspected.key)} />
          </div>
        )}
        {menu && (
          <div className="gs-tl-overlay">
            <PopupMenu at={menu.at} items={menu.items} label={menu.label} onClose={() => setMenu(null)} />
          </div>
        )}
        {(create || rescheduling || walkKey !== null) && (
          <div className="gs-tl-bottom gs-tl-overlay">
            {create && perform && (
              <QuickCreate request={create.request} anchor={nodeOf(create.anchor)} perform={perform} today={today} onClose={() => setCreate(null)} />
            )}
            {rescheduling && perform && !create && (
              <RescheduleDialog graph={graph} bet={rescheduling} today={today} logs={logs} perform={perform} onClose={() => setRescheduling(null)} onPreview={setDialogPreview} />
            )}
            {walkKey !== null && !create && !rescheduling && <ReviewWalk graph={graph} smells={smells} current={walkKey} onStep={stepWalk} onClose={() => setWalkKey(null)} />}
          </div>
        )}
        <Toast outcome={outcome} onDone={dismissOutcome} action={undo} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ pieces

function Ruler({ view, today }: { view: TimelineView; today: number }) {
  const { units, context } = ticks(view);
  const todayX = xOf(today, view);
  return (
    <g className="gs-tl-ruler">
      <rect className="gs-tl-ruler-bg" x={0} y={0} width={view.width} height={RULER_H} />
      {context.map((t, i) => (
        <g key={`c${t.day}`}>
          <line className="gs-tl-tick gs-tl-tick--context" x1={t.x} x2={t.x} y1={0} y2={RULER_H} />
          <text className="gs-tl-ruler-context" x={pinnedContextX(t, context[i + 1])} y={15}>
            {t.label}
          </text>
        </g>
      ))}
      {units.map((t) => (
        <g key={`u${t.day}`}>
          <line className="gs-tl-tick" x1={t.x} x2={t.x} y1={22} y2={RULER_H} />
          <text className="gs-tl-ruler-unit" x={t.x + 3} y={37}>
            {t.label}
          </text>
        </g>
      ))}
      <line className="gs-tl-ruler-edge" x1={0} x2={view.width} y1={RULER_H} y2={RULER_H} />
      {/* In the context row, where it rarely meets a label (the unit row is full of them); the line runs on down. */}
      <line className="gs-tl-today" x1={todayX} x2={todayX} y1={4} y2={RULER_H} />
      <text className="gs-tl-today-label" x={todayX + 4} y={15}>
        Today
      </text>
    </g>
  );
}

function Bands({
  timeline,
  rows,
  view,
  nodeOf,
  selected,
  onSelect,
  onMenu,
}: {
  timeline: Timeline;
  rows: ReturnType<typeof layoutRows>;
  view: TimelineView;
  nodeOf: (key: string) => GraphNode | undefined;
  selected: string | null;
  onSelect: (key: string) => void;
  onMenu: (event: ReactMouseEvent, key: string) => void;
}) {
  return (
    <>
      {rows.bands.map((band, i) => {
        const data = timeline.bands.find((b) => b.key === band.key);
        const chipText = band.chip ? `◎ ${band.chip}` : null;
        const chipW = chipText ? textWidth(chipText) + 16 : 0;
        const labelW = textWidth(band.label) + 16;
        return (
          <g key={band.key || 'no-route'} className="gs-tl-band" data-band={band.key || 'none'}>
            <rect className={`gs-tl-band-bg${i % 2 ? ' is-odd' : ''}`} x={0} y={band.top} width={view.width} height={band.height} />
            <line className="gs-tl-band-edge" x1={0} x2={view.width} y1={band.top} y2={band.top} />
            {(data?.milestones ?? []).map((key) => {
              const m = timeline.milestones.get(key);
              const node = nodeOf(key);
              if (!m || !node) return null;
              const x = xOf(m.date, view);
              const y = band.top + BAND_HEAD_H / 2;
              return (
                <g
                  key={key}
                  className={`gs-tl-milestone gs-status--${node.status ?? 'open'}${m.dateSource === 'undated' ? ' is-undated' : ''}${selected === key ? ' is-selected' : ''}`}
                  data-milestone={key}
                  data-date={fromDay(m.date)}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => onSelect(key)}
                  onContextMenu={(event) => onMenu(event, key)}
                >
                  <line className="gs-tl-guide" x1={x} x2={x} y1={band.top + BAND_HEAD_H - 4} y2={band.top + band.height - BAND_PAD} />
                  <path className="gs-tl-diamond" d={`M${x},${y - 7} L${x + 7},${y} L${x},${y + 7} L${x - 7},${y} z`} />
                  <text className="gs-tl-milestone-label" x={x + 11} y={y + 4}>
                    {idOf(node)} {titleOf(node)}
                  </text>
                  <title>{`${idOf(node)} ${titleOf(node)} · ${m.dateSource === 'undated' ? 'no date yet' : fromDay(m.date)}${m.dateSource === 'target' ? ' (target)' : ''}`}</title>
                </g>
              );
            })}
            <g className="gs-tl-band-label">
              <rect className="gs-tl-label-bg" x={4} y={band.top + 5} width={labelW} height={BAND_HEAD_H - 10} rx={4} />
              <text x={12} y={band.top + BAND_HEAD_H / 2 + 4}>
                {band.label}
              </text>
            </g>
            {chipText && (
              <g
                className={`gs-tl-chip gs-kind--fixed-point${selected === band.key ? ' is-selected' : ''}`}
                data-chip={band.key}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => onSelect(band.key)}
                onContextMenu={(event) => onMenu(event, band.key)}
              >
                <rect x={view.width - chipW - 8} y={band.top + 5} width={chipW} height={BAND_HEAD_H - 10} rx={(BAND_HEAD_H - 10) / 2} />
                <text x={view.width - chipW} y={band.top + BAND_HEAD_H / 2 + 4}>
                  {chipText}
                </text>
                <title>{nodeOf(band.key) ? `${band.chip} ${titleOf(nodeOf(band.key)!)}` : band.chip}</title>
              </g>
            )}
          </g>
        );
      })}
    </>
  );
}

function Links({ timeline, rows, view }: { timeline: Timeline; rows: ReturnType<typeof layoutRows>; view: TimelineView }) {
  const end = (key: string): { x: number; y: number } | null => {
    const bar = timeline.bets.get(key);
    if (bar) return { x: xOf(bar.actualEnd ?? bar.plannedEnd, view), y: rows.rowTop.get(key)! + ROW_H / 2 };
    const m = timeline.milestones.get(key);
    const band = m && rows.bands.find((b) => b.key === m.band);
    return m && band ? { x: xOf(m.date, view), y: band.top + BAND_HEAD_H / 2 } : null;
  };
  const start = (key: string): { x: number; y: number } | null => {
    const bar = timeline.bets.get(key);
    if (bar) return { x: xOf(bar.start, view), y: rows.rowTop.get(key)! + ROW_H / 2 };
    return end(key);
  };
  return (
    <g className="gs-tl-links">
      {timeline.links.map((link) => {
        const [from, to] = [end(link.from), start(link.to)];
        if (!from || !to) return null;
        return (
          <path
            key={link.key}
            className={`gs-tl-link${link.flagged ? ' is-flagged' : ''}`}
            data-link={link.key}
            d={linkPath(from, to)}
            markerEnd={`url(#${link.flagged ? 'gs-tl-arrow-bad' : 'gs-tl-arrow'})`}
          />
        );
      })}
    </g>
  );
}

function Bar({
  bar,
  nextStart,
  top,
  view,
  today,
  selected,
  moved,
  draggable,
  flagged,
  smells,
  onOpen,
  onHover,
  onMenu,
}: {
  bar: TimelineBet;
  /** The start of the next bar in the same row: an outside label is cut off before it. */
  nextStart: number | null;
  top: number;
  view: TimelineView;
  today: number;
  selected: boolean;
  moved: boolean;
  draggable: boolean;
  flagged: boolean;
  smells: readonly Smell[];
  onOpen?: (path: string, newTab: boolean) => void;
  onHover?: (event: MouseEvent, el: HTMLElement, path: string) => void;
  onMenu: (event: ReactMouseEvent, key: string) => void;
}) {
  const geo = barGeometry(bar, top, view, today);
  // Off screen: nothing to draw (a long timeline has many bars), but the bar stays mounted while it is near.
  if (geo.x > view.width + 400 || geo.x + geo.w < -400) return null;
  const node = bar.node;
  const label = `${idOf(node)} ${titleOf(node)}`;
  const clip = `gs-tl-clip-${bar.key.replace(/[^\w-]/g, '_')}`;
  const classes = [
    'gs-tl-bar',
    `gs-status--${node.status ?? 'none'}`,
    bar.unscheduled ? 'is-unscheduled' : '',
    bar.locked ? 'is-locked' : '',
    selected ? 'is-selected' : '',
    moved ? 'is-moved' : '',
    draggable ? 'is-draggable' : '',
  ].filter(Boolean);
  const dates = bar.unscheduled
    ? `no start date: ${formatDuration(bar.estimate)} after what it follows`
    : `${fromDay(bar.start)} → ${fromDay(bar.plannedEnd)} (${formatDuration(bar.estimate)})${bar.deadline !== null ? ` · deadline ${fromDay(bar.deadline)}` : ''}`;
  return (
    <g
      className={classes.join(' ')}
      data-bar={bar.key}
      data-start={fromDay(bar.start)}
      data-end={fromDay(bar.plannedEnd)}
      onDoubleClick={(event) => onOpen?.(node.path, event.metaKey || event.ctrlKey)}
      onContextMenu={(event) => onMenu(event, bar.key)}
      onMouseEnter={(event) => onHover?.(event.nativeEvent, event.currentTarget as unknown as HTMLElement, node.path)}
    >
      <title>{`${label}\n${dates}${smells.length ? '\n' + smells.map((s) => s.message).join('\n') : ''}`}</title>
      <clipPath id={clip}>
        <rect x={geo.x} y={geo.y} width={geo.w} height={BAR_H} rx={4} />
      </clipPath>
      <rect className="gs-tl-bar-body" x={geo.x} y={geo.y} width={geo.w} height={BAR_H} rx={4} />
      <g clipPath={`url(#${clip})`}>
        {geo.elapsedW > 0 && <rect className="gs-tl-bar-elapsed" x={geo.x} y={geo.y} width={geo.elapsedW} height={BAR_H} />}
        {geo.overrun && <rect className="gs-tl-overrun" x={geo.overrun.x} y={geo.y} width={geo.overrun.w} height={BAR_H} fill="url(#gs-tl-hatch-overrun)" />}
        {geo.late && <rect className="gs-tl-late" x={geo.late.x} y={geo.y} width={geo.late.w} height={BAR_H} fill="url(#gs-tl-hatch-late)" />}
        {geo.labelInside && (
          <text className="gs-tl-bar-label" x={geo.labelX} y={geo.y + BAR_H / 2 + 4}>
            {label}
          </text>
        )}
      </g>
      {!geo.labelInside && nextStart !== null && (
        <clipPath id={`${clip}-out`}>
          <rect x={geo.labelX} y={geo.y} width={Math.max(0, xOf(nextStart, view) - geo.labelX - 6)} height={BAR_H} />
        </clipPath>
      )}
      {!geo.labelInside && (
        <text
          className="gs-tl-bar-label is-outside"
          x={geo.labelX}
          y={geo.y + BAR_H / 2 + 4}
          clipPath={nextStart !== null ? `url(#${clip}-out)` : undefined}
        >
          {label}
        </text>
      )}
      {geo.previousDeadlineX !== null && <line className="gs-tl-previous-deadline" x1={geo.previousDeadlineX} x2={geo.previousDeadlineX} y1={geo.y - 3} y2={geo.y + BAR_H + 3} />}
      {geo.deadlineX !== null && (
        <g className="gs-tl-deadline" data-deadline={fromDay(bar.deadline!)}>
          <line x1={geo.deadlineX} x2={geo.deadlineX} y1={geo.y - 4} y2={geo.y + BAR_H + 3} />
          <path d={`M${geo.deadlineX},${geo.y - 4} h7 l-2,3 l2,3 h-7 z`} />
        </g>
      )}
      {flagged && (
        <g className="gs-tl-badge" aria-label="Starts before what it follows ends">
          <circle cx={geo.x} cy={geo.y} r={6} />
          <text x={geo.x} y={geo.y + 3.5}>
            !
          </text>
        </g>
      )}
      {draggable && <rect className="gs-tl-end-handle" data-part="end" x={geo.x + geo.w - END_HANDLE_PX} y={geo.y} width={END_HANDLE_PX} height={BAR_H} />}
    </g>
  );
}


/** The statuses whose log the timeline reads: a won or killed bet's end, an extended bet's earlier deadline. */
const LOGGED_STATUSES = new Set(['won', 'killed', 'extended']);

const sameLogs = (a: ReadonlyMap<string, readonly ScheduleEntry[]>, b: ReadonlyMap<string, readonly ScheduleEntry[]>) =>
  a.size === b.size && [...a].every(([key, entries]) => JSON.stringify(b.get(key)) === JSON.stringify(entries));

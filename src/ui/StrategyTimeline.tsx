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
import type { ScheduleEntry } from '../core/schedule-log';
import { computeStats, readScheduleLogs, type Stats } from '../core/stats';
import type { Graph, GraphNode } from '../core/schema';
import { findSmells, type Smell } from '../core/smells';
import { buildTimeline, type Timeline, type TimelineBet } from '../core/timeline';
import { PopupMenu, QuickCreate, Toast, type MenuItem, type QuickCreateKind } from './GraphMenus';
import { Inspector } from './Inspector';
import { localToday, notePeek, titleOf } from './model';
import { noteMenuItems } from './note-menu';
import { RescheduleDialog } from './Reschedule';
import { ActionSheet, DockCard, Icon, LONG_PRESS_MS, PeekCard, Sheet, usePhoneFrame, type PhoneFrame } from './Phone';
import { StatsBody, StatsPanel } from './Stats';
import { EditScheduleBar, TimelineToolbar } from './TimelinePhone';
import { ReviewWalk, SmellsList, SmellsPanel } from './ReviewPanels';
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
  /** The phone layout (T5, D22): its toolbar, touch gestures, sheets and docked cards. */
  phone?: boolean;
  /** Phone: ⋯ offers "Show graph". */
  onShowGraph?: () => void;
}

/** A phone sheet (T5). Only one is open at a time. */
type TimelineSheet =
  | { kind: 'details'; key: string }
  | { kind: 'actions'; title: string; items: MenuItem[] }
  | { kind: 'confirm'; question: string; label: string; run: () => void }
  | { kind: 'smells' }
  | { kind: 'stats' }
  | { kind: 'reschedule'; key: string; alone: boolean };

/** A drag under way: the bar, what part of it, and how far it has moved (snapped days). */
interface Drag {
  key: string;
  part: 'move' | 'end';
  deltaStart: number;
  deltaEstimate: number;
  alone: boolean;
}

const DRAG_THRESHOLD = 3;
/** A finger moves this far before a touch is a pan (or a drag), not a tap or a long-press. */
const TOUCH_SLOP = 8;
const DOUBLE_TAP_MS = 350;
/** How long after a touch gesture the browser's own click is swallowed (it would land on the sheet's scrim). */
const GHOST_CLICK_MS = 800;
/** The end grip on a phone: a 28 px target (T5). */
const PHONE_END_HANDLE_PX = 28;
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
export function StrategyTimeline({
  graph,
  today: todayProp,
  onEdit,
  onOpenNote,
  onHoverNote,
  readNote,
  renderNote,
  reveal,
  viewToggle,
  phone = false,
  onShowGraph,
}: StrategyTimelineProps) {
  const today = todayProp ?? localToday();
  // Finished and extended bets' logs say when they ended and what the deadline was before (T15): read them
  // from the notes, and draw with the fallbacks until they are in.
  const [logs, setLogs] = useState<ReadonlyMap<string, readonly ScheduleEntry[]> | undefined>(undefined);
  useEffect(() => {
    if (!readNote) return;
    let live = true;
    void readScheduleLogs(graph, readNote).then((next) => {
      if (live) setLogs((was) => (was && sameLogs(was, next) ? was : next));
    });
    return () => {
      live = false;
    };
  }, [graph, readNote]);
  const timeline = useMemo(() => buildTimeline(graph, { today, logs }), [graph, today, logs]);
  const smells = useMemo(() => findSmells(graph, { today }), [graph, today]);
  const stats = useMemo(() => computeStats(graph, logs), [graph, logs]);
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
  const root = useRef<HTMLDivElement>(null);
  const frame = usePhoneFrame(root, phone);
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
  // The last band can scroll up past the bottom edge: further on a phone, where the navbar and docked cards cover it.
  const bottomRoom = phone ? 160 : 40;
  const clampScroll = useCallback(
    (v: TimelineView) => ({ ...v, scrollY: Math.min(Math.max(0, v.scrollY), Math.max(0, rows.height - (v.height - RULER_H) + bottomRoom)) }),
    [rows.height, bottomRoom]
  );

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
  const [sheet, setSheet] = useState<TimelineSheet | null>(null);
  const [editSchedule, setEditSchedule] = useState(false);
  const [moveAlone, setMoveAlone] = useState(false);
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
        // On a phone the docked card or a sheet covers the bottom (portrait) or the right (landscape): keep the note in
        // the free part (`panIntoFree`, as the graph does).
        const free = phone ? freeArea(frame.orientation, v) : { right: v.width - 120, bottom: v.height - RULER_H - ROW_H * 2 };
        if (day !== null) {
          const x = xOf(day, v);
          if (x < 40 || x > free.right) next = panToDay(next, day);
        }
        if (y !== null) {
          const top = y - next.scrollY;
          if (top < 0 || top > free.bottom) next = clampScroll({ ...next, scrollY: y - 20 });
        }
        return next;
      });
      select(key);
      return true;
    },
    [nodeOf, timeline, rows, clampScroll, select, phone, frame.orientation]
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
  /** The last drag set, for the pointer-up: the state can be a move behind when the finger lifts right after one. */
  const lastDrag = useRef<Drag | null>(null);
  /**
   * The gesture under way. A pan remembers the note it started on (a tap selects it); a bar gesture can drag; a pinch
   * (two touches) zooms time only, around the fingers' midpoint.
   */
  const gesture = useRef<
    | { kind: 'pan'; x: number; y: number; from: TimelineView; moved: boolean; key: string | null }
    | { kind: 'bar'; key: string; part: 'move' | 'end'; x: number; y: number; moved: boolean; draggable: boolean }
    | { kind: 'pinch'; from: TimelineView; dist: number; midX: number }
    | null
  >(null);
  /** The phone's openers (defined further down, used by the gestures). */
  const openActionsRef = useRef<(key: string) => void>(() => {});
  const openDetailsRef = useRef<(key: string) => void>(() => {});
  /** The pointers down on the canvas, by id: two make a pinch. */
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The pointer whose long-press fired, until it is lifted. */
  const held = useRef<number | null>(null);
  const lastTap = useRef<{ key: string; at: number } | null>(null);
  const swallowUntil = useRef(0);
  const cancelPress = () => {
    if (press.current) clearTimeout(press.current);
    press.current = null;
  };
  useEffect(() => () => cancelPress(), []);
  // The click the browser sends after a touch that made a gesture (a long-press, a double-tap) is swallowed wherever it
  // lands: it would close the sheet the gesture just opened.
  useEffect(() => {
    const doc = root.current?.ownerDocument;
    if (!phone || !doc) return;
    const click = (event: MouseEvent) => {
      if (Date.now() > swallowUntil.current) return;
      swallowUntil.current = 0;
      event.stopPropagation();
      event.preventDefault();
    };
    doc.addEventListener('click', click, true);
    return () => doc.removeEventListener('click', click, true);
  }, [phone]);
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
      if (!view || (event.pointerType === 'mouse' && event.button !== 0)) return;
      const target = event.target as Element;
      if (target.closest('.gs-tl-overlay, .gs-toast, .gs-dock, .gs-phone-toolbar')) return;
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      event.currentTarget.setPointerCapture(event.pointerId);
      cancelPress();
      lastDrag.current = null;
      if (pointers.current.size >= 2) {
        // A second finger: a pinch, whatever the first one was doing.
        setDrag(null);
        lastDrag.current = null;
        const [a, b] = [...pointers.current.values()];
        const left = event.currentTarget.getBoundingClientRect().left;
        gesture.current = { kind: 'pinch', from: view, dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), midX: (a.x + b.x) / 2 - left };
        return;
      }
      setMenu(null);
      if (!phone) (event.currentTarget as HTMLElement).focus({ preventScroll: true });
      const key = noteKeyAt(target);
      const bar = target.closest('[data-bar]') && key ? timeline.bets.get(key) : undefined;
      // On a phone one finger pans: a bar drags only with Edit schedule on.
      const draggable = !!perform && !!bar && !bar.locked && !bar.unscheduled && (!phone || editSchedule);
      if (bar && (draggable || !phone)) {
        gesture.current = { kind: 'bar', key: bar.key, part: target.closest('[data-part=end]') ? 'end' : 'move', x: event.clientX, y: event.clientY, moved: false, draggable };
      } else {
        gesture.current = { kind: 'pan', x: event.clientX, y: event.clientY, from: view, moved: false, key };
      }
      if (phone && key) {
        const pointer = event.pointerId;
        press.current = setTimeout(() => {
          press.current = null;
          gesture.current = null;
          setDrag(null);
          lastDrag.current = null;
          lastTap.current = null;
          held.current = pointer;
          // Until the finger is up, and a moment after; never for long, should no lift come.
          swallowUntil.current = Date.now() + 10_000;
          openActionsRef.current(key);
        }, LONG_PRESS_MS);
      }
    },
    [view, timeline, perform, phone, editSchedule]
  );
  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!pointers.current.has(event.pointerId)) return;
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const g = gesture.current;
      if (!g || !view) return;
      if (g.kind === 'pinch') {
        const [a, b] = [...pointers.current.values()];
        if (!b) return;
        const left = event.currentTarget.getBoundingClientRect().left;
        const mid = (a.x + b.x) / 2 - left;
        // Time only: the zoom changes, the rows (and the vertical scroll) don't; the midpoint follows the fingers.
        const zoomed = zoomAround(g.from, Math.hypot(a.x - b.x, a.y - b.y) / g.dist, g.midX);
        setView({ ...zoomed, x0: zoomed.x0 - (mid - g.midX) / zoomed.pxPerDay, width: view.width, height: view.height });
        return;
      }
      const [dx, dy] = [event.clientX - g.x, event.clientY - g.y];
      if (!g.moved && Math.hypot(dx, dy) < (event.pointerType === 'mouse' ? DRAG_THRESHOLD : TOUCH_SLOP)) return;
      g.moved = true;
      cancelPress();
      if (g.kind === 'pan') {
        setView(clampScroll({ ...g.from, x0: g.from.x0 - dx / g.from.pxPerDay, scrollY: g.from.scrollY - dy, width: view.width, height: view.height }));
        return;
      }
      if (!g.draggable) return;
      const days = snap(dx / view.pxPerDay, snapUnit(view.pxPerDay));
      const bar = timeline.bets.get(g.key)!;
      const alone = phone ? moveAlone : event.ctrlKey || event.metaKey;
      const next: Drag = g.part === 'end' ? { key: g.key, part: 'end', deltaStart: 0, deltaEstimate: Math.max(days, 1 - bar.estimate), alone } : { key: g.key, part: 'move', deltaStart: days, deltaEstimate: 0, alone };
      lastDrag.current = next;
      setDrag(next);
    },
    [view, timeline, clampScroll, phone, moveAlone]
  );
  /** A tap on a phone: select (the peek card), or open the details on a second tap of the same note. */
  const tap = useCallback(
    (key: string | null) => {
      const now = Date.now();
      const last = lastTap.current;
      if (key && last && last.key === key && now - last.at < DOUBLE_TAP_MS) {
        lastTap.current = null;
        swallowUntil.current = now + GHOST_CLICK_MS;
        openDetailsRef.current(key);
        return;
      }
      lastTap.current = key ? { key, at: now } : null;
      select(key);
    },
    [select]
  );
  const endPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    cancelPress();
    if (held.current === event.pointerId) {
      // The long-press has opened its sheet: the lift ends it, and its click is still to come.
      held.current = null;
      swallowUntil.current = Date.now() + GHOST_CLICK_MS;
      gesture.current = null;
      return null;
    }
    const g = gesture.current;
    // A pinch ends with the first finger up; the one left doesn't pan.
    if (g?.kind === 'pinch' || pointers.current.size > 0) {
      if (g?.kind === 'pinch') gesture.current = null;
      return null;
    }
    gesture.current = null;
    return g;
  };
  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const g = endPointer(event);
      if (!g) return;
      if (!g.moved) {
        if (phone) tap(g.key);
        else select(g.key);
        return;
      }
      const done = lastDrag.current;
      lastDrag.current = null;
      if (g.kind !== 'bar' || !done) return;
      setDrag(null);
      if ((done.deltaStart || done.deltaEstimate) && perform) {
        void perform({ kind: 'reschedule', key: done.key, deltaStart: done.deltaStart, deltaEstimate: done.deltaEstimate, alone: done.alone });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [perform, select, phone, tap]
  );
  /** The browser took the touch over (or the window lost it): nothing is applied. */
  const onPointerCancel = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    endPointer(event);
    gesture.current = null;
    setDrag(null);
    lastDrag.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
      if ((event.target as HTMLElement).closest('input, textarea, select')) return;
      if (event.key === 'Escape') {
        if (drag) {
          gesture.current = null;
          setDrag(null);
          lastDrag.current = null;
        } else select(null);
        setMenu(null);
      }
    },
    [drag, select]
  );
  const openMenu = useCallback(
    (event: ReactMouseEvent, key: string) => {
      event.preventDefault();
      if (phone) return;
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
    [nodeOf, graph, perform, onOpenNote, select, phone]
  );

  // ---- the phone (T5): sheets, the peek card, Edit schedule
  const closeSheet = useCallback(() => setSheet(null), []);
  /** An item that asks first (`confirm`) opens the confirm sheet instead of running. */
  const confirmFirst = (item: MenuItem): MenuItem => (item.confirm ? { ...item, run: () => setSheet({ kind: 'confirm', question: item.confirm!, label: item.label, run: item.run }) } : item);
  const openDetails = useCallback(
    (key: string) => {
      if (!nodeOf(key)) return;
      select(key);
      setCreate(null);
      setSheet({ kind: 'details', key });
    },
    [nodeOf, select]
  );
  openDetailsRef.current = openDetails;
  /** The reschedule sheet, with the bar panned into the part above it, where its preview shows. */
  const openReschedule = useCallback(
    (key: string, alone: boolean) => {
      setCreate(null);
      focus(key);
      setSheet({ kind: 'reschedule', key, alone });
    },
    [focus]
  );
  const openActions = useCallback(
    (key: string) => {
      const node = nodeOf(key);
      if (!node) return;
      select(key);
      const items: MenuItem[] = [
        { label: 'Show details', run: () => openDetails(key) },
        ...noteMenuItems(node, {
          graph,
          perform,
          onOpenNote,
          ask: (request, anchor) => setCreate({ request, anchor }),
          reschedule: (k) => openReschedule(k, false),
          moveAlone: (k) => openReschedule(k, true),
          phone: true,
        }),
      ];
      setSheet({ kind: 'actions', title: `${idOf(node)} ${titleOf(node)}`, items: items.map(confirmFirst) });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodeOf, select, openDetails, graph, perform, onOpenNote, openReschedule]
  );
  openActionsRef.current = openActions;
  const openMore = () =>
    setSheet({
      kind: 'actions',
      title: 'Timeline',
      items: [
        ...(perform ? [{ label: editSchedule ? 'Stop editing schedule' : 'Edit schedule', run: () => setEditSchedule(!editSchedule) }] : []),
        ...(onShowGraph ? [{ label: 'Show graph', run: onShowGraph }] : []),
      ],
    });
  const openZoom = () =>
    setSheet({
      kind: 'actions',
      title: 'Zoom',
      items: [
        ...ZOOM_PRESETS.map((preset) => ({ label: preset.label, run: () => setView((v) => (v ? zoomTo(v, preset.pxPerDay) : v)) })),
        { label: 'Everything', run: () => setView((v) => (v ? fitView(timeline, v.width, v.height) : v)) },
      ],
    });
  const peekNode = phone && selected !== null && sheet === null && walkKey === null && !editSchedule && create === null ? nodeOf(selected) ?? null : null;
  const peek = peekNode ? notePeek(peekNode, titleOf(peekNode), smellsByNode.get(peekNode.key) ?? [], barDates(timeline.bets.get(peekNode.key))) : null;
  const openNoteFromSheet = (path: string) =>
    onOpenNote
      ? () => {
          setSheet(null);
          onOpenNote(path, false);
        }
      : undefined;

  const inspected = !phone && walkKey === null && selected !== null && selected !== closedKey ? nodeOf(selected) ?? null : null;

  return (
    <div
      ref={root}
      className={`gs-graph gs-timeline${phone ? ' gs-graph--phone' : ''}${editSchedule ? ' is-editing-schedule' : ''}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      {phone ? (
        <>
          <div className="gs-inset-probe" aria-hidden="true" />
          <TimelineToolbar
            smells={smells.length}
            walking={walkKey !== null}
            onToday={() => setView((v) => (v ? panToDay(v, timeline.today) : v))}
            onZoom={openZoom}
            onSmells={() => setSheet({ kind: 'smells' })}
            onStats={() => setSheet({ kind: 'stats' })}
            onWalk={() => (walkKey === null ? startWalk() : setWalkKey(null))}
            onMore={openMore}
          />
        </>
      ) : (
      <div className="gs-tl-toolbar gs-toolbar">

        {viewToggle}
        <SmellsPanel graph={graph} smells={smells} onFocus={focus} />
        <StatsPanel stats={stats} />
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
      )}
      <div
        className={`gs-tl-canvas${drag ? ' is-dragging' : ''}`}
        ref={box}
        tabIndex={-1}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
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
              <Bands timeline={shown} rows={rows} view={view} nodeOf={nodeOf} selected={selected} onMenu={openMenu} />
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
                  draggable={!!perform && !bar.locked && !bar.unscheduled && (!phone || editSchedule)}
                  handlePx={phone ? PHONE_END_HANDLE_PX : END_HANDLE_PX}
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
        {menu && !phone && (
          <div className="gs-tl-overlay">
            <PopupMenu at={menu.at} items={menu.items} label={menu.label} onClose={() => setMenu(null)} />
          </div>
        )}
        {!phone && (create || rescheduling || walkKey !== null) && (
          <div className="gs-tl-bottom gs-tl-overlay">
            {create && perform && (
              <QuickCreate request={create.request} anchor={nodeOf(create.anchor)} perform={perform} today={today} onClose={() => setCreate(null)} />
            )}
            {rescheduling && perform && !create && (
              <RescheduleDialog key={rescheduling} graph={graph} bet={rescheduling} today={today} logs={logs} perform={perform} onClose={() => setRescheduling(null)} onPreview={setDialogPreview} />
            )}
            {walkKey !== null && !create && !rescheduling && <ReviewWalk graph={graph} smells={smells} current={walkKey} onStep={stepWalk} onClose={() => setWalkKey(null)} />}
          </div>
        )}
        <Toast outcome={outcome} onDone={dismissOutcome} action={undo} />
      </div>
      {phone && (
        <>
          {peek && peekNode && (
            <PeekCard
              peek={peek}
              onDetails={() => openDetails(peekNode.key)}
              onOpenNote={openNoteFromSheet(peekNode.path)}
              onMore={() => openActions(peekNode.key)}
            />
          )}
          {walkKey !== null && sheet === null && (
            <DockCard label="Review walk" className="gs-dock--walk">
              <ReviewWalk graph={graph} smells={smells} current={walkKey} onStep={stepWalk} onClose={() => setWalkKey(null)} docked onDetails={openDetails} />
            </DockCard>
          )}
          {editSchedule && sheet === null && walkKey === null && (
            <EditScheduleBar
              alone={moveAlone}
              onAlone={setMoveAlone}
              onDone={() => setEditSchedule(false)}
              hint={
                drag && dragPreview
                  ? `${drag.part === 'end' ? `Estimate ${formatDuration(timeline.bets.get(drag.key)!.estimate + drag.deltaEstimate)}` : formatDelta(drag.deltaStart)}${dragPreview.moves.length > 1 ? ` · ${dragPreview.moves.length} notes` : ''}`
                  : `Drag a bar to move it${moveAlone ? ' alone' : ' with what follows it'}; drag its end to change the estimate.`
              }
            />
          )}
          <PhoneSheets
            frame={frame}
            sheet={sheet}
            graph={graph}
            smells={smells}
            stats={stats}
            today={today}
            logs={logs}
            perform={perform}
            readNote={readNote}
            renderNote={renderNote}
            nodeOf={nodeOf}
            onClose={closeSheet}
            onActions={openActions}
            onOpenNote={openNoteFromSheet}
            onFocus={(key) => {
              setSheet(null);
              focus(key);
            }}
            onPreview={setDialogPreview}
          />
          {create && perform && (
            <Sheet frame={frame} label={create.request.heading} onClose={() => setCreate(null)} className="gs-sheet--form">
              <QuickCreate request={create.request} anchor={nodeOf(create.anchor)} perform={perform} today={today} onClose={() => setCreate(null)} />
            </Sheet>
          )}
        </>
      )}
    </div>
  );
}

/** A bar's dates for the peek card. */
function barDates(bar: TimelineBet | undefined): string | null | undefined {
  if (!bar) return undefined;
  if (bar.unscheduled) return 'no start date';
  return `${fromDay(bar.start)} → ${fromDay(bar.actualEnd ?? bar.plannedEnd)}`;
}

/**
 * The part of the canvas a phone's docked card or sheet leaves free, as the right and bottom limits a focused note
 * must stay within (the graph's `panIntoFree`): the top 40% in portrait (a sheet or a card covers the rest), and left
 * of the 300 px card in landscape.
 */
function freeArea(orientation: 'portrait' | 'landscape', v: TimelineView) {
  return orientation === 'portrait' ? { right: v.width - 60, bottom: Math.max(ROW_H, (v.height - RULER_H) * 0.4 - ROW_H) } : { right: v.width - 340, bottom: v.height - RULER_H - ROW_H * 2 };
}

/** The note under a pointer: a bar, a milestone, an assumption marker or a fixed point's chip. */
function noteKeyAt(target: Element): string | null {
  const el = target.closest<SVGElement>('[data-bar], [data-milestone], [data-assumption], [data-chip]');
  if (!el) return null;
  const d = el.dataset;
  return d.bar ?? d.milestone ?? d.assumption ?? d.chip ?? null;
}

/** The phone's modal sheets (T5): details, actions, a confirm, smells, statistics and Reschedule. */
function PhoneSheets(props: {
  frame: PhoneFrame;
  sheet: TimelineSheet | null;
  graph: Graph;
  smells: readonly Smell[];
  stats: Stats;
  today: string;
  logs: ReadonlyMap<string, readonly ScheduleEntry[]> | undefined;
  perform: ((intent: Intent) => Promise<EditOutcome>) | null;
  readNote?: StrategyTimelineProps['readNote'];
  renderNote?: StrategyTimelineProps['renderNote'];
  nodeOf: (key: string) => GraphNode | undefined;
  onClose: () => void;
  onActions: (key: string) => void;
  onOpenNote: (path: string) => (() => void) | undefined;
  onFocus: (key: string) => void;
  onPreview: (preview: Timeline | null) => void;
}) {
  const { frame, sheet, graph, onClose } = props;
  if (!sheet) return null;
  if (sheet.kind === 'actions') return <ActionSheet frame={frame} title={sheet.title} items={sheet.items} onClose={onClose} />;
  if (sheet.kind === 'confirm') {
    return (
      <Sheet
        frame={frame}
        label={sheet.label}
        onClose={onClose}
        foot={
          <>
            <button type="button" className="gs-sheet-wide" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="gs-sheet-wide mod-warning"
              onClick={() => {
                onClose();
                sheet.run();
              }}
            >
              {sheet.label.replace(/…$/, '')}
            </button>
          </>
        }
      >
        <p className="gs-confirm-question">{sheet.question}</p>
      </Sheet>
    );
  }
  if (sheet.kind === 'smells') {
    return (
      <Sheet
        frame={frame}
        label="Smells"
        onClose={onClose}
        head={
          <span className="gs-sheet-title">
            Smells <span className="gs-count">{props.smells.length}</span>
          </span>
        }
      >
        <div className="gs-smells-list gs-smells-list--sheet">
          <SmellsList graph={graph} smells={props.smells} messages onFocus={props.onFocus} />
        </div>
      </Sheet>
    );
  }
  if (sheet.kind === 'stats') {
    return (
      <Sheet frame={frame} label="Statistics" onClose={onClose}>
        <StatsBody stats={props.stats} />
      </Sheet>
    );
  }
  const node = props.nodeOf(sheet.key);
  if (!node) return null;
  if (sheet.kind === 'reschedule') {
    if (!props.perform) return null;
    return (
      <Sheet frame={frame} label={`Reschedule ${idOf(node)}`} onClose={onClose} className="gs-sheet--reschedule">
        <RescheduleDialog
          key={node.key}
          graph={graph}
          bet={node.key}
          today={props.today}
          logs={props.logs}
          perform={props.perform}
          onClose={onClose}
          onPreview={props.onPreview}
          variant="sheet"
          initialAlone={sheet.alone}
        />
      </Sheet>
    );
  }
  const peek = notePeek(node, titleOf(node), props.smells.filter((s) => s.node === node.key));
  const open = props.onOpenNote(node.path);
  return (
    <Sheet
      frame={frame}
      label={`Details for ${idOf(node)}`}
      onClose={onClose}
      head={
        <>
          <span className="gs-sheet-kind">
            <span className={`gs-pill ${peek.tone}`}>{peek.kind}</span>
            <span className="gs-peek-id">{peek.id}</span>
          </span>
          <h2 className="gs-sheet-title">{peek.title}</h2>
        </>
      }
      foot={
        <>
          <button type="button" className="gs-icon-button" aria-label="More actions" onClick={() => props.onActions(node.key)}>
            <Icon name="more" />
          </button>
          {open && (
            <button type="button" className="gs-sheet-wide" onClick={open}>
              <Icon name="file" />
              Open note
            </button>
          )}
        </>
      }
    >
      <Inspector graph={graph} node={node} perform={props.perform} readNote={props.readNote} renderNote={props.renderNote} onOpenNote={undefined} onClose={onClose} variant="sheet" />
    </Sheet>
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
  onMenu,
}: {
  timeline: Timeline;
  rows: ReturnType<typeof layoutRows>;
  view: TimelineView;
  nodeOf: (key: string) => GraphNode | undefined;
  selected: string | null;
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
  handlePx,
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
  /** The end handle's width: the last pixels of the bar (at most half of it), wider on a phone. */
  handlePx: number;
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
      {draggable && (
        <rect
          className="gs-tl-end-handle"
          data-part="end"
          x={geo.x + geo.w - Math.min(handlePx, geo.w / 2)}
          y={geo.y - (handlePx > BAR_H ? (handlePx - BAR_H) / 2 : 0)}
          width={Math.min(handlePx, geo.w / 2)}
          height={Math.max(BAR_H, handlePx)}
        />
      )}
    </g>
  );
}



const sameLogs = (a: ReadonlyMap<string, readonly ScheduleEntry[]>, b: ReadonlyMap<string, readonly ScheduleEntry[]>) =>
  a.size === b.size && [...a].every(([key, entries]) => JSON.stringify(b.get(key)) === JSON.stringify(entries));

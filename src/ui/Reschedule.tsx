import { useEffect, useMemo, useState } from 'react';
import { cascade, isCascadeError, type CascadeResult } from '../core/cascade';
import { formatDelta, formatDuration, fromDay, parseDuration, toDay } from '../core/duration';
import type { Intent } from '../core/edits';
import type { EditOutcome } from '../core/perform';
import type { Graph } from '../core/schema';
import type { ScheduleEntry } from '../core/schedule-log';
import { buildTimeline, type Timeline } from '../core/timeline';

export interface RescheduleProps {
  graph: Graph;
  /** The bet (graph key). */
  bet: string;
  today: string;
  perform: (intent: Intent) => Promise<EditOutcome>;
  onClose: () => void;
  /** Schedule log entries by bet key, when the host has read them (the timeline): ends and earlier deadlines. */
  logs?: ReadonlyMap<string, readonly ScheduleEntry[]>;
  /** `sheet`: the phone's reschedule sheet, whose own header names the bet (T5). */
  variant?: 'dialog' | 'sheet';
  /** Start with Move alone chosen (the phone's "Move alone…"). */
  initialAlone?: boolean;
  /** The timeline as it would be, while the dialog is open (null when nothing moves): the timeline draws it. */
  onPreview?: (preview: Timeline | null) => void;
}

const STEPS = [-7, -1, 1, 7];

/**
 * "Reschedule…" (T4, the phone sheet's content on the desktop): move a bet's start and estimate by steps or to a
 * date, with or without what follows it, and see what moves, the smells it would add and what gets written before
 * applying. The same `cascade` the drag uses, so the dialog, the preview and the writes agree.
 */
export function RescheduleDialog({ graph, bet, today, perform, onClose, logs, onPreview, variant = 'dialog', initialAlone = false }: RescheduleProps) {
  const timeline = useMemo(() => buildTimeline(graph, { today, logs }), [graph, today, logs]);
  const bar = timeline.bets.get(bet);
  const [deltaStart, setDeltaStart] = useState(0);
  const [deltaEstimate, setDeltaEstimate] = useState(0);
  const [alone, setAlone] = useState(initialAlone);
  const [estimateText, setEstimateText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const result: CascadeResult | { error: string } | null = useMemo(() => {
    if (!bar || (deltaStart === 0 && deltaEstimate === 0)) return null;
    return cascade(graph, timeline, { key: bet, deltaStart, deltaEstimate, alone }, today);
  }, [graph, timeline, bet, bar, deltaStart, deltaEstimate, alone, today]);
  const moves = result && !isCascadeError(result) ? result : null;
  useEffect(() => onPreview?.(moves ? moves.preview : null), [moves, onPreview]);
  useEffect(() => () => onPreview?.(null), [onPreview]);
  const idOf = (key: string) => {
    const n = graph.nodes.find((g) => g.key === key);
    return n ? n.id ?? n.basename : key;
  };
  if (!bar) return null;

  const apply = async () => {
    setBusy(true);
    const outcome = await perform({ kind: 'reschedule', key: bet, deltaStart, deltaEstimate, alone });
    setBusy(false);
    if (outcome.ok) onClose();
    else setError(outcome.message);
  };
  const newStart = fromDay(bar.start + deltaStart);
  const newEstimate = formatDuration(bar.estimate + deltaEstimate);
  return (
    <form
      className={`gs-reschedule nowheel nopan nodrag${variant === 'sheet' ? ' gs-reschedule--sheet' : ''}`}
      aria-label={`Reschedule ${idOf(bet)}`}
      onSubmit={(event) => {
        event.preventDefault();
        void apply();
      }}
      onKeyDown={(event) => event.key === 'Escape' && onClose()}
    >
      {variant === 'dialog' && <h3>Reschedule {idOf(bet)}</h3>}
      <div className="gs-reschedule-row" role="group" aria-label="Start">
        <span className="gs-reschedule-label">Start</span>
        {STEPS.map((step) => (
          <button key={step} type="button" onClick={() => setDeltaStart((d) => d + step)}>
            {formatDelta(step)}
          </button>
        ))}
        <input
          type="date"
          aria-label="Start date"
          value={newStart}
          onChange={(event) => {
            const day = toDay(event.target.value);
            if (day !== null) setDeltaStart(day - bar.start);
          }}
        />
      </div>
      <div className="gs-reschedule-row" role="group" aria-label="Estimate">
        <span className="gs-reschedule-label">Estimate</span>
        <button type="button" onClick={() => setDeltaEstimate((d) => (bar.estimate + d - 7 >= 1 ? d - 7 : d))}>
          −1w
        </button>
        <input
          aria-label="Estimate"
          value={estimateText ?? newEstimate}
          onChange={(event) => {
            setEstimateText(event.target.value);
            const days = parseDuration(event.target.value);
            if (days !== null) setDeltaEstimate(days - bar.estimate);
          }}
          onBlur={() => setEstimateText(null)}
          size={6}
        />
        <button type="button" onClick={() => setDeltaEstimate((d) => d + 7)}>
          +1w
        </button>
      </div>
      <div className="gs-reschedule-row" role="radiogroup" aria-label="What moves">
        <label>
          <input type="radio" name="gs-reschedule-mode" checked={!alone} onChange={() => setAlone(false)} /> Move the chain
        </label>
        <label>
          <input type="radio" name="gs-reschedule-mode" checked={alone} onChange={() => setAlone(true)} /> Move alone
        </label>
      </div>
      {result && isCascadeError(result) && <p className="gs-reschedule-error" role="alert">{result.error}</p>}
      {moves && (
        <>
          <ul className="gs-reschedule-moves" aria-label="What moves">
            {moves.moves.map((m) => (
              <li key={m.key}>
                <b>{idOf(m.key)}</b>{' '}
                {m.cause === 'derived' ? `follows (${formatDelta(m.delta)})` : m.delta !== 0 ? `${formatDelta(m.delta)}${m.cause === 'cascade' ? ' (chain)' : ''}` : ''}
                {m.estimate && m.estimate.from !== m.estimate.to ? ` estimate ${m.estimate.from} → ${m.estimate.to}` : ''}
              </li>
            ))}
            {moves.locked.map((key) => (
              <li key={key} className="gs-reschedule-locked">
                <b>{idOf(key)}</b> stays: finished
              </li>
            ))}
          </ul>
          {moves.newSmells.length > 0 && (
            <ul className="gs-reschedule-smells" aria-label="New smells">
              {moves.newSmells.map((l) => (
                <li key={l.key}>
                  {idOf(l.to)} would start before {idOf(l.from)} ends
                </li>
              ))}
            </ul>
          )}
          <details className="gs-reschedule-writes">
            <summary>What gets written</summary>
            <ul>
              {moves.moves
                .filter((m) => m.from && m.to)
                .map((m) => (
                  <li key={m.key}>
                    {idOf(m.key)}: {m.from!.started !== m.to!.started ? `started ${m.from!.started} → ${m.to!.started}` : ''}
                    {m.from!.estimate !== m.to!.estimate ? ` estimate ${m.from!.estimate ?? '(none)'} → ${m.to!.estimate}` : ''}, and a log line
                  </li>
                ))}
            </ul>
          </details>
        </>
      )}
      {error && <p className="gs-reschedule-error" role="alert">{error}</p>}
      <div className="gs-reschedule-buttons">
        <button type="submit" className="mod-cta" disabled={busy || !moves}>
          Apply
        </button>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

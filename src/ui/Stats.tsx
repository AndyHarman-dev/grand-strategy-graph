import { useState } from 'react';
import { formatDuration } from '../core/duration';
import { bucketCounts, RATIO_BUCKETS, SLIP_BUCKETS, type Stats } from '../core/stats';

/**
 * The statistics (timeline plan T6, moodboard section 6): four tiles and four charts over closed bets. The desktop
 * shows it as a toolbar panel (`StatsPanel`), the phone in a sheet (`StatsBody`). Every chart is one series in the
 * accent colour, with a tooltip on each mark and the numbers in a table underneath.
 */

const pct = (share: number | null) => (share === null ? '–' : `${Math.round(share * 100)}%`);
const times = (ratio: number | null) => (ratio === null ? '–' : `${ratio.toFixed(2)}×`);
const days = (n: number | null) => (n === null ? '–' : formatDuration(Math.round(n)));
const shortQuarter = (q: string) => q.replace(/^\d\d(\d\d)-/, '’$1 ');

export function StatsBody({ stats }: { stats: Stats }) {
  if (!stats.bets.length) {
    return (
      <div className="gs-stats" data-empty="true">
        <p className="gs-stats-empty">No closed bets yet. Statistics start when a bet with a start date is won or killed.</p>
      </div>
    );
  }
  const n = stats.bets.length;
  const late = stats.bets.flatMap((b) => (b.slip === null ? [] : [b.slip]));
  return (
    <div className="gs-stats">
      <div className="gs-stats-tiles">
        <Tile label="Deadlines hit" value={pct(stats.deadlinesHit.share)} note={`${stats.deadlinesHit.hit} of ${stats.deadlinesHit.total} with a deadline`} />
        <Tile label="Late by (median)" value={days(stats.medianSlip)} note={late.length ? `${late.length} late` : 'none late'} />
        <Tile label="Multiplier" value={times(stats.multiplier)} note="median actual ÷ estimate" />
        <Tile
          label="Reschedules per bet"
          value={stats.reschedulesPerBet === null ? '–' : stats.reschedulesPerBet.toFixed(1)}
          note={stats.cascadeShare === null ? 'none' : `${pct(stats.cascadeShare)} from cascades`}
        />
      </div>
      <p className="gs-stats-basis">
        From {n} closed bet{n === 1 ? '' : 's'}, each against its first plan.
      </p>
      <Bars
        title="Deadlines hit, per quarter closed"
        max={1}
        items={stats.quarters.map((q) => ({
          label: shortQuarter(q.quarter),
          value: q.withDeadline ? q.hit / q.withDeadline : null,
          tip: q.withDeadline ? `${q.quarter}: ${q.hit} of ${q.withDeadline} hit` : `${q.quarter}: no deadlines`,
          shown: q.withDeadline ? pct(q.hit / q.withDeadline) : '',
        }))}
      />
      <Bars
        title="Estimate accuracy (actual ÷ estimate)"
        items={bucketCounts(
          stats.bets.map((b) => b.ratio),
          RATIO_BUCKETS
        ).map((count, i) => ({ label: RATIO_BUCKETS[i].label, value: count, tip: `${RATIO_BUCKETS[i].label}: ${count} bet${count === 1 ? '' : 's'}`, shown: count ? String(count) : '' }))}
      />
      <Bars
        title="How late, when late"
        empty={late.length ? undefined : 'Nothing closed late.'}
        items={bucketCounts(late, SLIP_BUCKETS).map((count, i) => ({
          label: SLIP_BUCKETS[i].label,
          value: count,
          tip: `${SLIP_BUCKETS[i].label} late: ${count} bet${count === 1 ? '' : 's'}`,
          shown: count ? String(count) : '',
        }))}
      />
      <Trend quarters={stats.quarters.map((q) => ({ label: shortQuarter(q.quarter), quarter: q.quarter, value: q.multiplier }))} />
      <StatsTable stats={stats} />
    </div>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="gs-stats-tile">
      <span className="gs-stats-tile-label">{label}</span>
      <span className="gs-stats-tile-value">{value}</span>
      <span className="gs-stats-tile-note">{note}</span>
    </div>
  );
}

const CHART_W = 300;
const CHART_H = 96;
const AXIS_H = 16;

interface BarItem {
  label: string;
  value: number | null;
  tip: string;
  shown: string;
}

/** A small bar chart: bars rounded at the top, anchored on the baseline, the value above, a tooltip on each. */
function Bars({ title, items, max, empty }: { title: string; items: BarItem[]; max?: number; empty?: string }) {
  const top = max ?? Math.max(1, ...items.map((i) => i.value ?? 0));
  const slot = CHART_W / Math.max(1, items.length);
  const barW = Math.min(28, slot * 0.6);
  const plotH = CHART_H - AXIS_H - 12;
  return (
    <figure className="gs-stats-chart">
      <figcaption>{title}</figcaption>
      {empty ? (
        <p className="gs-stats-empty">{empty}</p>
      ) : (
        <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} role="img" aria-label={`${title}: ${items.map((i) => i.tip).join('; ')}`}>
          <line className="gs-stats-axis" x1={0} x2={CHART_W} y1={CHART_H - AXIS_H} y2={CHART_H - AXIS_H} />
          {items.map((item, i) => {
            const cx = slot * i + slot / 2;
            const h = item.value === null ? 0 : (item.value / top) * plotH;
            const y = CHART_H - AXIS_H - h;
            return (
              <g key={item.label} className="gs-stats-mark">
                <title>{item.tip}</title>
                {/* The hit target: the whole slot, taller than the bar. */}
                <rect className="gs-stats-hit" x={slot * i} y={0} width={slot} height={CHART_H - AXIS_H} />
                {h > 0 && <path className="gs-stats-bar" d={roundedTop(cx - barW / 2, y, barW, h, Math.min(4, h, barW / 2))} />}
                {item.shown && (
                  <text className="gs-stats-value" x={cx} y={y - 3}>
                    {item.shown}
                  </text>
                )}
                <text className="gs-stats-tick" x={cx} y={CHART_H - 3}>
                  {item.label}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </figure>
  );
}

const roundedTop = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;

/** Is my estimating getting better? The median multiplier per quarter, with 1× (estimates right) as a reference line. */
function Trend({ quarters }: { quarters: { label: string; quarter: string; value: number | null }[] }) {
  const values = quarters.flatMap((q) => (q.value === null ? [] : [q.value]));
  const title = 'Is my estimating getting better? Median actual ÷ estimate, per quarter';
  if (values.length < 2) {
    return (
      <figure className="gs-stats-chart">
        <figcaption>{title}</figcaption>
        <p className="gs-stats-empty">Needs bets closed in two quarters.</p>
      </figure>
    );
  }
  const [lo, hi] = [Math.min(0.5, ...values), Math.max(1.5, ...values)];
  const plotTop = 8;
  const plotH = CHART_H - AXIS_H - plotTop;
  const slot = CHART_W / quarters.length;
  const yOf = (v: number) => plotTop + plotH - ((v - lo) / (hi - lo)) * plotH;
  const points = quarters.map((q, i) => ({ ...q, x: slot * i + slot / 2 }));
  // Gaps (a quarter with nothing closed) break the line.
  const segments: string[] = [];
  let current = '';
  for (const p of points) {
    if (p.value === null) {
      if (current) segments.push(current);
      current = '';
    } else current += `${current ? ' L' : 'M'}${p.x.toFixed(1)},${yOf(p.value).toFixed(1)}`;
  }
  if (current) segments.push(current);
  return (
    <figure className="gs-stats-chart">
      <figcaption>{title}</figcaption>
      <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} role="img" aria-label={`${title}: ${quarters.map((q) => `${q.quarter} ${times(q.value)}`).join('; ')}`}>
        <line className="gs-stats-axis" x1={0} x2={CHART_W} y1={CHART_H - AXIS_H} y2={CHART_H - AXIS_H} />
        <line className="gs-stats-reference" x1={0} x2={CHART_W} y1={yOf(1)} y2={yOf(1)} />
        <text className="gs-stats-reference-label" x={2} y={yOf(1) - 3}>
          1× on estimate
        </text>
        {segments.map((d) => (
          <path key={d} className="gs-stats-line" d={d} />
        ))}
        {points.map((p) => (
          <g key={p.quarter} className="gs-stats-mark">
            <title>{`${p.quarter}: ${p.value === null ? 'nothing closed' : times(p.value)}`}</title>
            <rect className="gs-stats-hit" x={p.x - slot / 2} y={0} width={slot} height={CHART_H - AXIS_H} />
            {p.value !== null && <circle className="gs-stats-dot" cx={p.x} cy={yOf(p.value)} r={4} />}
            <text className="gs-stats-tick" x={p.x} y={CHART_H - 3}>
              {p.label}
            </text>
          </g>
        ))}
      </svg>
    </figure>
  );
}

/** The same numbers as a table, per quarter: for reading exact values, and for anyone who can't see the charts. */
function StatsTable({ stats }: { stats: Stats }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="gs-stats-table" open={open} onToggle={(event) => setOpen((event.target as HTMLDetailsElement).open)}>
      <summary>Table view</summary>
      <table>
        <thead>
          <tr>
            <th scope="col">Quarter</th>
            <th scope="col">Closed</th>
            <th scope="col">Deadlines hit</th>
            <th scope="col">Multiplier</th>
            <th scope="col">Late by</th>
          </tr>
        </thead>
        <tbody>
          {stats.quarters.map((q) => (
            <tr key={q.quarter}>
              <th scope="row">{q.quarter}</th>
              <td>{q.closed}</td>
              <td>{q.withDeadline ? `${q.hit} / ${q.withDeadline}` : '–'}</td>
              <td>{times(q.multiplier)}</td>
              <td>{days(q.medianSlip)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/** The desktop's Stats button and its panel, beside the smells. */
export function StatsPanel({ stats }: { stats: Stats }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="gs-smells gs-stats-anchor">
      <button className="gs-toolbar-button" onClick={() => setOpen(!open)} aria-expanded={open}>
        Stats
      </button>
      {open && (
        <div className="gs-smells-list gs-stats-panel" role="region" aria-label="Statistics">
          <StatsBody stats={stats} />
        </div>
      )}
    </div>
  );
}

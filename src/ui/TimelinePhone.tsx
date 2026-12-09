import type { ReactNode } from 'react';
import { Icon } from './Phone';

/**
 * The timeline's phone surfaces (plan `2026-12-06-strategy-timeline.md`, T5; the design is `docs/design/timeline/phone.html`).
 * The sheets, the peek card and the walk dock are the graph's own (`Phone.tsx`); these two are the timeline's: its
 * toolbar, and the docked bar of Edit schedule.
 */

/**
 * Today · Zoom · Smells (count) · Stats · Walk · ⋯, a row along the top in portrait and an icon rail on the left in
 * landscape (the graph's toolbar CSS). Edit schedule's Done is on its docked bar: a seventh button doesn't fit a portrait row.
 */
export function TimelineToolbar({
  smells,
  walking,
  onToday,
  onZoom,
  onSmells,
  onStats,
  onWalk,
  onMore,
}: {
  smells: number;
  walking: boolean;
  onToday: () => void;
  onZoom: () => void;
  onSmells: () => void;
  onStats: () => void;
  onWalk: () => void;
  onMore: () => void;
}) {
  return (
    <div className="gs-phone-toolbar gs-tl-phone-toolbar" role="toolbar" aria-label="Timeline">
      <Tool label="Today" icon="today" onClick={onToday} />
      <Tool label="Zoom" icon="zoom" onClick={onZoom} />
      <button type="button" className="gs-tool gs-tool--smells" aria-label={`Smells, ${smells}`} onClick={onSmells}>
        <Icon name="alert" />
        <span className="gs-tool-label">Smells</span>
        <span className="gs-count">{smells}</span>
      </button>
      <Tool label="Statistics" icon="stats" onClick={onStats} />
      <button type="button" className="gs-tool gs-tool--icon" aria-label={walking ? 'End walk' : 'Review walk'} aria-pressed={walking} onClick={onWalk}>
        <Icon name={walking ? 'close' : 'walk'} />
      </button>
      <Tool label="More timeline options" icon="more" onClick={onMore} />
    </div>
  );
}

function Tool({ label, icon, onClick }: { label: string; icon: Parameters<typeof Icon>[0]['name']; onClick: () => void }) {
  return (
    <button type="button" className="gs-tool gs-tool--icon" aria-label={label} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

/** Edit schedule's docked bar: what a drag does now, the Move alone switch, and Done. */
export function EditScheduleBar({ alone, onAlone, onDone, hint }: { alone: boolean; onAlone: (alone: boolean) => void; onDone: () => void; hint: ReactNode }) {
  return (
    <div className="gs-dock gs-tl-edit-bar nowheel" role="region" aria-label="Edit schedule">
      <p className="gs-tl-edit-hint">{hint}</p>
      <div className="gs-dock-buttons">
        <label className="gs-tl-switch">
          <input type="checkbox" role="switch" checked={alone} onChange={(event) => onAlone(event.target.checked)} />
          Move alone
        </label>
        <button type="button" className="mod-cta" aria-label="Done editing schedule" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}

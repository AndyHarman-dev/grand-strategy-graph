---
status: Implemented (release tag pending)
---

# Strategy timeline: the graph laid out as a Gantt chart

## Context

**Goal:** a second way to look at the strategy, where left → right is the calendar. Bets are bars from `started` to
their planned end, with the `deadline` as a flag. Moving a bet moves what depends on it (Ctrl/⌘ moves it alone). A
statistics panel shows how well deadlines and estimates hold up. It works on the desktop and on the phone (D22).

**Design (binding where it doesn't contradict a decision below):**

- Desktop: [Strategy timeline — moodboard](https://claude.ai/artifact/TFiW56eFvfsSu9gGMmcNue), copy in
  `docs/design/timeline/moodboard.html`. Sections 1–6 are the spec. Section 7 is superseded by this plan, and
  section 8's questions are answered in the tables below.
- Phone: [Strategy timeline · phone](https://claude.ai/artifact/N3gULAaPCVk4AGLNpM6GFa), copy in
  `docs/design/timeline/phone.html`, with its own table of desktop → phone changes.
- Both mockups' sample data is a stand-in. Node colours, edge styles and status colours stay as built in Phase 5b
  (`src/ui/graph.css`).

**Where things stand (2026-12-06):**

- The real vault was migrated at the cutover (2026-10-11) and runs tagged releases through BRAT (2.1.0). So **every
  release of this plan lands in the real vault**: no step may need a migration, and notes written before it must
  draw sensibly.
- Bets already carry `started` (written at creation, `src/core/content.ts:87`) and `deadline`. So most existing
  bets can draw a bar on day one.
- Milestones have no date field. Their date is derived from what they `require` (D17).
- `PlannedWrite` (`src/core/writes.ts:16`) already has every kind this plan needs: `set-field` and `append-log`.
  The write contract in CLAUDE.md doesn't change.
- Nothing has undo today.
- A separate pending plan, `docs/plans/2026-10-07-convert-bet-to-milestone.md` (branch
  `feat/convert-bet-to-milestone`), touches `edits.ts` and `writes.ts` too. The two plans don't depend on each other;
  whichever lands second rebases.

### Decisions locked (user, 2026-12-06)

| # | Decision |
|---|---|
| T1 | **Fixed points sit at their route.** On the timeline, a fixed point is a chip in the header of its route's band, not a node in a horizon column. D20 (one column for fixed points) still governs the graph layout. |
| T2 | **Milestones sit at their route too.** A milestone is a ◆ marker in its route band's header at its date, with a guide line down through the band. Bars it requires end on the line, and bars that start from it begin at it. It takes no row. (User liked the phone mockup, 2026-12-06.) |
| T3 | **Parallel bets are normal.** Bets with no link between them may overlap; they get separate rows in their band. Every `requires`, `next` and bet → milestone `serves` link is **finish → start**. Start → start links and overlap with a lag are out of scope (see Open items). |
| T4 | **A Graph \| Timeline toggle, not a replacement** (Q2). The graph view's tab gets a switch. The timeline never writes `positions`, so the graph's layout survives untouched. Which one is showing is remembered per device in the view's state, not in `.gsmap`. (User, 2026-12-06.) |
| T5 | **Shift the whole chain, both ways** (Q1). Moving a bet by Δ moves every unfinished note downstream of it by Δ, also when Δ is negative. "Push on overlap" is not built. Finished bets (won, killed) never move. (User, 2026-12-06.) |
| T6 | **The deadline stays put when a bet is rescheduled** (Q5), directly or by the cascade. Only `started` moves (and `estimate` when the end handle is dragged), so the planned end moves and the deadline doesn't. A bet whose planned end passes its deadline shows red hatching and gets the smell `planned-past-deadline`. The deadline changes only when it is set on purpose, in the inspector's date field (which is how an extension sets its new deadline today). (User, 2026-12-06; replaces the mockups, which move the deadline too.) |
| T7 | **Bands are derived routes, not frames.** A band per fixed point, in id order (as D21), holding every bet and milestone whose `serves` chain reaches it. A note on two routes shows once, in the route of the lowest fixed-point id. Notes that reach no fixed point go in a last **"No route"** band (they are also the `orphan-bet` smell). Frames and free cards are not drawn on the timeline. (User, 2026-12-06.) |
| T8 | **Rows are packed automatically, and nothing is stored** (supersedes moodboard "positions keep y"). Within a band, bars pack greedily by start; a `next` sequel takes its predecessor's row when free. The vertical order can't be dragged in this plan. (User, 2026-12-06.) |
| T9 | **Undated bets draw as a dashed "unscheduled" bar** right after their prerequisites end (or at today when they have none), 4 weeks long, and can't be dragged until they get a `started` (Q3). An active bet without `started` is a smell. (User, 2026-12-06.) |
| T10 | **The current position becomes the today line** (Q4). Its node isn't drawn on the timeline; it stays on the graph. (User, 2026-12-06.) |
| T11 | **Assumptions are markers, not boxes** (Q6): a ◇ on the host bar at `verify-by`, in the status colour. Tapping it selects the assumption, and the inspector edits it as today. (User, 2026-12-06.) |
| T12 | **The timeline is its own renderer, not React Flow.** `<StrategyTimeline>` draws in SVG from pure layout data. It reuses the inspector, smells list, review walk, menu builders and phone surfaces (`Sheet`, `DockCard`, `PeekCard`, `ActionSheet`). (User, 2026-12-06.) |
| T13 | **Reschedules get undo.** A reschedule (drag, sheet or inspector) shows a toast with Undo. Undo runs a `restore-schedule` intent that writes the previous values back and logs "reschedule undone". Only the last reschedule can be undone, and only until the view closes. (User, 2026-12-06.) |
| T14 | **Phone: the reschedule sheet *and* Edit schedule drag.** Long-press always opens actions (D22), and a drag only reschedules when Edit schedule is on (like Edit layout, not remembered: O5). The phone opens at the Year zoom. (User, 2026-12-06.) |
| T15 | **No schema migration.** The new fields are optional, and existing notes fall back: estimate = `deadline − started`, end of a won or killed bet = the date of the log line that recorded the status, else `deadline`. A closed bet without `ended` is **not** a smell. (User, 2026-12-06.) |

### Schema additions (all optional)

```yaml
# bet
estimate: 6w        # planned duration: <n>d | <n>w | <n>m | <n>y (m = 30 days, y = 365). Missing → deadline − started.
ended: 2026-11-20   # set by the plugin when status becomes won or killed; removed (emptied) if it goes back.

# milestone
target: 2027-03-01  # only for a milestone that requires nothing; otherwise its date is derived (latest end of its requires).
```

Log lines the plugin writes, and the stats read (the exact text is pinned by tests):

```
- 2026-12-06: Rescheduled +3w (moved): started 2026-06-01 → 2026-06-22.
- 2026-12-06: Rescheduled +3w (cascade from [[B-3 Sell pottery at weekend markets]]): started 2027-01-18 → 2027-02-08.
- 2026-12-06: Estimate 28w → 30w.
- 2026-12-06: Moved alone −1w: started 2026-06-22 → 2026-06-15.
- 2026-12-06: Reschedule undone.
```

Each line carries the old values, so the first plan is the "from" side of the first such line, or the current
values when there is none. The deadline is never in these lines (T6): it is the commitment, and a miss is simply
the actual end past it. Notes written before this plan need no `created` line.

---

## Phase T1 — Schema and the pure timeline model

**Model: Sonnet 5.** Pure functions over a built graph, fully unit-testable, no UI.

- **Desired State.**
  - `schema.ts`/`graph.ts`: `estimate` (bet), `ended` (bet), `target` (milestone) are read into `GraphNode`, along
    with `started`. `started`, `ended` and `target` get the existing `invalid-date` warning. A new `invalid-duration`
    warning covers `estimate`. These fields on any other type give `field-not-allowed`.
  - `src/core/duration.ts`: `parseDuration('6w') → 42`, `formatDuration(42) → '6w'` (days when not a whole week).
  - `src/core/schedule-log.ts`: parse the log lines above out of a note body into `{ date, kind, from, to, cause }`,
    and format them. The graph is built from frontmatter alone, so bodies are read on demand (the stats in T6); T1 only
    provides the parser.
  - `src/core/timeline.ts`, `buildTimeline(graph, { today }) → Timeline`, holding:
    - per bet: start, planned end (`started + estimate`), actual end (`ended`, the fallback in T15, or today for an
      active bet past its planned end), deadline, the deadline before an extension (from the last log line that moved
      it, when status is `extended` and there is one), locked (won, killed), unscheduled (T9);
    - per milestone: derived date (T2), or `target`, or none (then it is drawn after its route's last bar, dashed);
    - bands (T7), and rows per band (T8);
    - markers: assumptions (T11), milestones and fixed points (T1, T2);
    - finish → start links (T3), each flagged when the later note starts before the earlier one ends.
  - `smells.ts`: `starts-before-prerequisite` (the flagged links), `active-without-start` (T9) and
    `planned-past-deadline` (an unfinished bet whose planned end is after its deadline, T6). `overdue-bet`
    already exists.
- **Tests.** In-memory v2 fixtures in `tests/timeline/`: overlap and packing, a sequel keeping its row, a note on
  two routes, the "No route" band, an undated bet, a milestone with and without `target`, each T15 fallback, bad
  durations, and a `requires` cycle (must terminate, and is reported, not looped on).
- **Not in this phase:** writing anything.
- **Done (2026-12-06).** As built, beyond the list above:
  - **Flagged links hold running bets only.** A link is flagged (and `starts-before-prerequisite` raised) only when the
    later bet is `active` or `extended`. The plugin writes `started` at creation, so a dormant sequel's `started` is the
    day it was written, not a plan; flagging it would be noise on every sequel in the real vault.
  - **A milestone serving a bet (or a milestone) is a finish → start link too** (D17: a milestone serves what starts
    from it), beside the bet → milestone `serves` T3 names. A bet serving a bet is not: it contributes, it doesn't precede.
  - **A bet with neither `estimate` nor `deadline`** is drawn 4 weeks long (`estimateSource: 'default'`), like an
    unscheduled one. An unfinished, non-dormant bet past its planned end has an actual end of today, so what follows it
    (unscheduled bets, milestones) waits for it.
  - **`started` is checked (`invalid-date`) on bets only**, and never gives `field-not-allowed`: other types never had it.
  - **Two more log forms are parsed**: `Deadline 2026-12-01 → 2027-01-15.` (the deadline before an extension, see T2)
    and status lines (`Won.`, `Killed. …`), whose date is a closed bet's end (T15). `buildTimeline` takes the parsed
    lines as an optional `logs` map; without bodies both fall back (no previous deadline; end at the deadline).
  - `src/core/duration.ts` also holds calendar days (`toDay`/`fromDay`, UTC day numbers) and signed deltas
    (`formatDelta` writes `+3w` / `−1w` with a real minus).

## Phase T2 — Reschedule intents and the cascade

**Model: Sonnet 5.** Extends `edits.ts` the same way Phase 6 did. Every write is an existing kind.

- **Desired State.**
  - `src/core/cascade.ts`, `cascade(timeline, { key, deltaStart, deltaEstimate, alone }) → { moves, newSmells }`:
    the moved set in topological order (T5), with locked notes skipped, milestones reported as derived (nothing
    written), and the `starts-before-prerequisite` smells the move would add. The UI uses it for the live preview,
    and the planner for the writes, so the two can't disagree.
  - New intents in `edits.ts`:
    - `reschedule { key, deltaStart, deltaEstimate, alone }`: for each moved note, `set-field started`, `estimate`
      when it changed (never `deadline`, T6), and one `append-log` line. One plan, one notice ("B-3 rescheduled +3w ·
      3 notes"). Refused for locked or unscheduled bets with a message.
    - `restore-schedule { values }` for undo (T13): writes the given previous values back and logs "Reschedule undone.".
  - `set-status` and `kill-activate-next`: becoming won or killed also sets `ended: <today>`; leaving won or killed
    empties it.
  - `set-date` keeps working for `deadline` alone (the inspector's existing field), with no cascade. It also logs
    `Deadline <old> → <new>.` when a deadline is replaced (from T1: the timeline reads it for an extended bet's earlier
    deadline flag).
  - `set-status` to won or killed logs `Won.` / `Killed.` (from T1: the end of a closed bet with no `ended`, T15, is read
    from that line; `kill-activate-next` already writes `Killed. …`).
  - Activating a dormant bet (`kill-activate-next`, or `set-status active` from dormant) also sets `started: <today>`,
    since its `started` is only its creation date (see T1, "Done"). (User, 2026-12-06.)
- **Tests.** Shift by +Δ and −Δ, alone, a chain through a milestone, two prerequisites feeding one bet, locked
  notes in the chain, the exact log text, and `ended` on every status path. Through `tests/characterization/v2-graph.test.ts`:
  a note after any of these writes still builds a clean graph.
- **Golden diff:** none expected (creation output doesn't change in this phase).
- **Done (2026-12-06).** As built, beyond the list above:
  - `cascade(graph, timeline, request, today)` also returns the **preview** (`buildTimeline` over the graph with the
    moved values), so the renderer draws exactly what will be written; a test checks the timeline after the writes
    equals it.
  - **The chain is pushed by Δstart + Δestimate**: dragging the end handle moves what follows as well (not with `alone`).
  - **The cascade stops at a won or killed bet** (it never moves, and neither does what follows it: that waited for it,
    and it is done). Those are reported in `locked`.
  - Unscheduled bets after the moved one are reported as `derived`, like milestones: their place follows from their
    prerequisites, so nothing is written.
  - **A bet whose estimate came from `deadline − started` gets that estimate written when it moves**; otherwise its
    planned end would stay on the deadline, against T6.
  - The `reschedule` plan carries `undo` (the old `started`/`estimate` per written note) for the toast's Undo, which the
    UI hands back as `restore-schedule`. An estimate the note didn't have is emptied on undo (`estimate:` stays as an
    empty key, as `set-field` does), which the graph reads as absent.
  - The killed bet in `kill-activate-next` gets `ended` but no extra `Killed.` line: its existing `Killed. Activating …`
    line is already read as the status line. `set-status` writes `ended` only when the note has a value to empty.

## Phase T3 — Creation flows write `estimate`

**Model: Sonnet 5.** One field added to existing forms and templates.

- **Desired State.** The bet modal (desktop and the phone sheet) gets an **Estimate** field (a duration, prefilled
  from the deadline when both dates are there), and `buildBetContent` writes `estimate:` after `started:`. Empty
  writes no key, so older templates stay valid.
- **Golden diff:** deliberate. `tests/characterization/__golden__/` bet notes gain the `estimate` line; call it out
  in the commit, as Phase 4 did.
- **Test vault:** the dev page needs dated notes to show anything. If `test-vault/` lacks them, add notes here for:
  overlap, a cascade chain through a milestone, an extended bet, an undated active bet, a closed bet without
  `ended`. Update `test-vault/ANOMALIES.md`, and call out the `tests/migration/__golden__/` diff, which is
  deliberate too.
- **Done (2026-12-06)**, except the test-vault notes:
  - Estimate field in the desktop bet modal and in the graph's quick-create (which is also the phone's form sheet). It
    follows the deadline (`estimateFromDeadline`: deadline − today) until typed in. A value that isn't a duration is
    refused: the modal shows a notice and stays open, `planBet` refuses with "Nothing was created."
  - `buildBetContent` writes `estimate:` after `started:`, tidied (`6 W` → `6w`); empty writes no key.
  - Golden diff (deliberate): `content/bet-full.md` and `flows/bet-mixed/…/B-9 Open a pop-up shop.md` each gain one
    `estimate:` line, because their inputs now carry an estimate. Every other golden is unchanged.
  - **Test-vault notes deferred to T4.** The test vault already has dated bets, an overlap (B-3/B-4) and closed bets
    without `ended` (B-5, B-6), so the dev page will show bars. It has no milestone chain, extended bet or undated active
    bet, but adding notes changes the migration goldens, the migrated-vault smell tests, e2e counts and four `@visual`
    baselines that this cloud image can't regenerate (its Chromium differs). T4 decides: add them to `test-vault/`, or
    give the dev page a separate synthetic `?vault=timeline` fixture that touches none of those.

## Phase T4 — Timeline view on the desktop

**Model: Opus 5.** A new renderer with its own gestures, zoom maths and live preview, wired into a view that is in
daily use. The likely bugs (a preview that disagrees with the write, a write that fires twice, a lost undo, a pan
that starts a drag) don't fail unit tests.

**Escalate/stop if:** the toggle can't be added without changing what the graph writes to `.gsmap`, or an
existing e2e test needs changing for a reason other than the new toolbar button.

- **Desired State** (moodboard sections 1–5):
  - **Toggle** in the graph tab's toolbar: Graph | Timeline (T4).
  - **Ruler** with a context row and a unit row, zoom presets (Weeks · Month · Quarter · Year · 3 years · 10 years)
    and continuous Ctrl/⌘+scroll zoom of time only; scroll and drag on empty space pan; a Today button.
  - **Bands** with the route label pinned to the left edge, the fixed-point chip on the right (T1) and milestone
    markers with guide lines (T2).
  - **Bars** per the moodboard's anatomy: elapsed fill, amber hatching past the estimate, red past the deadline,
    deadline flag, the deadline before an extension, the status colours of 5b. A long bar's label stays visible
    while panning.
  - **Links** as finish → start elbows, red and dashed when flagged, plus a red badge on the bar.
  - **Assumption markers** (T11) and the **today line** (T10).
  - **Interaction:**
    - drag a bar to reschedule, with a live preview and ghosts at the old place;
    - drag the end handle to change the estimate;
    - Ctrl/⌘ while dragging to move the bar alone;
    - snap by zoom (days → weeks → months);
    - on drop: one `reschedule` intent, then the Undo toast (T13).
  - Click selects and opens the **inspector**, which gains Started, Estimate and Ended rows. Changing Started or
    Estimate there runs the same `reschedule` intent (with cascade). Right-click uses the existing `noteMenu`, which
    gains **Reschedule…**: a small dialog with the phone sheet's content (move by, estimate, chain or alone, preview).
  - The **smells** panel and **review walk** work unchanged; the walk pans the timeline to each step's bar.
- **Solutions.**
  - `src/ui/StrategyTimeline.tsx` (renderer and gestures) and `src/ui/timeline-model.ts`. The model is pure: dates,
    zoom and viewport in, pixel geometry out, plus hit-testing and snapping. It gets unit tests.
  - Mounted from `mount.tsx` next to `<StrategyGraph>`, so the dev page and the plugin share it. The dev page gets
    `?view=timeline`, and `window.gsDev` gains a hook to switch.
  - The graph session (`graph-session.ts`) already rebuilds from `metadataCache`; the timeline consumes the same
    state, so an edit in a note redraws both.
- **Verify (cloud):** Playwright on the dev page. Toggle both ways; graph positions unchanged after any timeline use
  (compare the `.gsmap` text); drag, alone, resize; Undo; preview equals what's written; no flicker while panning
  (the moodboard had this bug: assert bars stay in the DOM mid-pan). `@visual` baselines for the timeline in both
  themes (deliberate, new).
- **Unverified (user, local):** in Obsidian with the test vault, then the real vault after release (T7).
- **Done (2026-12-09)**, with these deviations:
  - **Separate fixture vault** (user's choice, 2026-12-09): `tools/timeline-vault.ts`, the dev page's
    `?vault=timeline`. It holds every case: two routes, a cascade chain through a milestone, an extended bet with its
    earlier deadline in the log, a bet planned past its deadline, a flagged overlap, a dormant undated sequel, a killed
    bet without `ended`, an active bet without `started`, and assumption markers. `test-vault/`, its goldens and the
    migrated-vault tests are untouched. `tests/timeline/timeline-vault.test.ts` checks it builds clean and shows each case.
  - **The toggle's place is remembered per device** (Obsidian local storage, `strategy-bet-creator:view`), not in the
    `.gsmap` or the view state. The dev page keeps it in the URL (`?view=`). Switching unmounts one view and mounts the
    other: the graph's viewport is only ever read from the `.gsmap`, never written, so the escalation rule wasn't hit
    (the e2e compares the `.gsmap` text and counts writes).
  - **Graph notices aren't shown in the timeline** (unplaced notes, dangling links). They are about the canvas.
  - **The note menu was extracted** to `src/ui/note-menu.ts` (`noteMenuItems`), so the graph and the timeline share
    it; **Reschedule…** is in both. The dialog (`src/ui/Reschedule.tsx`) is the phone sheet's content, and on the
    timeline it draws its preview live.
  - **Logs are read from the notes** of won, killed and extended bets (`readNote` → `parseScheduleLog`), so ends and
    earlier deadlines follow T15. Until they're read, the timeline draws with the fallbacks. `Timeline.logs` carries
    them into `cascade`'s preview.
  - `set-date` takes `field: 'started'` to give an undated bet its first start (inspector). It refuses on a dated bet:
    that's a reschedule.
  - The Undo toast keeps 8 s; clicking elsewhere on it dismisses it.
  - **Not on the phone** (no toggle there until T5).

## Phase T5 — Timeline on the phone

**Model: Opus 5.** Same reasoning as Phase 8b: touch gestures fighting each other and surfaces that must clear the
navbar. Most of the surfaces exist; the gestures are new (time-only pinch).

- **Desired State** (phone mockup, D22 rules):
  - The toolbar row (rail in landscape): Today · Zoom · Smells (count) · Stats · Walk · ⋯. ⋯ holds Edit schedule and
    the Graph | Timeline switch.
  - One finger pans both axes, and a pinch zooms time only. Tap → peek card (kind, dates, first smell,
    Details · Open note · ⋯). Double-tap → details sheet, long-press → actions sheet (with Reschedule… and Move alone…).
  - **Reschedule sheet**, at most 62% of the height in portrait, so the preview shows above it:
    - steppers for the start (−1w −1d +1d +1w), a start date input, and an estimate stepper;
    - Move the chain / Move alone;
    - the list of what else moves, and new smells shown before applying;
    - a "What gets written" expander;
    - Apply, then the Undo toast. Tapping the toast dismisses it.
  - **Edit schedule:** the bar drags and the end grip (28 px target) resizes; the docked edit bar has a Move alone
    switch and Done.
  - Stats and smells are sheets. The walk is a docked card that pans each bar into the free area (`panIntoFree`).
- **Verify (cloud):** `tests/e2e/phone.spec.ts` with CDP touch at 390×844 and 844×390, covering:
  - tap, double-tap and long-press;
  - one-finger pan that never reschedules unless Edit schedule is on;
  - pinch keeps row heights;
  - sheet apply and undo;
  - nothing of ours under the stand-in navbar.
- **Unverified (user, needs a phone):** pinch and pan feel, and that Obsidian's edge swipes still work over the
  timeline.
- **Done (2026-12-09)**, with these deviations:
  - The switch on a phone is under ⋯ in both views ("Show timeline" in the graph's sheet, "Show graph" in the
    timeline's), remembered like the desktop toggle. `mount.tsx` hands each view a `switchTo` beside the toolbar toggle.
  - **Edit schedule's Done is on its docked bar only**, not also in the toolbar: a seventh button doesn't fit a 390 px
    row. The toolbar is icons except Smells (Today, Zoom, Smells, Statistics, Walk, ⋯). Zoom opens a sheet of the
    presets plus "Everything".
  - Gestures are the timeline's own (one pointer handler for mouse and touch, `StrategyTimeline.tsx`): one finger
    pans, a second makes a pinch that changes only the zoom (rows and vertical scroll stay), a tap selects (the peek
    card), a second tap on the same note within 350 ms opens the details sheet, a 500 ms press opens the actions sheet,
    and the browser's click after a long-press or double-tap is swallowed. Milestones, chips and assumption markers
    are now selected by the same handler (on the desktop too), not by their own click handlers.
  - The actions sheet is the shared note menu, which gained **Move alone…** (the reschedule sheet with Move alone
    chosen). The reschedule sheet is the desktop dialog (`variant="sheet"`), at most 62% of the height in portrait
    with a lighter scrim; opening it pans the bar into the free part above it, where the preview's ghost shows.
  - `panIntoFree` is a simpler rule here than the graph's measured one: the top 40% of the canvas in portrait, left
    of the 300 px card in landscape.
  - The end grip is 28 px on a phone (at most half the bar), and every movable bar shows it in Edit schedule.
  - e2e: a `timeline (T5)` block in `tests/e2e/phone.spec.ts` (7 tests, portrait and landscape). A fast CDP swipe is
    a fling to Chrome, and a tap during a fling sends no click (as on a device), so the tests wait a second after each
    swipe before the next tap.
  - Not done: no `@visual` baseline for the phone timeline (the phone's existing portrait baseline was never committed
    either).

## Phase T6 — Statistics

**Model: Sonnet 5.** Pure aggregation plus four charts in the existing panel style.

- **Desired State.**
  - `src/core/stats.ts` computes these from closed bets (won or killed, with an end per T15) and their schedule log
    lines:
    - the share of deadlines hit;
    - the median slip when late;
    - the personal multiplier (median actual ÷ estimate);
    - reschedules per bet and the share from cascades;
    - per-quarter series.
  - Bodies are read through the adapter when the panel opens (once, cached until a note changes).
  - A **Stats** panel (desktop, beside smells and the review walk) and a sheet (phone), each with the moodboard's
    section 6: four tiles and the charts (deadlines hit per quarter, estimate accuracy, how late when late, trend).
    It has an empty state for "no closed bets yet".
  - The bet modal shows the multiplier as a hint next to Estimate once there are at least 5 closed bets.
- **Tests.** Fixtures with known answers, including notes with no schedule lines (T15 fallbacks) and killed bets.
- **Done (2026-12-09)**, with these deviations:
  - `src/core/stats.ts`: `computeStats(graph, logs)` and `betStat`. Each closed bet is measured against its **first
    plan**: the estimate and the deadline on the "from" side of the first log line that names them, else the note's
    values. "Hit" means it ended on or before that first deadline, so an extension doesn't turn a miss into a hit.
    Reschedules are the moved, cascade and alone lines, less the undone ones.
  - Bodies are read by `readScheduleLogs` (won, killed and extended bets only, in parallel; an unreadable note counts
    as having no lines). The timeline already reads them for T15, so the panel shares that read: it is redone when the
    graph changes, not on every open.
  - The desktop **Stats** panel is in the timeline's toolbar only, not the graph's: the graph tab doesn't read bodies.
    The phone sheet comes with T5.
  - The charts are single-series bars in the accent colour (and a line for the trend, with a dashed 1× reference),
    each mark with a tooltip and a table view under them. "How late" and the trend have their own empty states.
  - The modal's hint (`multiplierHint`, from 5 closed bets) is loaded when the modal opens (`src/obsidian/stats-hint.ts`:
    the graph from the metadata cache, logs through `cachedRead`). It's appended to the Estimate description, and a
    failure only logs a warning.
  - Tests: `tests/timeline/stats.test.ts` (7, known answers including T15 fallbacks, killed bets, an undone reschedule
    and an unreadable note), and an e2e test of the panel on the timeline vault.

## Phase T7 — Release

**Model: Sonnet 5.** The usual BRAT release, on a vault that is already live.

1. Bump to **2.2.0** in `manifest.json` and `package.json`, then tag. `release.yml` does the rest.
2. **Verify in Obsidian (user):**
   - existing bets draw bars with no edits;
   - a reschedule in the real vault writes the expected fields and log lines (check one note's diff in Obsidian's
     file history);
   - the graph's layout is unchanged after using the timeline;
   - the phone opens the timeline from ⋯.
3. CLAUDE.md: add a "Timeline view" section (bands, cascade, undo, what it never writes), and note that D19's layout
   rules apply to the graph only.

- **Done in the repo (2026-12-09):** 2.2.0 in `manifest.json`, `package.json` and `package-lock.json`; CLAUDE.md has the
  "Timeline view" section, including the note that D19 applies to the graph only. **Left to the user:** merge the PR,
  then push the `2.2.0` tag from `main` (that publishes the release BRAT installs), and run the checks in step 2.

**Routing:** T1, T2, T3, T6, T7 → Sonnet 5 · T4, T5 → Opus 5

---

## Open items

- **Start → start links / overlap with a lag**: not wanted (user, 2026-12-06); finish → start is enough (T3).
- **Milestone needing bets from two routes** (phone page, P1). Under T7 it sits in the route of the lowest
  fixed-point id, and the links from the other route run up to its header. Confirm, or ask for it in both headers.
- **Dragging rows up and down** (T8). Deferred (user, 2026-12-06) until the automatic packing proves wrong in the real vault.

## Change Log

- **2026-12-06**:
  - **Context:** plan the timeline from the moodboard and the phone mockup (`docs/design/timeline/`).
  - **Decisions:** T1–T3 from the user; T4–T15 proposed in this plan, open to veto.
    - Clarifying questions: the user confirmed T4, T5 and T7 and changed T6 (the deadline stays put instead of moving
      with the start). All four moved to Decisions locked.
    - Second round: the user confirmed T8 (automatic rows), T9 (dashed bar after the prerequisites) and T15 (log-line
      date, else deadline, for old closed bets), and doesn't want start → start or lagged links.
    - The user accepted T10–T14. Every decision is now locked; the plan is ready for Phase T1.
  - **Verification:** none yet (plan only).
  - **Phase T1 done** (schema fields, `duration.ts`, `schedule-log.ts`, `timeline.ts`, three smells; deviations under
    "Done" in T1). Verification (cloud): `npm run typecheck`, `npm test` (487 passed, 44 new in `tests/timeline/`),
    `npm run build`, and the e2e suite without `@visual` (87 passed). The new smells show on the graph at once: the
    migrated test vault gains `starts-before-prerequisite` on B-4 (the smells panel e2e expects the new group).
    - This cloud image has Chromium build 1243, not the pinned 1194, so e2e ran with `executablePath:
      /opt/pw-browsers/chromium` from a throwaway config. Two `@visual` tests (inspector, smells panel) fail there on
      the base commit too, so their baselines were left alone.
    - Unverified (user, local): the new smells in Obsidian.
  - The user approved setting `started` when a dormant bet is activated.
  - **Phase T2 done** (`cascade.ts`, `reschedule`/`restore-schedule`, `ended` and `started` on status changes, the
    `Deadline` log line; deviations under "Done" in T2). Verification (cloud): typecheck, `npm test` (506 passed: 18 new
    in `tests/timeline/reschedule.test.ts`, one in `v2-graph.test.ts`), build, e2e without `@visual` (87 passed, same
    throwaway browser config). No golden diff. `tests/graph/edits.test.ts`: kill → activate next now plans 6 writes,
    not 4 (deliberate). Nothing in the UI calls the new intents yet (T4).
  - **Phase T3 done** (estimate on creation; test-vault notes deferred to T4, see T3). Verification (cloud):
    typecheck, `npm test` (511 passed), build, full e2e (92 passed; the 3 failures are `@visual`: the 2 that fail on the
    base commit in this image, and the phone portrait screenshot, which has no committed baseline). Golden diff as
    listed under T3. Unverified (user, local): the modal's Estimate field in Obsidian.
- **2026-12-09**:
  - The user chose a separate fixture vault for the timeline.
  - **Phase T4 done** (deviations under "Done" in T4). Verification (cloud):
    - typecheck, `npm test` (530 passed: 17 new in `tests/view/timeline-model.test.ts` and 2 in
      `tests/timeline/timeline-vault.test.ts`), build;
    - full e2e, same throwaway browser config: 101 passed. The 7 new tests in `tests/e2e/timeline.spec.ts` cover the
      toggle both ways with the `.gsmap` unchanged, drag with the chain, Ctrl-drag alone, the end handle, the preview
      equal to what's written, Undo, bars staying put mid-pan, Reschedule… and the inspector.
    - `@visual`: new timeline baselines in light and dark. The four graph baselines that pass in this image were
      refreshed to show the toggle (deliberate). The 3 failures are the same as on the base commit: inspector, smells
      panel, phone portrait.
  - Unverified (user, local): everything in Obsidian. That covers the view inside a real tab, the toggle remembered
    across restarts, a drag with a trackpad, the inspector's Started and Estimate rows, and the theme colours.
  - **Phase T6 done** (statistics; deviations under "Done" in T6). Verification (cloud): typecheck, `npm test` (537
    passed, 7 new in `tests/timeline/stats.test.ts`), build, an e2e test of the Stats panel. No golden diff.
  - **Phase T5 done** (the phone; deviations under "Done" in T5). Verification (cloud): typecheck, `npm test`, build,
    full e2e: 109 passed, 7 of them new in `tests/e2e/phone.spec.ts`. The 3 failures are the same `@visual` ones as
    before (inspector, smells panel, and the phone portrait screenshot with no baseline). Timeline baselines refreshed
    for the Stats button (deliberate).
  - **Phase T7 prepared:** version 2.2.0 and the CLAUDE.md section. The tag is the user's to push after the merge.
  - Unverified (user): everything in Obsidian, desktop and phone, including pinch and pan feel, Obsidian's edge swipes
    over the timeline, and the modal's multiplier hint (it needs 5 closed bets).

## Decisions Log

*(For the user's own hand only.)*

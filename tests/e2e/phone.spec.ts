import { expect, test, type Page } from '@playwright/test';

/**
 * The phone layout (plan Phase 8b, D22) on the dev page with `?phone=1`: touch enabled, at a phone's
 * size in both orientations, over a stand-in for Obsidian's navbar fixed at the bottom. Taps are real
 * touch events (CDP), so React Flow's touch pan and the long-press timer are what run.
 */

const PORTRAIT = { width: 390, height: 844 };
const LANDSCAPE = { width: 844, height: 390 };

const node = (page: Page, key: string) => page.locator(`.react-flow__node[data-id="${key}"]`);
const peek = (page: Page) => page.getByRole('region', { name: 'Selected node' });
const walk = (page: Page) => page.getByRole('region', { name: 'Review walk' });
const navbar = (page: Page) => page.locator('.mobile-navbar');

type Box = { x: number; y: number; width: number; height: number };
const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function centre(page: Page, key: string) {
  const box = (await node(page, key).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** One CDP session per page: a touch sequence (start, moves, end) has to go through the same one. */
const sessions = new WeakMap<Page, Promise<import('@playwright/test').CDPSession>>();

async function touch(page: Page, type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) {
  if (!sessions.has(page)) sessions.set(page, page.context().newCDPSession(page));
  const cdp = await sessions.get(page)!;
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [{ x: at.x, y: at.y }] : [] });
}

/** A finger down, held, and up again without moving. */
async function press(page: Page, at: { x: number; y: number }, ms: number) {
  await touch(page, 'touchStart', at);
  await page.waitForTimeout(ms);
  await touch(page, 'touchEnd');
}

/** One finger dragged from `at` by (dx, dy). */
async function swipe(page: Page, at: { x: number; y: number }, dx: number, dy: number) {
  await touch(page, 'touchStart', at);
  for (let i = 1; i <= 8; i++) await touch(page, 'touchMove', { x: at.x + (dx * i) / 8, y: at.y + (dy * i) / 8 });
  await touch(page, 'touchEnd');
}

const tap = async (page: Page, key: string) => press(page, await centre(page, key), 40);

async function doubleTap(page: Page, key: string) {
  const at = await centre(page, key);
  await press(page, at, 40);
  await page.waitForTimeout(80);
  await press(page, at, 40);
}

/** A point of the graph with nothing on it but the pane. */
async function emptyPoint(page: Page) {
  return page.evaluate(() => {
    for (let y = 200; y < innerHeight - 200; y += 13) {
      for (let x = 20; x < innerWidth - 20; x += 13) {
        if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y };
      }
    }
    throw new Error('no empty point');
  });
}

async function positions(page: Page): Promise<Record<string, { x: number; y: number }>> {
  return page.evaluate(() => JSON.parse(window.gsDev.gsmap()).positions);
}

/** Select a note the way "Reveal note in graph" does: it is panned into the free area, with its peek card. */
async function reveal(page: Page, key: string) {
  await page.evaluate((k) => window.gsDev.reveal(k), key);
  await expect(peek(page)).toContainText(key);
  await page.waitForTimeout(400); // the pan
}

/** Every surface of ours that is not modal. */
const OURS = '.gs-phone-toolbar, .gs-dock, .gs-toast';

async function clearOfNavbar(page: Page) {
  const bar = (await navbar(page).boundingBox())!;
  for (const box of await page.locator(OURS).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()))) {
    expect(overlap(box, bar), `${JSON.stringify(box)} is under the navbar ${JSON.stringify(bar)}`).toBe(false);
  }
}

test.use({ viewport: PORTRAIT, hasTouch: true, isMobile: true });

test.beforeEach(async ({ page }) => {
  await page.goto('/?phone=1&saveDelay=200&today=2026-10-01');
  await expect(node(page, 'B-1')).toBeVisible();
});

test('a phone shows the phone toolbar instead of the desktop controls and panels', async ({ page }) => {
  await expect(page.locator('.react-flow__controls')).toHaveCount(0);
  await expect(page.locator('.gs-toolbar')).toHaveCount(0);
  const bar = page.getByRole('toolbar', { name: 'Graph' });
  for (const name of ['Fit view', /^Smells, \d+$/, 'Review walk', 'More graph options']) await expect(bar.getByRole('button', { name })).toBeVisible();
  // The row fits the phone's width: nothing scrolls out of reach.
  for (const right of await bar.getByRole('button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right))) expect(right).toBeLessThanOrEqual(PORTRAIT.width);
  await clearOfNavbar(page);
  // The graph's issues (the test vault has one) are under ⋯.
  await bar.getByRole('button', { name: 'More graph options' }).tap();
  await page.getByRole('menuitem', { name: /issues? on the graph/ }).tap();
  await expect(page.getByRole('dialog', { name: 'Issues' }).locator('.gs-notice')).not.toHaveCount(0);
});

test('tap a node: it is selected and its peek card docks; a tap on empty graph closes it', async ({ page }) => {
  await reveal(page, 'B-3');
  await press(page, await emptyPoint(page), 40);
  await expect(peek(page)).toHaveCount(0);
  await expect(node(page, 'B-3')).not.toHaveClass(/selected/);
  await tap(page, 'B-3');
  await expect(node(page, 'B-3')).toHaveClass(/selected/);
  await expect(peek(page)).toContainText('B-3');
  await expect(peek(page).getByRole('button', { name: 'Details', exact: true })).toBeVisible();
  await expect(peek(page).getByRole('button', { name: 'Open note' })).toBeVisible();
  // A tap never opens the note.
  expect(await page.evaluate(() => window.gsDev.opened())).toEqual([]);
  await press(page, await emptyPoint(page), 40);
  await expect(peek(page)).toHaveCount(0);
});

test('the peek card never covers its node, and nothing of ours is under the navbar', async ({ page }) => {
  await reveal(page, 'B-3');
  const [n, card] = [(await node(page, 'B-3').boundingBox())!, (await peek(page).boundingBox())!];
  expect(overlap(n, card)).toBe(false);
  await clearOfNavbar(page);
  // Open note is only a button away.
  await peek(page).getByRole('button', { name: 'Open note' }).tap();
  expect(await page.evaluate(() => window.gsDev.opened())).toEqual([expect.stringContaining('B-3')]);
});

test('double-tap a node: the details sheet, never the note; Escape and a tap on the scrim close it', async ({ page }) => {
  await reveal(page, 'B-1');
  await doubleTap(page, 'B-1');
  const sheet = page.getByRole('dialog', { name: 'Details for B-1' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('group', { name: 'Status' })).toBeVisible();
  expect(await page.evaluate(() => window.gsDev.opened())).toEqual([]);
  // It covers the navbar: modal.
  const [s, bar] = [(await sheet.boundingBox())!, (await navbar(page).boundingBox())!];
  expect(overlap(s, bar)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  await peek(page).getByRole('button', { name: 'Details', exact: true }).tap();
  await expect(sheet).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).tap({ position: { x: 20, y: 60 } });
  await expect(sheet).toHaveCount(0);
});

test('the details sheet edits the note: a status chip sets the status', async ({ page }) => {
  await reveal(page, 'B-2');
  await peek(page).getByRole('button', { name: 'Details', exact: true }).tap();
  const sheet = page.getByRole('dialog', { name: 'Details for B-2' });
  await sheet.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'active' }).tap();
  await expect(sheet.getByRole('button', { name: 'active' })).toHaveAttribute('aria-pressed', 'true');
  await expect(node(page, 'B-2')).toContainText('active');
});

test('long-press a node: the actions sheet, which replaces the right-click menu; Cancel closes it', async ({ page }) => {
  await reveal(page, 'B-1');
  await press(page, await centre(page, 'B-1'), 700);
  const actions = page.getByRole('dialog', { name: /^B-1 / });
  await expect(actions).toBeVisible();
  for (const name of ['Show details', 'Open note', 'Add assumption', 'Kill → activate next']) await expect(actions.getByRole('menuitem', { name })).toBeVisible();
  await expect(actions.getByRole('menuitem', { name: 'Open in split' })).toHaveCount(0);
  await actions.getByRole('button', { name: 'Cancel' }).tap();
  await expect(actions).toHaveCount(0);
  // The long-press didn't count as a tap that opens anything.
  expect(await page.evaluate(() => window.gsDev.opened())).toEqual([]);
});

test('killing a bet from the actions sheet asks first, in a sheet', async ({ page }) => {
  await reveal(page, 'B-1');
  await press(page, await centre(page, 'B-1'), 700);
  await page.getByRole('menuitem', { name: 'Kill → activate next' }).tap();
  const confirm = page.getByRole('dialog', { name: 'Kill → activate next' });
  await expect(confirm).toContainText(/Kill B-1 and activate B-\d+\?/);
  await confirm.getByRole('button', { name: 'Cancel' }).tap();
  await expect(confirm).toHaveCount(0);
  await expect(node(page, 'B-1')).toContainText('active');
});

test('one finger pans, even from a node, and moves no node until Edit layout is on', async ({ page }) => {
  await reveal(page, 'B-1');
  const before = await positions(page);
  const [b1, b3] = [await centre(page, 'B-1'), await centre(page, 'B-3')];
  await swipe(page, b1, -60, -90);
  await page.waitForTimeout(500);
  const [b1After, b3After] = [await centre(page, 'B-1'), await centre(page, 'B-3')];
  // Everything moved together: a pan.
  expect(Math.round(b1After.x - b1.x)).toBe(Math.round(b3After.x - b3.x));
  expect(Math.round(b1After.y - b1.y)).toBe(Math.round(b3After.y - b3.y));
  expect(Math.abs(b1After.y - b1.y)).toBeGreaterThan(30);
  expect(await positions(page)).toEqual(before);

  await page.getByRole('button', { name: 'More graph options' }).tap();
  await page.getByRole('menuitem', { name: 'Edit layout' }).tap();
  await expect(page.getByRole('button', { name: 'Done editing layout' })).toBeVisible();
  // Not selected: the drag selects it, and the peek card that comes up must not pan the view under the finger.
  await press(page, await emptyPoint(page), 40);
  await expect(peek(page)).toHaveCount(0);
  const from = await centre(page, 'B-1');
  const other = await centre(page, 'B-3');
  await swipe(page, from, 0, 60);
  await expect.poll(async () => (await positions(page))['B-1']?.y).not.toBe(before['B-1']?.y);
  // Only the dragged note (and what goes with it) moved on screen; B-3 stayed.
  await page.waitForTimeout(500);
  const otherAfter = await centre(page, 'B-3');
  expect(Math.round(otherAfter.y)).toBe(Math.round(other.y));
  expect(Math.round(otherAfter.x)).toBe(Math.round(other.x));
  await page.getByRole('button', { name: 'Done editing layout' }).tap();
  await expect(page.getByRole('button', { name: 'Done editing layout' })).toHaveCount(0);
});

test('the smells sheet: a tap on a smell closes it, selects the note and pans it into view', async ({ page }) => {
  await page.getByRole('button', { name: /^Smells, \d+$/ }).tap();
  const sheet = page.getByRole('dialog', { name: 'Smells' });
  await expect(sheet).toBeVisible();
  await sheet.locator('[data-code=falsified-dependency]').getByRole('button').first().tap();
  await expect(sheet).toHaveCount(0);
  await expect(peek(page)).toBeVisible();
  const key = (await peek(page).locator('.gs-peek-id').textContent())!;
  await page.waitForTimeout(400);
  const [n, card] = [(await node(page, key).boundingBox())!, (await peek(page).boundingBox())!];
  expect(overlap(n, card)).toBe(false);
  expect(n.y).toBeGreaterThan(0);
});

test('the review walk docks above the navbar; each step pans its note clear of it', async ({ page }) => {
  await page.getByRole('button', { name: 'Review walk' }).tap();
  await expect(walk(page)).toContainText(/Step 1 of \d+/);
  await expect(peek(page)).toHaveCount(0);
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(400);
    const selected = page.locator('.react-flow__node.selected');
    const [n, card] = [(await selected.boundingBox())!, (await walk(page).boundingBox())!];
    expect(overlap(n, card)).toBe(false);
    expect(overlap(n, (await navbar(page).boundingBox())!)).toBe(false);
    await clearOfNavbar(page);
    await walk(page).getByRole('button', { name: /^Next: / }).tap();
  }
  await walk(page).getByRole('button', { name: 'Details', exact: true }).tap();
  await expect(page.getByRole('dialog', { name: /^Details for / })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'End walk' }).tap();
  await expect(walk(page)).toHaveCount(0);
});

test('⋯ → Add card makes a card and opens it in the details sheet; left empty, it goes again', async ({ page }) => {
  const cards = await page.locator('.react-flow__node-card').count();
  await page.getByRole('button', { name: 'More graph options' }).tap();
  await page.getByRole('menuitem', { name: 'Add card' }).tap();
  const sheet = page.getByRole('dialog', { name: /^Details for / });
  await expect(sheet.getByLabel('Text')).toBeFocused();
  await expect(page.locator('.react-flow__node-card')).toHaveCount(cards + 1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.react-flow__node-card')).toHaveCount(cards);

  await page.getByRole('button', { name: 'More graph options' }).tap();
  await page.getByRole('menuitem', { name: 'Add card' }).tap();
  await sheet.getByLabel('Text').fill('Ask about the lease');
  await page.keyboard.press('Escape');
  await expect(page.locator('.react-flow__node-card')).toHaveCount(cards + 1);
  await expect(page.locator('.react-flow__node-card').filter({ hasText: 'Ask about the lease' })).toHaveCount(1);
});

test('a card or frame sheet keeps what was typed, however it goes: closed, or replaced by the actions sheet', async ({ page }) => {
  const cards = await page.locator('.react-flow__node-card').count();
  // A new card, left empty and swapped for the actions sheet, still goes away again.
  await page.getByRole('button', { name: 'More graph options' }).tap();
  await page.getByRole('menuitem', { name: 'Add card' }).tap();
  const sheet = page.getByRole('dialog', { name: /^Details for / });
  await expect(sheet.getByLabel('Text')).toBeFocused();
  await sheet.getByRole('button', { name: 'More actions' }).tap();
  await page.getByRole('button', { name: 'Cancel' }).tap();
  await expect(page.locator('.react-flow__node-card')).toHaveCount(cards);
  // Text typed and never blurred is kept when the actions sheet replaces the details sheet.
  await page.getByRole('button', { name: 'More graph options' }).tap();
  await page.getByRole('menuitem', { name: 'Add card' }).tap();
  await sheet.getByLabel('Text').fill('Call the landlord');
  await sheet.getByRole('button', { name: 'More actions' }).tap();
  await page.getByRole('button', { name: 'Cancel' }).tap();
  await expect(page.locator('.react-flow__node-card').filter({ hasText: 'Call the landlord' })).toHaveCount(1);

  // A frame's label, typed and closed with Escape (no blur), is saved.
  await page.getByRole('button', { name: 'Fit view' }).tap();
  await page.waitForTimeout(400);
  const label = (await page.locator('[data-id="frame:g-studio"] .gs-frame-label').boundingBox())!;
  await press(page, { x: label.x + label.width / 2, y: label.y + label.height / 2 }, 700);
  await page.getByRole('menuitem', { name: 'Show details' }).tap();
  await page.getByRole('dialog', { name: /^Details for / }).getByLabel('Label').fill('Studio, renamed');
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => JSON.parse(window.gsDev.gsmap()).frames.find((f: { id: string }) => f.id === 'g-studio')?.label)).toBe('Studio, renamed');
});

test('Open note from a sheet closes the sheet first', async ({ page }) => {
  await reveal(page, 'B-1');
  await peek(page).getByRole('button', { name: 'Details', exact: true }).tap();
  await page.getByRole('dialog', { name: 'Details for B-1' }).getByRole('button', { name: 'Open note' }).tap();
  expect(await page.evaluate(() => window.gsDev.opened())).toEqual([expect.stringContaining('B-1')]);
  await expect(page.locator('.gs-phone-layer')).toHaveCount(0);
});

test('during the walk, a tap on a note with no step of its own leaves the walk and its note where they are', async ({ page }) => {
  await page.getByRole('button', { name: 'Review walk' }).tap();
  await page.waitForTimeout(500);
  const before = await walk(page).locator('h3').textContent();
  const fixed = (await page.locator('.react-flow__node.selected').getAttribute('data-id'))!;
  const at = await centre(page, fixed);
  // A free card has no step.
  const card = page.locator('.react-flow__node-card').first();
  const box = await card.boundingBox();
  test.skip(!box || box.y < 60 || box.y > 600, 'no free card on screen at the first step');
  await press(page, { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }, 40);
  await page.waitForTimeout(500);
  await expect(walk(page).locator('h3')).toHaveText(before!);
  const now = await centre(page, fixed);
  expect(Math.round(now.x)).toBe(Math.round(at.x));
  expect(Math.round(now.y)).toBe(Math.round(at.y));
});

test.describe('landscape', () => {
  test.use({ viewport: LANDSCAPE });

  test('the toolbar is a rail on the left, the peek card docks on the right, and a sheet is on the right', async ({ page }) => {
    const rail = (await page.getByRole('toolbar', { name: 'Graph' }).boundingBox())!;
    expect(rail.height).toBeGreaterThan(rail.width);
    await reveal(page, 'B-1');
    const card = (await peek(page).boundingBox())!;
    expect(card.x).toBeGreaterThan(LANDSCAPE.width / 2);
    const n = (await node(page, 'B-1').boundingBox())!;
    expect(overlap(n, card)).toBe(false);
    expect(overlap(n, rail)).toBe(false);
    await clearOfNavbar(page);

    await peek(page).getByRole('button', { name: 'Details', exact: true }).tap();
    const sheet = page.locator('.gs-sheet');
    const s = (await sheet.boundingBox())!;
    expect(Math.round(s.x + s.width)).toBe(LANDSCAPE.width);
    expect(Math.round(s.width)).toBe(430);
    expect(Math.round(s.height)).toBe(LANDSCAPE.height);
  });

  test('a walk step pans its note clear of the rail, the docked walk and the navbar', async ({ page }) => {
    await page.getByRole('button', { name: 'Review walk' }).tap();
    for (let i = 0; i < 3; i++) {
      await page.waitForTimeout(400);
      const n = (await page.locator('.react-flow__node.selected').boundingBox())!;
      for (const surface of [walk(page), navbar(page), page.getByRole('toolbar', { name: 'Graph' })]) expect(overlap(n, (await surface.boundingBox())!)).toBe(false);
      await clearOfNavbar(page);
      await walk(page).getByRole('button', { name: /^Next: / }).tap();
    }
  });
});

test('@visual phone surfaces, portrait', async ({ page }) => {
  await reveal(page, 'B-1');
  await expect(page).toHaveScreenshot('phone-peek.png');
  await peek(page).getByRole('button', { name: 'Details', exact: true }).tap();
  await expect(page).toHaveScreenshot('phone-details.png');
});

/**
 * The timeline on a phone (timeline plan T5), over the timeline vault (`?vault=timeline`). One finger pans, two pinch
 * time; taps, double-taps and long-presses work on bars as on the graph's nodes.
 */
test.describe('timeline (T5)', () => {
  const BETS = {
    'B-2': 'Strategy/Bets/B-2 Learn Portuguese to B1.md',
    'B-5': 'Strategy/Bets/B-5 Sell pottery at weekend markets.md',
    'B-6': 'Strategy/Bets/B-6 Save 20000 for kiln and lease.md',
  } as const;
  const bar = (page: Page, key: string) => page.locator(`[data-bar="${key}"]:not([data-ghost]) .gs-tl-bar-body`);
  const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'Timeline' });
  async function field(page: Page, key: keyof typeof BETS, name: string) {
    const text = await page.evaluate((path) => window.gsDev.file(path), BETS[key]);
    return text.match(new RegExp(`^${name}: (.*)$`, 'm'))?.[1] ?? null;
  }
  /** A point on a bar's visible part, clear of the label's start and of the end grip. */
  async function onBar(page: Page, key: string) {
    const box = (await bar(page, key).boundingBox())!;
    const left = Math.max(box.x, 70);
    return { x: Math.min(left + 30, box.x + box.width / 2), y: box.y + box.height / 2 };
  }
  /** A point of the timeline with nothing on it but the background, above any docked card. */
  async function emptyTimelinePoint(page: Page) {
    return page.evaluate(() => {
      for (let y = 160; y < innerHeight * 0.6; y += 11) {
        for (let x = 80; x < innerWidth - 20; x += 11) {
          const el = document.elementFromPoint(x, y);
          if (el?.closest('.gs-tl-svg') && !el.closest('[data-bar], [data-milestone], [data-assumption], [data-chip], .gs-tl-ruler')) return { x, y };
        }
      }
      throw new Error('no empty point');
    });
  }
  async function touches(page: Page, type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number }[]) {
    if (!sessions.has(page)) sessions.set(page, page.context().newCDPSession(page));
    const cdp = await sessions.get(page)!;
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) });
  }

  test.beforeEach(async ({ page }) => {
    await page.goto('/?vault=timeline&view=timeline&phone=1&today=2026-10-01');
    await expect(bar(page, 'B-2')).toBeVisible();
    // Months, so a bar is wide enough to touch, with B-5 in view.
    await toolbar(page).getByRole('button', { name: 'Zoom' }).tap();
    await page.getByRole('menuitem', { name: 'Month' }).tap();
    await page.evaluate(() => window.gsDev.reveal('B-5'));
    await page.waitForTimeout(200);
    await peek(page).getByRole('button', { name: 'Details', exact: true }).waitFor();
    // Reveal selects: tap empty space to clear it.
    await press(page, await emptyTimelinePoint(page), 40);
    await expect(peek(page)).toHaveCount(0);
  });

  test('has the phone toolbar, clear of the navbar, and switches to the graph and back from ⋯', async ({ page }) => {
    await expect(page.locator('.gs-tl-toolbar')).toHaveCount(0);
    for (const name of ['Today', 'Zoom', /^Smells, \d+$/, 'Statistics', 'Review walk', 'More timeline options']) await expect(toolbar(page).getByRole('button', { name })).toBeVisible();
    for (const right of await toolbar(page).getByRole('button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right))) expect(right).toBeLessThanOrEqual(PORTRAIT.width);
    await clearOfNavbar(page);
    await toolbar(page).getByRole('button', { name: 'More timeline options' }).tap();
    await page.getByRole('menuitem', { name: 'Show graph' }).tap();
    await expect(node(page, 'B-2')).toBeVisible();
    await page.getByRole('toolbar', { name: 'Graph' }).getByRole('button', { name: 'More graph options' }).tap();
    await page.getByRole('menuitem', { name: 'Show timeline' }).tap();
    await expect(bar(page, 'B-2')).toBeVisible();
  });

  test('tap peeks, double-tap opens the details, long-press the actions', async ({ page }) => {
    await press(page, await onBar(page, 'B-5'), 40);
    await expect(peek(page)).toContainText('B-5');
    await expect(peek(page)).toContainText('2026-09-07 →');
    await press(page, await emptyTimelinePoint(page), 40);
    await expect(peek(page)).toHaveCount(0);

    const at = await onBar(page, 'B-5');
    await press(page, at, 40);
    await page.waitForTimeout(80);
    await press(page, at, 40);
    const details = page.getByRole('dialog', { name: 'Details for B-5' });
    await expect(details).toBeVisible();
    await expect(details.getByLabel('Started')).toHaveValue('2026-09-07');
    await details.getByRole('button', { name: 'Close Details for B-5' }).tap();

    await press(page, await onBar(page, 'B-5'), 700);
    const actions = page.getByRole('dialog', { name: /^B-5 / });
    await expect(actions).toBeVisible();
    for (const name of ['Show details', 'Reschedule…', 'Move alone…', 'Open note']) await expect(actions.getByRole('menuitem', { name })).toBeVisible();
    // The lift's click didn't close it.
    await page.waitForTimeout(300);
    await expect(actions).toBeVisible();
  });

  test('one finger pans and never reschedules, unless Edit schedule is on', async ({ page }) => {
    const before = (await bar(page, 'B-5').boundingBox())!;
    await swipe(page, await onBar(page, 'B-5'), -120, 0);
    // Chrome treats a fast CDP swipe as a fling: a tap during it only stops the fling (no click), as on a device.
    await page.waitForTimeout(1000);
    const after = (await bar(page, 'B-5').boundingBox())!;
    expect(Math.round(before.x - after.x)).toBe(120);
    expect(await field(page, 'B-5', 'started')).toBe('2026-09-07');
    expect(await page.evaluate(() => window.gsDev.writes())).toBe(0);

    await toolbar(page).getByRole('button', { name: 'More timeline options' }).tap();
    await page.getByRole('menuitem', { name: 'Edit schedule' }).tap();
    const edit = page.getByRole('region', { name: 'Edit schedule' });
    await expect(edit).toBeVisible();
    await clearOfNavbar(page);
    await swipe(page, await onBar(page, 'B-5'), 70, 0); // 10 px a day: a week
    await expect.poll(() => field(page, 'B-5', 'started')).toBe('2026-09-14');
    await expect.poll(() => field(page, 'B-6', 'started')).toBe('2026-11-09');
    await page.waitForTimeout(1000);
    // Move alone: B-6 stays.
    await edit.getByRole('switch', { name: 'Move alone' }).tap();
    await swipe(page, await onBar(page, 'B-5'), -70, 0);
    await expect.poll(() => field(page, 'B-5', 'started')).toBe('2026-09-07');
    expect(await field(page, 'B-6', 'started')).toBe('2026-11-09');
    await page.waitForTimeout(1000);
    // Tapping the toast dismisses it.
    await page.locator('.gs-toast').tap();
    await expect(page.locator('.gs-toast')).toHaveCount(0);
    await edit.getByRole('button', { name: 'Done editing schedule' }).tap();
    await expect(edit).toHaveCount(0);
  });

  test('two fingers pinch time only: bars get wider, rows keep their height', async ({ page }) => {
    const before = (await bar(page, 'B-5').boundingBox())!;
    const y = 520;
    await touches(page, 'touchStart', [{ x: 150, y }, { x: 250, y }]);
    for (let i = 1; i <= 6; i++) await touches(page, 'touchMove', [{ x: 150 - i * 10, y }, { x: 250 + i * 10, y }]);
    await touches(page, 'touchEnd', []);
    const after = (await bar(page, 'B-5').boundingBox())!;
    expect(after.width / before.width).toBeCloseTo(220 / 100, 1); // the fingers went from 100 px apart to 220
    expect(Math.round(after.y)).toBe(Math.round(before.y));
    expect(Math.round(after.height)).toBe(Math.round(before.height));
    expect(await page.evaluate(() => window.gsDev.writes())).toBe(0);
  });

  test('the reschedule sheet previews, applies, and the toast undoes it', async ({ page }) => {
    await press(page, await onBar(page, 'B-5'), 700);
    await page.getByRole('menuitem', { name: 'Reschedule…' }).tap();
    const sheet = page.getByRole('dialog', { name: 'Reschedule B-5' });
    await expect(sheet).toBeVisible();
    const s = (await sheet.boundingBox())!;
    expect(s.height).toBeLessThanOrEqual(PORTRAIT.height * 0.62 + 1);
    // The bar is above the sheet, where its preview shows.
    expect((await bar(page, 'B-5').boundingBox())!.y).toBeLessThan(s.y);
    await sheet.getByRole('button', { name: '+1w' }).first().tap();
    await expect(sheet.getByRole('list', { name: 'What moves' })).toContainText('B-6');
    await expect(page.locator('[data-ghost="B-5"]')).toBeAttached();
    await sheet.getByRole('button', { name: 'Apply' }).tap();
    await expect(sheet).toHaveCount(0);
    await expect.poll(() => field(page, 'B-5', 'started')).toBe('2026-09-14');
    await page.locator('.gs-toast').getByRole('button', { name: 'Undo' }).tap();
    await expect.poll(() => field(page, 'B-5', 'started')).toBe('2026-09-07');
    await expect.poll(() => field(page, 'B-6', 'started')).toBe('2026-11-02');
  });

  test('smells and statistics are sheets; a smell pans to its bar', async ({ page }) => {
    await toolbar(page).getByRole('button', { name: 'Statistics' }).tap();
    await expect(page.getByRole('dialog', { name: 'Statistics' })).toContainText('From 2 closed bets');
    await page.getByRole('button', { name: 'Close Statistics' }).tap();
    await toolbar(page).getByRole('button', { name: /^Smells, / }).tap();
    const smells = page.getByRole('dialog', { name: 'Smells' });
    await smells.getByRole('button', { name: /^B-9 / }).first().tap();
    await expect(smells).toHaveCount(0);
    await expect(peek(page)).toContainText('B-9');
    await expect(page.locator('[data-bar="B-9"]')).toBeInViewport();
  });

  test.describe('landscape', () => {
    test.use({ viewport: LANDSCAPE });

    test('the toolbar is a rail, and the walk docks on the right with its bar clear of it', async ({ page }) => {
      const rail = (await toolbar(page).boundingBox())!;
      expect(rail.height).toBeGreaterThan(rail.width);
      await clearOfNavbar(page);
      await toolbar(page).getByRole('button', { name: 'Review walk' }).tap();
      for (let i = 0; i < 3; i++) {
        await page.waitForTimeout(300);
        const selected = page.locator('.gs-tl-bar.is-selected .gs-tl-bar-body, .gs-tl-milestone.is-selected, .gs-tl-chip.is-selected');
        if ((await selected.count()) && (await page.locator('.gs-tl-bar.is-selected').count())) {
          const b = (await page.locator('.gs-tl-bar.is-selected .gs-tl-bar-body').boundingBox())!;
          const start = { x: b.x, y: b.y, width: 1, height: b.height };
          expect(overlap(start, (await walk(page).boundingBox())!)).toBe(false);
        }
        await clearOfNavbar(page);
        await walk(page).getByRole('button', { name: /^Next: / }).tap();
      }
    });
  });
});

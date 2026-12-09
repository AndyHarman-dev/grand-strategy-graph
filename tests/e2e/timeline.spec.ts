import { expect, test, type Page } from '@playwright/test';

/**
 * The timeline (plan T4) on the dev page, over the timeline vault (`tools/timeline-vault.ts`). The clock is
 * pinned to 2026-12-01, so bars, smells and screenshots don't depend on the day. Edits go to the in-memory
 * notes; `window.gsDev.file` reads them back.
 */

const TODAY = '2026-12-01';
const BETS = {
  'B-2': 'Strategy/Bets/B-2 Learn Portuguese to B1.md',
  'B-5': 'Strategy/Bets/B-5 Sell pottery at weekend markets.md',
  'B-6': 'Strategy/Bets/B-6 Save 20000 for kiln and lease.md',
} as const;

const bar = (page: Page, key: string) => page.locator(`[data-bar="${key}"]:not([data-ghost])`);
const body = (page: Page, key: string) => bar(page, key).locator('.gs-tl-bar-body');
const startOf = (page: Page, key: string) => bar(page, key).getAttribute('data-start');
const endOf = (page: Page, key: string) => bar(page, key).getAttribute('data-end');

async function field(page: Page, key: keyof typeof BETS, name: string): Promise<string | null> {
  const text = await page.evaluate((path) => window.gsDev.file(path), BETS[key]);
  return text.match(new RegExp(`^${name}: (.*)$`, 'm'))?.[1] ?? null;
}

/** The timeline at the Month zoom (10 px a day, so drags snap to days), with `key` in view. */
async function openAt(page: Page, key: string) {
  await page.goto(`/?vault=timeline&view=timeline&today=${TODAY}`);
  await expect(bar(page, 'B-2')).toBeVisible();
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  await page.evaluate((k) => window.gsDev.reveal(k), key);
  await expect(bar(page, key)).toBeInViewport();
}

async function dragBy(page: Page, from: { x: number; y: number }, dx: number, { release = true, alone = false } = {}) {
  await page.mouse.move(from.x, from.y);
  if (alone) await page.keyboard.down('Control');
  await page.mouse.down();
  await page.mouse.move(from.x + dx / 2, from.y, { steps: 5 });
  await page.mouse.move(from.x + dx, from.y, { steps: 5 });
  if (release) {
    await page.mouse.up();
    if (alone) await page.keyboard.up('Control');
  }
}

async function middleOf(page: Page, key: string) {
  const box = (await body(page, key).boundingBox())!;
  return { x: box.x + Math.min(box.width / 2, 40), y: box.y + box.height / 2 };
}

/** A click on a bar, where a person would click it (its parts are drawn over its body). */
async function clickBar(page: Page, key: string, button: 'left' | 'right' = 'left') {
  const at = await middleOf(page, key);
  await page.mouse.click(at.x, at.y, { button });
}

const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

test('the toggle switches between the graph and the timeline, and writes nothing to the .gsmap', async ({ page }) => {
  await page.goto(`/?vault=timeline&today=${TODAY}`);
  await expect(page.locator('.react-flow__node[data-id="B-2"]')).toBeVisible();
  const gsmap = await page.evaluate(() => window.gsDev.gsmap());
  const toggle = page.getByRole('group', { name: 'View' });
  await toggle.getByRole('button', { name: 'Timeline' }).click();
  await expect(bar(page, 'B-2')).toBeVisible();
  await expect(page.locator('.react-flow')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('view')).toBe('timeline');
  // Zoom and pan the timeline: it keeps its own view, nothing of it goes into the map.
  await page.getByRole('button', { name: 'Year', exact: true }).click();
  await page.mouse.move(700, 500);
  await page.mouse.wheel(300, 0);
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Graph' }).click();
  await expect(page.locator('.react-flow__node[data-id="B-2"]')).toBeVisible();
  expect(await page.evaluate(() => window.gsDev.gsmap())).toBe(gsmap);
  expect(await page.evaluate(() => window.gsDev.writes())).toBe(0);
});

test('draws routes as bands, flags a prerequisite overlap, and lists the timeline smells', async ({ page }) => {
  await page.goto(`/?vault=timeline&view=timeline&today=${TODAY}`);
  await expect(bar(page, 'B-2')).toBeVisible();
  await expect(page.locator('[data-band]')).toHaveCount(3);
  await expect(page.locator('[data-chip]')).toHaveCount(2);
  await expect(page.locator('[data-milestone]')).toHaveCount(3);
  await expect(page.locator('.gs-tl-link.is-flagged')).toHaveCount(1);
  await expect(page.locator('[data-link="B-5>B-6"]')).toHaveClass(/is-flagged/);
  await expect(bar(page, 'B-6').locator('.gs-tl-badge')).toHaveCount(1);
  await expect(bar(page, 'B-9')).toHaveClass(/is-unscheduled/);
  await expect(bar(page, 'B-1')).toHaveClass(/is-locked/);
  await expect(page.locator('[data-deadline]').first()).toBeAttached();
  // Read from B-3's log (extended): the deadline before the extension, dashed.
  await expect(bar(page, 'B-3').locator('.gs-tl-previous-deadline')).toHaveCount(1);
  await page.getByRole('button', { name: /smells/ }).click();
  for (const text of ['B-4', 'B-6', 'B-9']) await expect(page.getByRole('region', { name: 'Smells' })).toContainText(text);
});

test('dragging a bar moves its chain, the preview is what gets written, and Undo puts it back', async ({ page }) => {
  await openAt(page, 'B-5');
  const [b5, b6, b6started] = [await startOf(page, 'B-5'), await startOf(page, 'B-6'), await field(page, 'B-6', 'started')];
  await dragBy(page, await middleOf(page, 'B-5'), 70, { release: false });
  // Mid-drag: the preview, a ghost where the bar was, and B-6 moved by the same week.
  await expect(page.locator('[data-ghost="B-5"]')).toBeAttached();
  await expect(bar(page, 'B-5')).toHaveAttribute('data-start', addDays(b5!, 7));
  await expect(bar(page, 'B-6')).toHaveAttribute('data-start', addDays(b6!, 7));
  const preview = { b5: await startOf(page, 'B-5'), b6: await startOf(page, 'B-6') };
  await page.mouse.up();
  await expect(page.locator('.gs-toast')).toContainText(/B-5/);
  await expect.poll(() => field(page, 'B-5', 'started')).toBe(preview.b5);
  await expect.poll(() => field(page, 'B-6', 'started')).toBe(preview.b6);
  expect(await page.evaluate((p) => window.gsDev.file(p), BETS['B-5'])).toMatch(/Rescheduled/);
  await expect(page.locator('[data-ghost]')).toHaveCount(0);
  await page.locator('.gs-toast').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => field(page, 'B-5', 'started')).toBe(b5);
  await expect.poll(() => field(page, 'B-6', 'started')).toBe(b6started);
  await expect(bar(page, 'B-5')).toHaveAttribute('data-start', b5!);
});

test('Ctrl-drag moves a bar alone; the end handle changes the estimate', async ({ page }) => {
  await openAt(page, 'B-5');
  const [b5, b6] = [await startOf(page, 'B-5'), await startOf(page, 'B-6')];
  await dragBy(page, await middleOf(page, 'B-5'), -70, { alone: true });
  await expect.poll(() => field(page, 'B-5', 'started')).toBe(addDays(b5!, -7));
  expect(await startOf(page, 'B-6')).toBe(b6);
  expect(await page.evaluate((p) => window.gsDev.file(p), BETS['B-5'])).toMatch(/Moved alone/);

  const end = await endOf(page, 'B-5');
  const box = (await body(page, 'B-5').boundingBox())!;
  await dragBy(page, { x: box.x + box.width - 3, y: box.y + box.height / 2 }, 140);
  await expect(bar(page, 'B-5')).toHaveAttribute('data-end', addDays(end!, 14));
  expect(await startOf(page, 'B-5')).toBe(addDays(b5!, -7));
  await expect.poll(() => field(page, 'B-5', 'estimate')).not.toBe(null);
});

test('bars stay drawn while panning', async ({ page }) => {
  await openAt(page, 'B-2');
  const x0 = (await body(page, 'B-2').boundingBox())!.x;
  const svg = (await page.locator('.gs-tl-svg').boundingBox())!;
  const from = { x: svg.x + svg.width / 2, y: svg.y + svg.height - 30 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x - 200, from.y, { steps: 4 });
  // Mid-pan the bars are still there, moved with the view (not hidden until the pan ends).
  await expect(bar(page, 'B-2')).toBeVisible();
  expect(Math.round((await body(page, 'B-2').boundingBox())!.x - x0)).toBe(-200);
  await page.mouse.up();
  expect(await page.evaluate(() => window.gsDev.writes())).toBe(0);
});

test('Reschedule… from the menu previews the move and applies it', async ({ page }) => {
  await openAt(page, 'B-5');
  const [b5, b6] = [await startOf(page, 'B-5'), await startOf(page, 'B-6')];
  await clickBar(page, 'B-5', 'right');
  await page.getByRole('menuitem', { name: 'Reschedule…' }).click();
  const dialog = page.getByRole('form', { name: 'Reschedule B-5' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '+1w' }).first().click();
  await expect(dialog.getByRole('list', { name: 'What moves' })).toContainText('B-6');
  // The dialog shows its preview on the timeline too.
  await expect(bar(page, 'B-6')).toHaveAttribute('data-start', addDays(b6!, 7));
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => field(page, 'B-5', 'started')).toBe(addDays(b5!, 7));
});

test('the inspector shows a bet’s schedule and edits its estimate', async ({ page }) => {
  await openAt(page, 'B-2');
  await clickBar(page, 'B-2');
  const inspector = page.locator('.gs-inspector');
  await expect(inspector).toBeVisible();
  await expect(inspector.getByLabel('Started')).toHaveValue('2026-07-06');
  await expect(inspector.getByLabel('Estimate')).toHaveValue('25w');
  await inspector.getByLabel('Estimate').fill('20w');
  await inspector.getByLabel('Estimate').press('Enter');
  await expect.poll(() => field(page, 'B-2', 'estimate')).toBe('20w');
});

test('the Stats panel sums up the closed bets, as far as the logs say', async ({ page }) => {
  await page.goto(`/?vault=timeline&view=timeline&today=${TODAY}`);
  await expect(bar(page, 'B-2')).toBeVisible();
  await page.getByRole('button', { name: 'Stats', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Statistics' });
  // B-1 won on time; B-8 killed on its "Killed." log line, before its deadline.
  await expect(panel).toContainText('From 2 closed bets');
  await expect(panel.locator('.gs-stats-tile').first()).toContainText('100%');
  await expect(panel.getByRole('img', { name: /Deadlines hit, per quarter closed/ })).toBeVisible();
  await expect(panel).toContainText('Needs bets closed in two quarters.');
});

test.describe('screenshots @visual', () => {
  for (const theme of ['light', 'dark']) {
    test(`timeline vault, ${theme}`, async ({ page }) => {
      await page.goto(`/?vault=timeline&view=timeline&today=${TODAY}${theme === 'dark' ? '&theme=dark' : ''}`);
      await expect(bar(page, 'B-2')).toBeVisible();
      await page.waitForTimeout(300);
      await expect(page).toHaveScreenshot(`timeline-${theme}.png`);
    });
  }
});

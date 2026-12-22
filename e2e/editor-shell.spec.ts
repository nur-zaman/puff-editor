// The Episode editor's shell (spec §8): header status, menus, shortcuts, narrow windows and keyboard use.
// Runs against the second dev server, whose Workspace is work/e2e-workspace (git-ignored).
import { expect, test, type Page } from '@playwright/test';
import { isolatedPort } from '../playwright.config';
import { seedEpisode } from './episode-fixture';

const base = `http://127.0.0.1:${isolatedPort}`;
const ID = 'sh-demo';

async function open(page: Page, width = 1600) {
  seedEpisode(ID);
  await page.setViewportSize({ width, height: 1000 });
  await page.goto(`${base}/episode/${ID}`);
  // the previous test's closed tab may still hold the Episode lock until it lapses: take over
  const banner = page.getByTestId('episode-lock'), chip = page.getByTestId('palette-item').first();
  await expect(banner.or(chip.and(page.locator('[draggable="true"]')))).toBeVisible();
  if (await banner.isVisible()) await banner.getByRole('button', { name: 'Open in this tab; take over' }).click();
  await expect(chip).toHaveAttribute('draggable', 'true');
}

test('a failed autosave shows in the header until an autosave succeeds (#62)', async ({ page }) => {
  await open(page);
  let fail = true;
  await page.route('**/api/episodes/*/autosave', route => fail
    ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'overlays[0][0].box is too small' }) })
    : route.continue());
  await page.keyboard.press('m');
  const status = page.getByTestId('save-status');
  await expect(status).toHaveText('Unsaved changes · Autosave failed: overlays[0][0].box is too small', { timeout: 8000 });
  await expect(status).toHaveClass(/error/);
  // still failing after another change: the message stays
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('m');
  await page.waitForTimeout(2600);
  await expect(status).toContainText('Autosave failed');
  // the next good autosave replaces it
  fail = false;
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('m');
  await expect(status).toContainText('autosaved', { timeout: 8000 });
  await expect(status).not.toHaveClass(/error/);
});

test('the Layout menu name box takes the focus and its keys never run editor shortcuts (#64)', async ({ page }) => {
  await open(page);
  const motions = page.locator('[data-lane="motions:host"] [data-testid="motion"]');
  await expect(motions).toHaveCount(2);
  const name = page.getByRole('textbox', { name: 'Preset name' });
  await page.getByRole('button', { name: 'Layout ▾' }).click();
  await expect(name).toBeFocused();
  // a click on the menu's text or its Save button, then typing: still nothing reaches the editor
  await page.getByRole('button', { name: 'Save this Layout' }).click();
  await expect(page.getByText('Give the preset a name.')).toBeVisible();
  await expect(name).toBeFocused();
  await page.getByText('Give the preset a name.').click();
  await page.keyboard.type('Two-shot small left mes');
  await page.getByRole('button', { name: 'Save this Layout' }).focus();
  await page.keyboard.type('mesoli ');
  await expect(motions).toHaveCount(2);
  await expect(page.getByTestId('marks')).toHaveCount(0);
  await expect(page.locator('[data-testid="expression"]')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  await expect(page.getByTestId('timecode')).toHaveText('00:00.00');
});

test('the header menus close on Escape and on a click outside (#68)', async ({ page }) => {
  await open(page);
  const layout = page.getByRole('button', { name: 'Layout ▾' }), menu = page.getByRole('menu', { name: 'Layout presets' });
  // Escape closes the menu only: the In mark stays
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('i');
  await expect(page.getByTestId('marks')).toBeVisible();
  await layout.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(layout).toBeFocused();
  await expect(layout).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('marks')).toBeVisible();
  // a click on the timeline, or on the preview, closes it
  await layout.click();
  await expect(menu).toBeVisible();
  await page.locator('[data-lane="mute:guest"] .lane').click({ position: { x: 20, y: 5 } });
  await expect(menu).toHaveCount(0);
  await layout.click();
  await expect(menu).toBeVisible();
  await page.getByTestId('stage').click({ position: { x: 10, y: 10 } });
  await expect(menu).toHaveCount(0);
  // the toggle still toggles; a click inside the menu keeps it open
  await layout.click();
  await page.getByRole('textbox', { name: 'Preset name' }).click();
  await expect(menu).toBeVisible();
  await layout.click();
  await expect(menu).toHaveCount(0);
  // the Render menu too
  await page.getByRole('button', { name: 'Render ▾' }).click();
  await expect(page.getByRole('menuitem', { name: 'MP4 (whole Episode)' })).toBeVisible();
  await page.locator('[data-lane="mute:guest"] .lane').click({ position: { x: 20, y: 5 } });
  await expect(page.getByRole('menuitem', { name: 'MP4 (whole Episode)' })).toHaveCount(0);
});

test('in a narrow window the transport wraps within its column and every control can be clicked (#65)', async ({ page }) => {
  await open(page, 930);
  // In and Out marks: the longest transport
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('i');
  await page.keyboard.press('End');
  await page.keyboard.press('o');
  const transport = page.getByRole('toolbar', { name: 'Transport' });
  const t = (await transport.boundingBox())!, inspector = (await page.getByRole('complementary', { name: 'Inspector' }).boundingBox())!;
  expect(t.x + t.width).toBeLessThanOrEqual(inspector.x + 0.5);
  expect(await transport.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  for (const name of ['Play', 'Loop', 'Make short…', 'Zoom out', 'Fit Episode', 'Zoom in'])
    await transport.getByRole('button', { name, exact: true }).click({ trial: true, timeout: 2000 });
  // each label stays on one line
  for (const text of [/^target:/, /^next Motion:/]) {
    const box = (await transport.getByText(text).boundingBox())!;
    expect(box.height).toBeLessThan(24);
  }
  // the Make short form inside the transport still wraps its text
  await transport.getByRole('button', { name: 'Make short…', exact: true }).click();
  const form = page.getByRole('form', { name: 'Make short' });
  await expect(form).toBeVisible();
  expect(await form.locator('p').evaluate(e => getComputedStyle(e).whiteSpace)).toBe('normal');
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  const zoom = transport.getByRole('button', { name: 'Zoom in' });
  const ppf = () => page.getByTestId('ruler').locator('.tick').allInnerTexts().then(t => t.join(' '));
  const before = await ppf();
  await zoom.click();
  await zoom.click();
  await expect.poll(ppf).not.toBe(before);
  await page.screenshot({ path: 'work/e2e-narrow-transport.png' });
});

test('keyboard only: Tab moves the focus, [ and ] switch the target Avatar, timeline items and palette entries are reachable (#77)', async ({ page }) => {
  await open(page);
  const transport = page.getByRole('toolbar', { name: 'Transport' });
  const focused = () => page.evaluate(() => { const e = document.activeElement; return !e || e === document.body ? 'BODY' : e.getAttribute('aria-label') ?? e.textContent?.trim() ?? e.tagName; });
  /** Presses Tab until the focus is on `name` (at most `max` presses). */
  async function tabTo(name: string | RegExp, max = 120) {
    for (let i = 0; i < max; i++) {
      await page.keyboard.press('Tab');
      const now = await focused();
      if (typeof name === 'string' ? now === name : name.test(now)) return i + 1;
    }
    throw new Error(`Tab never reached ${name}`);
  }
  // from the start of the page, Tab moves through the header; the target Avatar stays
  // (after a take-over, the browser goes on from where the removed banner was: around the page and back)
  expect(await focused()).toBe('BODY');
  await tabTo('Layout ▾');
  await expect(transport).toContainText('target: Nur');
  await page.keyboard.press('Shift+Tab');
  expect(await focused()).not.toBe('BODY');
  // [ and ] switch the target Avatar
  await page.locator('body').focus();
  await page.keyboard.press('BracketRight');
  await expect(transport).toContainText('target: Sam');
  await page.keyboard.press('BracketLeft');
  await expect(transport).toContainText('target: Nur');
  // a palette entry: Enter adds it at the playhead for the target Avatar
  const motions = page.locator('[data-lane="motions:host"] [data-testid="motion"]');
  await expect(motions).toHaveCount(2);
  for (let i = 0; i < 10; i++) await page.keyboard.press('Shift+ArrowRight');   // 10 s
  await page.getByRole('button', { name: 'Add greet at the playhead' }).focus();
  await page.keyboard.press('Enter');
  await expect(motions).toHaveCount(3);
  await expect(page.getByRole('spinbutton', { name: 'At' })).toHaveValue('300');
  await page.getByRole('button', { name: 'Add studio.png as a Background at the playhead' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-testid="background"]')).toHaveCount(2);
  // a timeline item takes the focus with Tab and shows a ring; focusing selects it; Delete deletes it
  await page.getByRole('button', { name: 'Zoom in' }).focus();
  await tabTo(/^Motion nod at /);
  const nod = page.getByRole('button', { name: /^Motion nod at / });
  await expect(nod).toBeFocused();
  await expect(nod).toHaveClass(/selected/);
  expect(await nod.evaluate(e => getComputedStyle(e).outlineStyle)).toBe('solid');
  await page.screenshot({ path: 'work/e2e-keyboard-focus.png' });
  await page.keyboard.press('Delete');
  await expect(motions).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Motion nod at / })).toHaveCount(0);
});

test('the Avatar scale handle grows the Avatar when dragged right, not only down (#67)', async ({ page }) => {
  await open(page);
  await expect.poll(() => page.getByTestId('preview-canvas').getAttribute('data-frame'), { timeout: 30_000 }).toBe('0');
  const host = page.locator('[data-testid="layout-avatar"][data-avatar="host"]');
  await host.click({ position: { x: 20, y: 20 } });
  const scale = page.getByTestId('layout-fields').getByRole('spinbutton', { name: 'Scale', exact: true });
  await expect(scale).toHaveValue('1');
  const drag = async (dx: number, dy: number) => {
    const b = (await host.getByTestId('layout-scale').boundingBox())!;
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(x + dx * i / 5, y + dy * i / 5);
    await page.mouse.up();
  };
  await drag(40, 0);
  await expect.poll(async () => Number(await scale.inputValue())).toBeGreaterThan(1.05);
  const grown = Number(await scale.inputValue());
  await drag(-40, 0);
  await expect.poll(async () => Number(await scale.inputValue())).toBeLessThan(grown - 0.05);
});

test('Motions 1 s apart at fit zoom: the earlier one can still be clicked (#70)', async ({ page }) => {
  await open(page);
  // Motions at 3 s and 4 s on the guest's lane (target Sam)
  await page.keyboard.press('BracketRight');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('m');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('m');
  await page.keyboard.press('Escape');
  const at3 = page.locator('[data-lane="motions:guest"] [data-testid="motion"][aria-label*="00:03.00"]');
  await expect(at3).toHaveCount(1);
  await at3.click({ position: { x: 4, y: 6 } });
  await expect(at3).toHaveClass(/selected/);
  await expect(page.getByRole('spinbutton', { name: 'At' })).toHaveValue('90');
  // its label is cut at the next marker instead of running under it
  const [a, b] = await Promise.all([at3.boundingBox(), page.locator('[data-lane="motions:guest"] [aria-label*="00:04.00"]').boundingBox()]);
  expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x + 0.5);
});

test('Motions 6 frames apart at fit zoom: both can be clicked, the later one drawn just after the earlier (#108)', async ({ page }) => {
  await open(page);
  await page.keyboard.press('BracketRight');
  for (let i = 0; i < 10; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('m');
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('m');
  await page.keyboard.press('Escape');
  const lane = page.locator('[data-lane="motions:guest"]');
  const early = lane.locator('[data-testid="motion"][aria-label*="00:10.00"]'), late = lane.locator('[data-testid="motion"][aria-label*="00:10.06"]');
  await expect(early).toHaveCount(1);
  await expect(late).toHaveCount(1);
  const [a, b] = await Promise.all([early.boundingBox(), late.boundingBox()]);
  expect(a!.width).toBeGreaterThanOrEqual(11.5);
  expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x + 0.5);
  // a click on each diamond selects that Motion
  await page.mouse.click(a!.x + 4, a!.y + 6);
  await expect(early).toHaveClass(/selected/);
  await expect(page.getByRole('spinbutton', { name: 'At' })).toHaveValue('300');
  await page.mouse.click(b!.x + 4, b!.y + 6);
  await expect(late).toHaveClass(/selected/);
  await expect(page.getByRole('spinbutton', { name: 'At' })).toHaveValue('306');
  await page.screenshot({ path: 'work/e2e-close-markers.png' });
});

test('the timeline area is no wider than its box (#108)', async ({ page }) => {
  for (const width of [1600, 1280]) {
    await open(page, width);
    await expect(page.getByTestId('overview-window')).toBeVisible();
    const size = await page.locator('main.timeline-area').evaluate(e => ({ scroll: e.scrollWidth, client: e.clientWidth }));
    expect(size.scroll).toBe(size.client);
  }
});

test('Tab reaches the Pose segments; a segment selects the switch that starts it, a click does not (#108)', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Zoom in' }).focus();
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
  async function tabTo(name: string, max = 120) {
    for (let i = 0; i < max; i++) { await page.keyboard.press('Tab'); if (await focused() === name) return; }
    throw new Error(`Tab never reached ${name}`);
  }
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  const at = page.getByRole('spinbutton', { name: 'At' });
  await tabTo('Pose Standing from 00:00.00 to 00:20.00');
  await expect(at).toHaveCount(0);
  await expect(inspector).toContainText('Nothing selected');
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Pose Leaning from 00:20.00 to 00:40.00');
  await expect(at).toHaveValue('600');
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Pose crossfade Leaning to Standing from 00:40.00 to 00:40.15');
  await expect(at).toHaveValue('1200');
  expect(await page.locator(':focus').evaluate(e => getComputedStyle(e).outlineStyle)).toBe('solid');
  await page.screenshot({ path: 'work/e2e-pose-segment-focus.png' });
  // a mouse click on a segment is a click on the lane: it clears the selection
  await page.locator('[data-lane="pose:host"] [data-testid="pose-segment"]').nth(1).click();
  await expect(at).toHaveCount(0);
});

test('timecodes read mm:ss.ff; digits retype a selected Motion only until the playhead moves; 7–9 pick Motions too (#74)', async ({ page }) => {
  await open(page);
  await expect(page.locator('.episode-bar')).toContainText('1920×1080 · 01:00.00');
  await expect(page.getByTestId('timecode')).toHaveText('00:00.00');
  const motions = page.locator('[data-lane="motions:host"] [data-testid="motion"]');
  // M at 1 s, then move on and press 5: only the next Motion kind changes
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('m');
  const added = page.locator('[data-lane="motions:host"] [data-testid="motion"][aria-label*="00:01.00"]');
  await expect(added).toHaveText('◆nod');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('5');
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('next Motion: surprise');
  await expect(added).toHaveText('◆nod');
  // back on it, the digit retypes it; a click selects it again and retypes it from anywhere
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('2');
  await expect(added).toHaveText('◆tilt');
  await page.keyboard.press('End');
  await added.click();
  await page.keyboard.press('9');
  await expect(added).toHaveText('◆greet');
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('next Motion: greet');
  await expect(motions).toHaveCount(3);
});

test('a built-in Side by side preset is offered; deleting a saved preset asks first (#74)', async ({ page, request }) => {
  await open(page);
  await expect.poll(() => page.getByTestId('preview-canvas').getAttribute('data-frame'), { timeout: 30_000 }).toBe('0');
  for (const p of (await (await request.get(`${base}/api/layouts`)).json()).presets as { id: string }[]) await request.delete(`${base}/api/layouts/${p.id}`);
  const x = (avatar: string) => page.locator(`[data-testid="layout-avatar"][data-avatar="${avatar}"]`).boundingBox().then(b => b!.x + b!.width / 2);
  // move Nur off to the right edge first
  const field = (label: string) => page.getByTestId('layout-fields').getByRole('spinbutton', { name: label, exact: true });
  await field('X').fill('1800');
  await field('X').press('Enter');
  await page.getByRole('button', { name: 'Layout ▾' }).click();
  await expect(page.getByText('No saved presets for 1920×1080 yet.')).toBeVisible();
  await page.getByRole('menuitem', { name: 'Apply “Side by side” (built in)' }).click();
  // left to right order kept (Sam at 1300 is now left of Nur at 1800): Sam at 480, Nur at 1440
  await expect(field('X')).toHaveValue('1440');
  const stage = (await page.getByTestId('stage').boundingBox())!;
  await expect.poll(async () => Math.round(((await x('guest')) - stage.x) / stage.width * 1920)).toBeLessThan(700);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(field('X')).toHaveValue('1800');
  // a saved preset: × asks, a second press deletes
  await page.getByRole('button', { name: 'Layout ▾' }).click();
  await page.getByRole('textbox', { name: 'Preset name' }).fill('Mine');
  await page.getByRole('button', { name: 'Save this Layout' }).click();
  await page.getByRole('button', { name: 'Delete preset Mine' }).click();
  await expect(page.getByRole('menuitem', { name: /Apply “Mine”/ })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm: delete preset Mine' }).click();
  await expect(page.getByRole('menuitem', { name: /Apply “Mine”/ })).toHaveCount(0);
});

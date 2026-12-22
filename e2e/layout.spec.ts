// Layout editing in the preview and Layout presets (spec §8, §6): drag, scale and flip Avatars,
// move and resize an Overlay box; save a preset and apply it. Each gesture is one undo step.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { expect, test, type Page } from '@playwright/test';
import { isolatedPort } from '../playwright.config';
import { seedEpisode, W } from './episode-fixture';
import type { Episode } from '../src/episode/types';

const base = `http://127.0.0.1:${isolatedPort}`;
const ID = 'ly-demo';

async function open(page: Page) {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${base}/episode/${ID}`);
  const banner = page.getByTestId('episode-lock'), chip = page.getByTestId('palette-item').first();
  await expect(banner.or(chip.and(page.locator('[draggable="true"]')))).toBeVisible();
  if (await banner.isVisible()) await banner.getByRole('button', { name: 'Open in this tab; take over' }).click();
  await expect(chip).toHaveAttribute('draggable', 'true');
  await expect.poll(() => page.getByTestId('preview-canvas').getAttribute('data-frame'), { timeout: 30_000 }).toBe('0');
}
const field = (page: Page, label: string) => page.getByTestId('layout-fields').getByRole('spinbutton', { name: label, exact: true });
const pixels = async (page: Page) => PNG.sync.read(await page.getByTestId('preview-canvas').screenshot());
const changed = (a: PNG, b: PNG) => { let n = 0; for (let i = 0; i < a.data.length; i += 4) if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) > 30) n++; return n / (a.width * a.height); };
async function dragBy(page: Page, locator: ReturnType<Page['locator']>, dx: number, dy: number, at?: { x: number; y: number }) {
  const box = (await locator.boundingBox())!;
  const x = at ? box.x + at.x : box.x + box.width / 2, y = at ? box.y + at.y : box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(x + dx * i / 5, y + dy * i / 5);
  await page.mouse.up();
}

test('Avatars are moved, scaled and flipped in the preview, one undo step each; an Overlay box moves and resizes', async ({ page }) => {
  test.setTimeout(120_000);
  seedEpisode(ID, -20, true);
  await open(page);
  const host = page.locator('[data-testid="layout-avatar"][data-avatar="host"]');
  await expect(host).toHaveCount(1);
  await expect(field(page, 'X')).toHaveValue('640');
  const k = (await page.getByTestId('stage').boundingBox())!.width / 1920;
  const before = await pixels(page);

  // a click with a pixel of jitter only selects: no move, no undo step, nothing unsaved
  const hb = (await host.boundingBox())!;
  await page.mouse.move(hb.x + 30, hb.y + 30); await page.mouse.down(); await page.mouse.move(hb.x + 31, hb.y + 31); await page.mouse.up();
  await expect(field(page, 'X')).toHaveValue('640');
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();

  // move: the art follows the pointer, and the Layout moves by the dragged amount in output px
  await dragBy(page, host, 100, -40);
  await expect(field(page, 'X')).toHaveValue(String(Math.round(640 + 100 / k)));
  await expect(field(page, 'Y')).toHaveValue(String(Math.round(1080 - 40 / k)));
  await expect.poll(async () => changed(before, await pixels(page))).toBeGreaterThan(0.02);
  await page.screenshot({ path: 'work/e2e-layout.png' });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(field(page, 'X')).toHaveValue('640');
  await expect.poll(async () => changed(before, await pixels(page))).toBeLessThan(0.002);

  // scale from the corner handle (the selected Avatar's), then flip
  await host.click({ position: { x: 20, y: 20 } });
  const handle = host.getByTestId('layout-scale');
  const h = (await host.boundingBox())!.height;
  await dragBy(page, handle, 0, -h / 4);
  await expect.poll(async () => Number(await field(page, 'Scale').inputValue())).toBeLessThan(0.8);
  await expect.poll(async () => Number(await field(page, 'Scale').inputValue())).toBeGreaterThan(0.7);
  await host.getByRole('button', { name: 'Flip Nur' }).click();
  await expect(page.getByTestId('layout-fields').getByRole('checkbox', { name: 'Flip' })).toBeChecked();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByTestId('layout-fields').getByRole('checkbox', { name: 'Flip' })).not.toBeChecked();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(field(page, 'Scale')).toHaveValue('1');

  // the logo Overlay (frames 100–400, box 40,40 400×200): move it, then resize it keeping 2:1
  await page.locator('.timeline-area').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Home');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => page.getByTestId('preview-canvas').getAttribute('data-frame'), { timeout: 30_000 }).toBe('150');
  const box = page.locator('[data-testid="layout-box"][data-clip="o1"]');
  await dragBy(page, box, 60, 30);
  await dragBy(page, box.getByTestId('layout-resize'), 100 * k, 0);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  const saved = JSON.parse(readFileSync(path.join(W, 'episodes', ID, 'episode.json'), 'utf8')) as Episode;
  const b = saved.overlays[0][0].box!;
  expect(Math.abs(b.x - (40 + 60 / k))).toBeLessThanOrEqual(1);
  expect(Math.abs(b.y - (40 + 30 / k))).toBeLessThanOrEqual(1);
  expect(Math.abs(b.w - 500)).toBeLessThanOrEqual(2);
  expect(b.w / b.h).toBeCloseTo(2, 1);
  await page.screenshot({ path: 'work/e2e-layout-box.png' });
});

test('a selected Overlay behind the Avatars is moved and resized where an Avatar covers it (#106)', async ({ page }) => {
  test.setTimeout(120_000);
  seedEpisode(ID, -20, true);
  await open(page);
  const k = (await page.getByTestId('stage').boundingBox())!.width / 1920;
  await page.locator('.timeline-area').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Home');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => page.getByTestId('preview-canvas').getAttribute('data-frame'), { timeout: 30_000 }).toBe('150');
  // the logo (box 40,40 400×200) overlaps the host's art (from x ≈ 139, y ≈ 77)
  await page.locator('[data-lane="overlays:0"] [data-item="o1"]').click();
  await page.getByLabel('Placement').selectOption('behind');
  const box = page.locator('[data-testid="layout-box"][data-clip="o1"]');
  await expect(box).toHaveClass(/behind/);
  await expect(box).toHaveClass(/selected/);
  const host = page.locator('[data-testid="layout-avatar"][data-avatar="host"]');
  const hostBefore = (await host.boundingBox())!;
  // grab the box at (300, 150), inside the host's art, and the corner handle, also inside it
  await dragBy(page, box, 60, 30, { x: 260 * k, y: 110 * k });
  await dragBy(page, box.getByTestId('layout-resize'), 100 * k, 0);
  await expect(page.getByLabel('Placement')).toHaveValue('behind');
  expect(await host.boundingBox()).toEqual(hostBefore);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  const saved = JSON.parse(readFileSync(path.join(W, 'episodes', ID, 'episode.json'), 'utf8')) as Episode;
  const b = saved.overlays[0][0].box!;
  expect(Math.abs(b.x - (40 + 60 / k))).toBeLessThanOrEqual(1);
  expect(Math.abs(b.y - (40 + 30 / k))).toBeLessThanOrEqual(1);
  expect(Math.abs(b.w - 500)).toBeLessThanOrEqual(2);
  expect(saved.avatars.find(a => a.id === 'host')!.layout).toEqual({ x: 640, y: 1080, scale: 1, flip: false });
  await page.screenshot({ path: 'work/e2e-layout-behind.png' });
  // not selected, a box behind the Avatars is under them again: the same spot grabs the host
  await page.keyboard.press('Escape');
  await expect(box).not.toHaveClass(/selected/);
  const bb = (await box.boundingBox())!;
  const spot = { x: bb.x + 10, y: bb.y + bb.height - 10 };
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-testid]')?.getAttribute('data-testid'), spot)).toBe('layout-avatar');
});

test('a Layout preset is saved, offered for the same frame size only, applied by Avatar order, and deleted', async ({ page, request }) => {
  seedEpisode(ID, -20, true);
  for (const p of (await (await request.get(`${base}/api/layouts`)).json()).presets as { id: string }[]) await request.delete(`${base}/api/layouts/${p.id}`);
  await open(page);
  await page.getByRole('button', { name: 'Layout ▾' }).click();
  await expect(page.getByText('No saved presets for 1920×1080 yet.')).toBeVisible();
  await page.getByRole('textbox', { name: 'Preset name' }).fill('Two shot');
  await page.getByRole('button', { name: 'Save this Layout' }).click();
  await expect(page.getByRole('menuitem', { name: /Apply “Two shot”/ })).toBeVisible();
  // a preset for another size isn't offered here
  await request.post(`${base}/api/layouts`, { data: { name: 'Portrait', width: 1080, height: 1920, avatars: [] } });
  await expect(page.getByRole('menuitem', { name: /Portrait/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Layout ▾' }).click();

  await field(page, 'X').fill('300');
  await field(page, 'X').press('Enter');
  await expect(field(page, 'X')).toHaveValue('300');
  await page.getByRole('button', { name: 'Layout ▾' }).click();
  await page.screenshot({ path: 'work/e2e-layout-presets.png' });
  await page.getByRole('menuitem', { name: /Apply “Two shot”/ }).click();
  await expect(field(page, 'X')).toHaveValue('640');
  // one undo step
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(field(page, 'X')).toHaveValue('300');

  await page.getByRole('button', { name: 'Layout ▾' }).click();
  await page.getByRole('button', { name: 'Delete preset Two shot' }).click();
  // a second press confirms
  await expect(page.getByRole('menuitem', { name: /Apply “Two shot”/ })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm: delete preset Two shot' }).click();
  await expect(page.getByText('No saved presets for 1920×1080 yet.')).toBeVisible();
});

// Preview playback (spec §9): the real engine and compositor, the AudioContext clock with chunked
// decode, exact seeks from checkpoints, and the shuttle.
import { expect, test, type Page } from '@playwright/test';
import { PNG } from 'pngjs';
import { isolatedPort } from '../playwright.config';
import { seedEpisode } from './episode-fixture';

// Timed playback needs a real GPU: the default headless shell draws WebGL with SwiftShader on the
// CPU, which can't hold 30 fps while other work runs, so "dropping frames" showed for real. The full
// Chromium build uses the hardware GPU (it falls back to SwiftShader where there is none).
test.use({ channel: 'chromium' });

const base = `http://127.0.0.1:${isolatedPort}`;
const ID = 'pv-demo';
const canvas = (page: Page) => page.getByTestId('preview-canvas');
const frameShown = (page: Page) => canvas(page).getAttribute('data-frame').then(Number);

async function open(page: Page) {
  seedEpisode(ID);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${base}/episode/${ID}`);
  // the previous test's closed tab may still hold the Episode lock until it lapses: take over
  const banner = page.getByTestId('episode-lock'), chip = page.getByTestId('palette-item').first();
  await expect(banner.or(chip.and(page.locator('[draggable="true"]')))).toBeVisible();
  if (await banner.isVisible()) await banner.getByRole('button', { name: 'Open in this tab; take over' }).click();
  await expect(chip).toHaveAttribute('draggable', 'true');
  await expect(canvas(page)).toHaveAttribute('data-frame', '0', { timeout: 20_000 });
  await page.locator('.timeline-area').click({ position: { x: 5, y: 5 } });
}
/** The stage as RGBA pixels. */
async function pixels(page: Page) {
  const png = PNG.sync.read(await canvas(page).screenshot());
  return png;
}
/** Fraction of pixels that differ between two shots of the stage. */
function changed(a: PNG, b: PNG) {
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 24) n++;
  return n / (a.width * a.height);
}

test('the preview draws both Avatars with the real engine, and a seek shows the exact frame', async ({ page }) => {
  await open(page);
  // the Avatars stand on the frame's bottom: the lower half has drawn art, left and right
  const shot = await pixels(page);
  const lit = (x0: number, x1: number) => {
    let n = 0;
    for (let y = Math.floor(shot.height * 0.5); y < shot.height; y += 4) for (let x = Math.floor(shot.width * x0); x < shot.width * x1; x += 4) {
      const i = (y * shot.width + x) * 4;
      if (shot.data[i] + shot.data[i + 1] + shot.data[i + 2] > 120) n++;
    }
    return n;
  };
  expect(lit(0.2, 0.45)).toBeGreaterThan(50);
  expect(lit(0.55, 0.85)).toBeGreaterThan(50);
  await page.screenshot({ path: 'work/e2e-preview.png' });
  // arrow steps and jumps show exactly that frame (restore a checkpoint, then step)
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => frameShown(page)).toBe(30);
  await page.keyboard.press('End');
  await expect.poll(() => frameShown(page), { timeout: 20_000 }).toBe(1800);
  // the same frame twice draws the same picture: motion is a pure function of the frame
  await page.keyboard.press('Home');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => frameShown(page)).toBe(150);
  const at150 = await pixels(page);
  await page.keyboard.press('End');
  await expect.poll(() => frameShown(page)).toBe(1800);
  await page.keyboard.press('Home');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => frameShown(page)).toBe(150);
  expect(changed(at150, await pixels(page))).toBeLessThan(0.001);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => frameShown(page)).toBe(151);
  // resizing clears the canvas; the paused frame is drawn again at the new size
  const before = await pixels(page);
  await page.setViewportSize({ width: 1400, height: 950 });
  await expect.poll(async () => { const now = await pixels(page); return now.width !== before.width && litShare(now) > 0.05; }).toBe(true);
});
/** Share of the lower half's pixels with drawn art. */
function litShare(png: PNG) {
  let n = 0, all = 0;
  for (let y = Math.floor(png.height / 2); y < png.height; y += 4) for (let x = 0; x < png.width; x += 4) {
    const i = (y * png.width + x) * 4; all++;
    if (png.data[i] + png.data[i + 1] + png.data[i + 2] > 120) n++;
  }
  return n / all;
}

test('playback follows the AudioContext clock and schedules decoded chunks; shuttle and loop', async ({ page }) => {
  await open(page);
  await page.keyboard.press(' ');
  await expect(canvas(page)).toHaveAttribute('data-audio', 'running');
  await expect.poll(async () => Number(await canvas(page).getAttribute('data-scheduled'))).toBeGreaterThan(0);
  // one second of audio clock is ~30 frames of playhead
  const t0 = await page.evaluate(() => performance.now()), f0 = await frameShown(page);
  await page.waitForTimeout(1000);
  const f1 = await frameShown(page), t1 = await page.evaluate(() => performance.now());
  const perSecond = (f1 - f0) / ((t1 - t0) / 1000);
  expect(perSecond).toBeGreaterThan(24);
  expect(perSecond).toBeLessThan(36);
  await expect(page.getByTestId('dropping')).toHaveCount(0);
  // steady playback never flashes "Simulating…" (a tick with nothing new to step is not missing)
  let flashes = 0;
  for (let i = 0; i < 20; i++) { flashes += await page.getByTestId('simulating').count(); await page.waitForTimeout(25); }
  expect(flashes).toBe(0);
  // 2×: twice as fast; 4×: silent (nothing more scheduled), still advancing
  await page.keyboard.press('l');
  await expect(page.getByTestId('rate')).toHaveText('2×');
  const g0 = await frameShown(page);
  await page.waitForTimeout(1000);
  expect((await frameShown(page)) - g0).toBeGreaterThan(45);
  await page.keyboard.press('l');
  await expect(page.getByTestId('rate')).toHaveText('4×');
  await page.waitForTimeout(100);
  expect(Number(await canvas(page).getAttribute('data-scheduled'))).toBe(0);
  // reverse: each tick shows the exact frame, going back
  await page.keyboard.press('j');
  const r0 = await frameShown(page);
  await page.waitForTimeout(500);
  expect(await frameShown(page)).toBeLessThan(r0);
  await page.keyboard.press('k');
  // loop: in [300, 360) plays round
  await page.keyboard.press('Home');
  for (let i = 0; i < 10; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('i');
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('o');
  await page.keyboard.press('Control+l');
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowLeft');
  // the paused seeks draw asynchronously: wait for 300, or the first samples can still read an
  // earlier seek's frame (120–240 seen) before playback draws its first frame
  await expect.poll(() => frameShown(page)).toBe(300);
  await page.keyboard.press(' ');
  const seen = new Set<number>();
  for (let i = 0; i < 30; i++) { seen.add(await frameShown(page)); await page.waitForTimeout(100); }
  await page.keyboard.press('k');
  expect(Math.max(...seen)).toBeLessThan(361);
  expect(Math.min(...seen)).toBeGreaterThanOrEqual(300);
  expect([...seen].some(f => f > 340) && [...seen].some(f => f < 320)).toBe(true);
});

test('an edit redraws the paused frame from refilled checkpoints', async ({ page }) => {
  await open(page);
  for (let i = 0; i < 20; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => frameShown(page)).toBe(600);
  const before = await pixels(page);
  // the host's Pose switch at 600 cuts to Leaning: moving it to 700 shows Standing at 600 again
  await page.locator('[data-lane="pose:host"] [data-testid="pose-switch"]').first().click();
  await page.getByRole('spinbutton', { name: 'At' }).fill('700');
  await page.getByRole('spinbutton', { name: 'At' }).press('Enter');
  await expect.poll(async () => changed(before, await pixels(page)), { timeout: 10_000 }).toBeGreaterThan(0.002);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => changed(before, await pixels(page)), { timeout: 10_000 }).toBeLessThan(0.001);
});

test('when drawing falls behind, audio wins: the clock keeps time, frames drop, the indicator shows', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 12 });
  try {
    await page.keyboard.press(' ');
    await expect(page.getByTestId('dropping')).toBeVisible({ timeout: 20_000 });
    // the playhead still follows the clock (about 30 frames a second), not the slow drawing
    const t0 = await page.evaluate(() => performance.now()), f0 = await frameShown(page);
    await page.waitForTimeout(3000);
    const f1 = await frameShown(page), t1 = await page.evaluate(() => performance.now());
    expect((f1 - f0) / ((t1 - t0) / 1000)).toBeGreaterThan(20);
    await page.screenshot({ path: 'work/e2e-preview-dropping.png' });
  } finally { await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }); }
  await page.keyboard.press('k');
  await expect(page.getByTestId('dropping')).toHaveCount(0);
});

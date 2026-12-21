// Make short from range (spec §12): from the editor's In/Out to a new 1080×1920 Episode that opens
// with its Avatars stacked, one above the other (#78).
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { isolatedPort } from '../playwright.config';
import { seedEpisode, W } from './episode-fixture';
import type { Episode } from '../src/episode/types';
import { cacheFile, type LipsyncCache } from '../src/media/cache-files';

const base = `http://127.0.0.1:${isolatedPort}`;
const ID = 'sh-demo', SHORT = 'sh-demo-short';

async function openEditor(page: Page, id: string) {
  await page.goto(`${base}/episode/${id}`);
  const banner = page.getByTestId('episode-lock'), chip = page.getByTestId('palette-item').first();
  await expect(banner.or(chip.and(page.locator('[draggable="true"]')))).toBeVisible();
  if (await banner.isVisible()) await banner.getByRole('button', { name: 'Open in this tab; take over' }).click();
  await expect(chip).toHaveAttribute('draggable', 'true');
  await page.locator('.timeline-area').click({ position: { x: 5, y: 5 } });
}

test('Make short cuts [In, Out) into a new 1080×1920 Episode that opens with its Avatars stacked (#78)', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  seedEpisode(ID, -20, true);
  for (const id of [SHORT, `${SHORT}-2`]) rmSync(path.join(W, 'episodes', id), { recursive: true, force: true });
  await openEditor(page, ID);
  await expect(page.getByRole('button', { name: 'Make short…' })).toBeDisabled();
  // In at 2 s, Out at 12 s
  await page.keyboard.press('Home');
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('i');
  for (let i = 0; i < 10; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('o');
  await page.getByRole('button', { name: 'Make short…' }).click();
  await expect(page.getByRole('textbox', { name: 'Short name' })).toHaveValue(SHORT);
  await expect(page.getByRole('combobox', { name: 'Framing' })).toHaveValue('stacked');
  await page.screenshot({ path: 'work/e2e-short-form.png' });
  await page.getByRole('form', { name: 'Make short' }).getByRole('button', { name: 'Make short' }).click();
  await expect(page.getByTestId('short-made')).toContainText(SHORT, { timeout: 60_000 });

  const short = JSON.parse(readFileSync(path.join(W, 'episodes', SHORT, 'episode.json'), 'utf8')) as Episode;
  expect([short.width, short.height]).toEqual([1080, 1920]);
  expect(short.derivedFrom).toEqual({ episodeId: ID, inFrame: 60, outFrame: 360 });
  expect(short.behaviorOffsetFrames).toBe(60);
  expect(short.avatars.map(a => a.id)).toEqual(['host', 'guest']);
  // stacked: both centred, host in the top half, guest in the bottom half; stored rounded
  expect(short.avatars.map(a => a.layout.x)).toEqual([540, 540]);
  for (const a of short.avatars) expect(a.layout.scale).toBe(Math.round(a.layout.scale * 1000) / 1000);
  expect(short.avatars[0].layout.y).toBeLessThanOrEqual(960);
  expect(short.avatars[1].layout.y).toBeGreaterThan(960);
  expect(existsSync(path.join(W, 'episodes', SHORT, 'media/nur.wav'))).toBe(true);
  expect(existsSync(path.join(W, 'episodes', SHORT, 'media/logo.png'))).toBe(true);

  // a second Short of the same range gets the next free name
  await page.getByRole('button', { name: 'Make short…' }).click();
  await expect(page.getByRole('textbox', { name: 'Short name' })).toHaveValue(`${SHORT}-2`);
  await page.getByRole('form', { name: 'Make short' }).getByRole('button', { name: 'Cancel' }).click();

  // open it: 10 s, portrait, and the preview draws both Avatars
  await page.getByTestId('short-made').getByRole('link', { name: SHORT }).click();
  await expect(page.getByRole('heading', { name: SHORT })).toBeVisible();
  // (a lock left by an earlier run of this test on the same id)
  const banner = page.getByTestId('episode-lock');
  if (await banner.isVisible().catch(() => false)) await banner.getByRole('button', { name: 'Open in this tab; take over' }).click();
  await expect(page.locator('.episode-bar')).toContainText('1080×1920');
  await expect(page.locator('.episode-bar')).toContainText('00:10.00');
  await expect.poll(() => page.locator('canvas.preview-canvas').getAttribute('data-frame'), { timeout: 30_000 }).toBe('0');
  // the sliced cues are already cached under the new WAV's hash; opening it analyses its loudness
  const sha = short.media[short.avatars[0].speaker.media].sha256;
  const cues = JSON.parse(readFileSync(path.join(W, 'episodes', SHORT, cacheFile(sha, 'lipsync')), 'utf8')) as LipsyncCache;
  expect(cues.duration).toBe(10);
  expect(cues.mouthCues[0].start).toBe(0);
  await expect.poll(() => existsSync(path.join(W, 'episodes', SHORT, cacheFile(sha, 'peaks'))), { timeout: 30_000 }).toBe(true);
  // the editor picks the finished caches up without a reload: Nur talks for the first 8 s, Sam the last 2
  await expect.poll(() => page.getByTestId('wave-canvas').first().evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let k = 3; k < d.length; k += 4) if (d[k] > 0) n++; return n;
  }), { timeout: 30_000 }).toBeGreaterThan(1000);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'work/e2e-short.png' });

});

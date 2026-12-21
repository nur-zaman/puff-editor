// Rendering (spec §11): queued from the editor, run by the /render tab with the real engine and
// compositor, checked with ffprobe. The isolated server cuts segments at 45 frames.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { isolatedPort } from '../playwright.config';
import { seedEpisode, W } from './episode-fixture';

const base = `http://127.0.0.1:${isolatedPort}`;
const ID = 'rn-demo';
const exportsDir = () => path.join(W, 'episodes', ID, 'exports');
const jobsDir = () => path.join(exportsDir(), '.jobs');
const outputs = () => existsSync(exportsDir()) ? readdirSync(exportsDir()).filter(f => !f.startsWith('.')) : [];
const probe = (file: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-count_frames', '-of', 'json', file], { encoding: 'utf8' })) as { streams: Record<string, string | number>[] };

async function openEditor(page: Page) {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${base}/episode/${ID}`);
  const banner = page.getByTestId('episode-lock'), chip = page.getByTestId('palette-item').first();
  await expect(banner.or(chip.and(page.locator('[draggable="true"]')))).toBeVisible();
  if (await banner.isVisible()) await banner.getByRole('button', { name: 'Open in this tab; take over' }).click();
  await expect(chip).toHaveAttribute('draggable', 'true');
  await page.locator('.timeline-area').click({ position: { x: 5, y: 5 } });
}
async function marks(page: Page, from: number, to: number) {
  await page.keyboard.press('Home');
  for (let i = 0; i < Math.floor(from / 30); i++) await page.keyboard.press('Shift+ArrowRight');
  for (let i = 0; i < from % 30; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('i');
  for (let i = 0; i < Math.floor((to - from) / 30); i++) await page.keyboard.press('Shift+ArrowRight');
  for (let i = 0; i < (to - from) % 30; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('o');
}
/** The one job in the queue, as the server sees it. */
async function onlyJob(page: Page) {
  const { jobs } = await (await page.request.get(`${base}/api/render/jobs`)).json() as { jobs: { id: string; state: string; rendered: number; segmentsDone: number[] }[] };
  return jobs[0] ?? null;
}
async function queue(page: Page, item: string, shot?: string) {
  await page.getByRole('button', { name: 'Render ▾' }).click();
  if (shot) await page.screenshot({ path: shot });
  await page.getByRole('menuitem', { name: item }).click();
}

/** Discards every job (jobs persist across server runs; a stale one would be picked up first). */
async function clearQueue(page: Page) {
  const { jobs } = await (await page.request.get(`${base}/api/render/jobs`)).json() as { jobs: { id: string }[] };
  for (const j of jobs) await page.request.delete(`${base}/api/render/jobs/${j.id}`);
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

test('an MP4 range render: queued in the editor, drawn on /render, joined from segments, checked by ffprobe', async ({ page, context }) => {
  await clearQueue(page);
  seedEpisode(ID, -20, true);
  await openEditor(page);
  await marks(page, 60, 165);                      // 105 frames: segments of 45, 45 and 15
  const before = outputs();
  // queuing opens the /render tab (#63), which starts the job
  const opened = context.waitForEvent('page');
  await queue(page, 'MP4 of I→O range', 'work/e2e-render-menu.png');
  const render = await opened;
  await expect(render).toHaveURL(`${base}/render`);
  await expect(page.getByTestId('render-status')).toContainText(/queued|rendering/);
  await expect(render.getByTestId('render-title')).toContainText(`${ID} · MP4 · frames 60–165`);
  await expect(render.getByTestId('render-stats')).toContainText('fps', { timeout: 60_000 });
  await render.screenshot({ path: 'work/e2e-render-page.png' });
  await expect(render.getByTestId('render-done').locator('li')).toHaveCount(1, { timeout: 180_000 });
  const output = await render.getByTestId('render-done').locator('li').getAttribute('data-output');
  expect(output).toMatch(new RegExp(`^exports/${ID}-\\d{4}-\\d{2}-\\d{2}-\\d{4}(-\\d+)?\\.mp4$`));
  // the editor heard it finish
  await expect(page.getByTestId('render-done')).toContainText(output!);
  const file = path.join(W, 'episodes', ID, output!);
  const [video, audio] = probe(file).streams;
  expect(video).toMatchObject({ codec_name: 'h264', profile: 'High', pix_fmt: 'yuv420p', width: 1920, height: 1080, r_frame_rate: '30/1', nb_read_frames: '105',
    color_range: 'tv', color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709' });
  expect(audio).toMatchObject({ codec_name: 'aac', sample_rate: '48000', channels: 2 });
  expect(Math.abs(Number(audio.duration) - 105 / 30)).toBeLessThan(0.05);
  expect(outputs().filter(f => !before.includes(f))).toHaveLength(1);
  expect(existsSync(jobsDir()) ? readdirSync(jobsDir()) : []).toHaveLength(0);
  // a frame of the render shows both Avatars (the art is drawn, not black)
  const frame = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=192:108,format=gray', '-f', 'rawvideo', '-']);
  const lit = [...frame.subarray(54 * 192)].filter(v => v > 60).length;
  expect(lit / (54 * 192)).toBeGreaterThan(0.1);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-frames:v', '1', 'work/e2e-render-frame.png']);
  // §13.2: the browser's per-frame cost at 1920×1080 (rig, draw, video decode, readback)
  const cost = await render.getByTestId('render-cost').textContent();
  writeFileSync('work/e2e-render-cost.txt', `${cost}\n${await render.getByTestId('render-stats').textContent()}\n`);
  await render.close();
});

test('an Alpha export of a range: ProRes 4444 with straight alpha and pcm_s24le', async ({ page, context }) => {
  await clearQueue(page);
  await openEditor(page);
  await marks(page, 30, 60);
  const opened = context.waitForEvent('page');
  await queue(page, 'Alpha export of I→O range');
  const render = await opened;
  await expect(render.getByTestId('render-done').locator('li')).toHaveCount(1, { timeout: 180_000 });
  const output = (await render.getByTestId('render-done').locator('li').getAttribute('data-output'))!;
  expect(output).toMatch(/-alpha\.mov$/);
  const file = path.join(W, 'episodes', ID, output);
  const [video, audio] = probe(file).streams;
  expect(video).toMatchObject({ codec_name: 'prores', profile: '4444', width: 1920, height: 1080, nb_read_frames: '30', color_space: 'bt709' });
  expect(String(video.pix_fmt)).toMatch(/^yuva444p1[02]le$/);
  expect(audio).toMatchObject({ codec_name: 'pcm_s24le', sample_rate: '48000', channels: 2 });
  // transparent around the Avatars, opaque on them; no Background or Overlays in an Alpha export
  const alpha = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'alphaextract,scale=192:108,format=gray', '-f', 'rawvideo', '-']);
  expect(alpha[2 * 192 + 2]).toBeLessThan(3);
  const opaque = [...alpha].filter(v => v > 250).length / alpha.length;
  expect(opaque).toBeGreaterThan(0.1);
  expect(opaque).toBeLessThan(0.8);
  await render.close();
});

test('cancel keeps the job resumable; resume finishes it with every frame; discard deletes a job', async ({ page, context }) => {
  await clearQueue(page);
  await openEditor(page);
  await marks(page, 0, 270);                       // 6 segments
  const opened = context.waitForEvent('page');
  await queue(page, 'MP4 of I→O range');
  const render = await opened;
  const tabs = context.pages().length;
  await expect.poll(async () => (await onlyJob(page))?.segmentsDone.length ?? 0, { timeout: 120_000 }).toBeGreaterThan(1);
  await render.getByRole('button', { name: 'Cancel' }).click();
  await expect(render.getByTestId('render-phase')).toContainText('Cancelled');
  const job = render.getByTestId('render-queue').locator('li[data-state="cancelled"]');
  await expect(job).toHaveCount(1);
  const { jobs } = await (await page.request.get(`${base}/api/render/jobs`)).json() as { jobs: { id: string }[] };
  expect(jobs).toHaveLength(1);
  const jobId = jobs[0].id;
  const kept = readdirSync(path.join(jobsDir(), jobId));
  expect(kept.filter(f => /^seg_\d{3}\.mp4$/.test(f)).length).toBeGreaterThan(0);
  expect(kept.some(f => f.endsWith('.part'))).toBe(false);
  await job.getByRole('button', { name: 'Resume' }).click();
  await expect(render.getByTestId('render-done').locator('li')).toHaveCount(1, { timeout: 180_000 });
  const output = (await render.getByTestId('render-done').locator('li').getAttribute('data-output'))!;
  expect(probe(path.join(W, 'episodes', ID, output)).streams[0].nb_read_frames).toBe('270');
  // resuming after a Library Pose changed asks first; Cancel while it asks stops the job
  await openEditor(page);
  await marks(page, 0, 270);
  await queue(page, 'MP4 of I→O range');
  await expect.poll(async () => (await onlyJob(page))?.segmentsDone.length ?? 0, { timeout: 120_000 }).toBeGreaterThan(0);
  await render.getByRole('button', { name: 'Cancel' }).click();
  const stopped = render.getByTestId('render-queue').locator('li[data-state="cancelled"]');
  await expect(stopped).toHaveCount(1);
  const rig = path.join(W, 'library/characters/tl-nur/poses/standing/rig.json');
  writeFileSync(rig, `${readFileSync(rig, 'utf8')}
`);
  await stopped.getByRole('button', { name: 'Resume' }).click();
  await expect(render.getByTestId('render-question')).toContainText('tl-nur/standing');
  // a second /render tab waits while this one runs the queue
  const second = await context.newPage();
  await second.goto(`${base}/render`);
  await expect(second.getByTestId('render-title')).toContainText('Another render tab is running the queue');
  await second.close();
  await render.getByRole('button', { name: 'Cancel' }).click();
  await expect(render.getByTestId('render-question')).toBeHidden();
  await expect(render.getByTestId('render-phase')).toContainText('Cancelled');
  await expect(render.getByTestId('render-queue').locator('li[data-state="cancelled"]')).toHaveCount(1);
  await render.getByTestId('render-queue').locator('li[data-state="cancelled"]').getByRole('button', { name: 'Discard' }).click();
  await expect(render.getByTestId('render-queue').locator('li')).toHaveCount(0);

  // discard: a cancelled job and its folder go
  await openEditor(page);
  await marks(page, 0, 270);
  await queue(page, 'MP4 of I→O range');
  await expect.poll(async () => (await onlyJob(page))?.rendered ?? 0, { timeout: 120_000 }).toBeGreaterThan(0);
  await render.getByRole('button', { name: 'Cancel' }).click();
  const cancelled = render.getByTestId('render-queue').locator('li[data-state="cancelled"]');
  await expect(cancelled).toHaveCount(1);
  await cancelled.getByRole('button', { name: 'Discard' }).click();
  await expect(render.getByTestId('render-queue').locator('li')).toHaveCount(0);
  expect(existsSync(jobsDir()) ? readdirSync(jobsDir()) : []).toHaveLength(0);
  // while a /render tab runs the queue, queuing doesn't open (or reload) another one
  expect(context.pages()).toHaveLength(tabs);
});

test('queuing with the render page blocked says to open it, with a link (#63)', async ({ page, context }) => {
  await clearQueue(page);
  await openEditor(page);
  await marks(page, 0, 30);
  // a pop-up blocker: window.open returns null
  await page.evaluate(() => { window.open = () => null; });
  const tabs = context.pages().length;
  await queue(page, 'MP4 of I→O range');
  const notice = page.getByTestId('render-open-page');
  await expect(notice).toContainText('blocked the render page');
  const link = notice.getByRole('link', { name: 'Open the render page ↗' });
  await expect(link).toHaveAttribute('href', '/render');
  expect(context.pages()).toHaveLength(tabs);
  const opened = context.waitForEvent('page');
  await link.click();
  const render = await opened;
  await expect(render.getByTestId('render-done').locator('li')).toHaveCount(1, { timeout: 180_000 });
  await expect(notice).toBeHidden();
  await render.close();
});

test('a /render tab that stops sending fails its job with a message; Resume keeps the finished segments (#75)', async ({ page, context }) => {
  await clearQueue(page);
  await openEditor(page);
  await marks(page, 0, 270);                       // 6 segments
  const opened = context.waitForEvent('page');
  await queue(page, 'MP4 of I→O range');
  let render = await opened;
  await expect.poll(async () => (await onlyJob(page))?.segmentsDone.length ?? 0, { timeout: 120_000 }).toBeGreaterThan(0);
  // the tab goes away mid-segment (as a hung or crashed one would): the job fails instead of staying running
  await render.close();
  await expect.poll(async () => (await onlyJob(page))?.state, { timeout: 60_000 }).toBe('failed');
  const failed = await (await page.request.get(`${base}/api/render/jobs`)).json() as { jobs: { id: string; error: string; segmentsDone: number[] }[] };
  expect(failed.jobs[0].error).toMatch(/^The render page sent no frames for 20 s: it hung, crashed or was closed\./);
  expect(failed.jobs[0].segmentsDone.length).toBeGreaterThan(0);
  render = await context.newPage();
  await render.goto(`${base}/render`);
  const job = render.getByTestId('render-queue').locator('li[data-state="failed"]');
  await expect(job).toContainText('sent no frames');
  await job.getByRole('button', { name: 'Resume' }).click();
  await expect(render.getByTestId('render-done').locator('li')).toHaveCount(1, { timeout: 180_000 });
  const output = (await render.getByTestId('render-done').locator('li').getAttribute('data-output'))!;
  expect(probe(path.join(W, 'episodes', ID, output)).streams[0].nb_read_frames).toBe('270');
  await render.close();
});

test('two /render tabs in different browsers: one runs the job, the other waits and takes over when it closes (#103)', async ({ page, context, browser }) => {
  await clearQueue(page);
  await openEditor(page);
  await marks(page, 0, 270);                       // 6 segments
  const opened = context.waitForEvent('page');
  await queue(page, 'MP4 of I→O range');
  const first = await opened;
  // another browser profile: the Web Lock doesn't see the first tab, the server's claim does
  const other = await browser.newContext();
  const second = await other.newPage();
  await second.goto(`${base}/render`);
  await expect(second.getByTestId('render-title')).toContainText('Another /render tab is running this job');
  await expect.poll(async () => (await onlyJob(page))?.segmentsDone.length ?? 0, { timeout: 120_000 }).toBeGreaterThan(1);
  expect((await onlyJob(page))?.state).toBe('running');
  // the first tab closes mid-render: its event stream closes, so it lets go of the job, and the
  // second takes over and finishes it with every frame
  await first.close();
  await expect(second.getByTestId('render-title')).toContainText(`${ID} · MP4 · frames 0–270`, { timeout: 15_000 });
  await expect(second.getByTestId('render-done').locator('li')).toHaveCount(1, { timeout: 180_000 });
  const output = (await second.getByTestId('render-done').locator('li').getAttribute('data-output'))!;
  expect(probe(path.join(W, 'episodes', ID, output)).streams[0].nb_read_frames).toBe('270');
  await other.close();
});

test('a refused render opens no /render tab, and its message stays one line in the header (#108)', async ({ page, context }) => {
  await clearQueue(page);
  await openEditor(page);
  const message = "Rhubarb was not found at C:/app/vendor/rhubarb/rhubarb.exe, so lip sync can't be made. To install it, run `npm run setup`, or start.bat (or use Install Rhubarb in the editor).";
  await page.route(`**/api/episodes/${ID}/render`, route => route.fulfill({ status: 424, json: { error: message } }));
  const header = page.locator('.episode-bar');
  const height = (await header.boundingBox())!.height;
  const tabs = context.pages().length;
  await queue(page, 'MP4 (whole Episode)');
  const error = page.getByTestId('render-error');
  await expect(error).toContainText('Rhubarb was not found');
  await page.waitForTimeout(500);
  expect(context.pages()).toHaveLength(tabs);
  // one line: the header doesn't grow
  expect((await header.boundingBox())!.height).toBeLessThanOrEqual(height + 1);
  await expect(error.getByRole('button', { name: /Rhubarb/ })).toHaveAttribute('title', message);
  // the whole message, on a click
  await error.getByRole('button', { name: /Rhubarb/ }).click();
  await expect(page.getByTestId('render-error-full')).toHaveText(message);
  await page.screenshot({ path: 'work/e2e-render-refused.png' });
  await error.getByRole('button', { name: 'Dismiss' }).click();
  await expect(error).toHaveCount(0);
});

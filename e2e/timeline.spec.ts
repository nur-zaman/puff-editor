import { expect, test, type Page } from '@playwright/test';
import { cpSync, rmSync } from 'node:fs';
import path from 'node:path';
import { isolatedPort } from '../playwright.config';
import { createEpisode } from '../src/episode/create';
import { avatar, json, LENGTH, sample, seedEpisode, W } from './episode-fixture';

// Runs against the second dev server, whose Workspace is work/e2e-workspace (git-ignored).
const base = `http://127.0.0.1:${isolatedPort}`;
test.beforeAll(() => { seedEpisode(); });

/** Mean brightness of a canvas between two frames of the fitted view. */
const brightness = (page: Page, canvas: number, from: number, to: number) => page.evaluate(([i, a, b, length]) => {
  const c = document.querySelectorAll<HTMLCanvasElement>('[data-testid="lipsync-canvas"]')[i];
  const ppf = c.clientWidth / (length * 1.02), dpr = c.width / c.clientWidth;
  const x0 = Math.floor(a * ppf * dpr), x1 = Math.floor(b * ppf * dpr);
  const d = c.getContext('2d')!.getImageData(x0, 0, x1 - x0, c.height).data;
  let sum = 0;
  for (let k = 0; k < d.length; k += 4) sum += (d[k] + d[k + 1] + d[k + 2]) * d[k + 3] / 255;
  return sum / (d.length / 4);
}, [canvas, from, to, LENGTH] as const);

test('the Episode page lays out palette, preview, transport, overview, grouped lanes and inspector', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(base + '/episode/tl-demo');
  await expect(page.getByRole('heading', { name: 'tl-demo' })).toBeVisible();
  // palette, transport, inspector
  const palette = page.getByRole('complementary', { name: 'Palette' });
  for (const h of ['Motions', 'Expressions', 'Poses · Nur', 'Poses · Sam', 'Mute-mouth', 'Overlays', 'Backgrounds']) await expect(palette.getByRole('heading', { name: h, exact: true })).toBeVisible();
  await expect(palette.getByText('greet', { exact: true })).toBeVisible();
  await expect(page.getByTestId('timecode')).toHaveText('00:00.00');
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('/ 01:00.00');
  await expect(page.getByRole('complementary', { name: 'Inspector' })).toContainText('Nothing selected.');
  await expect(page.getByTestId('stage')).toBeVisible();
  // lanes: eight groups, one sub-row per Avatar for the Avatar kinds, two Overlay lanes
  await expect(page.locator('.group-toggle')).toHaveCount(8);
  await expect(page.locator('[data-lane^="voice:"] .sub-label')).toHaveText(['Nur', 'Sam']);
  await expect(page.locator('[data-lane^="overlays:"]')).toHaveCount(2);
  await expect(page.getByTestId('motion')).toHaveText(['◆nod', '◆greet', '◆tilt']);
  await expect(page.getByTestId('overlay')).toHaveText(['logo.png', 'logo.png · cutaway']);
  await expect(page.getByTestId('background')).toHaveText('studio.png');
  // Pose lane: switch labels, the crossfade drawn as a gradient, a missing Pose marked as an error
  await expect(page.getByTestId('pose-switch')).toHaveText(['→ Leaning, cut', '⤳ 15 f → Standing', '→ ghost']);
  await expect(page.locator('.pose-switch.error')).toHaveText('→ ghost');
  expect(await page.locator('.item.pose-fade').first().evaluate(e => getComputedStyle(e).backgroundImage)).toContain('linear-gradient');
  await expect(page.locator('.item.pose-held').first()).toContainText('Standing');
  // Expression ranges show their fades
  expect(await page.getByTestId('expression').first().locator('.shape').evaluate(e => getComputedStyle(e).clipPath)).toContain('polygon');

  // canvases: the waveform draws, and the lip sync curve is darkened under Mute-mouth
  await expect.poll(() => page.getByTestId('wave-canvas').first().evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let k = 3; k < d.length; k += 4) if (d[k] > 0) n++; return n;
  })).toBeGreaterThan(1000);
  const talkingOpen = await brightness(page, 0, 820, 890), muted = await brightness(page, 0, 670, 790);
  expect(talkingOpen).toBeGreaterThan(20);
  expect(muted).toBeLessThan(talkingOpen * 0.6);
  await page.screenshot({ path: 'work/e2e-timeline.png' });

  // groups collapse to one summary row and expand again
  await page.getByRole('button', { name: 'Collapse Motions' }).click();
  await expect(page.getByTestId('motion')).toHaveCount(0);
  await expect(page.locator('[data-lane="motions:summary"] .summary-mark')).toHaveCount(3);
  await page.getByRole('button', { name: 'Expand Motions' }).click();
  await expect(page.getByTestId('motion')).toHaveCount(3);

  // selecting shows the item in the inspector
  await page.getByTestId('motion').first().click();
  await expect(page.getByRole('combobox', { name: 'Motion' })).toHaveValue('nod');
  await expect(page.getByRole('spinbutton', { name: 'At' })).toHaveValue('90');
});

test('the playhead, zoom and overview window follow the keys and the mouse', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(base + '/episode/tl-demo');
  const time = page.getByTestId('timecode');
  await expect(time).toHaveText('00:00.00');
  await page.keyboard.press('ArrowRight'); await expect(time).toHaveText('00:00.01');
  await page.keyboard.press('Shift+ArrowRight'); await expect(time).toHaveText('00:01.01');
  await page.keyboard.press('ArrowDown'); await expect(time).toHaveText('00:03.00');     // next edit point: the nod at 90
  await page.keyboard.press('ArrowUp'); await expect(time).toHaveText('00:00.00');
  await page.keyboard.press('End'); await expect(time).toHaveText('01:00.00');
  await page.keyboard.press('Home'); await expect(time).toHaveText('00:00.00');
  // clicking the ruler moves the playhead
  const ruler = page.getByTestId('ruler'), rb = (await ruler.boundingBox())!;
  await page.mouse.click(rb.x + rb.width / 2, rb.y + 5);
  await expect(time).not.toHaveText('00:00.00');
  await page.keyboard.press('Home');

  // zooming in narrows the overview window; dragging it scrolls the timeline
  const win = page.getByTestId('overview-window');
  const fitted = (await win.boundingBox())!.width;
  for (let i = 0; i < 4; i++) await page.keyboard.press('=');
  await expect.poll(async () => (await win.boundingBox())!.width).toBeLessThan(fitted / 4);
  const firstTick = () => page.locator('.ruler .tick').first().textContent();
  const before = await firstTick();
  const box = (await win.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 300, box.y + box.height / 2, { steps: 5 }); await page.mouse.up();
  await expect.poll(firstTick).not.toBe(before);
  expect((await win.boundingBox())!.x).toBeGreaterThan(box.x + 200);
  // the wheel scrolls sideways; \ fits the Episode again
  await page.keyboard.press('Backslash');
  await expect.poll(async () => Math.round((await win.boundingBox())!.width)).toBeGreaterThan(fitted - 3);
  // ] cycles the target Avatar
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('target: Nur');
  await page.keyboard.press('BracketRight');
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('target: Sam');
});

test('an Episode that does not exist shows an error with a way home', async ({ page }) => {
  await page.goto(base + '/episode/no-such-episode');
  await expect(page.getByRole('alert')).toContainText('Could not open this Episode');
  await expect(page.getByRole('link', { name: '← Home' })).toBeVisible();
});


test('a Speaker cache that cannot be made (a missing tool) is named in a banner', async ({ page }) => {
  // the e2e servers have every tool, so the server's answer is replaced with what a missing ffmpeg
  // and Rhubarb report (tests/missing-tools.test.ts checks the server side)
  seedEpisode('tl-notools');
  rmSync(path.join(W, 'episodes/tl-notools/cache/lipsync'), { recursive: true, force: true });
  const ffmpeg = 'ffmpeg was not found at PUFF_FFMPEG=C:/nope/ffmpeg.exe. Point PUFF_FFMPEG at ffmpeg.exe, or unset it to use ffmpeg from PATH.';
  const rhubarb = 'Rhubarb was not found at C:/app/vendor/rhubarb/rhubarb.exe, so lip sync can\'t be made. To install it, run `npm run setup`, or start.bat (or use Install Rhubarb in the editor).';
  let installed = false;
  await page.route('**/api/episodes/tl-notools/cache-status', route => route.fulfill({ json: { status: {}, errors: installed ? [ffmpeg] : [ffmpeg, rhubarb] } }));
  await page.route('**/api/tools', route => route.fulfill({ json: { rhubarb: { available: false, installable: true, installing: false } } }));
  // the install answers after a moment, so the progress line shows first
  await page.route('**/api/tools/rhubarb/install', async route => {
    await new Promise(r => setTimeout(r, 500));
    installed = true;
    await route.fulfill({ json: { rhubarb: { available: true, installable: true, installing: false } } });
  });
  await page.goto(base + '/episode/tl-notools');
  const banner = page.getByTestId('media-errors');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("can't be made");
  await expect(banner.getByRole('listitem')).toHaveText([ffmpeg, rhubarb]);
  await banner.getByRole('button', { name: 'Install Rhubarb' }).click();
  await expect(page.getByTestId('rhubarb-install-status')).toHaveText(/Downloading Rhubarb/);
  await expect(page.getByTestId('rhubarb-install-status')).toHaveText('Rhubarb is installed. Lip sync is being built; the Lip sync lanes fill in as each track finishes.');
  // the Rhubarb error goes; the ffmpeg one stays
  await expect(banner.getByRole('listitem')).toHaveText([ffmpeg]);
  await expect(banner.getByRole('button', { name: 'Install Rhubarb' })).toHaveCount(0);
  await banner.getByRole('button', { name: 'Dismiss' }).click();
  await expect(banner).toHaveCount(0);
});

test('caches that are still being built are asked for without 404s in the console (#108)', async ({ page }) => {
  seedEpisode('tl-building');
  rmSync(path.join(W, 'episodes/tl-building/cache'), { recursive: true, force: true });
  const errors: string[] = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(base + '/episode/tl-building');
  await expect(page.getByTestId('timecode')).toBeVisible();
  // the editor polls every second while the caches build
  await page.waitForTimeout(4000);
  expect(errors.filter(e => /404/.test(e))).toEqual([]);
});

test('a failed Rhubarb install says why, and the button stays for another try', async ({ page }) => {
  seedEpisode('tl-notools2');
  rmSync(path.join(W, 'episodes/tl-notools2/cache/lipsync'), { recursive: true, force: true });
  const rhubarb = 'Rhubarb was not found at C:/app/vendor/rhubarb/rhubarb.exe, so lip sync can\'t be made. To install it, run `npm run setup`, or start.bat (or use Install Rhubarb in the editor).';
  await page.route('**/api/episodes/tl-notools2/cache-status', route => route.fulfill({ json: { status: {}, errors: [rhubarb] } }));
  await page.route('**/api/tools', route => route.fulfill({ json: { rhubarb: { available: false, installable: true, installing: false } } }));
  await page.route('**/api/tools/rhubarb/install', route => route.fulfill({ status: 502, json: { error: 'Installing Rhubarb failed: Download failed: HTTP 404.' } }));
  await page.goto(base + '/episode/tl-notools2');
  const banner = page.getByTestId('media-errors');
  await banner.getByRole('button', { name: 'Install Rhubarb' }).click();
  await expect(page.getByTestId('rhubarb-install-status')).toHaveText('Installing Rhubarb failed: Download failed: HTTP 404.');
  await expect(banner.getByRole('button', { name: 'Install Rhubarb' })).toBeEnabled();
});

test('a new Episode with no Avatars opens; a file from a newer app or with errors says so instead of crashing', async ({ page }) => {
  json(path.join(W, 'episodes/tl-empty/episode.json'), createEpisode('landscape'));
  await page.goto(base + '/episode/tl-empty');
  await expect(page.locator('.group-toggle')).toHaveCount(8);
  await expect(page.getByTestId('timecode')).toHaveText('00:00.00');
  // another Episode in the same tab starts fresh
  json(path.join(W, 'episodes/tl-newer/episode.json'), { ...createEpisode('landscape'), schemaVersion: 99, avatars: [{ renamed: true }] });
  await page.goto(base + '/episode/tl-newer');
  await expect(page.getByTestId('episode-unreadable')).toContainText('saved by a newer version');
  const broken = createEpisode('landscape') as unknown as Record<string, unknown>;
  broken.avatars = [{ id: 'x' }];
  json(path.join(W, 'episodes/tl-broken/episode.json'), broken);
  await page.goto(base + '/episode/tl-broken');
  await expect(page.getByTestId('episode-unreadable')).toContainText('has problems');
  // an id used twice says what it clashes with (#73)
  const clash = createEpisode('landscape');
  clash.media = { host: { file: 'media/host.wav', kind: 'audio', sha256: 'aaaa', durationFrames: 300 } };
  clash.avatars = [avatar('host', 'tl-nur', 'host', {})];
  json(path.join(W, 'episodes/tl-clash/episode.json'), clash);
  await page.goto(base + '/episode/tl-clash');
  await expect(page.getByTestId('episode-unreadable')).toContainText('avatars[0].id: "host" is already used by media "host"');
});

test('browser shortcuts and focused controls keep their keys', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(base + '/episode/tl-demo');
  const win = page.getByTestId('overview-window');
  await expect(win).toBeVisible();
  const fitted = (await win.boundingBox())!.width;
  await page.keyboard.press('Control+Equal');                 // browser zoom, not the timeline's
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.getByTestId('timecode')).toHaveText('00:00.00');
  expect(Math.abs((await win.boundingBox())!.width - fitted)).toBeLessThan(2);
  // Tab from a focused button moves focus; the target Avatar stays
  await page.getByRole('button', { name: 'Zoom in' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('target: Nur');
});

test('building a Pose in another tab clears its switch error without a reload', async ({ page }) => {
  const pose = path.join(W, 'library/characters/tl-sam/poses/wip');
  rmSync(pose, { recursive: true, force: true });
  cpSync(path.join(sample, 'rig.json'), path.join(pose, 'rig.json'));
  const character = path.join(W, 'library/characters/tl-sam/character.json');
  json(character, { name: 'Sam', poses: [{ id: 'standing', name: 'Standing', align: { anchor: [0, 0], scale: 1 } }, { id: 'leaning', name: 'Leaning', align: { anchor: [0, 0], scale: 1 } }, { id: 'wip', name: 'Wip', align: { anchor: [0, 0], scale: 1 } }] });
  const file = path.join(W, 'episodes/tl-wip/episode.json');
  const ep = createEpisode('landscape');
  ep.media = { a2: { file: 'media/sam.wav', kind: 'audio', sha256: 'bbbb', durationFrames: 600 } };
  ep.avatars = [avatar('guest', 'tl-sam', 'a2', { poseSwitches: [{ id: 's', at: 100, poseId: 'wip', transition: 'cut', fadeFrames: 0 }] })];
  json(file, ep);
  await page.goto(base + '/episode/tl-wip');
  await expect(page.locator('.pose-switch.error')).toHaveText('→ Wip');
  cpSync(path.join(sample, 'built'), path.join(pose, 'built'), { recursive: true });
  await expect(page.locator('.pose-switch.error')).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByTestId('pose-switch')).toHaveText('→ Wip, cut');
});

test('automatic Motions show faintly on the Motions lanes, read-only, and follow the behaviour settings and Seed (#66)', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  seedEpisode('tl-auto');
  await page.goto(base + '/episode/tl-auto');
  await expect(page.getByTestId('motion')).toHaveText(['◆nod', '◆greet', '◆tilt']);
  // Nur and Sam take turns all through: Nur nods while listening to Sam
  const nur = page.locator('[data-lane="motions:host"] [data-testid="auto-motion"]');
  const marks = () => nur.evaluateAll(els => els.map(e => `${e.getAttribute('data-motion')}@${e.getAttribute('data-start')}`));
  await expect.poll(async () => (await marks()).length).toBeGreaterThan(0);
  const before = await marks();
  await expect(nur.first()).toHaveAttribute('title', /^Automatic (listening nod|idle motion): .*not editable/);
  // not an item: a click selects nothing
  await nur.first().click();
  await expect(page.getByRole('complementary', { name: 'Inspector' })).toContainText('Nothing selected.');
  await expect(page.getByTestId('behaviour-hint')).toContainText('only attentive ones (sway, peek, listen) while it listens');
  // Listening reactions off: Nur's nods go; on again: the same marks come back
  await page.getByLabel('Listening reactions').uncheck();
  await expect.poll(async () => (await marks()).filter(m => m.startsWith('nod@'))).toEqual([]);
  await page.getByLabel('Listening reactions').check();
  await expect.poll(marks).toEqual(before);
  // a new seed moves them
  await page.getByRole('button', { name: 'Reroll' }).click();
  await expect.poll(async () => (await marks()).join(' ')).not.toBe(before.join(' '));
});

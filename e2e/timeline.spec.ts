import { expect, test, type Page } from '@playwright/test';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isolatedPort, isolatedWorkspace } from '../playwright.config';
import { createEpisode } from '../src/episode/create';
import type { Avatar } from '../src/episode/types';
import { cacheFile } from '../src/media/cache-files';

// Runs against the second dev server, whose Workspace is work/e2e-workspace (git-ignored).
const base = `http://127.0.0.1:${isolatedPort}`;
const W = isolatedWorkspace;
const sample = path.resolve('samples/miko-qipao');
const json = (file: string, value: unknown) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)); };
const LENGTH = 1800;
// who talks when (frames)
const TALK = { aaaa: [[0, 300], [600, 900], [1200, 1500]], bbbb: [[300, 600], [900, 1200], [1500, 1700]] } as const;
const talks = (sha: keyof typeof TALK, f: number) => TALK[sha].some(([a, b]) => f >= a && f < b);

function writeCaches(dir: string, sha: keyof typeof TALK, frames: number) {
  json(path.join(dir, cacheFile(sha, 'loudness')), { fps: 30, db: Array.from({ length: frames }, (_, f) => talks(sha, f) ? -20 : -75) });
  const levels = [100, 20, 4, 1].map(perSecond => {
    const n = Math.ceil(frames / 30 * perSecond), minMax: number[] = [];
    for (let b = 0; b < n; b++) {
      const f = Math.floor(b / perSecond * 30);
      const q = Math.round(127 * (talks(sha, f) ? 0.3 + 0.6 * Math.abs(Math.sin(b * 0.37)) : 0.03));
      minMax.push(-q, q);
    }
    return { perSecond, minMax };
  });
  json(path.join(dir, cacheFile(sha, 'peaks')), { levels });
  const mouthCues: { start: number; end: number; value: string }[] = [];
  const shapes = ['B', 'C', 'D', 'E', 'F', 'C'];
  for (let t = 0; t < frames / 30; t += 0.1) mouthCues.push({ start: +t.toFixed(2), end: +(t + 0.1).toFixed(2), value: talks(sha, Math.floor(t * 30)) ? shapes[Math.round(t * 10) % shapes.length] : 'X' });
  json(path.join(dir, cacheFile(sha, 'lipsync')), { rhubarb: '1.14.0', duration: frames / 30, mouthCues });
}

const avatar = (id: string, characterId: string, media: string, o: Partial<Avatar>): Avatar => ({ id, characterId, initialPoseId: 'standing', seed: 1, idleMotions: true, listeningReactions: true,
  speaker: { media, volumeDb: 0 }, layout: { x: 640, y: 1080, scale: 1, flip: false }, motions: [], expressions: [], poseSwitches: [], muteMouth: [], ...o });

test.beforeAll(() => {
  for (const [id, name] of [['tl-nur', 'Nur'], ['tl-sam', 'Sam']]) {
    const C = path.join(W, 'library/characters', id);
    rmSync(C, { recursive: true, force: true });
    for (const pose of ['standing', 'leaning']) for (const f of ['rig.json', 'built']) cpSync(path.join(sample, f), path.join(C, 'poses', pose, f), { recursive: true });
    json(path.join(C, 'character.json'), { name, poses: [{ id: 'standing', name: 'Standing', align: { anchor: [0, 0], scale: 1 } }, { id: 'leaning', name: 'Leaning', align: { anchor: [0, 0], scale: 1 } }] });
  }
  const dir = path.join(W, 'episodes/tl-demo');
  rmSync(dir, { recursive: true, force: true });
  const ep = createEpisode('landscape');
  ep.media = {
    a1: { file: 'media/nur.wav', kind: 'audio', sha256: 'aaaa', durationFrames: LENGTH },
    a2: { file: 'media/sam.wav', kind: 'audio', sha256: 'bbbb', durationFrames: 1700 },
    i1: { file: 'media/logo.png', kind: 'image', sha256: 'cccc', durationFrames: 0, width: 400, height: 200 },
    i2: { file: 'media/studio.png', kind: 'image', sha256: 'dddd', durationFrames: 0, width: 1920, height: 1080 },
  };
  ep.avatars = [
    avatar('host', 'tl-nur', 'a1', {
      motions: [{ id: 'm1', at: 90, motion: 'nod' }, { id: 'm2', at: 700, motion: 'greet' }],
      expressions: [{ id: 'x1', start: 200, end: 500, expr: 'smile', fadeInFrames: 30, fadeOutFrames: 30, intensity: 1 }],
      poseSwitches: [{ id: 's1', at: 600, poseId: 'leaning', transition: 'cut', fadeFrames: 0 }, { id: 's2', at: 1200, poseId: 'standing', transition: 'crossfade', fadeFrames: 15 }],
      muteMouth: [{ id: 'r1', start: 650, end: 800 }],
    }),
    avatar('guest', 'tl-sam', 'a2', {
      motions: [{ id: 'm3', at: 400, motion: 'tilt' }],
      expressions: [{ id: 'x2', start: 1000, end: 1300, expr: 'surprise', fadeInFrames: 30, fadeOutFrames: 30, intensity: 1 }],
      poseSwitches: [{ id: 's3', at: 900, poseId: 'ghost', transition: 'cut', fadeFrames: 0 }],
    }),
  ];
  ep.overlays = [[{ id: 'o1', media: 'i1', start: 100, end: 400, sourceIn: 0, loop: false, placement: 'above', box: { x: 40, y: 40, w: 400, h: 200 } }],
    [{ id: 'o2', media: 'i1', start: 500, end: 800, sourceIn: 0, loop: false, placement: 'cutaway' }]];
  ep.background = [{ id: 'b1', media: 'i2', start: 0, end: LENGTH, sourceIn: 0, loop: false }];
  json(path.join(dir, 'episode.json'), ep);
  writeCaches(dir, 'aaaa', LENGTH);
  writeCaches(dir, 'bbbb', 1700);
});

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
  await expect(page.getByTestId('timecode')).toHaveText('00:00:00');
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('/ 01:00:00');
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
  expect(await page.getByTestId('expression').first().evaluate(e => getComputedStyle(e).clipPath)).toContain('polygon');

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
  await expect(page.getByTestId('inspector-fields')).toContainText('Motionnod');
  await expect(page.getByTestId('inspector-fields')).toContainText('At90 (00:03:00)');
});

test('the playhead, zoom and overview window follow the keys and the mouse', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(base + '/episode/tl-demo');
  const time = page.getByTestId('timecode');
  await expect(time).toHaveText('00:00:00');
  await page.keyboard.press('ArrowRight'); await expect(time).toHaveText('00:00:01');
  await page.keyboard.press('Shift+ArrowRight'); await expect(time).toHaveText('00:01:01');
  await page.keyboard.press('ArrowDown'); await expect(time).toHaveText('00:03:00');     // next edit point: the nod at 90
  await page.keyboard.press('ArrowUp'); await expect(time).toHaveText('00:00:00');
  await page.keyboard.press('End'); await expect(time).toHaveText('01:00:00');
  await page.keyboard.press('Home'); await expect(time).toHaveText('00:00:00');
  // clicking the ruler moves the playhead
  const ruler = page.getByTestId('ruler'), rb = (await ruler.boundingBox())!;
  await page.mouse.click(rb.x + rb.width / 2, rb.y + 5);
  await expect(time).not.toHaveText('00:00:00');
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
  // Tab cycles the target Avatar
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('target: Nur');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('target: Sam');
});

test('an Episode that does not exist shows an error with a way home', async ({ page }) => {
  await page.goto(base + '/episode/no-such-episode');
  await expect(page.getByRole('alert')).toContainText('Could not open this Episode');
  await expect(page.getByRole('link', { name: '← Home' })).toBeVisible();
});


test('a new Episode with no Avatars opens; a file from a newer app or with errors says so instead of crashing', async ({ page }) => {
  json(path.join(W, 'episodes/tl-empty/episode.json'), createEpisode('landscape'));
  await page.goto(base + '/episode/tl-empty');
  await expect(page.locator('.group-toggle')).toHaveCount(8);
  await expect(page.getByTestId('timecode')).toHaveText('00:00:00');
  // another Episode in the same tab starts fresh
  json(path.join(W, 'episodes/tl-newer/episode.json'), { ...createEpisode('landscape'), schemaVersion: 99, avatars: [{ renamed: true }] });
  await page.goto(base + '/episode/tl-newer');
  await expect(page.getByTestId('episode-unreadable')).toContainText('saved by a newer version');
  const broken = createEpisode('landscape') as unknown as Record<string, unknown>;
  broken.avatars = [{ id: 'x' }];
  json(path.join(W, 'episodes/tl-broken/episode.json'), broken);
  await page.goto(base + '/episode/tl-broken');
  await expect(page.getByTestId('episode-unreadable')).toContainText('has problems');
});

test('browser shortcuts and focused controls keep their keys', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(base + '/episode/tl-demo');
  const win = page.getByTestId('overview-window');
  await expect(win).toBeVisible();
  const fitted = (await win.boundingBox())!.width;
  await page.keyboard.press('Control+Equal');                 // browser zoom, not the timeline's
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.getByTestId('timecode')).toHaveText('00:00:00');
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

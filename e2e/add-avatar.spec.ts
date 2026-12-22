// Add Avatar and Media import (#60, ADR 0008): from an empty Episode to two talking Avatars, imports
// by Import…, by a drop on the palette and on a lane, undo, Remove Avatar and Replace recording.
// Runs against the second dev server, whose Workspace is work/e2e-workspace (git-ignored); the
// imports go through the real server (ffprobe, caches, Rhubarb from PUFF_RHUBARB).
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { isolatedPort } from '../playwright.config';
import { createEpisode } from '../src/episode/create';
import type { Episode } from '../src/episode/types';
import { avatarRect } from '../src/scene/layout';
import { json, seedEpisode, W, writePng, writeWav } from './episode-fixture';

const base = `http://127.0.0.1:${isolatedPort}`;
const FILES = path.resolve('work/e2e-add-avatar-files');
const file = (name: string) => path.join(FILES, name);
const episodeFile = (id: string) => path.join(W, 'episodes', id, 'episode.json');
const saved = (id: string) => JSON.parse(readFileSync(episodeFile(id), 'utf8')) as Episode;
const lanes = (page: Page, group: string) => page.locator(`[data-lane^="${group}:"]:not([data-lane$=":none"])`);
// the sample's art (1254 px square) with the fixture's Library alignment
const ART = { width: 1254, height: 1254, anchor: [627, 1254] as [number, number], alignScale: 0.8 };

test.beforeAll(() => {
  rmSync(FILES, { recursive: true, force: true });
  mkdirSync(FILES, { recursive: true });
  // two speakers taking turns (20 s), and a retake of a different length
  writeWav(file('host.wav'), 'aaaa', 600, 220);
  writeWav(file('guest.wav'), 'bbbb', 600, 330);
  writeWav(file('retake.wav'), 'aaaa', 450, 260);
  writePng(file('studio.png'), 320, 180, (x, y) => [30 + x / 3, 60 + y / 2, 90, 255]);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=30:duration=1', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', file('clip.mp4')]);
});

/** An Episode with no Avatars; the Library gets the fixture's two Characters (Nur, Sam). */
function seedEmpty(id: string) {
  seedEpisode('aa-library');
  rmSync(path.join(W, 'episodes', id), { recursive: true, force: true });
  json(episodeFile(id), createEpisode('landscape'));
}

async function open(page: Page, id: string) {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${base}/episode/${id}`);
  // a previous test's closed tab may still hold the Episode lock until it lapses: take over
  const banner = page.getByTestId('episode-lock'), add = page.getByTestId('add-avatar');
  await expect(banner.or(add.and(page.locator(':enabled')))).toBeVisible();
  if (await banner.isVisible()) await banner.getByRole('button', { name: 'Open in this tab; take over' }).click();
  await expect(add).toBeEnabled();
}

/** Drops files on an element as a desktop drop would (a DataTransfer with File objects). */
async function dropFiles(page: Page, selector: string, files: { name: string; type: string; path: string }[], at?: { x: number }) {
  const payload = files.map(f => ({ name: f.name, type: f.type, data: readFileSync(f.path).toString('base64') }));
  await page.evaluate(({ selector, payload, at }) => {
    const target = document.querySelector(selector)!;
    const dt = new DataTransfer();
    for (const f of payload) dt.items.add(new File([Uint8Array.from(atob(f.data), c => c.charCodeAt(0))], f.name, { type: f.type }));
    const box = target.getBoundingClientRect();
    const init = { dataTransfer: dt, bubbles: true, cancelable: true, clientX: box.left + (at?.x ?? box.width / 2), clientY: box.top + box.height / 2 };
    target.dispatchEvent(new DragEvent('dragover', init));
    target.dispatchEvent(new DragEvent('drop', init));
  }, { selector, payload, at });
}

test('adds two Avatars to an empty Episode: import, waveform, lip sync, auto-level, undo, save and reload', async ({ page }) => {
  test.setTimeout(180_000);
  const ID = 'aa-new';
  seedEmpty(ID);
  await open(page, ID);
  await expect(page.getByTestId('empty-cta')).toContainText('Add an Avatar to start');
  await expect(lanes(page, 'voice')).toHaveCount(0);

  // the first Avatar: its recording imported inside the dialog
  await page.getByTestId('empty-cta').getByRole('button', { name: 'Add Avatar…' }).click();
  const dialog = page.getByTestId('add-avatar-dialog');
  await dialog.getByText('Nur', { exact: true }).click();
  await expect(dialog.getByRole('radio', { name: 'Nur' })).toBeChecked();
  // the first built Pose is preselected
  await expect(dialog.getByRole('radio', { name: 'Standing' })).toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Add Avatar' })).toBeDisabled();
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Import recording…' }).click();
  await (await chooser).setFiles(file('host.wav'));
  await expect(dialog.getByLabel('Speaker track')).toHaveValue(/^new:/);
  await dialog.getByLabel('Name').fill('Host');
  await dialog.getByRole('button', { name: 'Add Avatar' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(lanes(page, 'voice')).toHaveCount(1);
  await expect(page.getByTestId('empty-cta')).toHaveCount(0);
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('target: Host');
  // the caches arrive for an Avatar added after the page opened: waveform and lip sync fill in
  await expect(page.getByTestId('preparing')).toHaveCount(0, { timeout: 90_000 });
  await expect(lanes(page, 'pose').getByTestId('pose-segment')).toHaveCount(1);
  // and its gain is levelled once the loudness is there
  const volume = page.getByTestId('avatar-fields').getByLabel('Volume');
  await expect(volume).not.toHaveValue('0', { timeout: 30_000 });

  // the second recording comes in through the palette's Import…
  await page.getByTestId('import-file').setInputFiles(file('guest.wav'));
  await expect(page.getByTestId('audio-list').locator('li', { hasText: 'guest.wav' })).toContainText('· unused');
  await expect(page.getByTestId('audio-list').locator('li', { hasText: 'host.wav' })).toContainText('· Host');
  await page.getByTestId('add-avatar').click();
  await dialog.getByText('Sam', { exact: true }).click();
  await expect(dialog.getByLabel('Name')).toHaveValue('Sam');
  // the first unused recording is offered, and a recording in use is not
  await expect(dialog.getByLabel('Speaker track').locator('option')).toHaveText(['Choose a recording…', 'guest.wav']);
  await dialog.getByRole('button', { name: 'Add Avatar' }).click();
  await expect(lanes(page, 'voice')).toHaveCount(2);
  await expect(page.getByTestId('preparing')).toHaveCount(0, { timeout: 90_000 });
  await expect(volume).not.toHaveValue('0', { timeout: 30_000 });
  const gain = await volume.inputValue();

  // one Ctrl+Z takes the second Avatar away with its level; redo brings both back
  await page.getByTestId('timecode').click();
  await page.keyboard.press('Control+z');
  await expect(lanes(page, 'voice')).toHaveCount(1);
  await page.keyboard.press('Control+Shift+z');
  await expect(lanes(page, 'voice')).toHaveCount(2);
  await expect(volume).toHaveValue(gain);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  const ep = saved(ID);
  expect(ep.avatars.map(a => [a.characterId, a.initialPoseId, a.name])).toEqual([['tl-nur', 'standing', 'Host'], ['tl-sam', 'standing', undefined]]);
  expect(ep.avatars.map(a => ep.media[a.speaker.media].file)).toEqual(['media/host.wav', 'media/guest.wav']);
  expect(ep.avatars.every(a => a.speaker.volumeDb !== 0 && !a.speaker.volumeSetByHand)).toBe(true);
  // no room beside the first at its scale: both were re-spaced at one scale (#104), side by side
  // without overlapping (to the rounding of the scale); both stand on the bottom edge
  expect(ep.avatars[1].layout.scale).toBe(ep.avatars[0].layout.scale);
  expect(ep.avatars.map(a => a.layout.x).sort((p, q) => p - q)).toEqual([480, 1440]);
  const [r1, r2] = ep.avatars.map(a => avatarRect(a.layout, ART));
  expect(r2.x + r2.w <= r1.x + 1 || r2.x >= r1.x + r1.w - 1).toBe(true);
  expect(ep.avatars.map(a => a.layout.y)).toEqual([1080, 1080]);

  // reload: everything is still there, and the caches load with the page
  await page.reload();
  await expect(lanes(page, 'voice')).toHaveCount(2);
  await expect(page.getByTestId('preparing')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('[data-lane^="voice:"] .sub-label')).toHaveText(['Host', 'Sam']);
});

test('imports an image, a recording and a video; a drop on the palette imports, a drop on a lane imports and places', async ({ page, context }) => {
  test.setTimeout(120_000);
  const ID = 'aa-import';
  seedEmpty(ID);
  await open(page, ID);
  await page.getByTestId('import-file').setInputFiles([file('studio.png'), file('host.wav'), file('clip.mp4')]);
  await expect(page.getByTestId('audio-list').locator('li', { hasText: 'host.wav' })).toContainText('· unused');
  await expect(page.getByTestId('visual-list').locator('li', { hasText: 'studio.png' })).toContainText('· image');
  await expect(page.getByTestId('visual-list').locator('li', { hasText: 'clip.mp4' })).toContainText('· video');
  // the same file again is not imported twice
  await page.getByTestId('import-file').setInputFiles(file('studio.png'));
  await expect(page.getByTestId('hint')).toHaveText('studio.png is already imported.');

  // a drop from the desktop onto the palette imports
  writePng(file('logo.png'), 200, 100, (x, y) => [240, 200 - y, 60 + x / 2, 255]);
  await dropFiles(page, '[aria-label="Palette"]', [{ name: 'logo.png', type: 'image/png', path: file('logo.png') }]);
  await expect(page.getByTestId('visual-list').locator('li', { hasText: 'logo.png' })).toContainText('· image');
  // ...and on the Background lane imports and places a clip where it lands (one undo step)
  writePng(file('wall.png'), 192, 108, (x, y) => [x, y, 120, 255]);
  await dropFiles(page, '[data-lane="background"] .lane', [{ name: 'wall.png', type: 'image/png', path: file('wall.png') }], { x: 40 });
  await expect(page.locator('[data-lane="background"] [data-testid="background"]')).toHaveCount(1);
  await expect(page.locator('[data-lane="background"] [data-testid="background"]')).toContainText('wall.png');
  // on an Overlay lane too
  await dropFiles(page, '[data-lane="overlays:1"] .lane', [{ name: 'logo.png', type: 'image/png', path: file('logo.png') }], { x: 60 });
  await expect(page.locator('[data-lane="overlays:1"] [data-testid="overlay"]')).toHaveCount(1);
  // a recording is refused on a lane, with a pointer to Add Avatar
  await dropFiles(page, '[data-lane="background"] .lane', [{ name: 'guest.wav', type: 'audio/wav', path: file('guest.wav') }], { x: 400 });
  await expect(page.getByTestId('hint')).toContainText('use Add Avatar');
  await expect(page.locator('[data-lane="background"] [data-testid="background"]')).toHaveCount(1);
  // undo takes the dropped Background clip and its import away together
  await page.getByTestId('timecode').click();
  await page.keyboard.press('Control+z');   // the Overlay drop
  await page.keyboard.press('Control+z');   // the Background drop
  await expect(page.locator('[data-lane="background"] [data-testid="background"]')).toHaveCount(0);
  await expect(page.getByTestId('visual-list')).not.toContainText('wall.png');
  // unused media can be removed (the file stays in media/), media in use can't
  await page.getByRole('button', { name: 'Remove clip.mp4 from the Episode' }).click();
  await expect(page.getByTestId('visual-list')).not.toContainText('clip.mp4');

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  const ep = saved(ID);
  expect(Object.values(ep.media).map(m => [m.file, m.kind]).sort()).toEqual([['media/host.wav', 'audio'], ['media/logo.png', 'image'], ['media/studio.png', 'image']]);
  expect(readFileSync(path.join(W, 'episodes', ID, 'media', 'clip.mp4')).length).toBeGreaterThan(0);

  // a read-only second tab can't import or add
  const other = await context.newPage();
  await other.goto(`${base}/episode/${ID}`);
  await expect(other.getByTestId('episode-lock')).toBeVisible();
  await expect(other.getByTestId('add-avatar')).toBeDisabled();
  await expect(other.getByRole('button', { name: 'Import…' })).toBeDisabled();
  await other.close();
});

test('Remove Avatar is one undo step that keeps its media; Replace recording keeps the ranges and warns of a new length', async ({ page }) => {
  test.setTimeout(120_000);
  const ID = 'aa-remove';
  seedEpisode(ID);
  await open(page, ID);
  const host = page.locator('[data-lane="motions:host"] [data-testid="motion"]');
  await expect(host).toHaveCount(2);
  // remove from the lane's right-click menu
  await page.locator('[data-lane="mute:host"] .lane').click({ button: 'right', position: { x: 30, y: 6 } });
  // the destructive entry comes last, after a separator (#108)
  const menu = page.getByTestId('context-menu');
  await expect(menu.getByRole('menuitem').first()).toHaveText('Paste here');
  await expect(menu.getByRole('menuitem').last()).toHaveText('Remove Nur');
  await expect(menu.locator('[role="separator"] + [role="menuitem"]')).toHaveText('Remove Nur');
  // opened low on the timeline, the menu moves up to stay in the window
  const box = (await menu.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.screenshot({ path: 'work/e2e-lane-menu.png' });
  await page.getByRole('menuitem', { name: 'Remove Nur' }).click();
  await expect(page.locator('[data-lane="motions:host"]')).toHaveCount(0);
  await expect(page.getByTestId('hint')).toHaveText('Removed Nur. Ctrl+Z to undo.');
  await expect(page.getByTestId('audio-list').locator('li', { hasText: 'nur.wav' })).toContainText('· unused');
  await page.getByTestId('timecode').click();
  await page.keyboard.press('Control+z');
  await expect(host).toHaveCount(2);
  await expect(page.locator('[data-lane="mute:host"] [data-testid="mute"]')).toHaveCount(1);

  // and from the Inspector
  await expect(page.getByTestId('avatar-fields')).toContainText('Avatar · Nur');
  await page.getByTestId('avatar-fields').getByRole('button', { name: 'Remove Avatar' }).click();
  await expect(page.locator('[data-lane="motions:host"]')).toHaveCount(0);
  await page.getByTestId('timecode').click();
  await page.keyboard.press('Control+z');
  await expect(host).toHaveCount(2);

  // Replace recording: a new file of another length; markers and Mute-mouth stay where they were
  await expect(page.getByTestId('avatar-fields')).toContainText('Avatar · Nur');
  await page.getByTestId('avatar-fields').getByRole('button', { name: 'Replace recording…' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('replace-recording').getByRole('button', { name: 'Import recording…' }).click();
  await (await chooser).setFiles(file('retake.wav'));
  await expect(page.getByTestId('replace-recording').getByLabel('New recording')).toHaveValue(/^new:/);
  await page.getByTestId('replace-recording').getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(page.getByTestId('hint')).toContainText('The new recording is a different length');
  await expect(page.getByTestId('speaker-file-name')).toHaveText('Speaker track: retake.wav');
  await expect(page.locator('[data-lane="voice:host"] [data-testid="preparing"]')).toHaveCount(0, { timeout: 60_000 });
  await expect(host).toHaveCount(2);
  await expect(page.locator('[data-lane="mute:host"] [data-testid="mute"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  const ep = saved(ID);
  const nur = ep.avatars.find(a => a.id === 'host')!;
  expect(ep.media[nur.speaker.media].file).toBe('media/retake.wav');
  expect(nur.muteMouth).toEqual([{ id: 'r1', start: 650, end: 800 }]);
  // the old recording is still in the table, unused
  expect(Object.values(ep.media).some(m => m.file === 'media/nur.wav')).toBe(true);
});

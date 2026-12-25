import { expect, test } from '@playwright/test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isolatedPort, isolatedWorkspace } from '../playwright.config';
import { createEpisode } from '../src/episode/create';

// Runs against the second dev server, whose Workspace is work/e2e-workspace (git-ignored).
const base = `http://127.0.0.1:${isolatedPort}`;
const W = isolatedWorkspace;
const json = (file: string, value: unknown) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value, null, 2)); };

test.beforeAll(() => {
  for (const dir of ['episodes', 'library', '.trash']) rmSync(path.join(W, dir), { recursive: true, force: true });
  // a Character with two Poses (the first has the bundled sample's source image) and one without
  json(path.join(W, 'library/characters/miko/character.json'), { name: 'Miko', poses: [
    { id: 'standing', name: 'Standing', align: { anchor: [0, 0], scale: 1 } },
    { id: 'leaning', name: 'Leaning', align: { anchor: [0, 0], scale: 1 } }] });
  cpSync('samples/miko-qipao/source.png', path.join(W, 'library/characters/miko/poses/standing/source.png'));
  mkdirSync(path.join(W, 'library/characters/miko/poses/leaning'), { recursive: true });
  json(path.join(W, 'library/characters/empty-one/character.json'), { name: 'Empty One', poses: [] });
  // an Episode 65 s long, and a Short made from it
  const ep = createEpisode('landscape');
  ep.media = { a: { file: 'media/a.wav', kind: 'audio', sha256: 'x', durationFrames: 65 * 30 } };
  ep.avatars = [{ id: 'host', characterId: 'miko', initialPoseId: 'standing', seed: 1, idleMotions: true, listeningReactions: true,
    speaker: { media: 'a', volumeDb: 0 }, layout: { x: 960, y: 1080, scale: 1, flip: false }, motions: [], expressions: [], poseSwitches: [], muteMouth: [] }];
  json(path.join(W, 'episodes/pilot/episode.json'), ep);
  const short = createEpisode('short');
  short.derivedFrom = { episodeId: 'pilot', inFrame: 0, outFrame: 300 };
  json(path.join(W, 'episodes/pilot-short/episode.json'), short);
  mkdirSync(path.join(W, '.trash/episode-old-1'), { recursive: true });
});

test('home lists Episodes (Shorts under their parent) and the Library, and creates both', async ({ page }) => {
  await page.goto(base + '/');
  await expect(page).toHaveTitle('Puff Editor');
  await expect(page.getByText('Workspace:')).toContainText('e2e-workspace');
  // Episodes: the parent, then its Short nested beneath it
  const items = page.locator('.episode');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('pilot');
  await expect(items.nth(0)).toContainText('16:9');
  await expect(items.nth(0)).toContainText('1:05');
  await expect(items.nth(0)).toContainText('just now');
  await expect(items.nth(1)).toHaveClass(/nested/);
  await expect(items.nth(1)).toContainText('pilot-short');
  await expect(items.nth(1)).toContainText('Short');
  // Library: thumbnail of the initial Pose and Pose counts
  const cards = page.locator('.character-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: 'Miko' })).toContainText('2 Poses');
  await expect(cards.filter({ hasText: 'Miko' }).locator('img')).toHaveJSProperty('complete', true);
  expect(await cards.filter({ hasText: 'Miko' }).locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await expect(cards.filter({ hasText: 'Empty One' })).toContainText('0 Poses');
  await expect(page.getByRole('status', { name: 'Render queue' })).toHaveText('Render queue: idle');
  await expect(page.getByRole('link', { name: 'Rig editor (sample and projects/)' })).toHaveAttribute('href', '/rig');
  await page.screenshot({ path: 'work/e2e-home.png', fullPage: true });

  // opening a list entry navigates in place; Back returns home
  await items.nth(0).getByRole('link').click();
  await expect(page).toHaveURL(base + '/episode/pilot');
  await page.goBack();
  await expect(page).toHaveURL(base + '/');

  // New Episode: an id from the name; a taken name gets the next free id
  await page.getByRole('button', { name: 'New Episode' }).click();
  await page.getByRole('textbox', { name: 'New Episode name' }).fill('Pilot');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(base + '/episode/pilot-2');
  await page.goto(base + '/');
  await expect(page.locator('.episode')).toHaveCount(3);

  // New Character: the display name is kept, the id is a slug
  await page.getByRole('button', { name: 'New Character' }).click();
  await page.getByRole('textbox', { name: 'New Character name' }).fill('Dr. Puff');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(base + '/library/dr-puff');
  await page.goto(base + '/');
  await expect(page.locator('.character-card').filter({ hasText: 'Dr. Puff' })).toContainText('0 Poses');

  // Empty trash asks first, naming everything it deletes
  let asked = '';
  page.once('dialog', d => { asked = d.message(); void d.accept(); });
  await page.getByRole('button', { name: 'Empty trash' }).click();
  await expect(page.getByText('Trash emptied.')).toBeVisible();
  expect(asked).toContain('Episodes, Characters and Poses');
});

test('opening the app reopens nothing, and unknown paths are not found', async ({ page }) => {
  await page.goto(base + '/');
  await expect(page).toHaveURL(base + '/');
  await expect(page.getByRole('heading', { name: 'Puff Editor' })).toBeVisible();
  await page.goto(base + '/nope/really');
  await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
  await page.getByRole('link', { name: '← Workspace' }).click();
  await expect(page).toHaveURL(base + '/');
});

test('the rig editor still opens on its sample at /rig', async ({ page }) => {
  await page.goto(base + '/rig');
  await expect(page.getByText('Engine ready', { exact: true })).toBeVisible();
});

test('a taken id that the list does not show moves on to the next suffix', async ({ page }) => {
  // an Episode folder the server cannot read is not listed, but its id is taken
  mkdirSync(path.join(W, 'episodes/broken'), { recursive: true });
  writeFileSync(path.join(W, 'episodes/broken/episode.json'), '{ not json');
  await page.goto(base + '/');
  await expect(page.locator('.episode').first()).toBeVisible();
  await page.getByRole('button', { name: 'New Episode' }).click();
  await page.getByRole('textbox', { name: 'New Episode name' }).fill('Broken');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(base + '/episode/broken-2');
});

test('a Character exports as a .zip and imports as a copy; a bad file says why', async ({ page }) => {
  json(path.join(W, 'library/characters/traveller/character.json'), { name: 'Traveller', poses: [{ id: 'front', name: 'Front', align: { anchor: [5, 6], scale: 1 } }] });
  cpSync('samples/miko-qipao/source.png', path.join(W, 'library/characters/traveller/poses/front/source.png'));
  await page.goto(base + '/library/traveller');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe('traveller.zip');
  const zip = await download.path();
  await page.screenshot({ path: 'work/e2e-character-export.png' });
  await page.goto(base + '/');
  const pick = page.getByLabel('Character .zip');
  await pick.setInputFiles({ name: 'traveller.zip', mimeType: 'application/zip', buffer: readFileSync(zip) });
  await expect(page.getByText('Imported Traveller (2).')).toBeVisible();
  const card = page.locator('.character-card').filter({ hasText: 'Traveller (2)' });
  await expect(card).toContainText('1 Pose');
  await expect.poll(() => card.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({ path: 'work/e2e-character-import.png' });
  await pick.setInputFiles({ name: 'notes.zip', mimeType: 'application/zip', buffer: Buffer.from('hello') });
  await expect(page.getByRole('alert')).toContainText('not a .zip file');
});

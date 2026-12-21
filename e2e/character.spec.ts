import { expect, test, type Page } from '@playwright/test';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isolatedPort, isolatedWorkspace } from '../playwright.config';

// Runs against the second dev server, whose Workspace is work/e2e-workspace (git-ignored).
const base = `http://127.0.0.1:${isolatedPort}`;
const W = isolatedWorkspace;
const C = path.join(W, 'library/characters/qipao');
const sample = path.resolve('samples/miko-qipao');
const characterJson = () => JSON.parse(readFileSync(path.join(C, 'character.json'), 'utf8'));
const dismissGuide = async (page: Page) => { await page.addInitScript(() => localStorage.setItem('mesh-avatar-guide-seen', '1')); };

test.beforeEach(() => {
  rmSync(C, { recursive: true, force: true });
  // two built Poses copied from the bundled sample; "leaning" has no drawn sprites
  for (const pose of ['standing', 'leaning']) {
    const dir = path.join(C, 'poses', pose);
    mkdirSync(dir, { recursive: true });
    for (const f of ['rig.json', 'source.png', 'built']) cpSync(path.join(sample, f), path.join(dir, f), { recursive: true });
  }
  rmSync(path.join(C, 'poses/leaning/built/sprites'), { recursive: true, force: true });
  const { width, height } = JSON.parse(readFileSync(path.join(sample, 'rig.json'), 'utf8')).image;
  writeFileSync(path.join(C, 'character.json'), JSON.stringify({ name: 'Qipao', poses: [
    { id: 'standing', name: 'Standing', align: { anchor: [width / 2, height], scale: 1 } },
    { id: 'leaning', name: 'Leaning', align: { anchor: [width / 2, height], scale: 1 } }] }, null, 2));
});

test('Character page: rename, Pose list with warnings, New Pose with a draft rig, align and save', async ({ page }) => {
  await page.goto(base + '/library/qipao');
  const name = page.getByRole('textbox', { name: 'Character name' });
  await expect(name).toHaveValue('Qipao');
  await name.fill('Qipao Girl'); await name.press('Enter');
  await expect(page.getByText('Renamed.')).toBeVisible();
  expect(characterJson().name).toBe('Qipao Girl');
  // Escape reverts the field and saves nothing
  await name.fill('Something else'); await name.press('Escape');
  await expect(name).toHaveValue('Qipao Girl');
  await page.waitForTimeout(300);
  expect(characterJson().name).toBe('Qipao Girl');

  const standing = page.getByTestId('pose-standing'), leaning = page.getByTestId('pose-leaning');
  await expect(standing).toContainText('initial');
  await expect(standing).toContainText('built');
  await expect(standing.locator('.warnings')).toHaveCount(0);
  await expect(leaning).toContainText('No drawn mouth sprites, but Standing has them');
  await expect(leaning).toContainText('No drawn eye sprites, but Standing has them');
  await expect(standing.getByRole('link', { name: 'Open in rig editor ↗' })).toHaveAttribute('href', '/rig/qipao/standing');

  // New Pose from a PNG: the folder gets source.png and a draft rig, and the agent hint names it
  await page.getByRole('button', { name: 'New Pose' }).click();
  await page.getByRole('textbox', { name: 'New Pose name' }).fill('Waving');
  await page.getByLabel('New Pose image').setInputFiles(path.join(sample, 'source.png'));
  await page.getByRole('button', { name: 'Create' }).click();
  const waving = page.getByTestId('pose-waving');
  await expect(waving).toContainText('draft rig');
  await expect(waving).toContainText('Not rigged yet');
  expect(existsSync(path.join(C, 'poses/waving/source.png'))).toBe(true);
  expect(JSON.parse(readFileSync(path.join(C, 'poses/waving/rig.draft.json'), 'utf8')).eyes[0].opening).toEqual([]);
  await waving.getByText('Agent instructions').click();
  await expect(waving.locator('pre').first()).toContainText('/library/characters/qipao/poses/waving');
  await expect(waving.getByRole('link', { name: 'Open in rig editor ↗' })).toHaveCount(0);

  // align "leaning" over "standing": drag it 40 css px right, scale it, save to character.json
  await leaning.getByRole('button', { name: 'Align' }).click();
  const canvas = page.getByTestId('align-canvas');
  await expect(canvas).toBeVisible();
  const before = await page.getByTestId('align-anchor').textContent();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('align-anchor')).not.toHaveText(before!);
  // typed key by key: "0" and "0." on the way to 0.9 stay in the field
  const scale = page.getByRole('spinbutton', { name: 'Pose scale' });
  await scale.selectText(); await scale.pressSequentially('0.9');
  await expect(scale).toHaveValue('0.9');
  await page.screenshot({ path: 'work/e2e-character.png', fullPage: true });
  await page.getByRole('button', { name: 'Save alignment' }).click();
  await expect(page.getByText('Saved the alignment of Leaning.')).toBeVisible();
  const saved = characterJson().poses.find((p: { id: string }) => p.id === 'leaning').align;
  expect(saved.scale).toBe(0.9);
  const { width } = JSON.parse(readFileSync(path.join(sample, 'rig.json'), 'utf8')).image;
  expect(saved.anchor[0]).toBeLessThan(width / 2);          // moved right on screen → anchor moves left in the Pose
});

test('the rig editor opens a Workspace Pose through the server, saves with its lock, and a second tab is read-only until it takes over', async ({ page, context }) => {
  await dismissGuide(page);
  await page.goto(base + '/rig/qipao/standing');
  await expect(page.getByTestId('project-location')).toContainText('qipao/standing');
  await expect(page.getByTestId('preview-status')).toHaveAttribute('data-state', 'ready');
  await expect(page.getByRole('link', { name: '← qipao' })).toBeVisible();
  await expect(page.locator('.open-menu')).toHaveCount(0);           // no folder picker, recent list or project menu
  await page.screenshot({ path: 'work/e2e-rig-pose.png' });
  await page.getByTestId('part-head').click();
  const cx = page.getByRole('spinbutton', { name: 'head.cx', exact: true });
  const value = Number(await cx.inputValue()) + 3;
  await cx.fill(String(value));
  await page.keyboard.press('Control+s');
  await expect(page.getByRole('status').filter({ hasText: 'rig.json' })).toBeVisible();
  expect(JSON.parse(readFileSync(path.join(C, 'poses/standing/rig.json'), 'utf8')).head.cx).toBe(value);

  // a second tab opens it read-only and can take over; the first tab then turns read-only
  const second = await context.newPage();
  await dismissGuide(second);
  await second.goto(base + '/rig/qipao/standing');
  await expect(second.getByTestId('pose-lock')).toContainText('read-only');
  await second.getByRole('button', { name: 'Open in this tab; take over' }).click();
  await expect(second.getByTestId('pose-lock')).toHaveCount(0);
  await expect(page.getByTestId('pose-lock')).toBeVisible({ timeout: 8000 });
  await second.close();
});

test('the rig editor stays read-only when its Pose lock cannot be taken', async ({ page }) => {
  await page.route('**/api/locks', route => route.abort());
  await page.goto(base + '/rig/qipao/standing');
  await expect(page.getByTestId('pose-lock')).toBeVisible();
  await page.unroute('**/api/locks');
  await page.getByTestId('pose-lock').getByRole('button', { name: 'Open in this tab; take over' }).click();
  await expect(page.getByTestId('pose-lock')).toHaveCount(0);
});

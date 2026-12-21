import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isolatedPort } from '../playwright.config';
import { LENGTH, seedEpisode, W } from './episode-fixture';

// Runs against the second dev server, whose Workspace is work/e2e-workspace (git-ignored).
const base = `http://127.0.0.1:${isolatedPort}`;
const ID = 'te-demo';
const saved = () => JSON.parse(readFileSync(path.join(W, 'episodes', ID, 'episode.json'), 'utf8'));
const autosaveFile = () => path.join(W, 'episodes', ID, 'episode.autosave.json');
const lane = (page: Page, key: string) => page.locator(`[data-lane="${key}"] .lane`);
const items = (page: Page, key: string, testId: string) => page.locator(`[data-lane="${key}"] [data-testid="${testId}"]`);
/** Page x of a frame in the fitted view. */
async function xOf(page: Page, frame: number) {
  const b = (await lane(page, 'motions:host').boundingBox())!;
  return b.x + frame * b.width / (LENGTH * 1.02);
}
async function yOf(page: Page, key: string) { const b = (await lane(page, key).boundingBox())!; return b.y + b.height / 2; }
async function open(page: Page, loudDb = -20) {
  seedEpisode(ID, loudDb);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${base}/episode/${ID}`);
  // the previous test's closed tab may still hold the Episode lock until it lapses: take over
  const banner = page.getByTestId('episode-lock'), chip = page.getByTestId('palette-item').first();
  await expect(banner.or(chip.and(page.locator('[draggable="true"]')))).toBeVisible();
  if (await banner.isVisible()) await banner.getByRole('button', { name: 'Open in this tab; take over' }).click();
  // editable once the Episode lock is held
  await expect(chip).toHaveAttribute('draggable', 'true');
}
async function playheadTo(page: Page, frame: number) {
  await page.keyboard.press('Home');
  for (let i = 0; i < Math.floor(frame / 30); i++) await page.keyboard.press('Shift+ArrowRight');
  for (let i = 0; i < frame % 30; i++) await page.keyboard.press('ArrowRight');
}
async function drag(page: Page, from: { x: number; y: number }, toX: number, alt = false) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  if (alt) await page.keyboard.down('Alt');
  await page.mouse.move((from.x + toX) / 2, from.y, { steps: 4 });
  await page.mouse.move(toX, from.y, { steps: 4 });
  await page.mouse.up();
  if (alt) await page.keyboard.up('Alt');
}
const centerOf = async (page: Page, locator: ReturnType<Page['locator']>) => { const b = (await locator.boundingBox())!; return { x: b.x + Math.min(8, b.width / 2), y: b.y + b.height / 2 }; };
/** Drags an item by a number of frames of the fitted view. */
async function dragBy(page: Page, locator: ReturnType<Page['locator']>, frames: number, alt = false) {
  const from = await centerOf(page, locator);
  await drag(page, from, from.x + (await xOf(page, frames)) - (await xOf(page, 0)), alt);
}

test('adds items by palette drop, double-click, shortcut and right-click menu; a wrong lane is refused with a hint', async ({ page }) => {
  await open(page);
  const palette = page.getByRole('complementary', { name: 'Palette' });
  // palette drop onto the matching lane
  await palette.getByText('greet', { exact: true }).dragTo(lane(page, 'motions:guest'), { targetPosition: { x: 400, y: 8 } });
  await expect(items(page, 'motions:guest', 'motion')).toHaveText(['◆tilt', '◆greet']);
  // the wrong lane, or another Avatar's Pose, is refused with a hint
  await palette.getByText('smile', { exact: true }).dragTo(lane(page, 'motions:host'), { targetPosition: { x: 300, y: 8 } });
  await expect(page.getByTestId('hint')).toHaveText('Expressions go on the Expressions lane.');
  await palette.locator('div', { hasText: 'Poses · Sam' }).getByText('Leaning', { exact: true }).dragTo(lane(page, 'pose:host'), { targetPosition: { x: 300, y: 8 } });
  await expect(page.getByTestId('hint')).toContainText('That Pose belongs to Sam');
  await palette.locator('div', { hasText: 'Poses · Sam' }).getByText('Leaning', { exact: true }).dragTo(lane(page, 'pose:guest'), { targetPosition: { x: 200, y: 8 } });
  await expect(items(page, 'pose:guest', 'pose-switch').first()).toContainText('Leaning');
  // double-click a lane: a 2 s Mute-mouth range
  await page.mouse.dblclick(await xOf(page, 300), await yOf(page, 'mute:guest'));
  await expect(items(page, 'mute:guest', 'mute')).toHaveCount(1);
  await expect(page.getByRole('spinbutton', { name: 'End' })).toHaveValue(String(Number(await page.getByRole('spinbutton', { name: 'Start' }).inputValue()) + 60));
  // right-click a lane: the add menu at the cursor
  await page.mouse.click(await xOf(page, 100), await yOf(page, 'expressions:guest'), { button: 'right' });
  await expect(page.getByTestId('context-menu')).toBeVisible();
  await page.screenshot({ path: 'work/e2e-timeline-menu.png' });
  await page.getByRole('menuitem', { name: 'Expression range' }).click();
  await expect(items(page, 'expressions:guest', 'expression')).toHaveCount(2);
  await page.mouse.click(await xOf(page, 1000), await yOf(page, 'overlays:0'), { button: 'right' });
  await page.getByRole('menuitem', { name: 'Overlay' }).click();
  await expect(items(page, 'overlays:0', 'overlay')).toHaveCount(2);
  // keyboard: M and P at the playhead for the target Avatar (Nur)
  await playheadTo(page, 1710);
  await page.keyboard.press('m');
  await expect(items(page, 'motions:host', 'motion')).toHaveCount(3);
  await page.keyboard.press('p');
  await expect(items(page, 'pose:host', 'pose-switch').last()).toHaveText('⤳ 15 f → Leaning');
  // each add is one undo step
  await page.keyboard.press('Control+z');
  await expect(items(page, 'pose:host', 'pose-switch')).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect(items(page, 'motions:host', 'motion')).toHaveCount(2);
  await page.keyboard.press('Control+Shift+z');
  await expect(items(page, 'motions:host', 'motion')).toHaveCount(3);
});

test('drag moves and resizes as one undo step, snapping to the playhead; Alt bypasses; Mute-mouth merges on release', async ({ page }) => {
  await open(page);
  await playheadTo(page, 150);
  const nod = items(page, 'motions:host', 'motion').first();
  const at = page.getByRole('spinbutton', { name: 'At' });
  // within 6 px of the playhead: snaps onto it
  await dragBy(page, nod, 63);              // 90 → 153, 3 frames (under 6 px) from the playhead
  await expect(at).toHaveValue('150');
  await page.keyboard.press('Control+z');
  await expect(at).toHaveValue('90');
  await page.keyboard.press('Control+Shift+z');
  await expect(at).toHaveValue('150');
  // Alt: no snapping
  await dragBy(page, nod, 8, true);          // 150 → 158: within 6 px of the playhead, but Alt holds it off
  expect(Math.abs(Number(await at.inputValue()) - 158)).toBeLessThanOrEqual(2);
  expect(Number(await at.inputValue())).not.toBe(150);
  // resize an Expression's end edge
  const smile = items(page, 'expressions:host', 'expression');
  const edge = smile.locator('.edge.end');
  const eb = (await edge.boundingBox())!;
  await drag(page, { x: eb.x + eb.width / 2, y: eb.y + eb.height / 2 }, eb.x + eb.width / 2 + (await xOf(page, 60)) - (await xOf(page, 0)));   // 500 → 560
  expect(Math.abs(Number(await page.getByRole('spinbutton', { name: 'End' }).inputValue()) - 560)).toBeLessThanOrEqual(2);
  await expect(page.getByRole('spinbutton', { name: 'Start' })).toHaveValue('200');
  // a Mute-mouth range dragged onto another merges with it on release
  await page.mouse.dblclick(await xOf(page, 300), await yOf(page, 'mute:host'));
  await expect(items(page, 'mute:host', 'mute')).toHaveCount(2);
  await dragBy(page, items(page, 'mute:host', 'mute').first(), 320);   // 300–360 → 620–680, over 650–800
  await expect(items(page, 'mute:host', 'mute')).toHaveCount(1);
  await expect(page.getByRole('spinbutton', { name: 'End' })).toHaveValue('800');
});

test('the §8 shortcuts: marks, ranges from I→O, retype, split, delete, transport, loop', async ({ page }) => {
  await open(page);
  await playheadTo(page, 60); await page.keyboard.press('i');
  await playheadTo(page, 120); await page.keyboard.press('o');
  await expect(page.getByTestId('marks')).toHaveText('in 00:02.00 · out 00:04.00');
  await expect(page.getByTestId('io-range')).toBeVisible();
  await page.keyboard.press('e');
  await expect(page.getByRole('spinbutton', { name: 'Start' })).toHaveValue('60');
  await expect(page.getByRole('spinbutton', { name: 'End' })).toHaveValue('120');
  await page.keyboard.press('u');
  await expect(items(page, 'mute:host', 'mute')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('marks')).toHaveCount(0);
  // S splits the selected range at the playhead; Delete removes the selection
  await items(page, 'expressions:host', 'expression').first().click();
  await playheadTo(page, 90);
  await page.keyboard.press('s');
  await expect(items(page, 'expressions:host', 'expression')).toHaveCount(3);
  await page.keyboard.press('Delete');
  await expect(items(page, 'expressions:host', 'expression')).toHaveCount(2);
  // 1–6 pick the next Motion kind and retype a selected Motion
  await items(page, 'motions:host', 'motion').first().click();
  await page.keyboard.press('2');
  await expect(items(page, 'motions:host', 'motion').first()).toHaveText('◆tilt');
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('next Motion: tilt');
  // Space plays, K stops, L/J shuttle
  await page.keyboard.press('Home');
  await page.locator('.timeline-area').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press(' ');
  await expect(page.getByTestId('timecode')).not.toHaveText('00:00.00');
  await page.keyboard.press('k');
  const stopped = await page.getByTestId('timecode').textContent();
  await page.waitForTimeout(250);
  await expect(page.getByTestId('timecode')).toHaveText(stopped!);
  // a seek during playback sticks: the clock carries on from the new frame
  await page.keyboard.press('Home');
  await page.keyboard.press(' ');
  for (let i = 0; i < 10; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('k');
  await expect(page.getByTestId('timecode')).toHaveText(/^00:1\d\./);
  await page.keyboard.press('l'); await page.keyboard.press('l');
  await expect(page.getByTestId('rate')).toHaveText('2×');
  await page.keyboard.press('j');
  await expect(page.getByTestId('rate')).toHaveText('◀ 1×');
  await page.keyboard.press('k');
  // Ctrl+L toggles the loop, and the page keeps the key from the browser
  await page.evaluate(() => {
    const w = window as unknown as { ctrlL: string };
    w.ctrlL = 'none';
    document.addEventListener('keydown', e => { if (e.ctrlKey && e.key.toLowerCase() === 'l') setTimeout(() => { w.ctrlL = String(e.defaultPrevented); }); });
  });
  await page.keyboard.press('Control+l');
  await expect(page.getByRole('button', { name: 'Loop' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => (window as unknown as { ctrlL: string }).ctrlL)).toBe('true');
});

test('copy, cut, paste and duplicate from the keyboard and the context menu, one undo step each (#69)', async ({ page }) => {
  await open(page);
  const num = (name: string) => page.getByTestId('inspector-fields').getByRole('spinbutton', { name, exact: true });
  // copy Nur's Expression (200–500, 30 f fades), switch the target to Sam, paste at the playhead
  await items(page, 'expressions:host', 'expression').click();
  await page.keyboard.press('Control+c');
  await playheadTo(page, 1400);
  await page.keyboard.press(']');
  await expect(page.getByRole('toolbar', { name: 'Transport' })).toContainText('target: Sam');
  await page.keyboard.press('Control+v');
  await expect(items(page, 'expressions:guest', 'expression')).toHaveCount(2);
  await expect(num('Start')).toHaveValue('1400');
  await expect(num('End')).toHaveValue('1700');
  await expect(num('Fade in')).toHaveValue('30');
  await expect(num('Fade out')).toHaveValue('30');
  // the paste lands on Sam's Expression (1000–1300) when the playhead is inside it: refused like an add
  await playheadTo(page, 1100);
  await page.keyboard.press('Control+v');
  await expect(page.getByTestId('hint')).toHaveText('Another Expression range is already there.');
  await expect(items(page, 'expressions:guest', 'expression')).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect(items(page, 'expressions:guest', 'expression')).toHaveCount(1);
  // Ctrl+D: right after the original, on its lane
  await items(page, 'expressions:host', 'expression').click();
  await page.keyboard.press('Control+d');
  await expect(items(page, 'expressions:host', 'expression')).toHaveCount(2);
  await expect(num('Start')).toHaveValue('500');
  await expect(num('End')).toHaveValue('800');
  await page.keyboard.press('Control+z');
  await expect(items(page, 'expressions:host', 'expression')).toHaveCount(1);
  // Ctrl+X then Ctrl+V: the Motion moves to the target Avatar (Sam) at the playhead, one step each
  await items(page, 'motions:host', 'motion').first().click();
  await page.keyboard.press('Control+x');
  await expect(items(page, 'motions:host', 'motion')).toHaveCount(1);
  await page.keyboard.press('Control+v');
  await expect(items(page, 'motions:guest', 'motion')).toHaveCount(2);
  await expect(num('At')).toHaveValue('1100');
  await page.keyboard.press('Control+z');
  await expect(items(page, 'motions:guest', 'motion')).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await expect(items(page, 'motions:host', 'motion')).toHaveCount(2);
  // the keys are a text box's own, and a menu's
  await items(page, 'expressions:host', 'expression').click();
  await num('Start').focus();
  await page.keyboard.press('Control+d');
  await page.keyboard.press('Control+v');
  await expect(items(page, 'expressions:host', 'expression')).toHaveCount(1);
  await page.mouse.click(await xOf(page, 300), await yOf(page, 'expressions:host'), { button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Copy' })).toBeVisible();
  await page.screenshot({ path: 'work/e2e-timeline-item-menu.png' });
  await page.getByRole('menuitem', { name: 'Copy' }).focus();
  await page.keyboard.press('Control+d');
  await expect(items(page, 'expressions:host', 'expression')).toHaveCount(1);
  await page.keyboard.press('Escape');
  // the context menu: Duplicate an Overlay, Copy Sam's Expression and Paste here on Nur's lane
  await items(page, 'overlays:0', 'overlay').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(items(page, 'overlays:0', 'overlay')).toHaveCount(2);
  await items(page, 'expressions:guest', 'expression').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy' }).click();
  await page.mouse.click(await xOf(page, 1000), await yOf(page, 'expressions:host'), { button: 'right' });
  await page.getByRole('menuitem', { name: 'Paste here' }).click();
  await expect(items(page, 'expressions:host', 'expression')).toHaveCount(2);
  await expect(page.getByRole('combobox', { name: 'Expression' })).toHaveValue('surprise');
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  const doc = saved();
  expect(doc.overlays[0].map((c: { start: number; end: number; box: unknown }) => [c.start, c.end, c.box])).toEqual([[100, 400, { x: 40, y: 40, w: 400, h: 200 }], [400, 700, { x: 40, y: 40, w: 400, h: 200 }]]);
  const pasted = doc.avatars[0].expressions[1];
  expect(Math.abs(pasted.start - 1000)).toBeLessThanOrEqual(2);
  expect(pasted).toMatchObject({ expr: 'surprise', end: pasted.start + 300, fadeInFrames: 30, fadeOutFrames: 30 });
  const ids = [doc.avatars.flatMap((a: { motions: { id: string }[]; expressions: { id: string }[] }) => [...a.motions, ...a.expressions]), doc.overlays.flat()].flat().map((x: { id: string }) => x.id);
  expect(new Set(ids).size).toBe(ids.length);
});

test('inspector: item properties, Avatar settings with Re-level, and the gate as one undo step', async ({ page }) => {
  await open(page, -26);
  await items(page, 'motions:host', 'motion').first().click();
  await page.getByRole('combobox', { name: 'Motion' }).selectOption('think');
  await expect(items(page, 'motions:host', 'motion').first()).toHaveText('◆think');
  await page.getByRole('spinbutton', { name: 'At' }).fill('200');
  await page.getByRole('spinbutton', { name: 'At' }).press('Enter');
  await expect(page.getByRole('spinbutton', { name: 'At' })).toHaveValue('200');
  // Avatar settings
  const avatarFields = page.getByTestId('avatar-fields');
  await expect(avatarFields).toContainText('Avatar · Nur');
  await avatarFields.getByLabel('Idle motions').uncheck();
  const seed = avatarFields.getByRole('spinbutton', { name: 'Seed' });
  await avatarFields.getByRole('button', { name: 'Reroll' }).click();
  await expect(seed).not.toHaveValue('1');
  const volume = avatarFields.getByRole('spinbutton', { name: 'Volume' });
  await volume.fill('-3'); await volume.press('Enter');
  await expect(avatarFields).toContainText('(set by hand)');
  // Re-level: Talking frames at −26 dB → +6 dB to reach −20, and the hand-set mark is cleared
  await avatarFields.getByRole('button', { name: 'Re-level' }).click();
  await expect(volume).toHaveValue('6');
  await expect(avatarFields).not.toContainText('(set by hand)');
  // gate: a slider drag updates live and commits one undo step on release
  const gate = page.getByTestId('gate-fields');
  const bleed = gate.getByRole('slider', { name: 'Bleed margin' });
  await expect(gate).toContainText('12 dB');
  await bleed.scrollIntoViewIfNeeded();
  const sb = (await bleed.boundingBox())!;
  await page.mouse.move(sb.x + sb.width * 0.4, sb.y + sb.height / 2);
  await page.mouse.down();
  await page.mouse.move(sb.x + sb.width * 0.9, sb.y + sb.height / 2, { steps: 6 });
  await expect(gate.locator('output').first()).not.toHaveText('12 dB');
  await page.mouse.up();
  const moved = await gate.locator('output').first().textContent();
  expect(moved).not.toBe('12 dB');
  await page.keyboard.press('Escape');
  await page.locator('.timeline-area').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  await expect(gate.locator('output').first()).toHaveText('12 dB');
  await page.keyboard.press('Control+Shift+z');
  await expect(gate.locator('output').first()).toHaveText(moved!);
  await items(page, 'expressions:host', 'expression').first().click();
  await page.screenshot({ path: 'work/e2e-timeline-inspector.png' });
  // explicit save writes everything
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  const doc = saved();
  expect(doc.avatars[0]).toMatchObject({ idleMotions: false, speaker: { volumeDb: 6 } });
  expect(doc.avatars[0].speaker.volumeSetByHand).toBeUndefined();
  expect(doc.avatars[0].seed).not.toBe(1);
  expect(doc.avatars[0].motions[0]).toMatchObject({ motion: 'think', at: 200 });
  expect(doc.gate.bleedMarginDb).toBe(Number(moved!.split(' ')[0]));
});

test('undo and redo work while a checkbox, slider or select has focus; their own keys stay theirs (#105)', async ({ page }) => {
  await open(page);
  const avatarFields = page.getByTestId('avatar-fields');
  const idle = avatarFields.getByLabel('Idle motions');
  await expect(idle).toBeChecked();
  await idle.click();
  await expect(idle).not.toBeChecked();
  await expect(idle).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(idle).toBeChecked();
  await page.keyboard.press('Control+Shift+z');
  await expect(idle).not.toBeChecked();
  await page.keyboard.press('Control+z');
  await expect(idle).toBeChecked();
  await page.keyboard.press('Control+y');
  await expect(idle).not.toBeChecked();
  // Space still toggles the focused checkbox (and doesn't start playback)
  await page.keyboard.press(' ');
  await expect(idle).toBeChecked();
  await expect(page.getByRole('toolbar', { name: 'Transport' }).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  // a focused slider: Ctrl+Z undoes the last edit (the Space toggle)
  const bleed = page.getByTestId('gate-fields').getByRole('slider', { name: 'Bleed margin' });
  await bleed.focus();
  await page.keyboard.press('Control+z');
  await expect(idle).not.toBeChecked();
  await expect(bleed).toBeFocused();
  // a focused select: Ctrl+Z undoes the change it just made
  const motion = items(page, 'motions:host', 'motion').first();
  const before = await motion.textContent();
  await motion.click();
  const select = page.getByRole('combobox', { name: 'Motion' });
  await select.selectOption('think');
  await expect(motion).toHaveText('◆think');
  await select.focus();
  await page.keyboard.press('Control+z');
  await expect(motion).toHaveText(before!);
  await page.keyboard.press('Control+Shift+z');
  await expect(motion).toHaveText('◆think');
});

test('an Overlay dropped from the palette gets a centred box, shows its handles and saves (#61)', async ({ page }) => {
  await open(page);
  const palette = page.getByRole('complementary', { name: 'Palette' });
  const target = lane(page, 'overlays:0'), box = (await target.boundingBox())!;
  await palette.locator('h2:text-is("Overlays") + ul').getByText('logo.png', { exact: true })
    .dragTo(target, { targetPosition: { x: (await xOf(page, 1000)) - box.x, y: box.height / 2 } });
  await expect(items(page, 'overlays:0', 'overlay')).toHaveCount(2);
  // the logo (400×200) keeps its size, centred in the 1920×1080 frame; the preview offers its handles
  await playheadTo(page, 1020);
  await expect(page.getByTestId('layout-box')).toHaveCount(1);
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  const added = saved().overlays[0].find((c: { id: string }) => c.id !== 'o1');
  expect(added).toMatchObject({ media: 'i1', placement: 'above', box: { x: 760, y: 440, w: 400, h: 200 } });
});

test('a still dropped on the Background lane loops and fills to the Episode end (#71)', async ({ page }) => {
  await open(page);
  const palette = page.getByRole('complementary', { name: 'Palette' });
  const target = lane(page, 'background'), box = (await target.boundingBox())!;
  await palette.locator('h2:text-is("Backgrounds") + ul').getByText('logo.png', { exact: true })
    .dragTo(target, { targetPosition: { x: (await xOf(page, 1000)) - box.x, y: box.height / 2 } });
  await expect(items(page, 'background', 'background')).toHaveCount(2);
  const fields = page.getByTestId('inspector-fields');
  await expect(fields.getByRole('spinbutton', { name: 'End' })).toHaveValue(String(LENGTH));
  await expect(fields.getByRole('checkbox', { name: 'Loop' })).toBeChecked();
});

test('an Overlay box has X/Y/W/H fields and fits to the media aspect (#72)', async ({ page }) => {
  await open(page);
  await items(page, 'overlays:0', 'overlay').first().click();
  const fields = page.getByTestId('box-fields'), num = (name: string) => fields.getByRole('spinbutton', { name, exact: true });
  // the logo Overlay o1: box 40,40 400×200
  await expect(num('Box X')).toHaveValue('40');
  await expect(num('Box W')).toHaveValue('400');
  const fit = fields.getByRole('button', { name: 'Fit to media aspect' });
  await expect(fit).toBeDisabled();
  await num('Box X').fill('1460'); await num('Box X').press('Enter');
  await num('Box W').fill('600'); await num('Box W').press('Enter');
  // the media is 400×200: fitting keeps the width and centre, so H 300 and Y 40 + (200 − 300) / 2
  await fit.click();
  await expect(num('Box H')).toHaveValue('300');
  await expect(num('Box Y')).toHaveValue('-10');
  await expect(fit).toBeDisabled();
  // each field change is one undo step
  await page.keyboard.press('Control+z');
  await expect(num('Box H')).toHaveValue('200');
  await page.keyboard.press('Control+Shift+z');
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  expect(saved().overlays[0][0].box).toEqual({ x: 1460, y: -10, w: 600, h: 300 });
  // a cutaway has no box, so no box fields
  await items(page, 'overlays:1', 'overlay').first().click();
  await expect(page.getByTestId('box-fields')).toHaveCount(0);
});

test('preview handles are named after the Avatar; the Inspector and page load log no key warning or favicon 404 (#74)', async ({ page }) => {
  const warnings: string[] = [], missing: string[] = [];
  page.on('console', m => { if (m.text().includes('unique "key"')) warnings.push(m.text()); });
  page.on('response', r => { if (r.status() === 404) missing.push(r.url()); });
  await open(page);
  // the target Avatar is host, shown as Nur
  await expect(page.getByRole('button', { name: 'Flip Nur' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel('Scale Nur')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Flip host' })).toHaveCount(0);
  // every kind of Inspector with frame fields
  for (const [key, testId] of [['overlays:0', 'overlay'], ['background', 'background'], ['expressions:host', 'expression'], ['motions:host', 'motion'], ['mute:host', 'mute']]) {
    await items(page, key, testId).first().click();
    await expect(page.getByTestId('inspector-fields')).toBeVisible();
  }
  expect(warnings).toEqual([]);
  expect(missing.filter(u => u.includes('favicon'))).toEqual([]);
});

test('autosave, explicit save, restoring an autosave, and a read-only second tab', async ({ page, context }) => {
  await open(page);
  await page.keyboard.press('m');
  await expect(page.getByTestId('save-status')).toContainText('Unsaved changes');
  await expect.poll(() => existsSync(autosaveFile()), { timeout: 8000 }).toBe(true);
  await expect(page.getByTestId('save-status')).toContainText('autosaved');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  expect(existsSync(autosaveFile())).toBe(false);
  expect(saved().avatars[0].motions).toHaveLength(3);
  // an unsaved change survives in the autosave; reopening offers it
  await playheadTo(page, 400);
  await page.keyboard.press('m');
  await expect.poll(() => existsSync(autosaveFile()), { timeout: 8000 }).toBe(true);
  page.on('dialog', d => void d.accept());
  await page.reload();
  await expect(page.getByTestId('autosave-offer')).toBeVisible();
  await expect(items(page, 'motions:host', 'motion')).toHaveCount(3);
  await page.getByRole('button', { name: 'Restore it' }).click();
  await expect(items(page, 'motions:host', 'motion')).toHaveCount(4);
  await expect(page.getByTestId('save-status')).toContainText('Unsaved changes');
  // a second tab is read-only
  const other = await context.newPage();
  await other.goto(`${base}/episode/${ID}`);
  await expect(other.getByTestId('episode-lock')).toBeVisible();
  await expect(other.getByTestId('palette-item').first()).toHaveAttribute('draggable', 'false');
  await other.keyboard.press('m');
  await expect(other.getByTestId('hint')).toHaveText('This tab is read-only.');
  await expect(other.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  // taking over: the first tab turns read-only, and its undo no longer changes the Episode
  await other.getByRole('button', { name: 'Open in this tab; take over' }).click();
  await expect(other.getByTestId('palette-item').first()).toHaveAttribute('draggable', 'true');
  await expect(page.getByTestId('episode-lock')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
  await page.keyboard.press('Control+z');
  await expect(items(page, 'motions:host', 'motion')).toHaveCount(4);
});

test('a save right after an autosave starts leaves no autosave behind', async ({ page }) => {
  await open(page);
  // hold the autosave request in flight, then save while it is pending
  let release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  let autosaveStarted = false;
  await page.route('**/api/episodes/*/autosave', async route => { autosaveStarted = true; await held; await route.continue(); });
  await page.keyboard.press('m');
  await expect.poll(() => autosaveStarted, { timeout: 8000 }).toBe(true);
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(300);
  release();
  await expect(page.getByTestId('save-status')).toHaveText('Saved');
  await page.waitForTimeout(500);
  expect(existsSync(autosaveFile())).toBe(false);
  expect(saved().avatars[0].motions).toHaveLength(3);
});

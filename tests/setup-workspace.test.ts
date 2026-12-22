import { mkdtempSync, mkdirSync, readFileSync, existsSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { setupWorkspace, pngSize, defaultExample } from '../tools/setup-workspace.mjs';

test('setup copies the example avatar once, skips scratch folders and writes default alignment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'puff-setup-'));
  const example = join(dir, 'example');
  mkdirSync(join(example, 'built'), { recursive: true }); mkdirSync(join(example, 'work'));
  copyFileSync('samples/miko-qipao/source.png', join(example, 'source.png'));
  writeFileSync(join(example, 'rig.json'), '{}'); writeFileSync(join(example, 'work/scratch.txt'), 'x');
  const workspace = join(dir, 'ws');
  expect(setupWorkspace(workspace, example).copied).toBe(true);
  const pose = join(workspace, 'library/characters/my-avatar/poses/default');
  expect(existsSync(join(pose, 'rig.json'))).toBe(true);
  expect(existsSync(join(pose, 'work'))).toBe(false);
  for (const folder of ['episodes', '.trash']) expect(existsSync(join(workspace, folder))).toBe(true);
  const { width, height } = pngSize(join(example, 'source.png'));
  const character = JSON.parse(readFileSync(join(workspace, 'library/characters/my-avatar/character.json'), 'utf8'));
  expect(character.poses).toEqual([{ id: 'default', name: 'Default', align: { anchor: [width / 2, height], scale: 1 } }]);
  expect(setupWorkspace(workspace, example).copied).toBe(false);
});

test('the default example falls back to the bundled sample when the local one is missing', () => {
  expect(defaultExample(['C:/no/such/avatar', 'samples/miko-qipao'])).toBe('samples/miko-qipao');
  expect(defaultExample(['samples/miko-qipao', 'C:/no/such/avatar'])).toBe('samples/miko-qipao');
});

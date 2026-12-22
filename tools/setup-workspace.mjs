// First-run Workspace setup: creates the Workspace folders and copies the example avatar into the Library once.
// Usage: node tools/setup-workspace.mjs [workspace]   (default: $PUFF_WORKSPACE, else ./workspace beside the app)
// The example avatar comes from $PUFF_EXAMPLE_AVATAR, else E:\Projects\mesh-studio\projects\my-avatar if it exists,
// else the bundled Miko sample (samples/miko-qipao), so a fresh install on another PC still has a Character.
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['work', 'review']); // scratch output of the rigging agent

export function pngSize(file) {
  const bytes = readFileSync(file);
  if (bytes.toString('ascii', 12, 16) !== 'IHDR') throw new Error(`${file} is not a PNG`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

export function defaultAlign({ width, height }) { return { anchor: [width / 2, height], scale: 1 }; }

/** The example avatar to seed: the local mesh-studio one if present, else the bundled sample. */
export function defaultExample(candidates = ['E:/Projects/mesh-studio/projects/my-avatar', join(root, 'samples/miko-qipao')]) {
  return candidates.find(dir => existsSync(join(dir, 'source.png'))) ?? candidates.at(-1);
}

export function setupWorkspace(workspace, example) {
  example = example && resolve(example);
  for (const dir of ['library/characters', 'episodes', '.trash']) mkdirSync(join(workspace, dir), { recursive: true });
  const character = join(workspace, 'library/characters/my-avatar');
  if (existsSync(join(character, 'character.json'))) return { copied: false, reason: 'already in the Library' };
  if (existsSync(character)) return { copied: false, reason: `${character} exists without character.json; fix or remove it` };
  if (!example || !existsSync(join(example, 'source.png'))) return { copied: false, reason: `example avatar not found at ${example}` };
  // Copy into a scratch folder and rename it into place, so a failed copy never leaves a
  // half-made Character that later runs would skip.
  const scratch = join(workspace, 'library/characters', `.my-avatar-setup-${process.pid}`);
  rmSync(scratch, { recursive: true, force: true });
  const pose = join(scratch, 'poses/default');
  mkdirSync(dirname(pose), { recursive: true });
  cpSync(example, pose, { recursive: true, filter: source => !(dirname(source) === example && SKIP.has(basename(source))) });
  const align = defaultAlign(pngSize(join(pose, 'source.png')));
  writeFileSync(join(scratch, 'character.json'), JSON.stringify({ name: 'My avatar', poses: [{ id: 'default', name: 'Default', align }] }, null, 2) + '\n');
  renameSync(scratch, character);
  return { copied: true, pose: join(character, 'poses/default') };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const workspace = resolve(process.argv[2] || process.env.PUFF_WORKSPACE || join(root, 'workspace'));
  const example = process.env.PUFF_EXAMPLE_AVATAR || defaultExample();
  const result = setupWorkspace(workspace, example);
  console.log(`Workspace: ${workspace}`);
  console.log(result.copied ? `Copied the example avatar into ${result.pose}` : `Example avatar not copied: ${result.reason}`);
}

// A Character as one .zip, to move it between Workspaces (ADR 0009): <id>/character.json and
// <id>/poses/<poseId>/…, the same files as in the Library. Imports may come from another person's
// machine, so nothing in a zip is trusted: paths, sizes, file types and the JSON are all checked.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strFromU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { validateRig } from '../../rig/validate';
import { SLUG, StoreError, type CharacterFile, type PoseEntry } from './store';

/** The largest .zip an import takes, and the most it may unpack to. */
export const MAX_ZIP_BYTES = 512 * 2 ** 20, MAX_UNPACKED_BYTES = 2 * 2 ** 30;
const MAX_FILES = 5000;
/** The only kinds of file a Pose folder needs; anything else is left out both ways. */
const KEPT = /\.(json|png|md|txt)$/i;
/** The rigging agent's scratch folders. */
const SCRATCH = new Set(['work', 'review']);
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** A file or folder name that is safe to create on Windows. */
// eslint-disable-next-line no-control-regex -- control characters are what it rejects
const safeName = (name: string) => name !== '' && !/[<>:"|?*\\/\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !RESERVED.test(name);

export async function zipCharacter(id: string, dir: string, character: CharacterFile): Promise<Uint8Array> {
  const files: Zippable = { [`${id}/character.json`]: new TextEncoder().encode(JSON.stringify(character, null, 2) + '\n') };
  const add = async (folder: string, name: string, top: boolean) => {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (entry.name.startsWith('.') || (top && SCRATCH.has(entry.name))) continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await add(path, `${name}/${entry.name}`, false);
      // PNGs are compressed already: store them
      else if (entry.isFile() && KEPT.test(entry.name)) files[`${name}/${entry.name}`] = [await readFile(path), { level: /\.png$/i.test(entry.name) ? 0 : 6 }];
    }
  };
  for (const pose of character.poses) if (SLUG.test(pose.id)) await add(join(dir, 'poses', pose.id), `${id}/poses/${pose.id}`, true);
  return zipSync(files);
}

export interface UnzippedCharacter { id: string; character: CharacterFile; /** Paths under the Character folder, with /. */ files: Map<string, Uint8Array> }

const refuse = (why: string) => new StoreError(400, `Could not import the Character: ${why}`);

export function unzipCharacter(bytes: Uint8Array): UnzippedCharacter {
  let unpacked = 0, count = 0, entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, { filter: file => {
      if (!KEPT.test(file.name)) return false;
      unpacked += file.originalSize;
      if (++count > MAX_FILES || unpacked > MAX_UNPACKED_BYTES) throw refuse('the .zip unpacks to too much.');
      return true;
    } });
  } catch (error) {
    if (error instanceof StoreError) throw error;
    throw refuse('it is not a .zip file, or it is damaged.');
  }
  // Windows PowerShell's Compress-Archive writes \ between folders
  const paths = Object.entries(entries).map(([name, data]) => ({ parts: name.replaceAll('\\', '/').split('/'), data }));
  const root = paths.filter(p => p.parts.at(-1) === 'character.json').sort((a, b) => a.parts.length - b.parts.length)[0]?.parts.slice(0, -1);
  if (!root || root.length > 1) throw refuse('there is no character.json in it. Choose a .zip made with Export.');

  const files = new Map<string, Uint8Array>();
  for (const { parts, data } of paths) {
    if (!parts.every(safeName)) throw refuse('it has a file with an unsafe name.');
    if (root.length && parts[0] !== root[0]) continue; // such as __MACOSX/
    files.set(parts.slice(root.length).join('/'), data);
  }
  const json = (path: string): unknown => {
    try { return JSON.parse(strFromU8(files.get(path)!).replace(/^\uFEFF/, '')); } catch { throw refuse(`${path} is not valid JSON.`); }
  };
  const character = checkCharacter(json('character.json'));
  files.delete('character.json');
  const wanted = new Set(character.poses.map(p => p.id));
  for (const path of files.keys()) {
    const [folder, pose, first] = path.split('/');
    if (folder !== 'poses' || !wanted.has(pose) || first === undefined) files.delete(path);
  }
  for (const { id } of character.poses) {
    const rig = `poses/${id}/rig.json`;
    if (!files.has(rig)) continue;
    const errors = validateRig(json(rig));
    if (errors.length) throw refuse(`the rig of Pose ${id} is invalid (${errors[0]}).`);
  }
  return { id: root[0] ?? '', character, files };
}

function checkCharacter(value: unknown): CharacterFile {
  const c = value as Partial<CharacterFile> | null;
  if (typeof c?.name !== 'string' || !c.name.trim() || !Array.isArray(c.poses)) throw refuse('character.json needs a name and poses.');
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const seen = new Set<string>();
  const poses = c.poses.map((p: Partial<PoseEntry> | null): PoseEntry => {
    const id = p?.id, anchor = p?.align?.anchor, scale = p?.align?.scale;
    if (typeof id !== 'string' || !SLUG.test(id) || seen.has(id)) throw refuse('character.json has a Pose with a bad or repeated id.');
    if (!Array.isArray(anchor) || anchor.length !== 2 || !anchor.every(finite) || !finite(scale) || !(scale! > 0)) throw refuse(`Pose ${id} has no valid alignment.`);
    seen.add(id);
    return { id, name: typeof p?.name === 'string' && p.name.trim() ? p.name.trim() : id, align: { anchor: [anchor[0], anchor[1]], scale: scale! } };
  });
  return { name: c.name.trim(), poses };
}

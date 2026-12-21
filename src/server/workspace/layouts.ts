// Layout presets (spec §6): the Avatars' placements saved under a name, kept Workspace-wide in
// <workspace>/layouts.json as { "presets": LayoutPreset[] } and shared by every Episode.
import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validatePreset, type LayoutPreset } from '../../scene/layout';
import { freeId } from '../../home/format';
import { StoreError } from './store';

export const LAYOUTS_FILE = 'layouts.json';

/** rename() over a file another process briefly holds (antivirus, indexer) fails on Windows: retry. */
async function renameRetrying(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return; }
    catch (error) {
      if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await new Promise(done => setTimeout(done, 50 * 2 ** attempt));
    }
  }
}

const byName = (a: LayoutPreset, b: LayoutPreset) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id);

export class LayoutPresets {
  readonly file: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(root: string) { this.file = join(root, LAYOUTS_FILE); }

  /** All presets, sorted by name. A missing file means none; a corrupt one is a 500 and is left alone. */
  async list(): Promise<LayoutPreset[]> {
    let text: string;
    try { text = await readFile(this.file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new StoreError(500, `Could not read ${LAYOUTS_FILE}: ${(error as Error).message}`);
    }
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new StoreError(500, `${LAYOUTS_FILE} is not valid JSON. Fix or remove it; it was not changed.`); }
    const presets = (value as { presets?: unknown } | null)?.presets;
    if (!Array.isArray(presets)) throw new StoreError(500, `${LAYOUTS_FILE} must hold { "presets": [...] }. Fix or remove it; it was not changed.`);
    const bad = presets.findIndex(p => validatePreset(p).length > 0);
    if (bad >= 0) throw new StoreError(500, `${LAYOUTS_FILE} has an invalid preset at ${bad}: ${validatePreset(presets[bad]).join('; ')}. Fix or remove it; it was not changed.`);
    return [...presets as LayoutPreset[]].sort(byName);
  }

  /**
   * Saves a preset. The id is the name's slug, made unique with -2, -3…; a preset with the same
   * name (case-insensitive) and frame size is replaced and keeps its id ("save over").
   */
  save(input: { name?: unknown; width?: unknown; height?: unknown; avatars?: unknown }): Promise<LayoutPreset> {
    return this.serial(async () => {
      const presets = await this.list();
      const name = typeof input.name === 'string' ? input.name.trim() : input.name;
      const same = typeof name === 'string'
        ? presets.find(p => p.name.toLowerCase() === name.toLowerCase() && p.width === input.width && p.height === input.height)
        : undefined;
      const id = same?.id ?? freeId(typeof name === 'string' ? name : '', presets.map(p => p.id), 'layout');
      const avatars = input.avatars;
      const candidate = { id, name, width: input.width, height: input.height, avatars };
      const errors = validatePreset(candidate);
      if (errors.length) throw new StoreError(400, `Invalid Layout preset: ${errors.join('; ')}.`);
      // only the placement fields are kept
      const preset: LayoutPreset = { id, name: name as string, width: input.width as number, height: input.height as number,
        avatars: (avatars as LayoutPreset['avatars']).map(({ x, y, scale, flip }) => ({ x, y, scale, flip })) };
      await this.write(same ? presets.map(p => p.id === id ? preset : p) : [...presets, preset]);
      return preset;
    });
  }

  /** Deletes a preset by id; false when there is none. */
  delete(id: string): Promise<boolean> {
    return this.serial(async () => {
      const presets = await this.list();
      const kept = presets.filter(p => p.id !== id);
      if (kept.length === presets.length) return false;
      await this.write(kept);
      return true;
    });
  }

  /** One read-modify-write at a time, so concurrent saves never drop each other. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(work);
    this.queue = next;
    return next;
  }

  private async write(presets: LayoutPreset[]) {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ presets: [...presets].sort(byName) }, null, 2) + '\n', { flag: 'wx' });
      await renameRetrying(temporary, this.file);
    } finally { await unlink(temporary).catch(() => undefined); }
  }
}

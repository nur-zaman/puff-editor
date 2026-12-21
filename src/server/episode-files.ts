import { randomUUID } from 'node:crypto';
import { copyFile, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { migrateEpisode } from '../episode/migrate';
import { validateEpisode } from '../episode/validate';
import { SCHEMA_VERSION } from '../episode/types';

export const EPISODE_FILE = 'episode.json';
export const AUTOSAVE_FILE = 'episode.autosave.json';
export const BACKUP_FILE = 'episode.json.bak';

const mtime = async (path: string) => { try { return (await stat(path)).mtimeMs; } catch { return null; } };

export interface OpenedEpisode {
  episode: Record<string, unknown>;
  /** schemaVersion of the file on disk before migration. */
  fromVersion: number;
  /** Written by a newer app: open it, but never save over it. */
  readOnly: boolean;
  /** episode.autosave.json exists and is newer than episode.json: the UI offers to restore it. */
  autosaveNewer: boolean;
  errors: string[];
}

/** Reads and migrates an Episode folder's episode.json (or its autosave, when asked). */
export async function readEpisodeFolder(dir: string, which: 'episode' | 'autosave' = 'episode'): Promise<OpenedEpisode> {
  const file = join(dir, which === 'autosave' ? AUTOSAVE_FILE : EPISODE_FILE);
  const loaded = migrateEpisode(JSON.parse(await readFile(file, 'utf8')));
  const [main, auto] = await Promise.all([mtime(join(dir, EPISODE_FILE)), mtime(join(dir, AUTOSAVE_FILE))]);
  return { episode: loaded.doc, fromVersion: loaded.fromVersion, readOnly: loaded.readOnly,
    autosaveNewer: auto !== null && (main === null || auto > main), errors: loaded.readOnly ? [] : validateEpisode(loaded.doc) };
}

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

async function atomicWrite(path: string, text: string) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, text, { flag: 'wx' }); await renameRetrying(temporary, path); }
  finally { await unlink(temporary).catch(() => undefined); }
}

/**
 * Explicit save. Validates, writes atomically, and before the first save that upgrades an older
 * schemaVersion keeps the old file as episode.json.bak. A successful save drops the autosave.
 */
export async function saveEpisodeFolder(dir: string, episode: unknown, { kind = 'save' }: { kind?: 'save' | 'autosave' } = {}) {
  const errors = validateEpisode(episode);
  if (errors.length) throw new Error(`Invalid episode: ${errors.slice(0, 5).join('; ')}`);
  const target = join(dir, EPISODE_FILE);
  if (kind === 'autosave') {
    // an autosave identical to the saved file is not worth offering to restore
    const saved = await readFile(target, 'utf8').catch(() => null);
    if (saved !== null && saved === JSON.stringify(episode, null, 2) + '\n') { await unlink(join(dir, AUTOSAVE_FILE)).catch(() => undefined); return; }
    await atomicWrite(join(dir, AUTOSAVE_FILE), JSON.stringify(episode) + '\n');
    return;
  }
  let onDiskVersion: number | null = null;
  try {
    const onDisk = JSON.parse(await readFile(target, 'utf8')) as { schemaVersion?: unknown } | null;
    onDiskVersion = typeof onDisk?.schemaVersion === 'number' ? onDisk.schemaVersion : null;
  } catch { /* missing or corrupt: nothing to protect, the save replaces it */ }
  if (onDiskVersion !== null && onDiskVersion > SCHEMA_VERSION) throw new Error('episode.json was written by a newer version and is read-only.');
  if (onDiskVersion !== null && onDiskVersion < SCHEMA_VERSION && await mtime(join(dir, BACKUP_FILE)) === null) await copyFile(target, join(dir, BACKUP_FILE));
  await atomicWrite(target, JSON.stringify(episode, null, 2) + '\n');
  await unlink(join(dir, AUTOSAVE_FILE)).catch(() => undefined);
}

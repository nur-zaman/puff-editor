// The Workspace on disk (spec §1, §2): Library Characters and Poses, Episodes and the trash.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createEpisode } from '../../episode/create';
import { episodeLength } from '../../episode/edits';
import type { Episode } from '../../episode/types';
import { readEpisodeFolder, saveEpisodeFolder, EPISODE_FILE } from '../episode-files';
import { freeId } from '../../home/format';
import { renameRetrying } from '../rename';
import { draftRig, pngSize, type DraftTemplate } from '../../rig/draft';

/** Ids are fixed slugs and are the folder names. */
export const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
export class StoreError extends Error { constructor(public status: number, message: string, public detail?: unknown) { super(message); } }
export const assertSlug = (id: string, what: string) => { if (!SLUG.test(id)) throw new StoreError(400, `${what} id must be a slug (a-z, 0-9, -).`); };

export interface PoseEntry { id: string; name: string; align: { anchor: [number, number]; scale: number } }
export interface CharacterFile { name: string; poses: PoseEntry[] }
/**
 * A Pose's files: `rigged` has rig.json, `draft` has rig.draft.json, `built` has built layers
 * (the rig editor and the Episode can load it), `sprites` lists its drawn sprite names.
 */
export interface PoseStatus { rigged: boolean; draft: boolean; hasSource: boolean; built: boolean; sprites: string[] }
export interface CharacterSummary extends CharacterFile { id: string; thumbnail: string | null; poseStatus: Record<string, PoseStatus> }
export interface EpisodeSummary { id: string; name: string; width: number; height: number; short: boolean; lengthFrames: number; updatedAt: string; parentId: string | null; readOnly: boolean }

const exists = async (path: string) => { try { await stat(path); return true; } catch { return false; } };
const subdirs = async (path: string) => { try { return (await readdir(path, { withFileTypes: true })).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name).sort(); } catch { return []; } };

function timestamp(date: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

export class WorkspaceStore {
  constructor(public readonly root: string, private renderingEpisodes: () => Set<string> = () => new Set(),
    /** The draft rig's mesh and view defaults (the bundled sample's rig.json). */
    private draftTemplate: () => Promise<DraftTemplate> = async () => JSON.parse(await readFile(join(process.cwd(), 'samples/miko-qipao/rig.json'), 'utf8'))) {}

  /** A Pose's files on disk. */
  async poseStatus(characterId: string, poseId: string): Promise<PoseStatus> {
    const dir = this.poseDir(characterId, poseId);
    let sprites: string[] = [];
    try { sprites = Object.keys(JSON.parse(await readFile(join(dir, 'built/sprites/sprites.json'), 'utf8')).layers ?? {}).sort(); } catch { /* no sprites */ }
    return { rigged: await exists(join(dir, 'rig.json')), draft: await exists(join(dir, 'rig.draft.json')), hasSource: await exists(join(dir, 'source.png')),
      built: await exists(join(dir, 'built/layers.json')), sprites };
  }

  /**
   * New Pose (spec §1): the folder with `source.png` and a draft rig for the agent pipeline, then
   * its entry in character.json, aligned by its bottom centre.
   */
  createPose(characterId: string, poseId: string, name: string, png: Uint8Array) {
    const size = pngSize(png);
    if (!size) return Promise.reject(new StoreError(400, 'The Pose image must be a PNG.'));
    return this.serial(characterId, async () => {
      const character = await this.readCharacter(characterId);
      const dir = this.poseDir(characterId, poseId);
      if (character.poses.some(p => p.id === poseId) || await exists(dir)) throw new StoreError(409, `Pose ${poseId} already exists.`);
      const rig = draftRig(size.width, size.height, await this.draftTemplate());
      await mkdir(join(dir, 'work'), { recursive: true });
      try {
        await writeFile(join(dir, 'source.png'), png);
        await writeFile(join(dir, 'rig.draft.json'), JSON.stringify(rig, null, 2) + '\n');
        await this.addPoseNow(characterId, poseId, name, size);
      } catch (e) { await rm(dir, { recursive: true, force: true }); throw e; }
    });
  }
  get library() { return join(this.root, 'library', 'characters'); }
  get episodes() { return join(this.root, 'episodes'); }
  get trash() { return join(this.root, '.trash'); }
  characterDir(id: string) { assertSlug(id, 'Character'); return join(this.library, id); }
  poseDir(characterId: string, poseId: string) { assertSlug(poseId, 'Pose'); return join(this.characterDir(characterId), 'poses', poseId); }
  episodeDir(id: string) { assertSlug(id, 'Episode'); return join(this.episodes, id); }

  async ensure() { for (const dir of [this.library, this.episodes, this.trash]) await mkdir(dir, { recursive: true }); }

  // ---- Library ----
  async readCharacter(id: string): Promise<CharacterFile> {
    const file = join(this.characterDir(id), 'character.json');
    try { return JSON.parse(await readFile(file, 'utf8')) as CharacterFile; }
    catch { throw new StoreError(404, `Character ${id} not found.`); }
  }
  private async writeCharacter(id: string, value: CharacterFile) {
    const file = join(this.characterDir(id), 'character.json'), temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n'); await rename(temporary, file);
  }
  /** Read-modify-write of one character.json at a time, so concurrent edits never drop each other. */
  private queues = new Map<string, Promise<unknown>>();
  private serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(id) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.queues.set(id, next);
    return next;
  }
  /** A unique `.trash/<name>-<timestamp>[-n]` path. */
  private async trashTarget(name: string) {
    await mkdir(this.trash, { recursive: true });
    const stamp = timestamp(new Date());
    for (let n = 0; ; n++) { const target = join(this.trash, `${name}-${stamp}${n ? `-${n}` : ''}`); if (!await exists(target)) return target; }
  }

  async listCharacters(): Promise<CharacterSummary[]> {
    const out: CharacterSummary[] = [];
    for (const id of await subdirs(this.library)) {
      if (!SLUG.test(id)) continue;
      // a malformed character.json skips that Character instead of breaking the list
      try {
        const character = await this.readCharacter(id);
        if (!Array.isArray(character.poses) || !character.poses.every(p => SLUG.test(p?.id ?? ''))) continue;
        const poseStatus: CharacterSummary['poseStatus'] = {};
        for (const pose of character.poses) poseStatus[pose.id] = await this.poseStatus(id, pose.id);
        const first = character.poses[0];
        out.push({ id, ...character, poseStatus, thumbnail: first && poseStatus[first.id].hasSource ? `/files/library/${id}/poses/${first.id}/source.png` : null });
      } catch { continue; }
    }
    return out;
  }

  async createCharacter(id: string, name: string) {
    const dir = this.characterDir(id);
    if (await exists(dir)) throw new StoreError(409, `Character ${id} already exists.`);
    await mkdir(join(dir, 'poses'), { recursive: true });
    await this.writeCharacter(id, { name: name || id, poses: [] });
  }

  /**
   * Adds an unzipped Character (ADR 0009) under its own id and name, or the next free ones: it never
   * replaces a Character that is already here. Written beside the Library and renamed into place, so
   * a failed import leaves nothing behind.
   */
  importCharacter({ id: wanted, character, files }: { id: string; character: CharacterFile; files: Map<string, Uint8Array> }) {
    return this.serial('/import', async () => {
      const scratch = join(this.root, `.import-${randomUUID()}`);
      try {
        await mkdir(join(scratch, 'poses'), { recursive: true });
        for (const pose of character.poses) await mkdir(join(scratch, 'poses', pose.id), { recursive: true });
        for (const [path, bytes] of files) {
          const file = join(scratch, ...path.split('/'));
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, bytes);
        }
        const names = new Set((await this.listCharacters()).map(c => c.name));
        let name = character.name;
        for (let n = 2; names.has(name); n++) name = `${character.name} (${n})`;
        await writeFile(join(scratch, 'character.json'), JSON.stringify({ name, poses: character.poses }, null, 2) + '\n');
        await mkdir(this.library, { recursive: true });
        // every folder counts as taken, also one the Library doesn't list
        const id = freeId(wanted || character.name, await readdir(this.library), 'character');
        await renameRetrying(scratch, this.characterDir(id));
        return { id, name };
      } finally { await rm(scratch, { recursive: true, force: true }); }
    });
  }

  updateCharacter(id: string, change: { name?: string; poses?: { id: string; name?: string; align?: PoseEntry['align'] }[] }) {
    return this.serial(id, () => this.updateCharacterNow(id, change));
  }
  private async updateCharacterNow(id: string, change: { name?: string; poses?: { id: string; name?: string; align?: PoseEntry['align'] }[] }) {
    if (change.poses !== undefined && !Array.isArray(change.poses)) throw new StoreError(400, 'poses must be an array.');
    const character = await this.readCharacter(id);
    if (typeof change.name === 'string' && change.name.trim()) character.name = change.name.trim();
    for (const p of change.poses ?? []) {
      const pose = character.poses.find(x => x.id === p.id);
      if (!pose) throw new StoreError(404, `Pose ${p.id} not found.`);
      if (typeof p.name === 'string' && p.name.trim()) pose.name = p.name.trim();
      if (p.align) {
        const { anchor, scale } = p.align;
        const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
        if (!Array.isArray(anchor) || anchor.length !== 2 || !anchor.every(finite) || !finite(scale) || !(scale > 0)) throw new StoreError(400, 'align needs anchor [x, y] and scale > 0.');
        pose.align = { anchor: [anchor[0], anchor[1]], scale };
      }
    }
    await this.writeCharacter(id, character);
    return character;
  }

  /** Adds a Pose entry (the folder may already hold an upstream-style rig project). */
  addPose(characterId: string, poseId: string, name: string, size: { width: number; height: number } | null) {
    return this.serial(characterId, () => this.addPoseNow(characterId, poseId, name, size));
  }
  private async addPoseNow(characterId: string, poseId: string, name: string, size: { width: number; height: number } | null) {
    const character = await this.readCharacter(characterId);
    if (character.poses.some(p => p.id === poseId)) throw new StoreError(409, `Pose ${poseId} already exists.`);
    await mkdir(this.poseDir(characterId, poseId), { recursive: true });
    character.poses.push({ id: poseId, name: name || poseId, align: { anchor: size ? [size.width / 2, size.height] : [0, 0], scale: 1 } });
    await this.writeCharacter(characterId, character);
  }

  /** Episodes that use a Character (or one of its Poses). */
  async usage(characterId: string, poseId?: string): Promise<string[]> {
    const users: string[] = [];
    for (const id of await subdirs(this.episodes)) {
      let episode: Episode;
      try { episode = JSON.parse(await readFile(join(this.episodes, id, EPISODE_FILE), 'utf8')) as Episode; } catch { continue; }
      const uses = (episode.avatars ?? []).some(a => a.characterId === characterId
        && (!poseId || a.initialPoseId === poseId || (a.poseSwitches ?? []).some(s => s.poseId === poseId)));
      if (uses) users.push(id);
    }
    return users;
  }

  async deleteCharacter(id: string) {
    const users = await this.usage(id);
    if (users.length) throw new StoreError(409, `Character ${id} is used by: ${users.join(', ')}.`, { episodes: users });
    await this.readCharacter(id);
    await rename(this.characterDir(id), await this.trashTarget(`character-${id}`));
  }

  deletePose(characterId: string, poseId: string) { return this.serial(characterId, () => this.deletePoseNow(characterId, poseId)); }
  private async deletePoseNow(characterId: string, poseId: string) {
    const users = await this.usage(characterId, poseId);
    if (users.length) throw new StoreError(409, `Pose ${poseId} is used by: ${users.join(', ')}.`, { episodes: users });
    const character = await this.readCharacter(characterId);
    if (!character.poses.some(p => p.id === poseId)) throw new StoreError(404, `Pose ${poseId} not found.`);
    character.poses = character.poses.filter(p => p.id !== poseId);
    if (await exists(this.poseDir(characterId, poseId))) await rename(this.poseDir(characterId, poseId), await this.trashTarget(`pose-${characterId}-${poseId}`));
    await this.writeCharacter(characterId, character);
  }

  // ---- Episodes ----
  async listEpisodes(): Promise<EpisodeSummary[]> {
    const out: EpisodeSummary[] = [];
    for (const id of await subdirs(this.episodes)) {
      if (!SLUG.test(id)) continue;
      const dir = join(this.episodes, id);
      try {
        const opened = await readEpisodeFolder(dir);
        const e = opened.episode as unknown as Episode;
        out.push({ id, name: id, width: e.width, height: e.height, short: e.height > e.width, lengthFrames: opened.readOnly ? 0 : episodeLength(e),
          updatedAt: (await stat(join(dir, EPISODE_FILE))).mtime.toISOString(), parentId: e.derivedFrom?.episodeId ?? null, readOnly: opened.readOnly });
      } catch { /* not an Episode folder */ }
    }
    return out;
  }

  async createEpisode(id: string, kind: 'landscape' | 'short' = 'landscape', episode: Episode = createEpisode(kind)) {
    const dir = this.episodeDir(id);
    if (await exists(dir)) throw new StoreError(409, `Episode ${id} already exists.`);
    await mkdir(join(dir, 'media'), { recursive: true });
    await saveEpisodeFolder(dir, episode);
  }

  async openEpisode(id: string, which: 'episode' | 'autosave' = 'episode') {
    const dir = this.episodeDir(id);
    if (!await exists(join(dir, EPISODE_FILE))) throw new StoreError(404, `Episode ${id} not found.`);
    return readEpisodeFolder(dir, which);
  }

  async saveEpisode(id: string, episode: unknown, kind: 'save' | 'autosave') {
    const dir = this.episodeDir(id);
    if (!await exists(dir)) throw new StoreError(404, `Episode ${id} not found.`);
    try { await saveEpisodeFolder(dir, episode, { kind }); }
    catch (error) { throw new StoreError(400, (error as Error).message); }
  }

  /** Moves an Episode to `.trash/<id>-<timestamp>/`; refused while a Render job for it is queued or running. */
  async trashEpisode(id: string) {
    const dir = this.episodeDir(id);
    if (!await exists(dir)) throw new StoreError(404, `Episode ${id} not found.`);
    if (this.renderingEpisodes().has(id)) throw new StoreError(409, `Episode ${id} has a queued or running Render job.`);
    const target = await this.trashTarget(`episode-${id}`);
    await rename(dir, target);
    return target;
  }

  async emptyTrash() {
    for (const entry of await readdir(this.trash).catch(() => [])) await rm(join(this.trash, entry), { recursive: true, force: true });
  }

}

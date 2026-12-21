// Make short from range on disk (spec §12): a new Episode folder with the Speaker tracks trimmed
// to [in, out), the parent's lip sync cues sliced and cached under the new WAVs' hashes (Rhubarb
// doesn't run again), and the Background and Overlay files of the range copied whole.
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { cutShort, SHORT_FRAMINGS, sliceCues, type ArtInfo, type ShortFraming } from '../../episode/short';
import type { Episode, MediaEntry } from '../../episode/types';
import { FPS } from '../../episode/types';
import { validateEpisode } from '../../episode/validate';
import { noiseFloor } from '../../lipsync/talking';
import type { LipsyncCache, LoudnessCache } from '../../media/cache-files';
import { saveEpisodeFolder } from '../episode-files';
import { cacheFile, safeName, type MediaPipeline } from '../media/pipeline';
import { mediaEntry, probe, sha256File } from '../media/probe';
import { run, tools } from '../media/tools';
import { assertSlug, StoreError, type WorkspaceStore } from './store';

/** A relative path that stays inside `dir` (no absolute paths, no `..` out of it). */
function insideFolder(dir: string, file: string) {
  if (isAbsolute(file) || /^[a-z]:/i.test(file)) return false;
  const rel = relative(dir, resolve(dir, file));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}
const exists = (path: string) => stat(path).then(() => true, () => false);
const readJson = async <T>(path: string): Promise<T | null> => { try { return JSON.parse(await readFile(path, 'utf8')) as T; } catch { return null; } };

export interface ShortRequest { id: string; inFrame: number; outFrame: number; /** the editor's current document (default: the saved episode.json) */ episode?: unknown; /** default 'stacked' */ framing?: unknown }

/** Makes the Short and returns its id and anything worth telling the user. */
export async function makeShort(store: WorkspaceStore, media: MediaPipeline, parentId: string, request: ShortRequest) {
  const { id, inFrame, outFrame } = request;
  assertSlug(id, 'Episode');
  if (!Number.isInteger(inFrame) || !Number.isInteger(outFrame) || inFrame < 0 || outFrame <= inFrame) throw new StoreError(400, 'Set an In and an Out point (In before Out).');
  const framing = (request.framing ?? 'stacked') as ShortFraming;
  if (!SHORT_FRAMINGS.includes(framing)) throw new StoreError(400, `Unknown framing ${String(request.framing)}.`);
  let parent: Episode;
  if (request.episode !== undefined) {
    const errors = validateEpisode(request.episode);
    if (errors.length) throw new StoreError(400, `Invalid episode: ${errors.slice(0, 3).join('; ')}`);
    parent = request.episode as Episode;
  } else {
    const opened = await store.openEpisode(parentId);
    if (!opened.episode) throw new StoreError(409, `Episode ${parentId} can't be read.`);
    parent = opened.episode as unknown as Episode;
  }
  const parentDir = store.episodeDir(parentId);
  const target = store.episodeDir(id);
  if (await exists(target)) throw new StoreError(409, `Episode ${id} already exists.`);
  const warnings: string[] = [];

  const speakerKeys = [...new Set(parent.avatars.map(a => a.speaker.media))].filter(k => parent.media[k]?.kind === 'audio');
  // media paths come from the document: each must stay inside the Episode folder
  for (const [key, entry] of Object.entries(parent.media)) {
    for (const file of [entry.file, entry.proxy]) if (file !== undefined && !insideFolder(parentDir, file)) throw new StoreError(400, `Media ${key} points outside the Episode folder.`);
  }
  // the parent's loudness gives the noise floor; it is made now if missing (one decode pass). Lip
  // sync is sliced only if it exists: Rhubarb on the whole parent track isn't waited for here, the
  // Short makes its own cues when opened
  for (const error of await media.prepare(parentDir, speakerKeys.map(k => parent.media[k]), ['loudness'])) warnings.push(error);

  // the folder is claimed (mkdir fails if it exists) and filled; episode.json is written last, so
  // until then it isn't listed as an Episode, and a failure removes it. (Building elsewhere and
  // renaming it into place fails on Windows while a scanner still holds the new files.)
  await mkdir(store.episodes, { recursive: true });
  try { await mkdir(target); }
  catch (error) { throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? new StoreError(409, `Episode ${id} already exists.`) : error; }
  const work = target;
  try {
    await mkdir(join(work, 'media'), { recursive: true });
    const speakers: Record<string, { key: string; entry: MediaEntry }> = {};
    const floors: Record<string, number | undefined> = {};
    const names = new Set<string>();
    for (const key of speakerKeys) {
      const source = parent.media[key];
      // two tracks with one stem (nur.m4a, nur.wav) get nur.wav and nur-2.wav
      const stem = safeName(basename(source.file, extname(source.file))) || 'speaker';
      let name = `${stem}.wav`;
      for (let n = 2; names.has(name.toLowerCase()); n++) name = `${stem}-${n}.wav`;
      names.add(name.toLowerCase());
      const file = `media/${name}`;
      // sample-exact cut of [in, out); 24-bit keeps the source's precision
      await run(tools.ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-i', join(parentDir, source.file), '-map', '0:a:0',
        '-af', `atrim=start=${inFrame / FPS}:end=${outFrame / FPS},asetpts=PTS-STARTPTS`, '-c:a', 'pcm_s24le', join(work, file)]);
      const sha = await sha256File(join(work, file));
      const entry = mediaEntry(file, sha, await probe(join(work, file)));
      const cues = await readJson<LipsyncCache>(join(parentDir, cacheFile(source.sha256, 'lipsync')));
      if (cues) {
        await mkdir(join(work, 'cache', 'lipsync'), { recursive: true });
        await writeFile(join(work, cacheFile(sha, 'lipsync')), JSON.stringify(sliceCues(cues, inFrame, outFrame)));
      } else warnings.push(`No lip sync for ${source.file} yet: the Short makes its own.`);
      const loudness = await readJson<LoudnessCache>(join(parentDir, cacheFile(source.sha256, 'loudness')));
      for (const a of parent.avatars) if (a.speaker.media === key) {
        speakers[a.id] = { key, entry };
        if (loudness) floors[a.id] = noiseFloor(loudness.db);
      }
    }

    // the art of each Avatar's Pose, to fit it in the 9:16 frame
    const art = new Map<string, ArtInfo>();
    for (const characterId of new Set(parent.avatars.map(a => a.characterId))) {
      const character = await store.readCharacter(characterId).catch(() => null);
      for (const pose of character?.poses ?? []) {
        const rig = await readJson<{ image?: { width: number; height: number } }>(join(store.poseDir(characterId, pose.id), 'rig.json'));
        if (rig?.image) art.set(`${characterId}/${pose.id}`, { width: rig.image.width, height: rig.image.height, anchor: pose.align.anchor, alignScale: pose.align.scale });
      }
    }

    const short = cutShort(parent, { parentId, inFrame, outFrame, speakers, noiseFloorDb: floors, framing, art: a => art.get(`${a.characterId}/${a.initialPoseId}`) ?? null });

    // Background and Overlay files used in the range are copied whole (with a proxy, if any)
    for (const [key, entry] of Object.entries(short.media)) {
      if (speakerKeys.includes(key)) continue;
      // a file missing from the parent shows nothing there either: the Short keeps its entry
      if (!await exists(join(parentDir, entry.file))) { warnings.push(`${entry.file} is missing from ${parentId}, so it wasn't copied.`); continue; }
      await mkdir(join(work, entry.file, '..'), { recursive: true });
      await copyFile(join(parentDir, entry.file), join(work, entry.file));
      if (entry.proxy && await exists(join(parentDir, entry.proxy))) {
        await mkdir(join(work, entry.proxy, '..'), { recursive: true });
        await copyFile(join(parentDir, entry.proxy), join(work, entry.proxy));
      }
    }
    await saveEpisodeFolder(work, short);
    return { id, warnings };
  } catch (error) {
    await rm(work, { recursive: true, force: true });
    if (error instanceof StoreError) throw error;
    throw new StoreError(500, `Could not make the Short: ${(error as Error).message}`);
  }
}

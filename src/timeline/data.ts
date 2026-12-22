// What the Episode page loads (the Episode, its Characters, the speakers' caches) and what it
// derives from them (Talking and the gated mouth per Avatar). The derivation is pure.
import type { Episode } from '../episode/types';
import type { CharacterDetail } from '../library/api';
import { type LipsyncCache, type LoudnessCache, type PeaksCache } from '../media/cache-files';

export type { SpeakerCache } from '../scene/derive';
import type { SpeakerCache } from '../scene/derive';
export interface EpisodeData {
  id: string;
  episode: Episode;
  readOnly: boolean;
  /** Validation problems of episode.json (a hand-edited file); the editor shows them instead of lanes. */
  errors: string[];
  /** episode.autosave.json is newer than episode.json: the editor offers to restore it. */
  autosaveNewer: boolean;
  characters: Record<string, CharacterDetail | null>;
  /** Per media sha256; a missing file (still being prepared) is null. */
  caches: Record<string, SpeakerCache>;
  /** Bumped per `characterId/poseId` when the Pose is rebuilt while the page is open. */
  poseVersions?: Record<string, number>;
}

const e = encodeURIComponent;
async function getJson<T>(url: string): Promise<T | null> {
  // a cache file that was missing a moment ago may exist now: never reuse a stored answer
  const r = await fetch(url, { cache: 'no-store' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}: ${url}`);
  return await r.json() as T;
}

/** A Speaker track's caches; one still being made is null (asked in one request that never 404s, #108). */
export async function loadSpeakerCache(episodeId: string, sha: string): Promise<SpeakerCache> {
  try {
    const r = await fetch(`/api/episodes/${e(episodeId)}/speaker-cache/${sha}`, { cache: 'no-store' });
    if (!r.ok) return { loudness: null, peaks: null, lipsync: null };
    const c = await r.json() as Partial<{ loudness: LoudnessCache | null; peaks: PeaksCache | null; lipsync: LipsyncCache | null }>;
    return { loudness: c.loudness ?? null, peaks: c.peaks ?? null, lipsync: c.lipsync ?? null };
  } catch { return { loudness: null, peaks: null, lipsync: null }; }
}

/** The Episode's autosave (episode.autosave.json), migrated like episode.json. */
export async function loadAutosave(id: string): Promise<Episode> {
  const r = await fetch(`/api/episodes/${e(id)}?autosave=1`);
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.episode) throw new Error(typeof body.error === 'string' ? body.error : `${r.status} ${r.statusText}`);
  return body.episode as Episode;
}

export async function loadEpisodeData(id: string): Promise<EpisodeData> {
  const r = await fetch(`/api/episodes/${e(id)}`);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof body.error === 'string' ? body.error : `${r.status} ${r.statusText}`);
  const episode = body.episode as Episode;
  const errors = Array.isArray(body.errors) ? body.errors.map((e: unknown) => typeof e === 'string' ? e : JSON.stringify(e)) : [];
  const readOnly = body.readOnly === true;
  // a file from a newer app or with errors is not read further: its shape may differ
  const autosaveNewer = body.autosaveNewer === true;
  if (readOnly || errors.length) return { id, episode, readOnly, errors, autosaveNewer, characters: {}, caches: {} };
  const characterIds = [...new Set(episode.avatars.map(a => a.characterId))];
  const characters = Object.fromEntries(await Promise.all(characterIds.map(async c =>
    [c, await getJson<CharacterDetail>(`/api/library/${e(c)}`).catch(() => null)] as const)));
  const shas = speakerShas(episode);
  const caches = Object.fromEntries(await Promise.all(shas.map(async sha => [sha, await loadSpeakerCache(id, sha)] as const)));
  return { id, episode, readOnly, errors, autosaveNewer, characters, caches };
}

/** The Speaker sha256s of a document's Avatars (the caches the editor needs). */
export const speakerShas = (episode: Episode) =>
  [...new Set(episode.avatars.map(a => episode.media[a.speaker.media]?.sha256).filter((s): s is string => !!s))];

/**
 * What the page hasn't loaded for a document: Characters and Speaker caches of Avatars added (or
 * brought back by undo, redo or an autosave restore) after it opened.
 */
export function missingResources(episode: Episode, data: Pick<EpisodeData, 'characters' | 'caches'>): { characters: string[]; shas: string[] } {
  return {
    characters: [...new Set(episode.avatars.map(a => a.characterId))].filter(c => !(c in data.characters)),
    shas: speakerShas(episode).filter(s => !(s in data.caches)),
  };
}

/** Reloads one Character (a Pose built or rebuilt while the page is open). */
export const loadCharacter = (id: string) => getJson<CharacterDetail>(`/api/library/${e(id)}`).catch(() => null);

export { derive, type Derived } from '../scene/derive';

/** Display name of each Avatar: its own name, else its Character's name; numbered when two share one. */
export function avatarNames(episode: Episode, characters: Record<string, CharacterDetail | null>): Record<string, string> {
  const base = episode.avatars.map(a => a.name?.trim() || (characters[a.characterId]?.name ?? a.characterId));
  return Object.fromEntries(episode.avatars.map((a, i) => {
    const same = base.filter(n => n === base[i]).length;
    return [a.id, same > 1 ? `${base[i]} ${base.slice(0, i + 1).filter(n => n === base[i]).length}` : base[i]];
  }));
}

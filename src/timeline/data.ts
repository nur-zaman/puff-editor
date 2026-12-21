// What the Episode page loads (the Episode, its Characters, the speakers' caches) and what it
// derives from them (Talking and the gated mouth per Avatar). The derivation is pure.
import { episodeLength } from '../episode/edits';
import type { Episode } from '../episode/types';
import type { CharacterDetail } from '../library/api';
import { buildMouthTrack, type MouthTrack } from '../lipsync/mouth';
import { computeTalking } from '../lipsync/talking';
import { cacheFile, type LipsyncCache, type LoudnessCache, type PeaksCache } from '../media/cache-files';

export interface SpeakerCache { loudness: LoudnessCache | null; peaks: PeaksCache | null; lipsync: LipsyncCache | null }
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
}

const e = encodeURIComponent;
async function getJson<T>(url: string): Promise<T | null> {
  const r = await fetch(url);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}: ${url}`);
  return await r.json() as T;
}

export async function loadSpeakerCache(episodeId: string, sha: string): Promise<SpeakerCache> {
  const file = (kind: 'loudness' | 'peaks' | 'lipsync') => `/files/episodes/${e(episodeId)}/${cacheFile(sha, kind)}`;
  const [loudness, peaks, lipsync] = await Promise.all([
    getJson<LoudnessCache>(file('loudness')).catch(() => null),
    getJson<PeaksCache>(file('peaks')).catch(() => null),
    getJson<LipsyncCache>(file('lipsync')).catch(() => null),
  ]);
  return { loudness, peaks, lipsync };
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
  const shas = [...new Set(episode.avatars.map(a => episode.media[a.speaker.media]?.sha256).filter((s): s is string => !!s))];
  const caches = Object.fromEntries(await Promise.all(shas.map(async sha => [sha, await loadSpeakerCache(id, sha)] as const)));
  return { id, episode, readOnly, errors, autosaveNewer, characters, caches };
}

/** Reloads one Character (a Pose built or rebuilt while the page is open). */
export const loadCharacter = (id: string) => getJson<CharacterDetail>(`/api/library/${e(id)}`).catch(() => null);

export interface Derived { length: number; talking: Uint8Array[]; mouths: MouthTrack[] }
/** Talking (spec §4 gate) and the gated mouth of every Avatar, from the loaded caches. */
export function derive(episode: Episode, caches: Record<string, SpeakerCache>): Derived {
  const length = episodeLength(episode);
  const cacheOf = (i: number) => caches[episode.media[episode.avatars[i].speaker.media]?.sha256 ?? ''];
  const talking = computeTalking(episode.avatars.map((a, i) => ({ levels: cacheOf(i)?.loudness?.db ?? null, noiseFloorDb: a.speaker.noiseFloorDb })), episode.gate, length);
  const mouths = episode.avatars.map((a, i) => buildMouthTrack(cacheOf(i)?.lipsync?.mouthCues ?? null, talking[i], a.muteMouth, length));
  return { length, talking, mouths };
}

/** Display name of each Avatar: its Character's name, numbered when two share one. */
export function avatarNames(episode: Episode, characters: Record<string, CharacterDetail | null>): Record<string, string> {
  const base = episode.avatars.map(a => characters[a.characterId]?.name ?? a.characterId);
  return Object.fromEntries(episode.avatars.map((a, i) => {
    const same = base.filter(n => n === base[i]).length;
    return [a.id, same > 1 ? `${base[i]} ${base.slice(0, i + 1).filter(n => n === base[i]).length}` : base[i]];
  }));
}

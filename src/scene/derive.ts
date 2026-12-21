// Talking (spec §4 gate) and the gated mouth of every Avatar, from the speakers' caches. Pure and
// DOM-free: the Episode page, the preview, the checkpoint worker and the render all use it.
import { episodeLength } from '../episode/edits';
import type { Episode } from '../episode/types';
import { buildMouthTrack, type MouthTrack } from '../lipsync/mouth';
import { computeTalking } from '../lipsync/talking';
import type { LipsyncCache, LoudnessCache, PeaksCache } from '../media/cache-files';

export interface SpeakerCache { loudness: LoudnessCache | null; peaks: PeaksCache | null; lipsync: LipsyncCache | null }

export interface Derived { length: number; talking: Uint8Array[]; mouths: MouthTrack[] }
/** Talking and the gated mouth of every Avatar over the Episode's length. */
export function derive(episode: Episode, caches: Record<string, SpeakerCache>): Derived {
  const length = episodeLength(episode);
  const cacheOf = (i: number) => caches[episode.media[episode.avatars[i].speaker.media]?.sha256 ?? ''];
  const talking = computeTalking(episode.avatars.map((a, i) => ({ levels: cacheOf(i)?.loudness?.db ?? null, noiseFloorDb: a.speaker.noiseFloorDb })), episode.gate, length);
  const mouths = episode.avatars.map((a, i) => buildMouthTrack(cacheOf(i)?.lipsync?.mouthCues ?? null, talking[i], a.muteMouth, length));
  return { length, talking, mouths };
}


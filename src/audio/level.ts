// Auto-level (spec §10): each Speaker track's gain brings its Talking frames to −20 LUFS.
import type { Episode } from '../episode/types';

export const AUTO_LEVEL_TARGET = -20;
/** BS.1770's absolute gate: frames quieter than this don't count toward a track's loudness. */
export const ABSOLUTE_GATE = -70;

/** Loudness of the Talking frames: the energy mean of their per-frame K-weighted levels, or null if none count. */
export function talkingLoudness(levels: ArrayLike<number>, talking: ArrayLike<number>): number | null {
  let energy = 0, n = 0;
  for (let f = 0; f < Math.min(levels.length, talking.length); f++) {
    if (!talking[f] || levels[f] <= ABSOLUTE_GATE) continue;
    energy += 10 ** (levels[f] / 10); n++;
  }
  return n ? 10 * Math.log10(energy / n) : null;
}

/** The gain (dB, one decimal) that brings the Talking frames to the target; null when nothing is Talking. */
export function autoLevelGain(levels: ArrayLike<number>, talking: ArrayLike<number>, target = AUTO_LEVEL_TARGET): number | null {
  const loudness = talkingLoudness(levels, talking);
  return loudness === null ? null : Math.round((target - loudness) * 10) / 10;
}

/**
 * Sets auto-levelled gains on the Speakers. Automatic runs (import, media replaced) skip gains set
 * by hand. Re-level on chosen Avatars (`relevel`) is the user's own choice for those Speakers: it
 * replaces their gain and clears the hand-set mark. Returns the same Episode when nothing changes.
 */
export function applyAutoLevel(episode: Episode, gains: Record<string, number | null>, relevel: string[] = []): Episode {
  let changed = false;
  const avatars = episode.avatars.map(a => {
    const gain = gains[a.id];
    if (!a.speaker || gain === null || gain === undefined) return a;
    const forced = relevel.includes(a.id);
    if (a.speaker.volumeSetByHand && !forced) return a;
    if (a.speaker.volumeDb === gain && !(forced && a.speaker.volumeSetByHand)) return a;
    changed = true;
    const speaker = { ...a.speaker, volumeDb: gain };
    delete speaker.volumeSetByHand;
    return { ...a, speaker };
  });
  return changed ? { ...episode, avatars } : episode;
}

/** Avatars asked to Re-level that couldn't be (nothing Talking to measure), for the UI to explain. */
export const relevelSkipped = (gains: Record<string, number | null>, relevel: string[]) => relevel.filter(id => gains[id] === null || gains[id] === undefined);

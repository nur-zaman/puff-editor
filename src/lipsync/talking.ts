// Talking per frame per Avatar (spec §4, "Loudness pass and Talking").
import type { Gate } from '../episode/types';

export const SILENCE_DB = -100;
/** The noise floor is this percentile of the track's frame levels (§4: "a low percentile of the track's level"). */
export const NOISE_FLOOR_PERCENTILE = 0.1;

// the floor depends only on the levels, so a live gate drag doesn't sort them again
const floors = new WeakMap<object, number>();
export function noiseFloor(levels: ArrayLike<number>): number {
  const cached = floors.get(levels);
  if (cached !== undefined) return cached;
  const sorted = Float64Array.from(levels).sort();
  const floor = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * NOISE_FLOOR_PERCENTILE))] : SILENCE_DB;
  floors.set(levels, floor);
  return floor;
}

export interface TalkingTrack { levels: ArrayLike<number> | null; noiseFloorDb?: number }

/**
 * Talking for every track over `length` frames. A frame is a candidate when its level is above
 * the track's floor + `floorOffsetDb` and within `bleedMarginDb` of the loudest track in that frame.
 * Starting from silence, a run of at least `startFrames` candidates is Talking from its first frame
 * (the analysis is offline, so it can look ahead). Talking holds for `holdFrames` after a run, and
 * any candidate inside the hold, however short, continues it.
 * Tracks without levels (no Speaker or no loudness yet) never talk.
 */
export function computeTalking(tracks: TalkingTrack[], gate: Gate, length: number): Uint8Array[] {
  const level = (t: TalkingTrack, f: number) => (t.levels && f < t.levels.length ? t.levels[f] : SILENCE_DB);
  const loudest = new Float64Array(length).fill(SILENCE_DB);
  for (const t of tracks) for (let f = 0; f < length; f++) loudest[f] = Math.max(loudest[f], level(t, f));
  return tracks.map(t => {
    const out = new Uint8Array(length);
    if (!t.levels) return out;
    const threshold = (t.noiseFloorDb ?? noiseFloor(t.levels)) + gate.floorOffsetDb;
    const candidate = (f: number) => { const v = level(t, f); return v > SILENCE_DB && v > threshold && v >= loudest[f] - gate.bleedMarginDb; };
    let f = 0, holdUntil = 0;
    while (f < length) {
      if (!candidate(f)) { f++; continue; }
      let end = f;
      while (end < length && candidate(end)) end++;
      if (f < holdUntil || end - f >= Math.max(1, gate.startFrames)) {
        holdUntil = Math.min(length, end + gate.holdFrames);
        out.fill(1, f, holdUntil);
      }
      f = end;
    }
    return out;
  });
}

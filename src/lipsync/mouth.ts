// Per-frame mouth from lip sync cues (spec §4, "Per-frame mouth evaluation").
import { FPS, type FrameRange } from '../episode/types';

export type Cue = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'X';
export interface MouthCue { start: number; end: number; value: string }

/** Fixed in code: no per-Character or per-Pose override. `form: null` holds the previous form. */
export const CUE_TABLE: Record<string, { open: number; form: number | null }> = {
  A: { open: 0, form: null }, X: { open: 0, form: null },
  B: { open: 0.30, form: -0.85 },
  C: { open: 0.62, form: -0.40 },
  D: { open: 0.90, form: 0 },
  E: { open: 0.55, form: 0.55 },
  F: { open: 0.40, form: 0.90 },
};
export const OPEN_SECONDS = 0.04;   // a full 0→1 opening takes ~40 ms
export const CLOSE_SECONDS = 0.07;  // a full 1→0 closing takes ~70 ms
export const MUTE_FADE_FRAMES = 3;
/** Frames over which lip sync hands the closed mouth back to the face tracks after Talking (it takes the mouth back at once). */
export const HANDOVER_FRAMES = 3;

/** The cue in effect at time t (seconds); X outside every cue. `cues` are sorted and non-overlapping. */
export function cueAt(cues: MouthCue[], t: number): string {
  let lo = 0, hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].end <= t) lo = mid + 1;
    else if (cues[mid].start > t) hi = mid - 1;
    else return cues[mid].value;
  }
  return 'X';
}

const smoothstep = (x: number) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);

/** Mute-mouth weight: 0 inside a range, a 3-frame smoothstep back to 1 just outside its edges. */
export function muteWeight(ranges: FrameRange[], f: number): number {
  let w = 1;
  for (const r of ranges) {
    if (f >= r.start && f < r.end) return 0;
    const d = f < r.start ? r.start - f : f - (r.end - 1);
    if (d <= MUTE_FADE_FRAMES) w = Math.min(w, smoothstep(d / (MUTE_FADE_FRAMES + 1)));
  }
  return w;
}

export interface MouthTrack { open: Float32Array; form: Float32Array; weight: Float32Array }

/**
 * The mouth of one Avatar for frames [0, length): raw cue → X where not Talking → slew-limited
 * mouthOpen (opening 1 unit per 40 ms, closing 1 unit per 70 ms) and an instant mouthForm that
 * A/X hold → lip sync weight from the Mute-mouth ranges. Computed in one pass, from fixed inputs.
 * Once the gated mouth has closed after Talking, lip sync hands the mouth back to Expressions,
 * Motions and idle face tracks over HANDOVER_FRAMES (a silent listener keeps its smile).
 */
export function buildMouthTrack(cues: MouthCue[] | null, talking: ArrayLike<number> | null, muteMouth: FrameRange[], length: number): MouthTrack {
  const open = new Float32Array(length), form = new Float32Array(length), weight = new Float32Array(length);
  const dt = 1 / FPS, up = dt / OPEN_SECONDS, down = dt / CLOSE_SECONDS;
  let v = 0, shape = 0, presence = 0;
  for (let f = 0; f < length; f++) {
    const talks = !!(talking && talking[f]);
    const raw = cues ? cueAt(cues, f / FPS) : 'X';
    const target = CUE_TABLE[talks ? raw : 'X'] ?? CUE_TABLE.X;
    v += Math.max(-down, Math.min(up, target.open - v));
    if (target.form !== null) shape = target.form;
    presence = talks || v > 0 ? 1 : Math.max(0, presence - 1 / HANDOVER_FRAMES);
    open[f] = v; form[f] = shape; weight[f] = muteWeight(muteMouth, f) * smoothstep(presence);
  }
  return { open, form, weight };
}

/** The engine input at frame f, for `Motion.setLip`. */
export const mouthAt = (track: MouthTrack, f: number) => f >= 0 && f < track.open.length
  ? { open: track.open[f], form: track.form[f], weight: track.weight[f] }
  : { open: 0, form: 0, weight: 0 };   // outside the Episode the face tracks rule

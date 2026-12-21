// Column math for the canvas lanes (spec §8: waveform, lip sync curve, overview). Pure.
import { FPS } from '../episode/types';
import type { PeakLevel } from '../media/cache-files';
import type { View } from './view';

/** The coarsest peaks level that still has a bucket per pixel (else the finest). */
export function pickPeakLevel(levels: readonly PeakLevel[], pxPerFrame: number): PeakLevel | null {
  if (!levels.length) return null;
  const pxPerSecond = pxPerFrame * FPS;
  const byRate = [...levels].sort((a, b) => a.perSecond - b.perSecond);
  return byRate.find(l => l.perSecond >= pxPerSecond) ?? byRate[byRate.length - 1];
}

/**
 * Min/max per pixel column of the view, in −1…1, from one peaks level. Columns past the audio
 * are NaN (nothing drawn). Out: [min0, max0, min1, max1, …].
 */
export function peakColumns(level: PeakLevel, view: View, columns = Math.ceil(view.width)): Float32Array {
  const out = new Float32Array(columns * 2).fill(NaN);
  const buckets = level.minMax.length / 2, perFrame = level.perSecond / FPS;
  for (let x = 0; x < columns; x++) {
    const f0 = view.start + x / view.pxPerFrame, f1 = view.start + (x + 1) / view.pxPerFrame;
    const b0 = Math.max(0, Math.floor(f0 * perFrame)), b1 = Math.min(buckets, Math.max(b0 + 1, Math.ceil(f1 * perFrame)));
    if (f1 <= 0 || b0 >= buckets) continue;
    let lo = Infinity, hi = -Infinity;
    for (let b = b0; b < b1; b++) { lo = Math.min(lo, level.minMax[b * 2]); hi = Math.max(hi, level.minMax[b * 2 + 1]); }
    out[x * 2] = lo / 127; out[x * 2 + 1] = hi / 127;
  }
  return out;
}

/** The largest value of a per-frame track in each pixel column (NaN outside the track). */
export function maxColumns(values: ArrayLike<number>, view: View, columns = Math.ceil(view.width)): Float32Array {
  const out = new Float32Array(columns).fill(NaN);
  for (let x = 0; x < columns; x++) {
    const f0 = Math.floor(view.start + x / view.pxPerFrame), f1 = Math.max(f0 + 1, Math.floor(view.start + (x + 1) / view.pxPerFrame));
    if (f1 <= 0 || f0 >= values.length) continue;
    let m = -Infinity;
    for (let f = Math.max(0, f0); f < Math.min(values.length, f1); f++) m = Math.max(m, values[f]);
    out[x] = m;
  }
  return out;
}

/** Runs of 1s in a per-frame flag track, as [start, end) frame ranges (overview Talking bands). */
export function runs(flags: ArrayLike<number>): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let f = 0; f <= flags.length; f++) {
    const on = f < flags.length && flags[f] > 0;
    if (on && start < 0) start = f;
    if (!on && start >= 0) { out.push([start, f]); start = -1; }
  }
  return out;
}

export const AVATAR_COLORS = ['#e2a33d', '#4db0c8', '#b07ce0', '#79c26a', '#e0717a', '#d9d26a'];
export const avatarColor = (index: number) => AVATAR_COLORS[index % AVATAR_COLORS.length];
const POSE_HUES = [200, 150, 30, 280, 340, 90, 250, 0];
/** A tint per Pose, by its place in the Character's Pose list (stable while editing). */
export const poseColor = (index: number) => `hsl(${POSE_HUES[(index < 0 ? 0 : index) % POSE_HUES.length]} 32% 30%)`;

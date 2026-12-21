// The zoomed timeline's view: which frames are on screen and at what scale (spec §8). Pure.
import { FPS } from '../episode/types';

export interface View { start: number; pxPerFrame: number; width: number }

export const MIN_PX_PER_FRAME = 0.002;   // about 4 hours across 1000 px
export const MAX_PX_PER_FRAME = 24;      // single frames are easy to grab

export const frameToX = (v: View, f: number) => (f - v.start) * v.pxPerFrame;
export const xToFrame = (v: View, x: number) => v.start + x / v.pxPerFrame;
export const visibleFrames = (v: View) => ({ from: Math.floor(v.start), to: Math.ceil(v.start + v.width / v.pxPerFrame) });

/** Keeps the view inside [0, length], with a little room after the end. */
export function clampView(v: View, length: number): View {
  const pxPerFrame = Math.min(MAX_PX_PER_FRAME, Math.max(MIN_PX_PER_FRAME, v.pxPerFrame));
  const span = v.width / pxPerFrame;
  const max = Math.max(0, length + span * 0.1 - span);
  return { ...v, pxPerFrame, start: Math.min(Math.max(0, v.start), max) };
}

/** The whole Episode in the view (the "\" key). */
export const fitView = (length: number, width: number): View =>
  clampView({ start: 0, pxPerFrame: width / Math.max(1, length * 1.02), width }, length);

/** Zooms by `factor` keeping frame `anchor` at the same x (the playhead, or the cursor). */
export function zoomAround(v: View, factor: number, anchor: number, length: number): View {
  const x = frameToX(v, anchor);
  const pxPerFrame = Math.min(MAX_PX_PER_FRAME, Math.max(MIN_PX_PER_FRAME, v.pxPerFrame * factor));
  return clampView({ ...v, pxPerFrame, start: anchor - x / pxPerFrame }, length);
}

/**
 * Frames → mm:ss.ff (or h:mm:ss.ff from an hour), as in the transport: minutes, seconds and, after
 * the dot, the frame within the second (0–29). A 76 s Episode reads 01:16.00, not 01:16:00 (#74).
 */
export function timecode(frame: number): string {
  const f = Math.max(0, Math.floor(frame));
  const ff = f % FPS, s = Math.floor(f / FPS), ss = s % 60, m = Math.floor(s / 60) % 60, h = Math.floor(s / 3600);
  const p = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(ss)}.${p(ff)}` : `${p(m)}:${p(ss)}.${p(ff)}`;
}
export const TIMECODE_HELP = `minutes:seconds.frames (${FPS} frames a second)`;

/**
 * The widest each marker on a lane may be, in px: up to the next marker, so at a low zoom a label is
 * cut short instead of covering its neighbour (#70); never below `min`, so a marker stays clickable.
 * Keyed by marker index; the last marker (and one alone at its frame) is unlimited.
 */
export function markerWidths(ats: readonly number[], pxPerFrame: number, min = 12): (number | undefined)[] {
  const order = ats.map((at, i) => ({ at, i })).sort((a, b) => a.at - b.at || a.i - b.i);
  const out: (number | undefined)[] = ats.map(() => undefined);
  order.forEach((m, k) => {
    const next = order.slice(k + 1).find(n => n.at > m.at);
    if (next) out[m.i] = Math.max(min, (next.at - m.at) * pxPerFrame);
    else if (k + 1 < order.length) out[m.i] = min;   // another marker at the same frame draws over it
  });
  return out;
}

const STEPS = [1, 2, 5, 10, 15, 30, 60, 150, 300, 600, 900, 1800, 3600, 9000, 18000, 36000, 108000];
/** Ruler ticks at least `minPx` apart: whole frames when zoomed in, whole seconds or minutes out. */
export function rulerTicks(v: View, minPx = 70): { frame: number; label: string }[] {
  const step = STEPS.find(s => s * v.pxPerFrame >= minPx) ?? STEPS[STEPS.length - 1];
  const { from, to } = visibleFrames(v);
  const out: { frame: number; label: string }[] = [];
  for (let f = Math.max(0, Math.floor(from / step) * step); f <= to; f += step) {
    const s = Math.floor(f / FPS);
    const label = step < FPS ? timecode(f) : `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    out.push({ frame: f, label });
  }
  return out;
}

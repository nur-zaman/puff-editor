// Canvas lanes of the timeline and the overview strip (spec §8): drawn per pixel column, sized
// to the device pixel ratio, redrawn when the view or data change.
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { FrameRange } from '../episode/types';
import type { PeaksCache } from '../media/cache-files';
import { maxColumns, peakColumns, pickPeakLevel, runs } from './draw';
import { clampView, frameToX, type View } from './view';

function useCanvas(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void, deps: unknown[]) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || width <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    draw(ctx);
  }, [width, height, ...deps]);
  return ref;
}

/** The voice waveform of one speaker, from the cached peaks. */
export function WaveLane({ peaks, view, height, color }: { peaks: PeaksCache | null; view: View; height: number; color: string }) {
  const ref = useCanvas(view.width, height, ctx => {
    const level = peaks && pickPeakLevel(peaks.levels, view.pxPerFrame);
    if (!level) return;
    const cols = peakColumns(level, view), mid = height / 2, amp = height / 2 - 1;
    ctx.fillStyle = color;
    for (let x = 0; x < cols.length / 2; x++) {
      const lo = cols[x * 2], hi = cols[x * 2 + 1];
      if (Number.isNaN(lo)) continue;
      const top = mid - hi * amp, bottom = mid - lo * amp;
      ctx.fillRect(x, top, 1, Math.max(1, bottom - top));
    }
  }, [peaks, view.start, view.pxPerFrame, color]);
  return <canvas ref={ref} className="lane-canvas" style={{ width: view.width, height }} data-testid="wave-canvas" />;
}

/** Mouth openness as a curve, with Mute-mouth ranges darkened over it. */
export function LipsyncLane({ open, mute, view, height, color }: { open: Float32Array | null; mute: FrameRange[]; view: View; height: number; color: string }) {
  const ref = useCanvas(view.width, height, ctx => {
    if (open) {
      const cols = maxColumns(open, view);
      ctx.fillStyle = color; ctx.globalAlpha = 0.35;
      ctx.beginPath(); ctx.moveTo(0, height);
      let started = false;
      for (let x = 0; x < cols.length; x++) {
        const v = Number.isNaN(cols[x]) ? 0 : cols[x];
        const y = height - 1 - v * (height - 3);
        if (!started) { ctx.lineTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.lineTo(cols.length, height); ctx.closePath(); ctx.fill();
      ctx.globalAlpha = 1; ctx.strokeStyle = color; ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x < cols.length; x++) {
        if (Number.isNaN(cols[x])) continue;
        const y = height - 1 - cols[x] * (height - 3);
        if (x === 0 || Number.isNaN(cols[x - 1])) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
    for (const r of mute) {
      const x0 = Math.max(0, frameToX(view, r.start)), x1 = Math.min(view.width, frameToX(view, r.end));
      if (x1 > x0) ctx.fillRect(x0, 0, x1 - x0, height);
    }
  }, [open, mute, view.start, view.pxPerFrame, color]);
  return <canvas ref={ref} className="lane-canvas" style={{ width: view.width, height }} data-testid="lipsync-canvas" />;
}

export interface OverviewTrack { color: string; talking: Uint8Array; ticks: number[] }
/**
 * The whole Episode: Talking bands per Avatar, item ticks, the playhead and the zoomed view's
 * window, which drags. A press outside the window centres it there first.
 */
export function Overview({ tracks, length, width, view, playhead, onScroll, onSeek }: {
  tracks: OverviewTrack[]; length: number; width: number; view: View; playhead: number;
  onScroll: (start: number) => void; onSeek: (frame: number) => void;
}) {
  const band = 9, tickRow = 8, pad = 3;
  const height = pad * 2 + Math.max(1, tracks.length) * (band + tickRow + 2);
  const scale = width / Math.max(1, length);
  const ref = useCanvas(width, height, ctx => {
    ctx.fillStyle = '#17171c'; ctx.fillRect(0, 0, width, height);
    tracks.forEach((t, i) => {
      const y = pad + i * (band + tickRow + 2);
      ctx.fillStyle = t.color;
      for (const [a, b] of runs(t.talking)) ctx.fillRect(a * scale, y, Math.max(1, (b - a) * scale), band);
      ctx.fillStyle = '#cfcfd6';
      for (const f of t.ticks) ctx.fillRect(Math.floor(f * scale), y + band + 2, 1, tickRow - 2);
    });
    ctx.fillStyle = '#ff4d5e'; ctx.fillRect(Math.floor(playhead * scale), 0, 1, height);
  }, [tracks, length, playhead]);
  const span = view.width / view.pxPerFrame;
  const left = view.start * scale, w = Math.max(6, span * scale);
  const drag = useRef<{ x: number; start: number } | null>(null);
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const box = e.currentTarget.getBoundingClientRect(), x = e.clientX - box.left;
    let start = view.start;
    // the drag continues from where the view really is (clamped at the ends)
    if (x < left || x > left + w) { start = clampView({ ...view, start: x / scale - span / 2 }, length).start; onScroll(start); }
    drag.current = { x: e.clientX, start };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    if (!(e.buttons & 1)) { drag.current = null; return; }
    onScroll(drag.current.start + (e.clientX - drag.current.x) / scale);
  };
  const end = () => { drag.current = null; };
  // drawn within the overview: the fitted view runs 2% past the Episode's end, and a window drawn
  // past the edge made the timeline area 17 px wider than its box (#108)
  const shownLeft = Math.min(Math.max(0, left), width - 6), shownWidth = Math.max(6, Math.min(width, left + w) - shownLeft);
  return <div className="overview" style={{ height }} data-testid="overview"
    onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
    onDoubleClick={e => { const box = e.currentTarget.getBoundingClientRect(); onSeek((e.clientX - box.left) / scale); }}>
    <canvas ref={ref} style={{ width, height }} />
    <div className="overview-window" data-testid="overview-window" style={{ left: shownLeft, width: shownWidth }} />
  </div>;
}

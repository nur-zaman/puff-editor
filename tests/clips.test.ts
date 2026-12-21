import { describe, expect, it } from 'vitest';
import { createEpisode } from '../src/episode/create';
import type { Clip, OverlayClip } from '../src/episode/types';
import { clipLayersAt, coverBox, framesToUs, sourceTimeUs } from '../src/media/clips';

describe('source time (µs)', () => {
  it('frames convert to whole µs exactly, without drift over long spans', () => {
    expect(framesToUs(1)).toBe(33_333);
    expect(framesToUs(2)).toBe(66_667);
    expect(framesToUs(30)).toBe(1_000_000);
    expect(framesToUs(30 * 3600)).toBe(3_600_000_000);  // an hour lands on the second
  });

  it('a clip reads sourceIn + (f − start)', () => {
    const clip = { start: 100, sourceIn: 15, loop: false };
    expect(sourceTimeUs(clip, 100, 10_000_000)).toBe(500_000);
    expect(sourceTimeUs(clip, 130, 10_000_000)).toBe(1_500_000);
  });

  it('a looping clip wraps modulo the exact duration, in µs', () => {
    const clip = { start: 0, sourceIn: 0, loop: true };
    const D = 2_002_000;                                   // 2.002 s (60 frames at 29.97)
    expect(sourceTimeUs(clip, 60, D)).toBe(framesToUs(60)); // 2.000 s: not wrapped yet
    expect(sourceTimeUs(clip, 61, D)).toBe(framesToUs(61) - D);
    // after 10 minutes the wrap point stays exact (no per-loop rounding accumulates)
    const f = 30 * 600;
    expect(sourceTimeUs(clip, f, D)).toBe(framesToUs(f) % D);
  });

  it('sourceIn past the duration wraps for a looping clip', () => {
    expect(sourceTimeUs({ start: 10, sourceIn: 90, loop: true }, 10, 2_000_000)).toBe(1_000_000);
  });

  it('a clip that does not loop keeps counting past the end (the decoder holds the last frame)', () => {
    expect(sourceTimeUs({ start: 0, sourceIn: 0, loop: false }, 300, 2_000_000)).toBe(10_000_000);
  });
});

describe('clip layers at a frame', () => {
  const episode = () => {
    const e = createEpisode('landscape');
    e.media = {
      bg: { file: 'media/bg.mp4', kind: 'video', sha256: 'a', durationFrames: 60, width: 1280, height: 720 },
      logo: { file: 'media/logo.png', kind: 'image', sha256: 'b', durationFrames: 0, width: 200, height: 100 },
      clip: { file: 'media/clip.mp4', kind: 'video', sha256: 'c', durationFrames: 90, width: 1080, height: 1920 },
    };
    return e;
  };
  const bg = (o: Partial<Clip> = {}): Clip => ({ id: 'b1', media: 'bg', start: 0, end: 600, sourceIn: 0, loop: true, ...o });
  const ov = (o: Partial<OverlayClip>): OverlayClip => ({ id: 'o', media: 'clip', start: 0, end: 600, sourceIn: 0, loop: false, placement: 'above', box: { x: 10, y: 20, w: 300, h: 400 }, ...o });

  it('only clips with start ≤ f < end are active', () => {
    const e = episode();
    e.background = [bg({ start: 30, end: 60 })];
    expect(clipLayersAt(e, 29).background).toHaveLength(0);
    expect(clipLayersAt(e, 30).background).toHaveLength(1);
    expect(clipLayersAt(e, 60).background).toHaveLength(0);
  });

  it('Background loops by default; Overlay video holds its last frame', () => {
    const e = episode();
    e.background = [bg()];
    e.overlays = [[ov({ id: 'o1' })]];
    const at = clipLayersAt(e, 75);                       // 2.5 s: past both media ends? bg is 2 s
    expect(at.background[0].timeUs).toBe(framesToUs(75) - framesToUs(60));
    expect(at.above[0].timeUs).toBe(framesToUs(75));      // clip is 3 s long, still playing
    const late = clipLayersAt(e, 200);
    expect(late.above[0].timeUs).toBe(framesToUs(200));   // past the end: decoder holds the last frame
  });

  it('exact decoded durations override the media table for looping', () => {
    const e = episode();
    e.background = [bg()];
    expect(clipLayersAt(e, 61, () => 2_002_000).background[0].timeUs).toBe(framesToUs(61) - 2_002_000);
  });

  it('placements group overlays; within a group a later lane draws on top', () => {
    const e = episode();
    e.overlays = [
      [ov({ id: 'a0', placement: 'above' }), ov({ id: 'b0', placement: 'behind' })],
      [ov({ id: 'a1', placement: 'above' }), ov({ id: 'c1', placement: 'cutaway', box: undefined })],
    ];
    const at = clipLayersAt(e, 0);
    expect(at.above.map(l => l.clip.id)).toEqual(['a0', 'a1']);
    expect(at.behind.map(l => l.clip.id)).toEqual(['b0']);
    expect(at.cutaway.map(l => l.clip.id)).toEqual(['c1']);
  });

  it('boxed overlays use their box; Background and cutaways cover the frame', () => {
    const e = episode();
    e.background = [bg()];
    e.overlays = [[ov({ id: 'x' }), ov({ id: 'c', placement: 'cutaway', box: { x: 1, y: 1, w: 1, h: 1 } })]];
    const at = clipLayersAt(e, 0);
    expect(at.above[0].box).toEqual({ x: 10, y: 20, w: 300, h: 400 });
    expect(at.background[0].box).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    // a 9:16 cutaway in a 16:9 frame is scaled to cover (width fills, height overflows)
    expect(at.cutaway[0].box.w).toBe(1920);
    expect(at.cutaway[0].box.h).toBeCloseTo(1920 * 16 / 9);
    expect(at.cutaway[0].box.y).toBeCloseTo((1080 - 1920 * 16 / 9) / 2);
  });

  it('still images read time 0, and a clip whose media is missing is skipped', () => {
    const e = episode();
    e.overlays = [[ov({ id: 'l', media: 'logo' }), ov({ id: 'gone', media: 'nope' })]];
    const at = clipLayersAt(e, 400);
    expect(at.above.map(l => [l.clip.id, l.timeUs])).toEqual([['l', 0]]);
  });

  it('cover keeps the aspect ratio and centres', () => {
    expect(coverBox({ width: 100, height: 100 }, 1920, 1080)).toEqual({ x: 0, y: -420, w: 1920, h: 1920 });
    expect(coverBox({}, 1920, 1080)).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
  });
});

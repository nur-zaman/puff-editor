// Which clips show at a frame, where, and which source time each reads (spec §2, §7).
import type { Box, Clip, Episode, MediaEntry, OverlayClip, Placement } from '../episode/types';
import { FPS } from '../episode/types';

/** Frames → µs, exactly (integers: 1 frame = 33 333.33… µs, rounded per frame count). */
export const framesToUs = (frames: number) => Math.round(frames * 1_000_000 / FPS);

/**
 * The source time (µs) a clip reads at Episode frame f. A looping clip wraps over the media's
 * duration D: (sourceIn + (f − start)) mod D, all in µs. A clip that doesn't loop keeps counting;
 * past the media's end the decoder's "last frame ≤ t" rule holds the last frame.
 */
export function sourceTimeUs(clip: Pick<Clip, 'start' | 'sourceIn' | 'loop'>, f: number, durationUs: number): number {
  const t = framesToUs(clip.sourceIn + f - clip.start);
  if (!clip.loop || !(durationUs > 0)) return t;
  return ((t % durationUs) + durationUs) % durationUs;
}

export interface ClipLayer {
  clip: Clip;
  media: MediaEntry;
  layer: 'background' | Placement;
  /** Output px box the media is drawn into (already fitted for the Background). */
  box: Box;
  /** Source time to show, µs (0 for still images). */
  timeUs: number;
}

/** "Cover": the media fills the frame, centred, cropped by the box (drawn as an overscanned box). */
export function coverBox(media: { width?: number; height?: number }, width: number, height: number): Box {
  if (!media.width || !media.height) return { x: 0, y: 0, w: width, h: height };
  const s = Math.max(width / media.width, height / media.height);
  const w = media.width * s, h = media.height * s;
  return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}

const active = (c: Clip, f: number) => f >= c.start && f < c.end;

/**
 * The clip layers at frame f, in draw order within each group: Background, then the overlay
 * placements (behind, above, cutaway), each with lane 0 first so a later lane draws on top.
 * Background and cutaways fill the frame ("cover"); boxed overlays are drawn into their box.
 * `durationUs` gives a media's exact decoded duration when known (looping wraps on it); the
 * media table's whole-frame duration is the fallback.
 */
export function clipLayersAt(episode: Pick<Episode, 'background' | 'overlays' | 'media' | 'width' | 'height'>, f: number,
  durationUs: (mediaId: string) => number | undefined = () => undefined): Record<'background' | Placement, ClipLayer[]> {
  const out: Record<'background' | Placement, ClipLayer[]> = { background: [], behind: [], above: [], cutaway: [] };
  const layer = (clip: Clip, kind: 'background' | Placement, box?: Box) => {
    const media = episode.media[clip.media];
    if (!media) return;
    const d = durationUs(clip.media) ?? framesToUs(media.durationFrames);
    out[kind].push({ clip, media, layer: kind, box: box ?? coverBox(media, episode.width, episode.height),
      timeUs: media.kind === 'image' ? 0 : sourceTimeUs(clip, f, d) });
  };
  for (const c of episode.background) if (active(c, f)) layer(c, 'background');
  for (const lane of episode.overlays) for (const c of lane as OverlayClip[]) {
    if (!active(c, f)) continue;
    layer(c, c.placement, c.placement === 'cutaway' || !c.box ? undefined : c.box);
  }
  return out;
}

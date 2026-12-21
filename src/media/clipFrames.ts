// Clip layers at a frame → compositor quads, decoding through a media pool. Preview and render
// both call this, so they show the same frames.
import type { Episode, OverlayClip } from '../episode/types';
import type { FrameLayers } from '../render/compositor';
import { clipLayersAt, coverBox } from './clips';
import type { FrameSource, MediaPool } from './decoder';

/** The compositor's frame layers without the Avatars: spread it into drawFrame with `avatars`. */
export type ClipQuads = Omit<FrameLayers, 'avatars'>;
const GROUP = { background: 'background', behind: 'behind', above: 'above', cutaway: 'cutaways' } as const;
/** Failures already reported, so a failed open is reported once, not on every frame. */
const reported = new WeakSet<object>();

/**
 * The Background and Overlay quads at frame f. Clips are decoded one after another (each
 * decoder is sequential); a clip whose media fails to open or has no frame yet is skipped and
 * reported through `onError` once per failure. Draw the quads before the next call with the same
 * pool: a video frame stays valid only until its decoder's next frame.
 */
export async function clipQuadsAt(episode: Pick<Episode, 'background' | 'overlays' | 'media' | 'width' | 'height'>, f: number, pool: MediaPool,
  onError: (clipId: string, error: unknown) => void = () => undefined): Promise<ClipQuads> {
  const report = (clipId: string, e: unknown) => {
    const key = typeof e === 'object' && e !== null ? e : Object(String(e));
    if (reported.has(key)) return;
    reported.add(key);
    onError(clipId, e);
  };
  // open what this frame needs first, so looping uses each media's exact decoded duration
  const durations = new Map<string, number>();
  const sources = new Map<string, FrameSource | null>();
  for (const layer of Object.values(clipLayersAt(episode, f)).flat()) {
    try {
      const source = await pool.get(layer.clip.id, layer.clip.media, layer.media);
      sources.set(layer.clip.id, source);
      if (source.durationUs > 0) durations.set(layer.clip.media, source.durationUs);
    } catch (e) { sources.set(layer.clip.id, null); report(layer.clip.id, e); }
  }
  const layers = clipLayersAt(episode, f, id => durations.get(id));
  const out: ClipQuads = { background: [], behind: [], above: [], cutaways: [] };
  for (const [group, list] of Object.entries(layers) as [keyof typeof GROUP, typeof layers.background][]) {
    for (const layer of list) {
      const source = sources.get(layer.clip.id);
      if (!source) continue;
      try {
        const frame = await source.frameAt(layer.timeUs);
        if (!frame) continue;
        // unboxed clips cover the frame using the decoded size (the media table may lack one)
        const boxed = group !== 'background' && group !== 'cutaway' && (layer.clip as OverlayClip).box;
        const box = boxed ? layer.box : coverBox(source, episode.width, episode.height);
        out[GROUP[group]].push({ source: frame, ...box });
      } catch (e) { report(layer.clip.id, e); }
    }
  }
  return out;
}

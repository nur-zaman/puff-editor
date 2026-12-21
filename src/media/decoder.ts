// Video and image sources for the compositor, the same code in preview and render (spec §7).
// Video is decoded with WebCodecs through Mediabunny: the frame shown at t is the last one whose
// timestamp is ≤ t. Sequential reads (playback, render) walk a decode iterator; a backwards or
// far jump re-seeks.
import { ALL_FORMATS, Input, UrlSource, VideoSampleSink, type VideoSample } from 'mediabunny';
import type { MediaEntry } from '../episode/types';

/** A jump further ahead than this re-seeks instead of decoding every frame in between. */
const SEEK_AHEAD_US = 2_000_000;

export interface FrameSource {
  /**
   * The frame to draw at source time t (µs), or null before the first frame. Calls are queued
   * (a decoder is sequential); a returned frame stays valid until the next call on this source
   * resolves, so draw it before asking for the next one.
   */
  frameAt(timeUs: number): Promise<TexImageSource | null>;
  /** Timestamp (µs) of the frame frameAt last returned. */
  readonly shownUs: number | null;
  /** How many times the decoder has seeked (re-created its iterator); for checks. */
  readonly seeks: number;
  /** End of the last frame, µs (0 for still images): a looping clip wraps on it. */
  readonly durationUs: number;
  readonly width: number;
  readonly height: number;
  close(): void;
}

export async function openVideo(url: string): Promise<FrameSource> {
  const input = new Input({ source: new UrlSource(url), formats: ALL_FORMATS });
  let track: Awaited<ReturnType<Input['getPrimaryVideoTrack']>>, durationUs: number;
  try {
    track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error(`${url} has no video track.`);
    durationUs = Math.round(await track.computeDuration() * 1_000_000);
  } catch (e) { input.dispose(); throw e; }
  const sink = new VideoSampleSink(track);
  let iterator: AsyncGenerator<VideoSample, void, unknown> | null = null;
  let current: VideoSample | null = null, next: VideoSample | null = null;
  let frame: VideoFrame | null = null, shownUs: number | null = null;
  let seeks = 0;
  let ended = false;                             // the iterator has no more samples: current is the last
  let queue: Promise<unknown> = Promise.resolve();
  const us = (s: VideoSample) => Math.round(s.timestamp * 1_000_000);

  const reset = async () => {
    await iterator?.return(undefined);
    iterator = null; current?.close(); next?.close(); current = next = null; ended = false;
  };
  /** Positions the iterator so that `current` is the last sample ≤ t. */
  async function advanceTo(t: number) {
    const behind = current && us(current) > t;
    // past the end the last frame is held without seeking again
    const farAhead = current && !ended && t - us(current) > SEEK_AHEAD_US;
    if (!iterator || behind || farAhead) {
      await reset();
      seeks++;
      // the exact last-frame-≤-t answer, then iterate forward from it
      // t is whole µs; a sample's exact timestamp is within ±0.5 µs of its rounded value
      current = await sink.getSample((t + 0.5) / 1_000_000);
      if (!current) return;
      iterator = sink.samples(current.timestamp);
      const first = await iterator.next();       // the same sample again; drop it
      if (!first.done) first.value.close();
    }
    for (;;) {
      if (!next) {
        const step = await iterator!.next();
        if (step.done) { ended = true; return; } // past the end: hold the last frame
        next = step.value;
      }
      if (us(next) > t) return;
      current?.close(); current = next; next = null;
    }
  }

  return {
    get shownUs() { return shownUs; },
    get seeks() { return seeks; },
    durationUs, width: track.displayWidth, height: track.displayHeight,
    frameAt(timeUs) {
      const run = queue.then(async () => {
        await advanceTo(Math.max(0, timeUs));
        if (!current) { shownUs = null; return null; }
        if (shownUs !== us(current) || !frame) {
          frame?.close();
          frame = current.toVideoFrame();
          shownUs = us(current);
        }
        return frame;
      });
      queue = run.catch(() => undefined);
      return run;
    },
    close() { void reset(); frame?.close(); frame = null; input.dispose(); },
  };
}

export async function openImage(url: string): Promise<FrameSource> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob());
  return { shownUs: 0, seeks: 0, durationUs: 0, width: bitmap.width, height: bitmap.height, async frameAt() { return bitmap; }, close() { bitmap.close(); } };
}

/** Opens a media table entry of an Episode: its proxy when the browser can't decode the original. */
export function openMedia(episodeId: string, media: MediaEntry): Promise<FrameSource> {
  const file = media.kind === 'video' && media.proxy ? media.proxy : media.file;
  const url = `/files/episodes/${encodeURIComponent(episodeId)}/${file.split('/').map(encodeURIComponent).join('/')}`;
  return media.kind === 'image' ? openImage(url) : openVideo(url);
}

/**
 * Keeps the open sources of a session (preview or render): one decoder per clip, because two
 * clips of the same media show different times; stills are shared per media entry. Sources
 * of clips no longer in use are closed by `retain`.
 */
export function createMediaPool(episodeId: string) {
  const open = new Map<string, Promise<FrameSource>>();
  /** A failed open is kept (and returned again) for this long before it is retried. */
  const RETRY_MS = 5000;
  const keyOf = (clipId: string, mediaId: string, media: MediaEntry) => media.kind === 'image' ? `image:${mediaId}` : `clip:${clipId}`;
  return {
    get(clipId: string, mediaId: string, media: MediaEntry) {
      const key = keyOf(clipId, mediaId, media);
      if (!open.has(key)) {
        const p = openMedia(episodeId, media);
        open.set(key, p);
        p.catch(() => setTimeout(() => { if (open.get(key) === p) open.delete(key); }, RETRY_MS));
      }
      return open.get(key)!;
    },
    /** Closes every source not in `keep` (the keys of clips still on the timeline). */
    retain(keep: { clipId: string; mediaId: string; media: MediaEntry }[]) {
      const wanted = new Set(keep.map(k => keyOf(k.clipId, k.mediaId, k.media)));
      for (const [key, p] of open) if (!wanted.has(key)) { open.delete(key); void p.then(s => s.close(), () => undefined); }
    },
    close() { for (const p of open.values()) void p.then(s => s.close(), () => undefined); open.clear(); },
  };
}

export type MediaPool = ReturnType<typeof createMediaPool>;

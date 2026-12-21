// Dev-only decode check (dev/clips.html, driven by e2e/clips.spec.ts). The test video's frame k
// is solid grey 4k (grey survives any YUV matrix, so the decoded value is exact to ±1).
import { createEpisode } from '../episode/create';
import { createCompositor } from '../render/compositor';
import { clipQuadsAt } from './clipFrames';
import { framesToUs } from './clips';
import { openVideo, type FrameSource, type MediaPool } from './decoder';

const probe = document.createElement('canvas');
probe.width = probe.height = 8;
const ctx = probe.getContext('2d', { willReadFrequently: true })!;
/** The frame index a decoded test frame encodes (−1 when null). */
function indexOf(frame: CanvasImageSource | TexImageSource | null): number {
  if (!frame) return -1;
  ctx.drawImage(frame as CanvasImageSource, 0, 0, 8, 8);
  const [r, g, b] = ctx.getImageData(4, 4, 1, 1).data;
  return Math.round((r + g + b) / 3 / 4);
}

export async function runClipCheck(url: string) {
  const video = await openVideo(url);
  const at = async (us: number) => indexOf(await video.frameAt(us));
  const results: Record<string, unknown> = { durationUs: video.durationUs, width: video.width, height: video.height };
  // sequential playback: every frame exactly, and 1 µs before a frame still shows the previous one
  const sequential: number[] = [], justBefore: number[] = [];
  for (let k = 0; k < 60; k++) sequential.push(await at(framesToUs(k)));
  results.sequential = sequential;
  for (const k of [1, 29, 30, 31, 59]) justBefore.push(await at(framesToUs(k) - 1));
  results.justBefore = justBefore;
  // seeks: backwards, far ahead (across a keyframe), and past the end (holds the last frame)
  results.seeks = [await at(framesToUs(10)), await at(framesToUs(45)), await at(framesToUs(3)), await at(framesToUs(200)), await at(framesToUs(0))];
  // holding the last frame long past the end does not seek again on every frame
  await at(framesToUs(200));
  const seeksBefore = video.seeks;
  for (let k = 201; k < 400; k += 7) await at(framesToUs(k));
  results.holdSeeks = video.seeks - seeksBefore;
  // overlapping calls are queued: each sees its own frame
  results.concurrent = await Promise.all([10, 5, 40, 41].map(k => video.frameAt(framesToUs(k)).then(indexOf)));
  // the same clip through the Episode path: a looping Background and a held Overlay
  const e = createEpisode('landscape');
  e.media = { v: { file: 'v.mp4', kind: 'video', sha256: 'x', durationFrames: 60, width: 64, height: 64 } };
  e.background = [{ id: 'bg', media: 'v', start: 0, end: 1000, sourceIn: 0, loop: true }];
  e.overlays = [[{ id: 'ov', media: 'v', start: 100, end: 1000, sourceIn: 50, loop: false, placement: 'above', box: { x: 10, y: 10, w: 100, h: 100 } }],
    [{ id: 'nobox', media: 'unsized', start: 2000, end: 2001, sourceIn: 0, loop: false, placement: 'behind' },
     { id: 'broken', media: 'missing', start: 2000, end: 2001, sourceIn: 0, loop: false, placement: 'above' }]];
  e.media.unsized = { file: 'u.mp4', kind: 'video', sha256: 'y', durationFrames: 60 };   // no size yet
  e.media.missing = { file: 'm.mp4', kind: 'video', sha256: 'z', durationFrames: 60 };
  const open = new Map<string, Promise<FrameSource>>();
  const failed = Promise.reject(new Error('missing media'));
  failed.catch(() => undefined);
  const pool = { get: (clipId: string) => {
    if (clipId === 'broken') return failed;              // a failed open stays failed (as the pool keeps it)
    if (!open.has(clipId)) open.set(clipId, openVideo(url));
    return open.get(clipId)!;
  }, retain() {}, close() {} } as unknown as MediaPool;
  const episodeFrames: [number, number, number][] = [];
  for (const f of [0, 59, 60, 75, 100, 105, 109, 110, 140, 200, 601]) {
    const q = await clipQuadsAt(e, f, pool);
    episodeFrames.push([f, indexOf(q.background[0]?.source ?? null), indexOf(q.above[0]?.source ?? null)]);
  }
  results.episodeFrames = episodeFrames;
  const bgQuad = (await clipQuadsAt(e, 0, pool)).background[0];
  // a boxless Overlay covers the frame with its decoded size; a failed open is reported once
  const errors: string[] = [];
  let boxless: unknown = null;
  for (let i = 0; i < 3; i++) { const q = await clipQuadsAt(e, 2000, pool, id => errors.push(id)); const b = q.behind[0]; boxless = b && { x: b.x, y: b.y, w: b.w, h: b.h }; }
  results.boxless = boxless;
  results.errors = errors;
  results.backgroundBox = { x: bgQuad.x, y: bgQuad.y, w: bgQuad.w, h: bgQuad.h };
  // a decoded VideoFrame drawn by the compositor: Episode frame 140, Background source frame 20 with
  // the Overlay (source frame 59) in its box, read back at 1920×1080
  const comp = createCompositor(document.createElement('canvas'), { width: 1920, height: 1080 });
  const q = await clipQuadsAt(e, 140, pool);
  comp.drawFrame({ ...q, avatars: [] }, 'mp4');
  const px = await comp.readback('mp4');
  const grey = (x: number, y: number) => Math.round((px[(y * 1920 + x) * 4] + px[(y * 1920 + x) * 4 + 1] + px[(y * 1920 + x) * 4 + 2]) / 3 / 4);
  results.composited = { background: grey(960, 540), overlay: grey(60, 60), outsideBox: grey(200, 200) };
  comp.destroy();
  video.close();
  for (const p of open.values()) (await p).close();
  return results;
}

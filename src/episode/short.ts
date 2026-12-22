// Make short from range (spec §12): the pure cut of a parent Episode's timeline into a new
// 1080×1920 Episode. Every time value is shifted by −in. The server trims the audio, slices the
// cached cues and copies media; this module decides what the new episode.json says.
import { resolvePoses } from '../avatar/poses';
import { motionFrames } from '../behavior/plan';
import type { LipsyncCache } from '../media/cache-files';
import { createEpisode } from './create';
import type { Avatar, AvatarLayout, Box, Clip, Episode, MediaEntry, OverlayClip } from './types';
import { FPS } from './types';

/** A Pose's art, for fitting it into the Short: image size, anchor (image px) and Library align scale. */
export interface ArtInfo { width: number; height: number; anchor: [number, number]; alignScale: number }

export interface ShortCut {
  parentId: string;
  inFrame: number;
  outFrame: number;
  /** Each Avatar's trimmed WAV: its media key in the Short and its entry. */
  speakers: Record<string, { key: string; entry: MediaEntry }>;
  /** The parent's computed noise floor per Avatar (an Avatar with one pinned keeps that). */
  noiseFloorDb: Record<string, number | undefined>;
  /** The art of each Avatar's initial Pose in the Short (null: unknown, scaled by the width ratio). */
  art?: (avatar: Avatar) => ArtInfo | null;
  /** How the Avatars are framed in the 9:16 frame (default 'stacked'). */
  framing?: ShortFraming;
}

/**
 * Stacked: one row per Avatar, top to bottom in their left-to-right order, each as large as its row
 * allows. Side by side: the Avatars share the width, as in the parent (small in a vertical frame).
 */
export type ShortFraming = 'stacked' | 'side-by-side';
export const SHORT_FRAMINGS: readonly ShortFraming[] = ['stacked', 'side-by-side'];

/** The part of [start, end) inside [from, to), or null. */
const overlap = (start: number, end: number, from: number, to: number) => {
  const s = Math.max(start, from), e = Math.min(end, to);
  return s < e ? { start: s, end: e } : null;
};

/** Cuts a clip to the range: one cut at `in` advances `sourceIn`, modulo the media length when it loops. */
function cutClip<C extends Clip>(clip: C, inFrame: number, outFrame: number, media: MediaEntry | undefined): C | null {
  const o = overlap(clip.start, clip.end, inFrame, outFrame);
  if (!o) return null;
  let sourceIn = clip.sourceIn + (o.start - clip.start);
  if (clip.loop && media && media.durationFrames > 0) sourceIn %= media.durationFrames;
  return { ...clip, start: o.start - inFrame, end: o.end - inFrame, sourceIn };
}

/** The Pose showing at `frame`, taking the target of a crossfade in progress. */
function poseAt(avatar: Avatar, frame: number) {
  const visible = resolvePoses(avatar.initialPoseId, avatar.poseSwitches, () => true, []).visibleAt(frame);
  return visible.at(-1)?.poseId ?? avatar.initialPoseId;
}

function cutAvatar(a: Avatar, cut: ShortCut): Avatar {
  const { inFrame: from, outFrame: to } = cut;
  const speaker = cut.speakers[a.id];
  const noiseFloorDb = a.speaker.noiseFloorDb ?? cut.noiseFloorDb[a.id];
  return {
    ...a,
    initialPoseId: poseAt(a, from),
    speaker: { ...a.speaker, media: speaker?.key ?? a.speaker.media, ...(noiseFloorDb === undefined ? {} : { noiseFloorDb }) },
    // a Motion still playing at `in` starts part-way (negative at); finished ones and those at or after `out` go
    motions: a.motions.filter(m => m.at < to && (m.at >= from || m.at + motionFrames(m.motion) > from)).map(m => ({ ...m, at: m.at - from })),
    // a clipped Expression opens (or ends) at full intensity on the cut edge
    expressions: a.expressions.flatMap(x => {
      const o = overlap(x.start, x.end, from, to);
      return o ? [{ ...x, start: o.start - from, end: o.end - from, fadeInFrames: x.start < from ? 0 : x.fadeInFrames, fadeOutFrames: x.end > to ? 0 : x.fadeOutFrames }] : [];
    }),
    muteMouth: a.muteMouth.flatMap(r => { const o = overlap(r.start, r.end, from, to); return o ? [{ ...r, start: o.start - from, end: o.end - from }] : []; }),
    // a switch at `in` is already the initial Pose
    poseSwitches: a.poseSwitches.filter(w => w.at > from && w.at < to).map(w => ({ ...w, at: w.at - from })),
  };
}

/**
 * Side by side: Avatars spaced evenly across the width in their left-to-right order, bottom-aligned,
 * each keeping its flip. Every Avatar with art gets one shared scale (#104), so two Avatars of the
 * same Character come out the same size: the largest of their current scales, or less if that
 * doesn't fit every Avatar in its slot and the frame's height.
 * @param parentWidth without art info, the scale follows the width ratio to the parent
 */
export function sideBySide(items: { layout: AvatarLayout; art: ArtInfo | null }[], width: number, height: number, parentWidth?: number): AvatarLayout[] {
  const order = items.map((it, i) => ({ x: it.layout.x, i })).sort((a, b) => a.x - b.x || a.i - b.i).map(o => o.i);
  const slot = width / Math.max(1, items.length);
  // the anchor sits at the slot's centre: the wider side of the art from it (either way, so a
  // flip doesn't matter) must fit in half the slot
  const half = (art: ArtInfo) => Math.max(art.anchor[0], art.width - art.anchor[0]) * art.alignScale;
  const drawn = items.filter(it => it.art);
  const scale = Math.min(Math.max(...drawn.map(it => it.layout.scale)),
    ...drawn.map(({ art }) => Math.min(slot / 2 / half(art!), height / (art!.height * art!.alignScale))));
  const out: AvatarLayout[] = new Array(items.length);
  order.forEach((index, position) => {
    const { layout, art } = items[index];
    const x = Math.round(slot * (position + 0.5));
    if (!art) { out[index] = { x, y: height, scale: layout.scale * (parentWidth ? width / parentWidth : 1), flip: layout.flip }; return; }
    // the art's bottom edge on the frame's bottom
    out[index] = { x, y: height - (art.height - art.anchor[1]) * art.alignScale * scale, scale, flip: layout.flip };
  });
  return out;
}

/** A Layout as stored: whole pixels and a scale to 3 decimals. */
export const roundLayout = (l: AvatarLayout): AvatarLayout => ({ ...l, x: Math.round(l.x), y: Math.round(l.y), scale: Math.round(l.scale * 1000) / 1000 });

/**
 * The Short's stacked framing: the frame's height splits into one row per Avatar, top to bottom in
 * their left-to-right order. Each Avatar is centred in its row's width and stands on the row's
 * bottom edge, scaled to fill the row's height or 90% of the width, whichever is smaller, and never
 * past the art's own pixels (it may grow past the parent scale). One Avatar fills the frame.
 * @param parentHeight without art info, the scale follows the height ratio of a row to the parent
 */
export function stacked(items: { layout: AvatarLayout; art: ArtInfo | null }[], width: number, height: number, parentHeight?: number): AvatarLayout[] {
  const order = items.map((it, i) => ({ x: it.layout.x, i })).sort((a, b) => a.x - b.x || a.i - b.i).map(o => o.i);
  const row = height / Math.max(1, items.length);
  const out: AvatarLayout[] = new Array(items.length);
  order.forEach((index, position) => {
    const { layout, art } = items[index];
    const bottom = row * (position + 1), x = Math.round(width / 2);
    if (!art) { out[index] = { x, y: bottom, scale: layout.scale * (parentHeight ? row / parentHeight : 1), flip: layout.flip }; return; }
    const half = Math.max(art.anchor[0], art.width - art.anchor[0]) * art.alignScale, h = art.height * art.alignScale;
    const scale = Math.min(width * 0.9 / 2 / half, row / h, 1 / art.alignScale);
    out[index] = { x, y: bottom - (art.height - art.anchor[1]) * art.alignScale * scale, scale, flip: layout.flip };
  });
  return out;
}

/** A boxed Overlay in the Short: same aspect ratio, fitted to the width with 5% margins, centred, at the same relative height. */
export function refitBox(box: Box, parentWidth: number, parentHeight: number, width: number, height: number): Box {
  const margin = Math.round(width * 0.05);
  const fit = Math.min(1, (width - 2 * margin) / box.w, (height - 2 * margin) / box.h);
  const w = Math.round(box.w * fit), h = Math.round(box.h * fit);
  const centre = (box.y + box.h / 2) / parentHeight * height;
  const y = Math.max(0, Math.min(height - h, Math.round(centre - h / 2)));
  return { x: Math.round((width - w) / 2), y, w, h };
}

/** Rhubarb cues (seconds) cut to frames [in, out) and shifted to 0; cues stay contiguous. */
export function sliceCues(cues: LipsyncCache, inFrame: number, outFrame: number): LipsyncCache {
  const t0 = inFrame / FPS, t1 = outFrame / FPS;
  const ms = (t: number) => Math.round(t * 1000) / 1000;
  const mouthCues = cues.mouthCues.flatMap(c => {
    const start = ms(Math.max(c.start, t0) - t0), end = ms(Math.min(c.end, t1) - t0);
    return c.end > t0 && c.start < t1 && end > start ? [{ start, end, value: c.value }] : [];
  });
  return { rhubarb: cues.rhubarb, duration: ms(t1 - t0), mouthCues };
}

/** The Short's episode.json: see spec §12. */
export function cutShort(parent: Episode, cut: ShortCut): Episode {
  const { inFrame: from, outFrame: to } = cut;
  const short = createEpisode('short');
  short.derivedFrom = { episodeId: cut.parentId, inFrame: from, outFrame: to };
  // blinks and idle motions land where they did in the source
  short.behaviorOffsetFrames = parent.behaviorOffsetFrames + from;
  short.gate = { ...parent.gate };
  // every Avatar is kept, even one silent in the range
  const avatars = parent.avatars.map(a => cutAvatar(a, cut));
  const items = avatars.map(a => ({ layout: a.layout, art: cut.art?.(a) ?? null }));
  const layouts = (cut.framing ?? 'stacked') === 'stacked'
    ? stacked(items, short.width, short.height, parent.height)
    : sideBySide(items, short.width, short.height, parent.width);
  short.avatars = avatars.map((a, i) => ({ ...a, layout: roundLayout(layouts[i]) }));
  short.background = parent.background.flatMap(c => cutClip(c, from, to, parent.media[c.media]) ?? []);
  short.overlays = parent.overlays.map(lane => lane.flatMap(c => {
    const o = cutClip(c, from, to, parent.media[c.media]);
    if (!o) return [];
    const { box, ...rest } = o;
    // a cutaway fills the frame: it needs no box
    return [o.placement === 'cutaway' || !box ? rest as OverlayClip : { ...rest, box: refitBox(box, parent.width, parent.height, short.width, short.height) }];
  }));
  // the media still used: the trimmed WAVs and the files of clips in the range (copied whole)
  const media: Record<string, MediaEntry> = {};
  for (const a of short.avatars) {
    const s = Object.values(cut.speakers).find(x => x.key === a.speaker.media);
    const entry = s?.entry ?? parent.media[a.speaker.media];
    if (entry) media[a.speaker.media] = entry;
  }
  for (const c of [...short.background, ...short.overlays.flat()]) if (parent.media[c.media]) media[c.media] = parent.media[c.media];
  short.media = media;
  return short;
}

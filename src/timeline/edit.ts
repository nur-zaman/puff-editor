// Timeline edits (spec §8): each returns a new Episode; the page commits one per gesture.
import { resolvePoses } from '../avatar/poses';
import { episodeLength, fitExpression, normalizeMuteMouth, updateAvatar } from '../episode/edits';
import { episodeIds, newId } from '../episode/ids';
import {
  DEFAULT_CROSSFADE_FRAMES, DEFAULT_EXPRESSION_FADE, FPS, type Avatar, type Box, type Clip, type Episode, type ExpressionRange, type FrameRange, type MotionMarker,
  type OverlayClip, type PoseSwitch,
} from '../episode/types';

export type AvatarItemKind = 'motion' | 'expression' | 'pose' | 'mute';
export type ItemRef = { kind: AvatarItemKind; avatarId: string; id: string } | { kind: 'overlay'; lane: number; id: string } | { kind: 'background'; id: string };
export const isRange = (kind: ItemRef['kind']) => kind === 'expression' || kind === 'mute' || kind === 'overlay' || kind === 'background';
export const DEFAULT_RANGE_FRAMES = 2 * FPS;
export const DEFAULT_STILL_FRAMES = 5 * FPS;

const avatarOf = (ep: Episode, id: string) => ep.avatars.find(a => a.id === id);
const fresh = (ep: Episode) => newId(episodeIds(ep));

/** The frames an item covers; markers are a single frame (start = end). */
export function itemSpan(ep: Episode, ref: ItemRef): { start: number; end: number } | null {
  if (ref.kind === 'overlay' || ref.kind === 'background') {
    const c = (ref.kind === 'overlay' ? ep.overlays[ref.lane] : ep.background)?.find(x => x.id === ref.id);
    return c ? { start: c.start, end: c.end } : null;
  }
  const a = avatarOf(ep, ref.avatarId);
  if (!a) return null;
  if (ref.kind === 'motion') { const m = a.motions.find(x => x.id === ref.id); return m ? { start: m.at, end: m.at } : null; }
  if (ref.kind === 'pose') { const s = a.poseSwitches.find(x => x.id === ref.id); return s ? { start: s.at, end: s.at } : null; }
  const r = (ref.kind === 'expression' ? a.expressions : a.muteMouth).find(x => x.id === ref.id);
  return r ? { start: r.start, end: r.end } : null;
}

function mapClip(ep: Episode, ref: ItemRef, change: (c: Clip) => Clip | null): Episode {
  if (ref.kind === 'background') return { ...ep, background: ep.background.flatMap(c => c.id === ref.id ? (change(c) ?? []) : [c]) };
  if (ref.kind === 'overlay') return { ...ep, overlays: ep.overlays.map((lane, i) => i !== ref.lane ? lane : lane.flatMap(c => c.id === ref.id ? ((change(c) as OverlayClip | null) ?? []) : [c])) };
  return ep;
}

/**
 * Sets an item's frames. Expression ranges stay out of each other (clamped to their free gap,
 * unchanged when they would start inside another); clips trimmed at the start move their source
 * in-point with them. Mute-mouth ranges merge only when `commit` (spec §4).
 */
export function setSpan(ep: Episode, ref: ItemRef, start: number, end: number, { commit = false, trim = false } = {}): Episode {
  start = Math.max(0, Math.round(start)); end = Math.max(start + 1, Math.round(end));
  if (ref.kind === 'overlay' || ref.kind === 'background')
    return mapClip(ep, ref, c => ({ ...c, start, end, sourceIn: trim ? Math.max(0, c.sourceIn + (start - c.start)) : c.sourceIn }));
  return updateAvatar(ep, ref.avatarId, a => {
    switch (ref.kind) {
      case 'motion': return { ...a, motions: a.motions.map(m => m.id === ref.id ? { ...m, at: start } : m) };
      // two switches on one frame are refused when adding; a move onto another switch stays put
      case 'pose': return a.poseSwitches.some(s => s.id !== ref.id && s.at === start) ? a
        : { ...a, poseSwitches: a.poseSwitches.map(s => s.id === ref.id ? { ...s, at: start } : s) };
      case 'expression': {
        const current = a.expressions.find(x => x.id === ref.id);
        const fitted = current && fitExpression(a.expressions, { ...current, start, end });
        return fitted ? { ...a, expressions: a.expressions.map(x => x.id === ref.id ? fitted : x) } : a;
      }
      case 'mute': {
        const muteMouth = a.muteMouth.map(r => r.id === ref.id ? { ...r, start, end } : r);
        return { ...a, muteMouth: commit ? normalizeMuteMouth(muteMouth) : muteMouth };
      }
    }
  });
}

/** Moves an item by whole frames, keeping its length. */
export function moveItem(ep: Episode, ref: ItemRef, delta: number, options?: { commit?: boolean }): Episode {
  const span = itemSpan(ep, ref);
  if (!span) return ep;
  const d = Math.max(-span.start, Math.round(delta));
  return setSpan(ep, ref, span.start + d, isRange(ref.kind) ? span.end + d : span.start + d + 1, options);
}

/** Moves one edge of a range to `frame` (never past the other edge). */
export function resizeItem(ep: Episode, ref: ItemRef, edge: 'start' | 'end', frame: number, options?: { commit?: boolean }): Episode {
  const span = itemSpan(ep, ref);
  if (!span || !isRange(ref.kind)) return ep;
  return edge === 'start'
    ? setSpan(ep, ref, Math.min(frame, span.end - 1), span.end, { ...options, trim: true })
    : setSpan(ep, ref, span.start, Math.max(frame, span.start + 1), options);
}

/** Merges Mute-mouth ranges that overlap or touch (run on every commit). */
export const commitNormalize = (ep: Episode): Episode => ({ ...ep, avatars: ep.avatars.map(a => ({ ...a, muteMouth: normalizeMuteMouth(a.muteMouth) })) });

export function deleteItem(ep: Episode, ref: ItemRef): Episode {
  if (ref.kind === 'overlay' || ref.kind === 'background') return mapClip(ep, ref, () => null);
  return updateAvatar(ep, ref.avatarId, a => ({
    ...a,
    motions: ref.kind === 'motion' ? a.motions.filter(x => x.id !== ref.id) : a.motions,
    expressions: ref.kind === 'expression' ? a.expressions.filter(x => x.id !== ref.id) : a.expressions,
    poseSwitches: ref.kind === 'pose' ? a.poseSwitches.filter(x => x.id !== ref.id) : a.poseSwitches,
    muteMouth: ref.kind === 'mute' ? a.muteMouth.filter(x => x.id !== ref.id) : a.muteMouth,
  }));
}

/**
 * Splits a range at frame `at` (inside it). The second part gets a new id; an Expression keeps its
 * outer fades with none at the cut, so it looks the same; a clip's second part continues its source.
 */
export function splitItem(ep: Episode, ref: ItemRef, at: number): { episode: Episode; created: ItemRef | null } {
  const span = itemSpan(ep, ref);
  if (!span || !isRange(ref.kind) || at <= span.start || at >= span.end) return { episode: ep, created: null };
  const id = fresh(ep);
  if (ref.kind === 'overlay' || ref.kind === 'background') {
    const insert = <T extends Clip>(list: T[]) => list.flatMap(c => c.id !== ref.id ? [c] : [{ ...c, end: at }, { ...c, id, start: at, sourceIn: c.sourceIn + (at - c.start) }]);
    const episode = ref.kind === 'background' ? { ...ep, background: insert(ep.background) } : { ...ep, overlays: ep.overlays.map((l, i) => i === ref.lane ? insert(l) : l) };
    return { episode, created: { ...ref, id } };
  }
  const episode = updateAvatar(ep, ref.avatarId, a => ref.kind === 'expression'
    ? { ...a, expressions: a.expressions.flatMap(x => x.id !== ref.id ? [x] : [{ ...x, end: at, fadeOutFrames: 0 }, { ...x, id, start: at, fadeInFrames: 0 }]) }
    : { ...a, muteMouth: a.muteMouth.flatMap(r => r.id !== ref.id ? [r] : [{ ...r, end: at }, { ...r, id, start: at }]) });
  return { episode, created: { ...ref, id } as ItemRef };
}

/** Changes an item's own fields (the inspector). Frames go through setSpan's rules. */
export function updateItem(ep: Episode, ref: ItemRef, patch: Record<string, unknown>): Episode {
  // frames go through setSpan's rules: an edge never passes the other one, a switch never lands on another
  const frames = ['start', 'end', 'at'].filter(k => k in patch);
  if (frames.length) {
    const span = itemSpan(ep, ref);
    if (!span) return ep;
    const { start: s0, end: e0, at, ...rest } = patch as { start?: number; end?: number; at?: number };
    let start = at ?? s0 ?? span.start, end = e0 ?? span.end;
    if (isRange(ref.kind)) {
      if (s0 !== undefined && e0 === undefined) start = Math.min(start, span.end - 1);
      if (e0 !== undefined && s0 === undefined) end = Math.max(end, span.start + 1);
    } else end = start + 1;
    const moved = setSpan(ep, ref, start, end, { commit: true, trim: s0 !== undefined && e0 === undefined });
    return Object.keys(rest).length ? updateItem(moved, ref, rest) : moved;
  }
  if (ref.kind === 'overlay' || ref.kind === 'background') return mapClip(ep, ref, c => {
    const next = { ...c, ...patch } as Clip;
    // an Overlay leaving cutaway needs a box to be valid (spec §2)
    if (ref.kind === 'overlay' && 'placement' in next && next.placement !== 'cutaway' && !(next as OverlayClip).box) return { ...next, box: defaultBox(ep, next.media) } as Clip;
    return next;
  });
  return updateAvatar(ep, ref.avatarId, a => {
    const apply = <T extends { id: string }>(list: T[]) => list.map(x => x.id === ref.id ? { ...x, ...patch } : x);
    switch (ref.kind) {
      case 'motion': return { ...a, motions: apply(a.motions) };
      case 'pose': return { ...a, poseSwitches: apply(a.poseSwitches) };
      case 'expression': {
        const next = apply(a.expressions).find(x => x.id === ref.id)!;
        const fitted = fitExpression(a.expressions, next);
        return fitted ? { ...a, expressions: a.expressions.map(x => x.id === ref.id ? fitted : x) } : a;
      }
      case 'mute': return { ...a, muteMouth: normalizeMuteMouth(apply(a.muteMouth)) };
    }
  });
}

// ---- adding ----
export interface Added { episode: Episode; ref: ItemRef | null; error?: string }

export function addMotion(ep: Episode, avatarId: string, at: number, motion: string): Added {
  const id = fresh(ep);
  return { episode: updateAvatar(ep, avatarId, a => ({ ...a, motions: [...a.motions, { id, at: Math.max(0, Math.round(at)), motion }] })), ref: { kind: 'motion', avatarId, id } };
}

export function addExpression(ep: Episode, avatarId: string, start: number, end: number, expr: string): Added {
  const a = avatarOf(ep, avatarId);
  if (!a) return { episode: ep, ref: null };
  const id = fresh(ep);
  const range = fitExpression(a.expressions, { id, start: Math.max(0, Math.round(start)), end: Math.round(end), expr, fadeInFrames: DEFAULT_EXPRESSION_FADE, fadeOutFrames: DEFAULT_EXPRESSION_FADE, intensity: 1 });
  if (!range) return { episode: ep, ref: null, error: 'Another Expression range is already there.' };
  return { episode: updateAvatar(ep, avatarId, x => ({ ...x, expressions: [...x.expressions, range].sort((p, q) => p.start - q.start) })), ref: { kind: 'expression', avatarId, id } };
}

export function addMute(ep: Episode, avatarId: string, start: number, end: number): Added {
  const id = fresh(ep), from = Math.max(0, Math.round(start));
  const episode = updateAvatar(ep, avatarId, a => ({ ...a, muteMouth: normalizeMuteMouth([...a.muteMouth, { id, start: from, end: Math.round(end) }]) }));
  // merged into a neighbour: select the range that now covers it
  const merged = avatarOf(episode, avatarId)?.muteMouth.find(r => r.start <= from && r.end > from);
  return { episode, ref: merged ? { kind: 'mute', avatarId, id: merged.id } : null };
}

/** The Pose after the one showing at `at` in the Character's Pose order (wrapping). */
export function nextPoseAt(avatar: Avatar, at: number, characterPoses: readonly string[], usable: (id: string) => boolean): string | null {
  const candidates = characterPoses.filter(usable);
  if (candidates.length < 2) return null;
  const showing = resolvePoses(avatar.initialPoseId, avatar.poseSwitches.filter(s => s.at <= at), usable, characterPoses).visibleAt(at).at(-1)?.poseId ?? avatar.initialPoseId;
  const i = candidates.indexOf(showing);
  return candidates[(i + 1) % candidates.length];
}

export function addPoseSwitch(ep: Episode, avatarId: string, at: number, poseId: string): Added {
  const a = avatarOf(ep, avatarId);
  if (!a) return { episode: ep, ref: null };
  at = Math.max(0, Math.round(at));
  if (a.poseSwitches.some(s => s.at === at)) return { episode: ep, ref: null, error: 'There is already a Pose switch on this frame.' };
  const id = fresh(ep);
  return { episode: updateAvatar(ep, avatarId, x => ({ ...x, poseSwitches: [...x.poseSwitches, { id, at, poseId, transition: 'crossfade' as const, fadeFrames: DEFAULT_CROSSFADE_FRAMES }].sort((p, q) => p.at - q.at) })), ref: { kind: 'pose', avatarId, id } };
}

/** Share of the frame a new Overlay box may take at most, so the Avatars stay in view. */
export const DEFAULT_BOX_FRACTION = 0.5;

/**
 * The box a new Overlay gets: the media's own size (never enlarged), shrunk to fit half the frame
 * each way, centred. Media without a known size gets a frame-shaped box at half size.
 */
export function defaultBox(ep: Episode, media: string): Box {
  const m = ep.media[media];
  const mw = m?.width ?? 0, mh = m?.height ?? 0;
  const [w0, h0] = mw > 0 && mh > 0 ? [mw, mh] : [ep.width, ep.height];
  const fit = Math.min(1, ep.width * DEFAULT_BOX_FRACTION / w0, ep.height * DEFAULT_BOX_FRACTION / h0);
  const w = Math.max(1, Math.round(w0 * fit)), h = Math.max(1, Math.round(h0 * fit));
  return { x: Math.round((ep.width - w) / 2), y: Math.round((ep.height - h) / 2), w, h };
}

/**
 * A clip of `media` from `start`: video for its length, a still for 5 s. A still on the Background
 * fills to the next Background clip or the Episode end instead. Background clips loop; Overlays
 * get a default box.
 */
export function addClip(ep: Episode, where: { kind: 'overlay'; lane: number } | { kind: 'background' }, media: string, start: number): Added {
  const entry = ep.media[media];
  if (!entry || entry.kind === 'audio') return { episode: ep, ref: null, error: 'Overlays and Backgrounds take images or video.' };
  const id = fresh(ep);
  start = Math.max(0, Math.round(start));
  const video = entry.kind === 'video' && entry.durationFrames > 0;
  let end = start + (video ? entry.durationFrames : DEFAULT_STILL_FRAMES);
  if (where.kind === 'background' && !video) {
    // a Background still fills to the next Background clip, else to the Episode end
    const until = Math.min(...ep.background.filter(c => c.start > start).map(c => c.start), Infinity);
    const fill = Number.isFinite(until) ? until : episodeLength(ep);
    if (fill > start) end = fill;
  }
  // Background clips loop; Overlay clips hold their last frame (spec §2)
  const clip: Clip = { id, media, start, end, sourceIn: 0, loop: where.kind === 'background' };
  if (where.kind === 'background') return { episode: { ...ep, background: [...ep.background, clip].sort((p, q) => p.start - q.start) }, ref: { kind: 'background', id } };
  const overlay: OverlayClip = { ...clip, placement: 'above', box: defaultBox(ep, media) };
  const overlays = ep.overlays.length > where.lane ? ep.overlays.map((l, i) => i === where.lane ? [...l, overlay] : l) : [...ep.overlays, [overlay]];
  return { episode: { ...ep, overlays }, ref: { kind: 'overlay', lane: Math.min(where.lane, overlays.length - 1), id } };
}

// ---- snapping ----
/** Item edges other than `exclude`, plus the playhead and in/out marks. */
export function snapTargets(ep: Episode, exclude: ItemRef | null, extra: (number | null)[]): number[] {
  const out: number[] = extra.filter((f): f is number => f !== null);
  const skip = (id: string) => exclude?.id === id;
  for (const a of ep.avatars) {
    for (const m of a.motions) if (!skip(m.id)) out.push(m.at);
    // a Pose switch can't share a frame with another of its Avatar's switches, so those don't attract it
    const ownSwitch = exclude?.kind === 'pose' && exclude.avatarId === a.id;
    if (!ownSwitch) for (const s of a.poseSwitches) if (!skip(s.id)) out.push(s.at);
    for (const r of [...a.expressions, ...a.muteMouth]) if (!skip(r.id)) out.push(r.start, r.end);
  }
  for (const c of [...ep.background, ...ep.overlays.flat()]) if (!skip(c.id)) out.push(c.start, c.end);
  return out;
}
/** Rounds to a frame, or to the nearest target within `px` pixels. */
export function snap(frame: number, targets: readonly number[], pxPerFrame: number, px = 6): number {
  let best = Math.round(frame), bestDist = px / pxPerFrame;
  for (const t of targets) { const d = Math.abs(t - frame); if (d <= bestDist) { best = t; bestDist = d; } }
  return best;
}

// ---- copy, paste, duplicate (#69) ----
/** A copied item: its own fields and where it came from. */
export type Copied =
  | { kind: 'motion'; item: MotionMarker; avatarId: string; characterId: string }
  | { kind: 'pose'; item: PoseSwitch; avatarId: string; characterId: string }
  | { kind: 'expression'; item: ExpressionRange; avatarId: string; characterId: string }
  | { kind: 'mute'; item: FrameRange; avatarId: string; characterId: string }
  | { kind: 'overlay'; item: OverlayClip; lane: number }
  | { kind: 'background'; item: Clip };

/** Where a duplicated marker goes: one second after the original, so both stay easy to grab. */
export const DUPLICATE_MARKER_FRAMES = FPS;

/** A snapshot of an item for the clipboard (null when it no longer exists). */
export function copyItem(ep: Episode, ref: ItemRef): Copied | null {
  if (ref.kind === 'overlay') { const item = ep.overlays[ref.lane]?.find(c => c.id === ref.id); return item ? { kind: 'overlay', item: structuredClone(item), lane: ref.lane } : null; }
  if (ref.kind === 'background') { const item = ep.background.find(c => c.id === ref.id); return item ? { kind: 'background', item: { ...item } } : null; }
  const a = avatarOf(ep, ref.avatarId);
  if (!a) return null;
  const from = { avatarId: a.id, characterId: a.characterId };
  switch (ref.kind) {
    case 'motion': { const item = a.motions.find(x => x.id === ref.id); return item ? { kind: 'motion', item: { ...item }, ...from } : null; }
    case 'pose': { const item = a.poseSwitches.find(x => x.id === ref.id); return item ? { kind: 'pose', item: { ...item }, ...from } : null; }
    case 'expression': { const item = a.expressions.find(x => x.id === ref.id); return item ? { kind: 'expression', item: { ...item }, ...from } : null; }
    case 'mute': { const item = a.muteMouth.find(x => x.id === ref.id); return item ? { kind: 'mute', item: { ...item }, ...from } : null; }
  }
}

/** The lane a pasted item lands on: its Avatar (per-Avatar items) or its Overlay lane. */
export interface PasteWhere { avatarId?: string | null; lane?: number }

/**
 * Places a copy of `copied` starting at frame `at`, under a fresh id, by the same rules as adding:
 * an Expression may not start inside another (and is clamped to the next one), Mute-mouth merges
 * with ranges it touches, two Pose switches never share a frame, and clips may overlap. A per-Avatar
 * item goes on `avatarId`'s lane (a Pose switch only to an Avatar of the same Character); an Overlay
 * on `lane` (default: its own lane; a new lane when that one is gone). Fades, intensity, transition,
 * box and source in-point come along.
 */
export function pasteItem(ep: Episode, copied: Copied, at: number, where: PasteWhere = {}): Added {
  at = Math.max(0, Math.round(at));
  const id = fresh(ep);
  if (copied.kind === 'overlay' || copied.kind === 'background') {
    if (!ep.media[copied.item.media]) return { episode: ep, ref: null, error: 'The copied clip\'s media is no longer imported.' };
    const end = at + (copied.item.end - copied.item.start);
    if (copied.kind === 'background') return { episode: { ...ep, background: [...ep.background, { ...copied.item, id, start: at, end }].sort((p, q) => p.start - q.start) }, ref: { kind: 'background', id } };
    const clip: OverlayClip = { ...structuredClone(copied.item), id, start: at, end };
    const lane = Math.min(where.lane ?? copied.lane, ep.overlays.length);
    const overlays = lane < ep.overlays.length ? ep.overlays.map((l, i) => i === lane ? [...l, clip] : l) : [...ep.overlays, [clip]];
    return { episode: { ...ep, overlays }, ref: { kind: 'overlay', lane, id } };
  }
  const a = avatarOf(ep, where.avatarId ?? copied.avatarId);
  if (!a) return { episode: ep, ref: null, error: 'Add an Avatar first.' };
  const avatarId = a.id;
  switch (copied.kind) {
    case 'motion':
      return { episode: updateAvatar(ep, avatarId, x => ({ ...x, motions: [...x.motions, { ...copied.item, id, at }] })), ref: { kind: 'motion', avatarId, id } };
    case 'pose': {
      if (a.characterId !== copied.characterId) return { episode: ep, ref: null, error: 'That Pose switch is for another Character: paste it on an Avatar of the same Character.' };
      if (a.poseSwitches.some(s => s.at === at)) return { episode: ep, ref: null, error: 'There is already a Pose switch on this frame.' };
      return { episode: updateAvatar(ep, avatarId, x => ({ ...x, poseSwitches: [...x.poseSwitches, { ...copied.item, id, at }].sort((p, q) => p.at - q.at) })), ref: { kind: 'pose', avatarId, id } };
    }
    case 'expression': {
      const range = fitExpression(a.expressions, { ...copied.item, id, start: at, end: at + (copied.item.end - copied.item.start) });
      if (!range) return { episode: ep, ref: null, error: 'Another Expression range is already there.' };
      return { episode: updateAvatar(ep, avatarId, x => ({ ...x, expressions: [...x.expressions, range].sort((p, q) => p.start - q.start) })), ref: { kind: 'expression', avatarId, id } };
    }
    case 'mute': {
      const episode = updateAvatar(ep, avatarId, x => ({ ...x, muteMouth: normalizeMuteMouth([...x.muteMouth, { id, start: at, end: at + (copied.item.end - copied.item.start) }]) }));
      // merged into a neighbour: select the range that now covers it
      const merged = avatarOf(episode, avatarId)?.muteMouth.find(r => r.start <= at && r.end > at);
      return { episode, ref: merged ? { kind: 'mute', avatarId, id: merged.id } : null };
    }
  }
}

/** A copy of an item right after it on the same lane: a range at its end, a marker 1 s later. */
export function duplicateItem(ep: Episode, ref: ItemRef): Added {
  const copied = copyItem(ep, ref), span = itemSpan(ep, ref);
  if (!copied || !span) return { episode: ep, ref: null };
  const at = isRange(ref.kind) ? span.end : span.start + DUPLICATE_MARKER_FRAMES;
  return pasteItem(ep, copied, at, ref.kind === 'overlay' ? { lane: ref.lane } : ref.kind === 'background' ? {} : { avatarId: ref.avatarId });
}

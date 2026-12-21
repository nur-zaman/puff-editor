// Layout editing (spec §6, §8): where an Avatar's art lands in the frame, the drag gestures of the
// preview, and Layout presets (the Avatars' placements saved under a name, applied by order).
import type { AvatarLayout, Box, Episode } from '../episode/types';
import { sideBySide, type ArtInfo } from '../episode/short';

export type { ArtInfo };

/** The art's rectangle in output px: Layout ∘ alignment, as `poseTransform` draws it. */
export function avatarRect(layout: AvatarLayout, art: ArtInfo): Box {
  const s = layout.scale * art.alignScale, [ax, ay] = art.anchor;
  const w = art.width * s, h = art.height * s;
  // flipped, the art mirrors around the anchor
  const x = layout.flip ? layout.x - (art.width - ax) * s : layout.x - ax * s;
  return { x, y: layout.y - ay * s, w, h };
}

const inside = (r: Box, x: number, y: number) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

/** The Avatar under (x, y): later Avatars draw on top, so they are hit first. */
export function hitAvatar(rects: readonly { id: string; rect: Box }[], x: number, y: number): string | null {
  for (let i = rects.length - 1; i >= 0; i--) if (inside(rects[i].rect, x, y)) return rects[i].id;
  return null;
}

export const moveLayout = (l: AvatarLayout, dx: number, dy: number): AvatarLayout => ({ ...l, x: Math.round(l.x + dx), y: Math.round(l.y + dy) });

export const MIN_SCALE = 0.05, MAX_SCALE = 5;
/** Scales within MIN_SCALE–MAX_SCALE; a scale already outside (a Short's refit) isn't pulled in by a small drag. */
export const scaleLayout = (l: AvatarLayout, factor: number): AvatarLayout =>
  ({ ...l, scale: Math.round(Math.min(Math.max(MAX_SCALE, l.scale), Math.max(Math.min(MIN_SCALE, l.scale), l.scale * factor)) * 1000) / 1000 });

export const moveBox = (b: Box, dx: number, dy: number): Box => ({ ...b, x: Math.round(b.x + dx), y: Math.round(b.y + dy) });

/**
 * The scale factor of a drag of a w×h rectangle's bottom-right corner by (dx, dy), keeping the aspect
 * ratio: the larger relative change of the two edges wins, so right or down grows it, left or up shrinks it.
 */
export function cornerFactor(w: number, h: number, dx: number, dy: number): number {
  const fw = (w + dx) / w, fh = (h + dy) / h;
  return Math.abs(fw - 1) >= Math.abs(fh - 1) ? fw : fh;
}

/** Resizes from the bottom-right corner keeping the aspect ratio (cornerFactor). */
export function resizeBox(b: Box, dx: number, dy: number, minSide = 16): Box {
  let f = cornerFactor(b.w, b.h, dx, dy);
  f = Math.max(f, minSide / Math.min(b.w, b.h));
  return { ...b, w: Math.round(b.w * f), h: Math.round(b.h * f) };
}

/**
 * Where a new Avatar goes (ADR 0008): in the widest free horizontal gap between the existing
 * Avatars' art and the frame edges, standing on the bottom edge, scaled to fit 90% of the frame
 * height and the gap's width, and never enlarged past scale 1. The others don't move.
 * @param existing each Avatar's anchor x and its drawn art (null: not drawn yet, only its anchor counts)
 * @param art the new Avatar's initial Pose (null: unknown; the anchor goes mid-gap at scale 1)
 */
export function placeNewAvatar(existing: readonly { x: number; rect: Box | null }[], art: ArtInfo | null, width: number, height: number): AvatarLayout {
  const taken = existing.map(e => e.rect ? [e.rect.x, e.rect.x + e.rect.w] : [e.x, e.x])
    .map(([a, b]) => [Math.max(0, Math.min(width, a)), Math.max(0, Math.min(width, b))]).sort((p, q) => p[0] - q[0]);
  let gap = [0, width], best = -1, from = 0;
  for (const [a, b] of [...taken, [width, width]]) {
    if (a - from > best) { best = a - from; gap = [from, a]; }
    from = Math.max(from, b);
  }
  const [g0, g1] = gap;
  if (!art || art.width <= 0 || art.height <= 0) return { x: Math.round((g0 + g1) / 2), y: height, scale: 1, flip: false };
  const unitW = art.width * art.alignScale, unitH = art.height * art.alignScale;
  const scale = Math.max(MIN_SCALE, Math.min(1, 0.9 * height / unitH, 0.95 * Math.max(1, g1 - g0) / unitW));
  const s = scale * art.alignScale, w = art.width * s, h = art.height * s;
  const left = g0 + (g1 - g0 - w) / 2;
  return { x: Math.round(left + art.anchor[0] * s), y: Math.round(height - h + art.anchor[1] * s), scale: Math.round(scale * 1000) / 1000, flip: false };
}

// ---- presets ----

export interface LayoutPreset { id: string; name: string; width: number; height: number; avatars: AvatarLayout[] }

export function presetFrom(episode: Episode, name: string, id: string): LayoutPreset {
  return { id, name, width: episode.width, height: episode.height, avatars: episode.avatars.map(a => ({ ...a.layout })) };
}

/** By Avatar order: the first saved placement goes to the first Avatar, and so on. */
export function applyPreset(episode: Episode, preset: LayoutPreset): Episode {
  return { ...episode, avatars: episode.avatars.map((a, i) => preset.avatars[i] ? { ...a, layout: { ...preset.avatars[i] } } : a) };
}

/** The art of an Avatar drawn at `rect` with `layout`, in units of that drawing (for sideBySide). */
export function artFromRect(layout: AvatarLayout, rect: Box): ArtInfo {
  const left = layout.x - rect.x;
  return { width: rect.w, height: rect.h, anchor: [layout.flip ? rect.w - left : left, layout.y - rect.y], alignScale: 1 / layout.scale };
}

export const SIDE_BY_SIDE_ID = 'built-in:side-by-side';
/**
 * Built-in presets for any Episode with two or more Avatars (#74): "Side by side" spaces the Avatars
 * evenly across the width, bottom-aligned and scaled to fit (never enlarged), each keeping its flip.
 * @param rects where each Avatar's art is drawn now (an Avatar without one keeps its scale and stands on the bottom edge)
 */
export function builtInPresets(episode: Episode, rects: readonly { id: string; rect: Box }[]): LayoutPreset[] {
  if (episode.avatars.length < 2) return [];
  const items = episode.avatars.map(a => {
    const r = rects.find(x => x.id === a.id)?.rect;
    return { layout: a.layout, art: r && r.w > 0 && r.h > 0 && a.layout.scale > 0 ? artFromRect(a.layout, r) : null };
  });
  const avatars = sideBySide(items, episode.width, episode.height).map(l => ({ ...l, y: Math.round(l.y), scale: Math.round(l.scale * 1000) / 1000 }));
  return [{ id: SIDE_BY_SIDE_ID, name: 'Side by side', width: episode.width, height: episode.height, avatars }];
}

/** Presets are offered only for the frame size they were saved at. */
export const matchingPresets = (presets: readonly LayoutPreset[], episode: Pick<Episode, 'width' | 'height'>) =>
  presets.filter(p => p.width === episode.width && p.height === episode.height);

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export function validatePreset(value: unknown): string[] {
  const errors: string[] = [];
  const p = value as Partial<LayoutPreset> | null;
  if (!p || typeof p !== 'object') return ['A preset must be an object.'];
  if (typeof p.id !== 'string' || !p.id) errors.push('id must be a non-empty string');
  if (typeof p.name !== 'string' || !p.name.trim()) errors.push('name must not be empty');
  if (!Number.isInteger(p.width) || !Number.isInteger(p.height) || (p.width as number) <= 0 || (p.height as number) <= 0) errors.push('width and height must be positive integers');
  if (!Array.isArray(p.avatars)) errors.push('avatars must be a list');
  else p.avatars.forEach((l, i) => {
    if (!l || !num(l.x) || !num(l.y) || !num(l.scale) || l.scale <= 0 || typeof l.flip !== 'boolean') errors.push(`avatars[${i}] needs x, y, scale > 0 and flip`);
  });
  return errors;
}

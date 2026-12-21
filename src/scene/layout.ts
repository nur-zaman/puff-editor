// Layout editing (spec §6, §8): where an Avatar's art lands in the frame, the drag gestures of the
// preview, and Layout presets (the Avatars' placements saved under a name, applied by order).
import type { AvatarLayout, Box, Episode } from '../episode/types';
import type { ArtInfo } from '../episode/short';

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

// ---- presets ----

export interface LayoutPreset { id: string; name: string; width: number; height: number; avatars: AvatarLayout[] }

export function presetFrom(episode: Episode, name: string, id: string): LayoutPreset {
  return { id, name, width: episode.width, height: episode.height, avatars: episode.avatars.map(a => ({ ...a.layout })) };
}

/** By Avatar order: the first saved placement goes to the first Avatar, and so on. */
export function applyPreset(episode: Episode, preset: LayoutPreset): Episode {
  return { ...episode, avatars: episode.avatars.map((a, i) => preset.avatars[i] ? { ...a, layout: { ...preset.avatars[i] } } : a) };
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

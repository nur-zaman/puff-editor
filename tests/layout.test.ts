// Layout editing in the preview and Layout presets (spec §8, §6): the pure geometry and presets.
import { describe, expect, it } from 'vitest';
import { applyPreset, avatarRect, hitAvatar, matchingPresets, moveBox, moveLayout, presetFrom, resizeBox, scaleLayout, validatePreset } from '../src/scene/layout';
import { createEpisode } from '../src/episode/create';
import type { Avatar } from '../src/episode/types';

const art = { width: 1000, height: 1200, anchor: [400, 1100] as [number, number], alignScale: 0.5 };
const avatar = (id: string, x: number, o: Partial<Avatar['layout']> = {}): Avatar => ({ id, characterId: 'c', initialPoseId: 'p', seed: 1, idleMotions: true, listeningReactions: true,
  speaker: { media: 'm', volumeDb: 0 }, layout: { x, y: 1080, scale: 1, flip: false, ...o }, motions: [], expressions: [], poseSwitches: [], muteMouth: [] });

describe('avatarRect', () => {
  it('places the art so its anchor lands on (x, y) at layout × align scale', () => {
    // s = 0.5: art 500×600, anchor at (200, 550) inside it
    expect(avatarRect({ x: 600, y: 1080, scale: 1, flip: false }, art)).toEqual({ x: 400, y: 530, w: 500, h: 600 });
    expect(avatarRect({ x: 600, y: 1080, scale: 2, flip: false }, art)).toEqual({ x: 200, y: -20, w: 1000, h: 1200 });
  });
  it('mirrors around the anchor when flipped', () => {
    // flipped: the anchor sits 200 px from the right edge
    expect(avatarRect({ x: 600, y: 1080, scale: 1, flip: true }, art)).toEqual({ x: 300, y: 530, w: 500, h: 600 });
  });
});

describe('hitAvatar', () => {
  it('finds the Avatar under a point, the one drawn last on top', () => {
    const rects = [{ id: 'a', rect: { x: 0, y: 0, w: 100, h: 100 } }, { id: 'b', rect: { x: 50, y: 50, w: 100, h: 100 } }];
    expect(hitAvatar(rects, 10, 10)).toBe('a');
    expect(hitAvatar(rects, 75, 75)).toBe('b');
    expect(hitAvatar(rects, 200, 200)).toBeNull();
  });
});

describe('moving and scaling', () => {
  it('moves a Layout by whole pixels', () => {
    expect(moveLayout({ x: 600, y: 1080, scale: 1, flip: true }, 10.4, -20.6)).toEqual({ x: 610, y: 1059, scale: 1, flip: true });
  });
  it('scales a Layout within 0.05…5, to 3 decimals', () => {
    expect(scaleLayout({ x: 1, y: 2, scale: 0.8, flip: false }, 1.25).scale).toBe(1);
    expect(scaleLayout({ x: 1, y: 2, scale: 0.8, flip: false }, 1 / 3).scale).toBe(0.267);
    expect(scaleLayout({ x: 1, y: 2, scale: 0.8, flip: false }, 100).scale).toBe(5);
    expect(scaleLayout({ x: 1, y: 2, scale: 0.8, flip: false }, 0).scale).toBe(0.05);
  });
  it('moves a box and resizes it from its bottom-right corner keeping the aspect ratio', () => {
    expect(moveBox({ x: 10, y: 20, w: 400, h: 200 }, 5.4, -5.6)).toEqual({ x: 15, y: 14, w: 400, h: 200 });
    // the larger relative change of the two wins, the ratio stays 2:1
    expect(resizeBox({ x: 10, y: 20, w: 400, h: 200 }, 100, 10)).toEqual({ x: 10, y: 20, w: 500, h: 250 });
    expect(resizeBox({ x: 10, y: 20, w: 400, h: 200 }, -10, -100)).toEqual({ x: 10, y: 20, w: 200, h: 100 });
    // never below 16 px on the short side
    expect(resizeBox({ x: 10, y: 20, w: 400, h: 200 }, -1000, -1000)).toEqual({ x: 10, y: 20, w: 32, h: 16 });
  });
});

describe('Layout presets', () => {
  const e = createEpisode('landscape');
  e.avatars = [avatar('host', 500, { scale: 0.9 }), avatar('guest', 1400, { flip: true })];

  it('saves the Avatars\' Layouts in order with the frame size', () => {
    expect(presetFrom(e, 'Two-shot', 'two-shot')).toEqual({ id: 'two-shot', name: 'Two-shot', width: 1920, height: 1080,
      avatars: [{ x: 500, y: 1080, scale: 0.9, flip: false }, { x: 1400, y: 1080, scale: 1, flip: true }] });
  });

  it('applies by Avatar order; Avatars beyond the preset keep their Layout', () => {
    const preset = { id: 'p', name: 'P', width: 1920, height: 1080, avatars: [{ x: 1, y: 2, scale: 3, flip: true }] };
    const out = applyPreset(e, preset);
    expect(out.avatars.map(a => a.layout)).toEqual([{ x: 1, y: 2, scale: 3, flip: true }, e.avatars[1].layout]);
    expect(out.avatars[0].seed).toBe(1);
  });

  it('offers only presets saved for the same frame size', () => {
    const presets = [{ id: 'a', name: 'A', width: 1920, height: 1080, avatars: [] }, { id: 'b', name: 'B', width: 1080, height: 1920, avatars: [] }];
    expect(matchingPresets(presets, e).map(p => p.id)).toEqual(['a']);
  });

  it('validates a preset', () => {
    expect(validatePreset({ id: 'p', name: 'P', width: 1920, height: 1080, avatars: [{ x: 1, y: 2, scale: 0.5, flip: false }] })).toEqual([]);
    expect(validatePreset({ id: 'p', name: '', width: 1920, height: 1080, avatars: [] })).not.toEqual([]);
    expect(validatePreset({ id: 'p', name: 'P', width: 0, height: 1080, avatars: [] })).not.toEqual([]);
    expect(validatePreset({ id: 'p', name: 'P', width: 1920, height: 1080, avatars: [{ x: 1, y: 2, scale: -1, flip: false }] })).not.toEqual([]);
    expect(validatePreset({ id: 'p', name: 'P', width: 1920, height: 1080, avatars: [{ x: 1, y: 2, scale: 1 }] })).not.toEqual([]);
  });
});

it('a scale already outside the range (a Short refit) is not pulled to the limit by a small drag', () => {
  const tiny = { x: 0, y: 0, scale: 0.04, flip: false };
  expect(scaleLayout(tiny, 1.002).scale).toBe(0.04);
  // never further out of range; back in range freely
  expect(scaleLayout(tiny, 0.5).scale).toBe(0.04);
  expect(scaleLayout(tiny, 2).scale).toBe(0.08);
  expect(scaleLayout({ ...tiny, scale: 6 }, 1.5).scale).toBe(6);
  expect(scaleLayout({ ...tiny, scale: 6 }, 0.5).scale).toBe(3);
  expect(scaleLayout({ ...tiny, scale: 1 }, 100).scale).toBe(5);
});

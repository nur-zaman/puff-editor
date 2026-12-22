// The Episode editor's shell: header status, menus and shortcuts (spec §8).
import { describe, expect, test } from 'vitest';
import { avatarRect, builtInPresets, cornerFactor } from '../src/scene/layout';
import { createEpisode } from '../src/episode/create';
import type { Avatar } from '../src/episode/types';
import { clipboardAction, controlKeepsKey, keyPlace, POPUP } from '../src/timeline/keys';
import { saveStatus } from '../src/timeline/save-status';
import { markerLayout, timecode } from '../src/timeline/view';

describe('save status', () => {
  const base = { save: { kind: 'idle' as const }, dirty: true, autosavedAt: null, autosaveError: null };
  test('a failed autosave is shown instead of the last good autosave time', () => {
    expect(saveStatus({ ...base, autosavedAt: '9:30:43 PM' })).toEqual({ text: 'Unsaved changes · autosaved 9:30:43 PM', error: false });
    expect(saveStatus({ ...base, autosavedAt: '9:30:43 PM', autosaveError: 'overlays[0][0].box: too small' }))
      .toEqual({ text: 'Unsaved changes · Autosave failed: overlays[0][0].box: too small', error: true });
  });
  test('saving, a failed save and a clean document', () => {
    expect(saveStatus({ ...base, save: { kind: 'saving' }, autosaveError: 'x' }).text).toBe('Saving…');
    expect(saveStatus({ ...base, save: { kind: 'error', text: 'disk full' }, autosaveError: 'x' })).toEqual({ text: 'Save failed: disk full', error: true });
    expect(saveStatus({ ...base, dirty: false, autosaveError: 'x' })).toEqual({ text: 'Saved', error: false });
    expect(saveStatus(base)).toEqual({ text: 'Unsaved changes', error: false });
  });
});

describe('where a key press lands', () => {
  const el = (tagName: string, inPopup = false, isContentEditable = false, type?: string) => ({ tagName, type, isContentEditable, closest: (sel: string) => sel === POPUP && inPopup ? {} : null });
  const input = (type: string, inPopup = false) => el('INPUT', inPopup, false, type);
  test('text boxes, textareas and editable text keep their keys', () => {
    for (const tag of ['INPUT', 'TEXTAREA']) expect(keyPlace(el(tag))).toBe('typing');
    for (const type of ['text', 'number', 'search', 'TEXT']) expect(keyPlace(input(type))).toBe('typing');
    expect(keyPlace(el('DIV', false, true))).toBe('typing');
    expect(keyPlace(el('INPUT', true))).toBe('typing');
  });
  test('checkboxes, sliders and selects are controls: no text undo of their own (#105)', () => {
    for (const type of ['checkbox', 'radio', 'range', 'color']) expect(keyPlace(input(type))).toBe('control');
    expect(keyPlace(el('SELECT'))).toBe('control');
    expect(keyPlace(input('checkbox', true))).toBe('popup');
  });
  test('a control keeps the plain keys it uses itself (#105)', () => {
    const keeps = (target: ReturnType<typeof el>, keys: string[]) => keys.filter(k => controlKeepsKey(target, k));
    const keys = [' ', 'Enter', 'ArrowLeft', 'ArrowUp', 'Home', 'PageDown', 'm', 'Delete', 'Escape', '['];
    expect(keeps(input('checkbox'), keys)).toEqual([' ', 'Enter']);
    expect(keeps(input('range'), keys)).toEqual(['ArrowLeft', 'ArrowUp', 'Home', 'PageDown']);
    expect(keeps(input('radio'), keys)).toEqual([' ', 'ArrowLeft', 'ArrowUp']);
    expect(keeps(el('SELECT'), keys)).toEqual(keys);
  });
  test('anything inside an open menu or popup form belongs to the popup (#64)', () => {
    expect(keyPlace(el('BUTTON', true))).toBe('popup');
    expect(keyPlace(el('DIV', true))).toBe('popup');
  });
  test('elsewhere the shortcuts apply', () => {
    expect(keyPlace(el('BODY'))).toBe('page');
    expect(keyPlace(el('BUTTON'))).toBe('page');
    expect(keyPlace(null)).toBe('page');
  });
  test('Ctrl or Cmd + C, X, V, D copy, cut, paste and duplicate on the page only (#69)', () => {
    const press = (key: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = { ctrlKey: true }) =>
      ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
    expect(['c', 'x', 'v', 'd', 'C'].map(k => clipboardAction(press(k), 'page'))).toEqual(['copy', 'cut', 'paste', 'duplicate', 'copy']);
    expect(clipboardAction(press('d', { metaKey: true }), 'page')).toBe('duplicate');
    expect(clipboardAction(press('c', {}), 'page')).toBeNull();
    expect(clipboardAction(press('c', { ctrlKey: true, shiftKey: true }), 'page')).toBeNull();
    expect(clipboardAction(press('v', { ctrlKey: true, altKey: true }), 'page')).toBeNull();
    expect(clipboardAction(press('z'), 'page')).toBeNull();
    expect(clipboardAction(press('c'), 'typing')).toBeNull();
    expect(clipboardAction(press('v'), 'popup')).toBeNull();
    expect(clipboardAction(press('c'), 'control')).toBe('copy');
  });
});

describe('the Avatar scale handle (#67)', () => {
  // a 300×600 px Avatar (output px), dragged by 40 px
  test('right grows it, as down does; left and up shrink it', () => {
    expect(cornerFactor(300, 600, 40, 0)).toBeCloseTo(340 / 300);
    expect(cornerFactor(300, 600, 0, 40)).toBeCloseTo(640 / 600);
    expect(cornerFactor(300, 600, -40, 0)).toBeCloseTo(260 / 300);
    expect(cornerFactor(300, 600, 0, -40)).toBeCloseTo(560 / 600);
  });
  test('a diagonal drag follows the axis that changed more, relative to the size', () => {
    expect(cornerFactor(300, 600, 40, -40)).toBeCloseTo(340 / 300);
    expect(cornerFactor(300, 600, -40, 40)).toBeCloseTo(260 / 300);
  });
});

describe('marker layout at a low zoom (#70, #108)', () => {
  const round = (l: { shift: number; width?: number }[]) => l.map(m => ({ shift: Math.round(m.shift * 100) / 100, width: m.width === undefined ? undefined : Math.round(m.width * 100) / 100 }));
  test('a marker reaches no further than the next one; far-apart markers stay at their frames', () => {
    // 12.25 px/s at 30 fps: Motions at 3 s and 4 s are 12.25 px apart
    expect(round(markerLayout([90, 120], 12.25 / 30))).toEqual([{ shift: 0, width: 12.25 }, { shift: 0, width: undefined }]);
    expect(markerLayout([0, 300], 1)).toEqual([{ shift: 0, width: 300 }, { shift: 0 }]);
  });
  test('a marker closer than the minimum to the one before is drawn just after it, so neither covers the other', () => {
    // 6 frames apart at 12.25 px/s: 2.45 px, so the later one moves 9.55 px right
    expect(round(markerLayout([1800, 1806], 12.25 / 30))).toEqual([{ shift: 0, width: 12 }, { shift: 9.55, width: undefined }]);
    // a close run pushes each one along
    expect(round(markerLayout([0, 1, 2], 1))).toEqual([{ shift: 0, width: 12 }, { shift: 11, width: 12 }, { shift: 22, width: undefined }]);
  });
  test('order on the lane, not in the list, decides; markers at the same frame sit side by side', () => {
    expect(markerLayout([120, 90, 120], 1)).toEqual([{ shift: 0, width: 12 }, { shift: 0, width: 30 }, { shift: 12 }]);
    expect(markerLayout([], 1)).toEqual([]);
  });
});

describe('timecode (#74)', () => {
  test('minutes:seconds.frames, so a 76 s Episode does not read like 1 h 16 min', () => {
    expect(timecode(76 * 30)).toBe('01:16.00');
    expect(timecode(29)).toBe('00:00.29');
    expect(timecode(30 * 3600 + 31)).toBe('1:00:01.01');
  });
});

describe('the built-in Side by side preset (#74)', () => {
  const art = { width: 1000, height: 1000, anchor: [500, 1000] as [number, number], alignScale: 0.8 };
  const avatar = (id: string, x: number, flip = false): Avatar => ({ id, characterId: 'c', initialPoseId: 'p', seed: 1, idleMotions: true, listeningReactions: true,
    speaker: { media: '', volumeDb: 0 }, layout: { x, y: 900, scale: 1, flip }, motions: [], expressions: [], poseSwitches: [], muteMouth: [] });
  test('spaces two Avatars evenly, bottom-aligned, scaled to fit their half, keeping order and flip', () => {
    const ep = { ...createEpisode('landscape'), avatars: [avatar('b', 1500, true), avatar('a', 200)] };
    const rects = ep.avatars.map(a => ({ id: a.id, rect: avatarRect(a.layout, art) }));
    const [p] = builtInPresets(ep, rects);
    expect(p.name).toBe('Side by side');
    // 1920 / 2 = 960 px slots; 800 px wide art fits, the 800 px tall art fits 1080: never enlarged
    expect(p.avatars).toEqual([{ x: 1440, y: 1080, scale: 1, flip: true }, { x: 480, y: 1080, scale: 1, flip: false }]);
  });
  test('too wide for its slot: scaled down to fit', () => {
    const ep = { ...createEpisode('short'), avatars: [avatar('a', 100), avatar('b', 900)] };
    const [p] = builtInPresets(ep, ep.avatars.map(a => ({ id: a.id, rect: avatarRect(a.layout, art) })));
    // 540 px slots: half the art (400 px at scale 1) must fit in 270 px
    expect(p.avatars.map(l => l.scale)).toEqual([0.675, 0.675]);
    expect(p.avatars.map(l => l.x)).toEqual([270, 810]);
    expect(p.avatars.map(l => l.y)).toEqual([1920, 1920]);
  });
  test('Avatars at different scales come out at one shared scale, the largest that fits (#104)', () => {
    const big = { ...avatar('a', 400), layout: { x: 400, y: 900, scale: 0.671, flip: false } };
    const small = { ...avatar('b', 1500), layout: { x: 1500, y: 900, scale: 0.521, flip: false } };
    const ep = { ...createEpisode('landscape'), avatars: [big, small] };
    const [p] = builtInPresets(ep, ep.avatars.map(a => ({ id: a.id, rect: avatarRect(a.layout, art) })));
    // both fit their 960 px half at 0.671: the smaller one grows to match
    expect(p.avatars.map(l => l.scale)).toEqual([0.671, 0.671]);
    expect(p.avatars.map(l => l.x)).toEqual([480, 1440]);
  });
  test('none for fewer than two Avatars', () => {
    expect(builtInPresets({ ...createEpisode('landscape'), avatars: [avatar('a', 1)] }, [])).toEqual([]);
  });
});

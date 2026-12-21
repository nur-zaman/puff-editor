// The Episode editor's shell: header status, menus and shortcuts (spec §8).
import { describe, expect, test } from 'vitest';
import { cornerFactor } from '../src/scene/layout';
import { keyPlace, POPUP } from '../src/timeline/keys';
import { saveStatus } from '../src/timeline/save-status';
import { markerWidths } from '../src/timeline/view';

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
  const el = (tagName: string, inPopup = false, isContentEditable = false) => ({ tagName, isContentEditable, closest: (sel: string) => sel === POPUP && inPopup ? {} : null });
  test('text boxes, selects and editable text keep their keys', () => {
    for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) expect(keyPlace(el(tag))).toBe('typing');
    expect(keyPlace(el('DIV', false, true))).toBe('typing');
    expect(keyPlace(el('INPUT', true))).toBe('typing');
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

describe('marker widths at a low zoom (#70)', () => {
  test('a marker reaches no further than the next one, at least the minimum', () => {
    // 12.25 px/s at 30 fps: Motions at 3 s and 4 s are 12.25 px apart
    expect(markerWidths([90, 120], 12.25 / 30)).toEqual([12.25, undefined]);
    expect(markerWidths([90, 95], 12.25 / 30)).toEqual([12, undefined]);
    expect(markerWidths([0, 300], 1)).toEqual([300, undefined]);
  });
  test('order on the lane, not in the list, decides; markers at the same frame get the minimum', () => {
    expect(markerWidths([120, 90, 120], 1)).toEqual([12, 30, undefined]);
    expect(markerWidths([], 1)).toEqual([]);
  });
});

// The Episode editor's shell: header status, menus and shortcuts (spec §8).
import { describe, expect, test } from 'vitest';
import { saveStatus } from '../src/timeline/save-status';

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

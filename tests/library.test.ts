import { describe, expect, it } from 'vitest';
import { compatibilityWarnings, dragAnchor, type PoseInfo } from '../src/library/compat';

const pose = (id: string, o: Partial<PoseInfo['status']> = {}): PoseInfo =>
  ({ id, name: id, status: { built: true, draft: false, rigged: true, hasSource: true, sprites: [], ...o } });

describe('Pose compatibility warnings', () => {
  it('warns about mouth and eye sprites that differ from the initial Pose', () => {
    const w = compatibilityWarnings([
      pose('standing', { sprites: ['eyes_closed_0', 'mouth_a'] }),
      pose('sitting', { sprites: ['mouth_a'] }),
      pose('leaning', { sprites: ['eyes_closed_0', 'mouth_a', 'mouth_o'] }),
      pose('bare'),
    ]);
    expect(w.standing).toEqual([]);
    expect(w.sitting).toEqual(['No drawn eye sprites, but standing has them: the eye changes style across a switch.']);
    expect(w.leaning).toEqual([]);
    expect(w.bare).toHaveLength(2);
  });

  it('warns the other way, and about unbuilt or draft Poses', () => {
    const w = compatibilityWarnings([pose('a'), pose('b', { sprites: ['mouth_i'] }), pose('c', { built: false, draft: true }), pose('d', { built: false }), pose('e', { hasSource: false, built: false })]);
    expect(w.b).toEqual(['Has drawn mouth sprites, but a does not: the mouth changes style across a switch.']);
    expect(w.c).toEqual(['Not rigged yet: ask the agent to rig it, then build it.']);
    expect(w.d).toEqual(['Not built yet: it cannot be shown in an Episode.']);
    expect(w.e).toEqual(['No source image.']);
  });
});

describe('alignment drag', () => {
  it('moving the Pose by d on screen moves its anchor by −d / (scale × view)', () => {
    expect(dragAnchor({ anchor: [500, 1400], scale: 2 }, 10, -20, 0.5)).toEqual({ anchor: [490, 1420], scale: 2 });
  });
});

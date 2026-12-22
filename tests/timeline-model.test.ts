import { describe, expect, it } from 'vitest';
import { createEpisode } from '../src/episode/create';
import type { Avatar } from '../src/episode/types';
import { laneRows, poseLane, itemTicks } from '../src/timeline/lanes';
import { clampView, fitView, frameToX, rulerTicks, timecode, xToFrame, zoomAround } from '../src/timeline/view';

const avatar = (id: string, o: Partial<Avatar> = {}): Avatar => ({ id, characterId: 'c', initialPoseId: 'sit', seed: 1, idleMotions: true, listeningReactions: true,
  speaker: { media: 'm', volumeDb: 0 }, layout: { x: 0, y: 0, scale: 1, flip: false }, motions: [], expressions: [], poseSwitches: [], muteMouth: [], ...o });

describe('timeline view', () => {
  it('maps frames and pixels both ways', () => {
    const v = { start: 100, pxPerFrame: 2, width: 800 };
    expect(frameToX(v, 150)).toBe(100);
    expect(xToFrame(v, 100)).toBe(150);
  });
  it('fits the whole Episode and clamps scroll', () => {
    const v = fitView(3000, 1000);
    expect(v.start).toBe(0);
    expect(3000 * v.pxPerFrame).toBeLessThanOrEqual(1000);
    expect(clampView({ start: -50, pxPerFrame: 1, width: 1000 }, 3000).start).toBe(0);
    expect(clampView({ start: 99999, pxPerFrame: 1, width: 1000 }, 3000).start).toBeCloseTo(2100);   // the end, plus 10% of the view as room
  });
  it('zooms around an anchor frame, which stays at the same x', () => {
    const v = { start: 0, pxPerFrame: 1, width: 1000 };
    const z = zoomAround(v, 2, 400, 100000);
    expect(z.pxPerFrame).toBe(2);
    expect(frameToX(z, 400)).toBeCloseTo(frameToX(v, 400));
  });
  it('timecodes and ruler ticks', () => {
    expect(timecode(0)).toBe('00:00.00');
    expect(timecode(30 * 61 + 7)).toBe('01:01.07');
    expect(timecode(30 * 3600)).toBe('1:00:00.00');
    const coarse = rulerTicks({ start: 0, pxPerFrame: 0.1, width: 1000 });
    expect(coarse[1].frame - coarse[0].frame).toBe(900);       // 30 s ticks at 0.1 px/frame
    expect(coarse[1].label).toBe('00:30');
    const fine = rulerTicks({ start: 0, pxPerFrame: 20, width: 1000 });
    expect(fine[1].frame - fine[0].frame).toBe(5);
    expect(fine[1].label).toBe('00:00.05');
  });
});

describe('lanes', () => {
  it('one sub-row per Avatar per kind, Overlay lanes, Background; collapsed groups summarise', () => {
    const e = createEpisode();
    e.avatars = [avatar('a'), avatar('b')];
    e.overlays = [[], []];
    const rows = laneRows(e, new Set(), a => a.id.toUpperCase());
    expect(rows.filter(r => r.group === 'voice').map(r => r.label)).toEqual(['A', 'B']);
    expect(rows.filter(r => r.group === 'overlays')).toHaveLength(2);
    expect(rows.map(r => r.group).filter((g, i, all) => all.indexOf(g) === i)).toEqual(['voice', 'lipsync', 'motions', 'expressions', 'pose', 'mute', 'overlays', 'background']);
    const collapsed = laneRows(e, new Set(['voice', 'motions'] as const), a => a.id);
    expect(collapsed.filter(r => r.group === 'voice')).toEqual([expect.objectContaining({ summary: true, label: 'Voice' })]);
    expect(collapsed.filter(r => r.group === 'lipsync')).toHaveLength(2);
  });

  it('Pose lane: held tints, crossfade segments, switch labels, skipped switches as errors', () => {
    const a = avatar('a', { poseSwitches: [
      { id: 's1', at: 100, poseId: 'stand', transition: 'cut', fadeFrames: 0 },
      { id: 's2', at: 200, poseId: 'lean', transition: 'crossfade', fadeFrames: 15 },
      { id: 's3', at: 300, poseId: 'ghost', transition: 'cut', fadeFrames: 0 },
    ] });
    const names = (id: string) => id.toUpperCase();
    const { segments, markers } = poseLane(a, 400, names, id => id !== 'ghost', ['sit', 'stand', 'lean']);
    expect(segments).toEqual([
      { start: 0, end: 100, poseId: 'sit', switchId: undefined },
      { start: 100, end: 200, poseId: 'stand', switchId: 's1' },
      { start: 200, end: 215, poseId: 'stand', fadeTo: 'lean', switchId: 's2' },
      { start: 215, end: 400, poseId: 'lean', switchId: 's2' },
    ]);
    expect(markers.map(m => [m.at, m.label, !!m.error])).toEqual([[100, '→ STAND, cut', false], [200, '⤳ 15 f → LEAN', false], [300, '→ GHOST', true]]);
  });

  it('item ticks list Motions, Expression starts and Pose switches in order', () => {
    expect(itemTicks(avatar('a', { motions: [{ id: 'm', at: 50, motion: 'nod' }], expressions: [{ id: 'e', start: 10, end: 40, expr: 'smile', fadeInFrames: 8, fadeOutFrames: 8, intensity: 1 }],
      poseSwitches: [{ id: 's', at: 30, poseId: 'x', transition: 'cut', fadeFrames: 0 }] }))).toEqual([10, 30, 50]);
  });
});

describe('Episode page data', () => {
  it('derives Talking and the gated mouth from the speaker caches', async () => {
    const { derive, avatarNames } = await import('../src/timeline/data');
    const e = createEpisode();
    e.media = { m1: { file: 'a.wav', kind: 'audio', sha256: 's1', durationFrames: 90 }, m2: { file: 'b.wav', kind: 'audio', sha256: 's2', durationFrames: 60 } };
    e.avatars = [avatar('a', { speaker: { media: 'm1', volumeDb: 0 } }), avatar('b', { speaker: { media: 'm2', volumeDb: 0 }, muteMouth: [{ id: 'r', start: 0, end: 90 }] })];
    const loud = (on: (f: number) => boolean, n: number) => ({ fps: 30, db: Array.from({ length: n }, (_, f) => on(f) ? -20 : -80) });
    const cues = { rhubarb: '1.14.0', duration: 3, mouthCues: [{ start: 0, end: 3, value: 'D' }] };
    const d = derive(e, { s1: { loudness: loud(f => f >= 30 && f < 60, 90), peaks: null, lipsync: cues }, s2: { loudness: loud(f => f < 30, 60), peaks: null, lipsync: cues } });
    expect(d.length).toBe(90);
    expect(d.talking[0][45]).toBe(1);
    expect(d.talking[0][5]).toBe(0);
    expect(d.mouths[0].open[50]).toBeGreaterThan(0.5);     // talking with an open cue
    expect(d.mouths[0].open[5]).toBe(0);                   // not talking: X
    expect(d.mouths[1].weight[10]).toBe(0);                // Mute-mouth over the whole range
    // a missing cache never talks
    expect(derive(e, {}).talking[0].every(v => v === 0)).toBe(true);
    const twins = createEpisode(); twins.avatars = [avatar('x'), avatar('y'), avatar('z', { characterId: 'd' })];
    expect(avatarNames(twins, { c: { id: 'c', name: 'Nur', poses: [], poseStatus: {} }, d: null })).toEqual({ x: 'Nur 1', y: 'Nur 2', z: 'd' });
  });
});

describe('edit points', () => {
  it('collects item edges and steps between them', async () => {
    const { editPoints, stepEditPoint } = await import('../src/timeline/lanes');
    const e = createEpisode();
    e.avatars = [avatar('a', { motions: [{ id: 'm', at: 40, motion: 'nod' }], muteMouth: [{ id: 'r', start: 10, end: 20 }],
      poseSwitches: [{ id: 's', at: 60, poseId: 'x', transition: 'crossfade', fadeFrames: 15 }] })];
    e.background = [{ id: 'b', media: 'm', start: 0, end: 100, sourceIn: 0, loop: false }];
    const points = editPoints(e, 120);
    expect(points).toEqual([0, 10, 20, 40, 60, 75, 100, 120]);
    expect(stepEditPoint(points, 20, 1)).toBe(40);
    expect(stepEditPoint(points, 20, -1)).toBe(10);
    expect(stepEditPoint(points, 120, 1)).toBe(120);
    expect(stepEditPoint(points, 0, -1)).toBe(0);
  });
});

describe('review follow-ups (#51)', () => {
  it('with no usable initial Pose the lane starts where the Avatar appears, with a marker', () => {
    const a = avatar('a', { initialPoseId: 'ghost', poseSwitches: [{ id: 's', at: 600, poseId: 'lean', transition: 'cut', fadeFrames: 0 }] });
    const { segments, markers } = poseLane(a, 900, id => id, id => id === 'lean', ['ghost']);
    expect(segments).toEqual([{ start: 600, end: 900, poseId: 'lean', switchId: 's' }]);
    expect(markers).toEqual([{ id: 's', at: 600, label: '→ lean, appears' }]);
  });
  it('edit points follow the resolved switches (clamped fades, skipped switches left out)', async () => {
    const { editPoints } = await import('../src/timeline/lanes');
    const { resolvePoses } = await import('../src/avatar/poses');
    const e = createEpisode();
    e.avatars = [avatar('a', { poseSwitches: [{ id: 's1', at: 100, poseId: 'stand', transition: 'crossfade', fadeFrames: 60 }, { id: 's2', at: 120, poseId: 'sit', transition: 'cut', fadeFrames: 0 }, { id: 's3', at: 300, poseId: 'ghost', transition: 'cut', fadeFrames: 0 }] })];
    const resolved = (x: Avatar) => resolvePoses(x.initialPoseId, x.poseSwitches, id => id !== 'ghost', ['sit', 'stand']).switches;
    expect(editPoints(e, 400, resolved)).toEqual([0, 100, 120, 400]);
    expect(editPoints(e, 400)).toEqual([0, 100, 120, 160, 300, 400]);
  });
});

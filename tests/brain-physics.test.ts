import { describe, expect, test } from 'vitest';
import fixture from '../samples/miko-qipao/rig.json';
import { parseRig } from '../src/rig/validate';
import { createRig } from '../src/engine/rig.js';
import { buildBehaviorPlan, type PlanInput } from '../src/behavior/plan';
import { resolvePoses } from '../src/avatar/poses';
import { createAvatarRuntime, StaleCheckpointError, expressionAt, voiceLevel, type AvatarInputs, type PoseRig } from '../src/avatar/runtime';
import type { Avatar, PoseSwitch } from '../src/episode/types';
import { buildMouthTrack } from '../src/lipsync/mouth';

const LEN = 1800;
const sw = (id: string, at: number, poseId: string, transition: 'cut' | 'crossfade' = 'crossfade', fadeFrames = 15): PoseSwitch => ({ id, at, poseId, transition, fadeFrames });
const has = (...ids: string[]) => (id: string) => ids.includes(id);

describe('Pose switch resolution', () => {
  test('cut draws the new Pose from at; crossfade smoothsteps over min(fadeFrames, next.at − at)', () => {
    const r = resolvePoses('a', [sw('1', 100, 'b', 'cut'), sw('2', 200, 'c'), sw('3', 210, 'a')], has('a', 'b', 'c'), ['a', 'b', 'c']);
    expect(r.visibleAt(99)).toEqual([{ poseId: 'a', weight: 1 }]);
    expect(r.visibleAt(100)).toEqual([{ poseId: 'b', weight: 1 }]);
    expect(r.switches.map(s => s.fade)).toEqual([0, 10, 15]);
    expect(r.visibleAt(200)).toEqual([{ poseId: 'b', weight: 1 }, { poseId: 'c', weight: 0 }]);
    expect(r.visibleAt(205)).toEqual([{ poseId: 'b', weight: 0.5 }, { poseId: 'c', weight: 0.5 }]);
    const t = 3 / 10, s = t * t * (3 - 2 * t);
    expect(r.visibleAt(203)[1].weight).toBeCloseTo(s, 10);
    expect(r.visibleAt(210)).toEqual([{ poseId: 'c', weight: 1 }, { poseId: 'a', weight: 0 }]);
    expect(r.visibleAt(225)).toEqual([{ poseId: 'a', weight: 1 }]);
    for (let f = 0; f < 400; f++) expect(r.visibleAt(f).length).toBeLessThanOrEqual(2);
    expect(r.used).toEqual(['a', 'b', 'c']);
  });

  test('a missing Pose is skipped, a switch to the Pose showing does nothing, a missing initial falls back', () => {
    const r = resolvePoses('a', [sw('1', 50, 'gone'), sw('2', 60, 'a'), sw('3', 70, 'b', 'cut')], has('a', 'b'), ['a', 'b']);
    expect(r.skipped).toEqual([{ id: '1', reason: 'missing-pose' }, { id: '2', reason: 'same-pose' }]);
    expect(r.visibleAt(65)).toEqual([{ poseId: 'a', weight: 1 }]);
    expect(r.visibleAt(70)).toEqual([{ poseId: 'b', weight: 1 }]);
    const fallback = resolvePoses('gone', [], has('b', 'c'), ['x', 'c', 'b']);
    expect(fallback.initial).toBe('c');
    expect(resolvePoses('gone', [], has(), ['gone']).visibleAt(0)).toEqual([]);
    // nothing usable at first: the Avatar appears at its first usable switch
    const late = resolvePoses('gone', [sw('1', 100, 'b'), sw('2', 200, 'c', 'cut')], has('b', 'c'), ['gone']);
    expect([late.visibleAt(99), late.visibleAt(100), late.visibleAt(200)]).toEqual([[], [{ poseId: 'b', weight: 1 }], [{ poseId: 'c', weight: 1 }]]);
    expect(late.used).toEqual(['b', 'c']);
  });

  test('of two switches on one frame only the later counts, from the Pose showing', () => {
    const r = resolvePoses('a', [sw('1', 100, 'b'), sw('2', 100, 'c')], has('a', 'b', 'c'), ['a', 'b', 'c']);
    expect(r.skipped).toEqual([{ id: '1', reason: 'same-frame' }]);
    expect(r.visibleAt(100)).toEqual([{ poseId: 'a', weight: 1 }, { poseId: 'c', weight: 0 }]);
    expect(r.used).toEqual(['a', 'c']);
  });
});

// --- runtime ---------------------------------------------------------------
const rig = parseRig(fixture);
const poseRig = (): PoseRig => ({ rig, engine: createRig(rig), gazeCenter: rig.view?.gazeCenter ?? [rig.head.cx, rig.head.cy], sprites: true });
const zeros = () => new Uint8Array(LEN);
const avatarOf = (extra: Partial<Avatar> = {}): Avatar => ({
  id: 'a1', characterId: 'c', initialPoseId: 'standing', seed: 7, idleMotions: true, listeningReactions: true,
  speaker: { media: 'm', volumeDb: 0 }, layout: { x: 0, y: 0, scale: 1, flip: false },
  motions: [], expressions: [], poseSwitches: [sw('s', 600, 'sitting')], muteMouth: [], ...extra,
});
function inputsOf(avatar: Avatar, extra: Partial<AvatarInputs> = {}, plan: Partial<PlanInput> = {}): AvatarInputs {
  const talking = extra.talking ?? zeros();
  return {
    avatar, poses: new Map([['standing', poseRig()], ['sitting', poseRig()]]), characterPoses: ['standing', 'sitting'],
    plan: buildBehaviorPlan({ seed: avatar.seed, behaviorOffsetFrames: 0, lengthFrames: LEN, idleMotions: true, listeningReactions: true,
      motions: avatar.motions, expressions: avatar.expressions, poseSwitches: avatar.poseSwitches.map(s => s.at),
      talking, listening: zeros(), otherTalkRun: new Uint32Array(LEN), ...plan }),
    mouth: null, talking, levels: null, ...extra,
  };
}
const frameOf = (r: ReturnType<typeof createAvatarRuntime>) => { const out = r.step(); return JSON.stringify({ P: out.P, v: out.visible }); };

describe('Avatar runtime', () => {
  test('one brain drives every Pose; hidden Poses step physics from frame 0; only visible ones are returned', () => {
    const r = createAvatarRuntime(inputsOf(avatarOf()));
    const before = r.getState().poses.sitting.physics;
    let out = r.step();
    for (let f = 1; f < 300; f++) out = r.step();
    expect(out.visible.map(v => v.poseId)).toEqual(['standing']);
    // the hidden Pose's physics moved along with the shared brain
    expect(JSON.stringify(r.getState().poses.sitting.physics)).not.toBe(JSON.stringify(before));
    // both Poses got the same P, from one brain: equal rigs give equal physics
    expect(JSON.stringify(r.getState().poses.sitting.physics)).toBe(JSON.stringify(r.getState().poses.standing.physics));
    r.simulateTo(605);
    out = r.step();
    expect(out.visible.map(v => [v.poseId, v.weight > 0])).toEqual([['standing', true], ['sitting', true]]);
    expect(out.visible[0].phys).toBeTruthy();
  });

  test('bit-identical with two Poses, and a restored snapshot continues identically', () => {
    const run = () => { const r = createAvatarRuntime(inputsOf(avatarOf())); const frames: string[] = []; for (let f = 0; f < LEN; f++) frames.push(frameOf(r)); return frames; };
    const a = run(), b = run();
    expect(b).toEqual(a);
    const r = createAvatarRuntime(inputsOf(avatarOf()));
    r.simulateTo(900);
    const snap = structuredClone(r.getState());
    const resumed = createAvatarRuntime(inputsOf(avatarOf()), 0);
    resumed.setState(snap);
    for (let f = 900; f < 1000; f++) expect(frameOf(resumed)).toBe(a[f]);
    // a snapshot made before a new Pose came into use can't be restored
    const changed = createAvatarRuntime(inputsOf(avatarOf({ poseSwitches: [] })));
    expect(() => changed.setState(snap)).toThrow(StaleCheckpointError);
  }, 120_000);

  test('a Motion with a negative at starts part-way', () => {
    const r = createAvatarRuntime(inputsOf(avatarOf({ motions: [{ id: 'm', at: -30, motion: 'think' }], poseSwitches: [] })));
    r.step();
    const brain = (r.getState().brain as unknown as { play: { id: string; t: number } | null }).play;
    expect(brain?.id).toBe('think');
    expect(brain!.t).toBeCloseTo(30 / 30, 6);
  });

  test('speaking and voice come from Talking and loudness; lip sync owns the mouth', () => {
    const talking = zeros(); talking.fill(1, 30, 200);
    const levels = new Float32Array(LEN).fill(-60); levels.fill(-20, 30, 200);
    const cues = [{ start: 1, end: 6, value: 'D' }];
    const mouth = buildMouthTrack(cues, talking, [], LEN);
    const r = createAvatarRuntime(inputsOf(avatarOf({ poseSwitches: [] }), { talking, levels, mouth }));
    r.simulateTo(60);
    const out = r.step();
    const brain = r.getState().brain as unknown as { speaking: boolean; voice: number };
    expect(brain.speaking).toBe(true);
    expect(brain.voice).toBeCloseTo(voiceLevel(-20), 6);
    expect(out.P.mouthOpen).toBeGreaterThan(0.85);
    r.simulateTo(260);
    expect((r.getState().brain as unknown as { speaking: boolean }).speaking).toBe(false);
  });

  test('Expression ranges: fades and intensity, applied exactly', () => {
    const ranges = [{ id: 'e', start: 10, end: 40, expr: 'smile', fadeInFrames: 4, fadeOutFrames: 8, intensity: 0.8 }];
    expect(expressionAt(ranges, 9)).toBeNull();
    expect(expressionAt(ranges, 10)!.weight).toBeCloseTo(0.8 * (0.25 * 0.25 * (3 - 0.5)), 6);
    expect(expressionAt(ranges, 20)).toEqual({ expr: 'smile', weight: 0.8 });
    expect(expressionAt(ranges, 39)!.weight).toBeLessThan(0.1);
    const r = createAvatarRuntime(inputsOf(avatarOf({ expressions: ranges, poseSwitches: [] })));
    r.simulateTo(20);
    r.step();
    expect((r.getState().brain as unknown as { exprMix: Record<string, number> }).exprMix.eyeSmile).toBeCloseTo(0.8, 6);
    // an unknown Expression name is skipped, not forced to neutral
    const unknown = createAvatarRuntime(inputsOf(avatarOf({ expressions: [{ ...ranges[0], expr: 'smirk' }], poseSwitches: [] })));
    const plain = createAvatarRuntime(inputsOf(avatarOf({ poseSwitches: [] })));
    unknown.simulateTo(21); plain.simulateTo(21);
    expect(JSON.stringify(unknown.getState().brain)).toBe(JSON.stringify(plain.getState().brain));
  });
});

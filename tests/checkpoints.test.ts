import { describe, expect, it } from 'vitest';
import { createEpisode } from '../src/episode/create';
import type { Avatar, Episode } from '../src/episode/types';
import { CheckpointStore, checkpointValid, invalidation, poseReloadInvalidation } from '../src/scene/checkpoints';

const avatar = (id: string, o: Partial<Avatar> = {}): Avatar => ({ id, characterId: 'c', initialPoseId: 'sit', seed: 1, idleMotions: true, listeningReactions: true,
  speaker: { media: `m-${id}`, volumeDb: 0 }, layout: { x: 100, y: 0, scale: 1, flip: false }, motions: [{ id: `mo-${id}`, at: 900, motion: 'nod' }],
  expressions: [{ id: `x-${id}`, start: 1500, end: 1600, expr: 'smile', fadeInFrames: 8, fadeOutFrames: 8, intensity: 1 }],
  poseSwitches: [{ id: `s-${id}`, at: 2000, poseId: 'stand', transition: 'cut', fadeFrames: 0 }], muteMouth: [], ...o });
function episode(): Episode {
  const e = createEpisode();
  e.media = { 'm-a': { file: 'a.wav', kind: 'audio', sha256: 'sa', durationFrames: 9000 }, 'm-b': { file: 'b.wav', kind: 'audio', sha256: 'sb', durationFrames: 9000 } };
  e.avatars = [avatar('a'), avatar('b')];
  return e;
}
const edit = (f: (e: Episode) => void) => { const e = structuredClone(episode()); f(e); return invalidation(episode(), e); };
const asObject = (m: Map<string, number>) => Object.fromEntries(m);

describe('checkpoint invalidation (spec §9)', () => {
  it('an item edit drops that Avatar from its 10 s plan window', () => {
    expect(asObject(edit(e => { e.avatars[0].expressions[0].start = 1520; }))).toEqual({ a: 1500 });
    // Motions and switches widen by the ±1 s idle exclusion before rounding
    expect(asObject(edit(e => { e.avatars[0].motions[0].at = 940; }))).toEqual({ a: 600 });
    expect(asObject(edit(e => { e.avatars[1].poseSwitches[0].at = 2400; }))).toEqual({ b: 1800 });
    expect(asObject(edit(e => { e.avatars[0].muteMouth.push({ id: 'r', start: 4000, end: 4100 }); }))).toEqual({ a: 3900 });
    // deleting counts too
    expect(asObject(edit(e => { e.avatars[1].motions = []; }))).toEqual({ b: 600 });
  });
  it('a Motion with a negative at counts from frame 0', () => {
    expect(asObject(edit(e => { e.avatars[0].motions[0].at = -20; }))).toEqual({ a: 0 });
  });
  it('seed, behaviour toggles, initial Pose, Speaker media and newly used Poses drop that Avatar from 0', () => {
    expect(asObject(edit(e => { e.avatars[0].seed = 2; }))).toEqual({ a: 0 });
    expect(asObject(edit(e => { e.avatars[1].idleMotions = false; }))).toEqual({ b: 0 });
    expect(asObject(edit(e => { e.avatars[1].listeningReactions = false; }))).toEqual({ b: 0 });
    expect(asObject(edit(e => { e.avatars[0].initialPoseId = 'stand'; }))).toEqual({ a: 0 });
    expect(asObject(edit(e => { e.avatars[0].poseSwitches[0].poseId = 'lean'; }))).toEqual({ a: 0 });
  });
  it('gate, Layout and Speaker media changes drop every Avatar from 0', () => {
    expect(asObject(edit(e => { e.gate.bleedMarginDb = 6; }))).toEqual({ a: 0, b: 0 });
    expect(asObject(edit(e => { e.avatars[1].layout.x = 900; }))).toEqual({ a: 0, b: 0 });
    expect(asObject(edit(e => { e.media['m-a'].sha256 = 'new'; }))).toEqual({ a: 0, b: 0 });
  });
  it('a Speaker noise floor change drops every Avatar from 0 (it feeds the gate)', () => {
    expect(asObject(edit(e => { e.avatars[0].speaker.noiseFloorDb = -60; }))).toEqual({ a: 0, b: 0 });
  });
  it('a checkpoint sent before a later invalidation is kept only where that invalidation spared it', () => {
    const cutoffs = [{ generation: 1, from: 2700 }, { generation: 2, from: 1200 }];
    expect(checkpointValid(cutoffs, 0, 600)).toBe(true);     // spared by both
    expect(checkpointValid(cutoffs, 0, 1800)).toBe(false);   // dropped by the second
    expect(checkpointValid(cutoffs, 1, 1800)).toBe(false);
    expect(checkpointValid(cutoffs, 2, 9000)).toBe(true);    // made after both
    expect(checkpointValid([{ generation: 1, from: 0 }], 0, 0)).toBe(false);
  });
  it('Background, Overlay and volume edits drop nothing', () => {
    expect(asObject(edit(e => { e.background.push({ id: 'bg', media: 'x', start: 0, end: 90, sourceIn: 0, loop: false }); }))).toEqual({});
    expect(asObject(edit(e => { e.overlays[0].push({ id: 'o', media: 'x', start: 0, end: 90, sourceIn: 0, loop: false, placement: 'above' }); }))).toEqual({});
    expect(asObject(edit(e => { e.avatars[0].speaker.volumeDb = -6; }))).toEqual({});
  });
  it('undo is the same diff', () => {
    const a = episode(), b = structuredClone(a);
    b.avatars[0].expressions[0].end = 1700;
    expect(asObject(invalidation(b, a))).toEqual(asObject(invalidation(a, b)));
  });
  it('a Pose hot-reload drops every Avatar using it from 0', () => {
    const e = episode();
    e.avatars[1].poseSwitches = [];
    expect(asObject(poseReloadInvalidation(e, 'c', 'stand'))).toEqual({ a: 0 });
    expect(asObject(poseReloadInvalidation(e, 'c', 'sit'))).toEqual({ a: 0, b: 0 });
  });
});

describe('checkpoint store', () => {
  it('finds the nearest state, drops after a frame, reports the fill front', () => {
    const s = new CheckpointStore<string>();
    for (const f of [0, 60, 120, 180]) s.put('a', f, `s${f}`);
    expect(s.nearest('a', 179)).toEqual({ frame: 120, state: 's120' });
    expect(s.front('a')).toBe(240);
    s.drop('a', 60);
    expect(s.nearest('a', 179)).toEqual({ frame: 60, state: 's60' });
    expect(s.front('a')).toBe(120);
    expect(s.nearest('b', 10)).toBeNull();
  });
});

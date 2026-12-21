import { describe, expect, test } from 'vitest';
import fixture from '../samples/miko-qipao/rig.json';
import { parseRig } from '../src/rig/validate';
import { createEpisode } from '../src/episode/create';
import type { Avatar, Episode } from '../src/episode/types';
import { invalidation } from '../src/scene/checkpoints';
import { CheckpointFiller, SceneSim, type SceneSource } from '../src/scene/sim';

const rig = parseRig(fixture);
const LEN = 600;
const talking = (on: [number, number][]) => ({ loudness: { fps: 30, db: Array.from({ length: LEN }, (_, f) => on.some(([a, b]) => f >= a && f < b) ? -20 : -75) }, peaks: null,
  lipsync: { rhubarb: '1.14.0', duration: LEN / 30, mouthCues: Array.from({ length: LEN / 3 }, (_, i) => ({ start: i * 0.1, end: (i + 1) * 0.1, value: 'BCDEF'[i % 5] })) } });
const avatar = (id: string, media: string, x: number, o: Partial<Avatar> = {}): Avatar => ({ id, characterId: 'c', initialPoseId: 'standing', seed: id === 'a' ? 3 : 4, idleMotions: true, listeningReactions: true,
  speaker: { media, volumeDb: 0 }, layout: { x, y: 1080, scale: 0.6, flip: x > 960 }, motions: [{ id: `m-${id}`, at: 130, motion: 'nod' }],
  expressions: [{ id: `x-${id}`, start: 200, end: 320, expr: 'smile', fadeInFrames: 10, fadeOutFrames: 10, intensity: 1 }],
  poseSwitches: [{ id: `s-${id}`, at: 400, poseId: 'leaning', transition: 'crossfade', fadeFrames: 15 }], muteMouth: [], ...o });
function source(edit?: (e: Episode) => void): SceneSource {
  const e = createEpisode('landscape');
  e.media = { ma: { file: 'a.wav', kind: 'audio', sha256: 'sa', durationFrames: LEN }, mb: { file: 'b.wav', kind: 'audio', sha256: 'sb', durationFrames: LEN } };
  e.avatars = [avatar('a', 'ma', 600), avatar('b', 'mb', 1300)];
  edit?.(e);
  return { episode: e, caches: { sa: talking([[0, 150], [300, 450]]), sb: talking([[150, 300], [450, 600]]) },
    poses: { 'c/standing': { rig, sprites: true }, 'c/leaning': { rig, sprites: true } }, characterPoses: { c: ['standing', 'leaning'] } };
}
/** Brain parameters of frames [from, to) stepping straight through from 0. */
function straight(src: SceneSource, id: string, from: number, to: number) {
  const rt = new SceneSim(src).runtimes.get(id)!;
  rt.simulateTo(from);
  return Array.from({ length: to - from }, () => rt.step().P);
}
const fill = (f: CheckpointFiller) => { let n = 0; while (f.work()) if (++n > 10_000) throw new Error('filler never finished'); };

describe('state checkpoints (spec §9)', () => {
  test('the filler makes one checkpoint per Avatar every 60 frames, through the end', () => {
    const f = new CheckpointFiller();
    f.update(source(), new Map());
    fill(f);
    for (const id of ['a', 'b']) {
      expect(f.store.front(id)).toBe(660);
      expect(f.store.nearest(id, 599)!.frame).toBe(540);
    }
  });

  test('a seek is a restore plus at most 59 steps, and matches stepping straight through', () => {
    const src = source(), f = new CheckpointFiller();
    f.update(src, new Map());
    fill(f);
    for (const target of [0, 59, 60, 131, 405, 599]) {
      const sim = new SceneSim(src), rt = sim.runtimes.get('b')!;
      const c = f.store.nearest('b', target)!;
      expect(target - c.frame).toBeLessThanOrEqual(59);
      rt.setState(c.state);
      rt.simulateTo(target);
      expect(rt.step().P).toEqual(straight(src, 'b', target, target + 1)[0]);
    }
  });

  test('after an edit, refilling from the first invalid checkpoint equals filling from scratch', () => {
    const before = source(), after = source(e => { e.avatars[0].motions.push({ id: 'late', at: 380, motion: 'nod' }); e.avatars[0].muteMouth.push({ id: 'mm', start: 420, end: 480 }); });
    const dropped = invalidation(before.episode, after.episode);
    expect(Object.fromEntries(dropped)).toEqual({ a: 300 });
    const sent: [string, number][] = [];
    const f = new CheckpointFiller((id, _g, frame) => sent.push([id, frame]));
    f.update(before, new Map());
    fill(f);
    sent.length = 0;
    f.update(after, dropped);
    expect(f.store.front('a')).toBe(360);
    expect(f.store.front('b')).toBe(660);
    fill(f);
    // only Avatar a was refilled, from its kept checkpoint at 300
    expect(sent.every(([id]) => id === 'a')).toBe(true);
    expect(sent[0][1]).toBe(300);
    const fresh = new CheckpointFiller();
    fresh.update(after, new Map());
    fill(fresh);
    for (const frame of [300, 360, 420, 540]) expect(f.store.nearest('a', frame)!.state).toEqual(fresh.store.nearest('a', frame)!.state);
    expect(f.generation.get('a')).toBe(1);
    expect(f.generation.get('b')).toBeUndefined();
  });

  test('a state kept across a non-simulation edit is unchanged, and seed changes start over', () => {
    const before = source(), vol = source(e => { e.avatars[1].speaker.volumeDb = -6; });
    const sim = new SceneSim(before);
    sim.runtimes.get('a')!.simulateTo(77);
    const next = SceneSim.next(sim, vol.episode === before.episode ? before : vol, invalidation(before.episode, vol.episode));
    expect(next.runtimes.get('a')!.frame).toBe(77);
    const seeded = source(e => { e.avatars[0].seed = 99; });
    expect(SceneSim.next(sim, seeded, invalidation(before.episode, seeded.episode)).runtimes.get('a')!.frame).toBe(0);
  });
});

import { describe, expect, test } from 'vitest';
import fixture from '../samples/miko-qipao/rig.json';
import { parseRig } from '../src/rig/validate';
import { createRig } from '../src/engine/rig.js';
import { createAvatarSimulation } from '../src/engine/simulation.js';
import { MOTIONS } from '../src/engine/motions.js';
import { ATTENTIVE_IDLE_IDS, buildBehaviorPlan, IDLE_IDS, motionFrames, NOD_AFTER_FRAMES, type PlanInput } from '../src/behavior/plan';
import { BRIDGE_FRAMES, listeningInputs, RELEASE_FRAMES } from '../src/behavior/listening';

const LEN = 30 * 60 * 10; // 10 minutes
const zeros = (n = LEN) => new Uint8Array(n);
function input(extra: Partial<PlanInput> = {}): PlanInput {
  return {
    seed: 12345, behaviorOffsetFrames: 0, lengthFrames: LEN, idleMotions: true, listeningReactions: true,
    motions: [], expressions: [], poseSwitches: [], talking: zeros(), listening: zeros(), otherTalkRun: new Uint32Array(LEN), ...extra,
  };
}
const autos = (p: ReturnType<typeof buildBehaviorPlan>) => p.motions.filter(m => !m.manual);
const key = (m: { id: string; start: number }) => `${m.id}@${m.start}`;

describe('behavior plan', () => {
  test('the same input gives the same plan; another seed gives another', () => {
    const a = buildBehaviorPlan(input()), b = buildBehaviorPlan(input()), c = buildBehaviorPlan(input({ seed: 1 }));
    const sample = (p: typeof a) => Array.from({ length: 3000 }, (_, f) => [p.blink(f), ...p.glance(f), p.breath(f), p.tap(f)]).flat();
    expect(sample(a)).toEqual(sample(b));
    expect(a.motions).toEqual(b.motions);
    expect(sample(a)).not.toEqual(sample(c));
  });

  test('idle candidates come every 5–10 s inside a window, picks are idle motions and never repeat the previous candidate', () => {
    const c = buildBehaviorPlan(input()).idleCandidates();
    expect(c.length).toBeGreaterThan(LEN / 30 / 10 - 5);
    for (let i = 1; i < c.length; i++) {
      expect(c[i].frame - c[i - 1].frame).toBeGreaterThanOrEqual(5 * 30 - 1);
      expect(c[i].id).not.toBe(c[i - 1].id);
    }
    for (const x of c) expect(IDLE_IDS).toContain(x.id);
  });

  test('reaction Motions never play automatically, and idle ones never overlap', () => {
    const p = buildBehaviorPlan(input());
    const reactions = new Set(Object.keys(MOTIONS));
    expect(autos(p).length).toBeGreaterThan(10);
    for (const m of autos(p)) expect(reactions.has(m.id)).toBe(false);
    const list = autos(p);
    for (let i = 1; i < list.length; i++) expect(list[i].start).toBeGreaterThanOrEqual(list[i - 1].start + list[i - 1].frames);
  });

  test('filtering only drops: a manual Motion removes autos near it and moves nothing', () => {
    const base = buildBehaviorPlan(input());
    const at = autos(base)[5].start + 10;
    const edited = buildBehaviorPlan(input({ motions: [{ at, motion: 'nod' }] }));
    const before = new Set(autos(base).map(key)), after = autos(edited).map(key);
    for (const k of after) expect(before.has(k)).toBe(true);
    const dropped = autos(base).filter(m => !after.includes(key(m)));
    expect(dropped.length).toBeGreaterThan(0);
    for (const m of dropped) expect(m.start < at + motionFrames('nod') + 30 && m.start + m.frames > at - 30).toBe(true);
    // random streams are untouched by markers
    for (let f = 0; f < 3000; f += 7) expect(edited.blink(f)).toBe(base.blink(f));
  });

  test('a Pose switch, Talking and the toggle drop idle slots; listening keeps only attentive ones', () => {
    const base = buildBehaviorPlan(input());
    const first = autos(base)[0];
    expect(autos(buildBehaviorPlan(input({ poseSwitches: [first.start + 20] }))).map(key)).not.toContain(key(first));
    const talking = zeros(); talking.fill(1, first.start + 5, first.start + 6);
    expect(autos(buildBehaviorPlan(input({ talking }))).map(key)).not.toContain(key(first));
    expect(autos(buildBehaviorPlan(input({ idleMotions: false })))).toEqual([]);
    // a slot touching listening stays at its time, as an attentive idle motion (#114)
    const inattentive = autos(base).find(m => !ATTENTIVE_IDLE_IDS.includes(m.id))!;
    const listening = zeros(); listening.fill(1, inattentive.start + 5, inattentive.start + 6);
    const swapped = autos(buildBehaviorPlan(input({ listening }))).find(m => m.start === inattentive.start)!;
    expect(ATTENTIVE_IDLE_IDS).toContain(swapped.id);
  });

  test('a manual Motion always wins, and a negative at starts part-way', () => {
    const p = buildBehaviorPlan(input({ motions: [{ at: -10, motion: 'tilt' }, { at: 400, motion: 'nod' }] }));
    expect(p.motionAt(0)).toMatchObject({ id: 'tilt', start: -10, manual: true });
    expect(p.motionAt(405)).toMatchObject({ id: 'nod', manual: true });
    expect(p.motionAt(400 + motionFrames('nod'))?.manual ?? false).toBe(false);
  });

  test('auto motions inside an Expression range play without face tracks', () => {
    const base = buildBehaviorPlan(input());
    const m = autos(base)[3];
    const p = buildBehaviorPlan(input({ expressions: [{ start: m.start - 5, end: m.start + 5 }] }));
    expect(p.motionAt(m.start)).toMatchObject({ id: m.id, noFace: true });
  });

  test('behaviorOffsetFrames shifts the random streams by the offset', () => {
    const offset = 4567;
    const src = buildBehaviorPlan(input()), short = buildBehaviorPlan(input({ behaviorOffsetFrames: offset, lengthFrames: 3000 }));
    for (let f = 0; f < 3000; f += 3) {
      expect(short.blink(f)).toBe(src.blink(f + offset));
      expect(short.glance(f)).toEqual(src.glance(f + offset));
      expect(short.breath(f)).toBe(src.breath(f + offset));
    }
    const srcIdle = new Set(autos(src).map(m => `${m.id}@${m.start - offset}`));
    for (const m of autos(short)) expect(srcIdle.has(key(m))).toBe(true);
  });

  test('blinks are 0.17 s closures every ~1.8–6 s', () => {
    const p = buildBehaviorPlan(input());
    let closed = 0, starts = 0;
    for (let f = 0; f < 1800; f++) { if (p.blink(f) < 0.5) { closed++; if (p.blink(f - 1) >= 0.5) starts++; } }
    expect(starts).toBeGreaterThan(60 / 6);
    expect(starts).toBeLessThan(60 / 1.8 * 2 + 2);
    expect(closed / starts).toBeLessThan(5);
  });
});

describe('review follow-ups', () => {
  test('a later manual Motion replaces an earlier one for good', () => {
    const p = buildBehaviorPlan(input({ motions: [{ at: 0, motion: 'think' }, { at: 30, motion: 'nod' }] }));
    expect(p.motionAt(20)?.id).toBe('think');
    expect(p.motionAt(40)?.id).toBe('nod');
    expect(p.motionAt(30 + motionFrames('nod') + 5)?.manual ?? false).toBe(false);
  });
  test('an auto motion that overlaps an Expression range drops face tracks', () => {
    const m = autos(buildBehaviorPlan(input()))[2];
    const p = buildBehaviorPlan(input({ expressions: [{ start: m.start + m.frames - 5, end: m.start + m.frames + 50 }] }));
    expect(p.motionAt(m.start)).toMatchObject({ id: m.id, noFace: true });
  });
  test('blinks and glances keep their spacing across window edges', () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const p = buildBehaviorPlan(input({ seed, lengthFrames: 9000 }));
      let last = -1000;
      for (let f = 1; f < 9000; f++) if (p.blink(f) < 0.99 && p.blink(f - 1) >= 0.99) {
        // a double blink closes again 0.24 s (~7 frames) after its first closure
        if (f - last > 8) expect(f - last).toBeGreaterThanOrEqual(Math.floor(1.8 * 30) - 8 - 1);
        last = f;
      }
    }
  });
  test('Motion.setPlan can start at a later frame', () => {
    const rig = parseRig(fixture), engine = createRig(rig);
    const sim = createAvatarSimulation(rig, engine, { seed: 1 });
    sim.motion.setPlan(buildBehaviorPlan(input({ motions: [{ at: 9000, motion: 'nod' }] })), 9000);
    sim.step(1 / 30);
    expect(sim.motion.frame).toBe(9000);
    expect(sim.motion.play?.id).toBe('nod');
  });
});

describe('listening', () => {
  const avatars = [{ x: 500, flip: false, listeningReactions: true }, { x: 1400, flip: false, listeningReactions: true }];
  function talkA(from: number, to: number, n = 2000) { const a = zeros(n); a.fill(1, from, to); return a; }

  test('a turn start turns the listener toward the talker, released ~1 s after the talking stops', () => {
    const [a, b] = listeningInputs([talkA(100, 400), zeros(2000)], [new Float32Array(2000).fill(-20), new Float32Array(2000).fill(-50)], avatars, 1920, 2000);
    expect(b.listening[200]).toBe(1);
    expect(b.listenBias[200]).toBeLessThan(0);              // A is to B's left
    expect(Number.isNaN(a.listenBias[200])).toBe(true);     // the talker doesn't glance
    expect(b.listenBias[399 + RELEASE_FRAMES]).toBeLessThan(0);
    expect(Number.isNaN(b.listenBias[400 + RELEASE_FRAMES + 1])).toBe(true);
    expect(b.otherTalkRun[399]).toBe(300);
  });

  test('flip mirrors the direction; the toggle switches glances off', () => {
    const flipped = [avatars[0], { ...avatars[1], flip: true }];
    expect(listeningInputs([talkA(100, 400), zeros(2000)], [], flipped, 1920, 2000)[1].listenBias[200]).toBeGreaterThan(0);
    const off = [avatars[0], { ...avatars[1], listeningReactions: false }];
    expect(Number.isNaN(listeningInputs([talkA(100, 400), zeros(2000)], [], off, 1920, 2000)[1].listenBias[200])).toBe(true);
  });

  test('talk resuming after the release, and a handover, retarget the listener', () => {
    const three = [...avatars, { x: 960, flip: false, listeningReactions: true }];
    const a = talkA(100, 400), b = talkA(440, 800);
    const out = listeningInputs([a, b, zeros(2000)], [], three, 1920, 2000);
    expect(out[2].listenBias[500]).toBeGreaterThan(0);       // looks at B (right) after the 40-frame gap
    const handA = talkA(0, 300), handB = talkA(290, 900);
    const hand = listeningInputs([handA, handB, zeros(2000)], [], three, 1920, 2000);
    expect(hand[2].listenBias[100]).toBeLessThan(0);         // A first
    expect(hand[2].listenBias[600]).toBeGreaterThan(0);      // then B
    expect(hand[0].listenBias[600]).toBeGreaterThan(0);      // A, now listening, looks at B
  });

  test('the loudest talker at a turn start is the one looked at', () => {
    const three = [...avatars, { x: 960, flip: false, listeningReactions: true }];
    const both = talkA(100, 400);
    const out = listeningInputs([both, both, zeros(2000)], [new Float32Array(2000).fill(-30), new Float32Array(2000).fill(-10)], three, 1920, 2000);
    expect(out[2].listenBias[150]).toBeGreaterThan(0);      // B (x 1400, louder) is to the right
  });

  test('listening nods need ≥3 s of the other Avatar Talking and use head tracks at reduced gain', () => {
    const n = LEN;
    const [, b] = listeningInputs([talkA(0, n, n), zeros(n)], [], avatars, 1920, n);
    const p = buildBehaviorPlan(input({ listening: b.listening, otherTalkRun: b.otherTalkRun, listenBias: b.listenBias }));
    const nods = autos(p).filter(m => m.id === 'nod');
    expect(nods.length).toBeGreaterThan(10);
    for (const m of nods) { expect(m.start).toBeGreaterThanOrEqual(90); expect(m).toMatchObject({ headOnly: true, gain: 0.5 }); }
    for (const m of autos(p)) if (m.id !== 'nod') expect(ATTENTIVE_IDLE_IDS).toContain(m.id);   // only attentive idle motions while listening
    // reactions off: no nods; idle motions follow their own toggle, still only attentive ones
    const off = autos(buildBehaviorPlan(input({ listeningReactions: false, listening: b.listening, otherTalkRun: b.otherTalkRun })));
    expect(off.filter(m => m.id === 'nod')).toEqual([]);
    for (const m of off) expect(ATTENTIVE_IDLE_IDS).toContain(m.id);
    expect(autos(buildBehaviorPlan(input({ listeningReactions: false, idleMotions: false, listening: b.listening, otherTalkRun: b.otherTalkRun })))).toEqual([]);
  });

  test('while listening only attentive idle motions play, never over a nod and never pushing one off (#114)', () => {
    const n = LEN;
    const talk = zeros(n);
    for (let f = 0; f < n; f += 60) talk.fill(1, f, f + 45);  // the other Avatar: 1.5 s phrases, 0.5 s pauses
    const [, b] = listeningInputs([talk, zeros(n)], [], avatars, 1920, n);
    const planOf = (seed: number, idleMotions = true) => buildBehaviorPlan(input({ seed, idleMotions, listening: b.listening, otherTalkRun: b.otherTalkRun, listenBias: b.listenBias }));
    for (const seed of [1, 2, 7, 42, 1234, 99999, 31337, 2024]) {
      const p = planOf(seed);
      const idle = autos(p).filter(m => m.id !== 'nod'), nods = autos(p).filter(m => m.id === 'nod');
      expect(idle.length).toBeGreaterThan(0.5 * 10);          // some a minute over 10 minutes of listening
      expect(idle.length).toBeLessThan(5 * 10);               // but only a handful
      for (const m of idle) if (b.listening.subarray(m.start, m.start + m.frames).some(Boolean)) expect(ATTENTIVE_IDLE_IDS).toContain(m.id);
      // nods are exactly the ones without idle motions: idle motions never push one off
      expect(nods).toEqual(autos(planOf(seed, false)));
      for (const m of idle) for (const d of nods) expect(m.start < d.start + d.frames && m.start + m.frames > d.start).toBe(false);
      // seeded: the same seed gives the same plan
      expect(autos(planOf(seed))).toEqual(autos(p));
    }
    expect(autos(planOf(1)).map(key)).not.toEqual(autos(planOf(2)).map(key));
  });

  test('attentive idle motions are a fixed subset of the idle set', () => {
    for (const id of ATTENTIVE_IDLE_IDS) expect(IDLE_IDS).toContain(id);
    for (const id of ['doze', 'spaceOut', 'stretch', 'sigh', 'lookAround', 'glance', 'readNote', 'waiting', 'tap']) expect(ATTENTIVE_IDLE_IDS).not.toContain(id);
  });

  test("short pauses in the other Avatar's talking don't end its talk run; a longer one does (#107)", () => {
    const a = talkA(100, 200);
    a.fill(1, 200 + BRIDGE_FRAMES, 400);                      // a pause of exactly BRIDGE_FRAMES
    const [, b] = listeningInputs([a, zeros(2000)], [], avatars, 1920, 2000);
    expect(b.otherTalkRun[399]).toBe(300);                    // the pause counts as part of the run
    expect(b.listening[210]).toBe(0);                         // listening itself is unchanged
    const c = talkA(100, 200);
    c.fill(1, 200 + BRIDGE_FRAMES + 1, 400);                  // one frame longer: a new run
    const [, d] = listeningInputs([c, zeros(2000)], [], avatars, 1920, 2000);
    expect(d.otherTalkRun[200 + BRIDGE_FRAMES]).toBe(0);
    expect(d.otherTalkRun[399]).toBe(400 - (200 + BRIDGE_FRAMES + 1));
  });

  test('conversational talking with short pauses gets a few nods a minute, seeded (#107)', () => {
    const n = LEN;
    const talk = zeros(n);
    for (let f = 0; f < n; f += 60) talk.fill(1, f, f + 45);  // 1.5 s phrases with 0.5 s pauses
    const [, b] = listeningInputs([talk, zeros(n)], [], avatars, 1920, n);
    const nodsOf = (seed: number) => autos(buildBehaviorPlan(input({ seed, listening: b.listening, otherTalkRun: b.otherTalkRun }))).filter(m => m.id === 'nod');
    const nods = nodsOf(12345);
    expect(nods.length).toBeGreaterThan(2 * 10);              // ≥2 a minute over 10 minutes
    expect(nods.length).toBeLessThan(8 * 10);                 // but not constantly
    for (const m of nods) expect(b.otherTalkRun[m.start]).toBeGreaterThanOrEqual(NOD_AFTER_FRAMES);
    expect(nodsOf(12345)).toEqual(nods);
    expect(nodsOf(1).map(m => m.start)).not.toEqual(nods.map(m => m.start));
    // without bridging, a run never reaches 3 s here: the old rule gave no nods at all
    let longest = 0, run = 0;
    for (let f = 0; f < n; f++) { run = talk[f] ? run + 1 : 0; longest = Math.max(longest, run); }
    expect(longest).toBeLessThan(NOD_AFTER_FRAMES);
  });
});

describe('Motion driven by a plan', () => {
  const rig = parseRig(fixture);
  const engine = createRig(rig);
  test('runs are bit-identical, follow the plan, and restore from snapshots with the plan kept', () => {
    const plan = buildBehaviorPlan(input({ motions: [{ at: 100, motion: 'nod' }] }));
    const run = (from = 0, to = 900, sim = createAvatarSimulation(rig, engine, { seed: 1, sprites: true })) => {
      if (from === 0) sim.motion.setPlan(plan);
      const out: number[] = [];
      for (let f = from; f < to; f++) {
        const { P } = sim.step(1 / 30);
        out.push(...Object.values(P as Record<string, number>));
        if (f === 110) expect(sim.motion.play?.id).toBe('nod');
      }
      return { out, sim };
    };
    const a = run(), b = run();
    expect(a.out).toEqual(b.out);
    const mid = createAvatarSimulation(rig, engine, { seed: 99, sprites: true });
    mid.motion.setPlan(plan);
    const first = run(0, 450);
    mid.setState(first.sim.getState());
    expect(mid.motion.plan).toBe(plan);
    expect(run(450, 900, mid).out).toEqual(a.out.slice(first.out.length));
  });
});

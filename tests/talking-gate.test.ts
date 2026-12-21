import { describe, expect, test } from 'vitest';
import { DEFAULT_GATE } from '../src/episode/types';
import { buildMouthTrack, CUE_TABLE, cueAt, mouthAt, muteWeight } from '../src/lipsync/mouth';
import { computeTalking, noiseFloor } from '../src/lipsync/talking';
import fixture from '../samples/miko-qipao/rig.json';
import { parseRig } from '../src/rig/validate';
import { createRig } from '../src/engine/rig.js';
import { createAvatarSimulation } from '../src/engine/simulation.js';

const levels = (spec: [number, number][], length: number, floor = -60) => {
  const out = new Array(length).fill(floor);
  for (const [s, e] of spec) for (let f = s; f < e; f++) out[f] = -20;
  return out;
};
const ones = (t: Uint8Array) => { const runs: [number, number][] = []; let s = -1; t.forEach((v, f) => { if (v && s < 0) s = f; if (!v && s >= 0) { runs.push([s, f]); s = -1; } }); if (s >= 0) runs.push([s, t.length]); return runs; };

describe('Talking', () => {
  test('the noise floor is a low percentile of the heard frames', () => {
    expect(noiseFloor([...new Array(90).fill(-60), ...new Array(10).fill(-20)])).toBe(-60);
    // a noise-gated track (digital silence between phrases) has its floor at the silence
    expect(noiseFloor([...new Array(60).fill(-100), ...new Array(40).fill(-30)])).toBe(-100);
    expect(noiseFloor([])).toBe(-100);
  });

  test('a run needs startFrames to count, then holds for holdFrames', () => {
    const gate = { ...DEFAULT_GATE, startFrames: 3, holdFrames: 5 };
    const [t] = computeTalking([{ levels: levels([[10, 12], [20, 40]], 100) }], gate, 100);
    expect(ones(t)).toEqual([[20, 45]]);
  });

  test('a short burst inside the hold continues Talking', () => {
    const lv = levels([[10, 21], [27, 28], [33, 34]], 100);
    expect(ones(computeTalking([{ levels: lv }], DEFAULT_GATE, 100)[0])).toEqual([[10, 43]]);
  });

  test('holds bridge short gaps', () => {
    const [t] = computeTalking([{ levels: levels([[10, 20], [25, 40]], 100) }], DEFAULT_GATE, 100);
    expect(ones(t)).toEqual([[10, 49]]);
  });

  test('mic bleed: a quieter copy of the other track is not Talking', () => {
    const a = levels([[10, 50]], 100);
    const bleed = a.map(v => v - 18);              // the listener's mic hears the talker 18 dB down
    const [ta, tb] = computeTalking([{ levels: a }, { levels: bleed }], DEFAULT_GATE, 100);
    expect(ones(ta)).toEqual([[10, 59]]);
    expect(ones(tb)).toEqual([]);
    // inside the bleed margin both talk (cross-talk)
    const [, both] = computeTalking([{ levels: a }, { levels: a.map(v => v - 6) }], DEFAULT_GATE, 100);
    expect(ones(both)).toEqual([[10, 59]]);
  });

  test('the floor offset and a set noise floor', () => {
    const quiet = levels([[10, 50]], 100).map(v => v === -20 ? -55 : v);   // only 5 dB over the floor
    expect(ones(computeTalking([{ levels: quiet }], DEFAULT_GATE, 100)[0])).toEqual([]);
    expect(ones(computeTalking([{ levels: quiet, noiseFloorDb: -70 }], DEFAULT_GATE, 100)[0])).toEqual([[10, 59]]);
  });

  test('no levels, or past the end of the audio, is never Talking', () => {
    const [none, short] = computeTalking([{ levels: null }, { levels: levels([[0, 10]], 20) }], DEFAULT_GATE, 30);
    expect(ones(none)).toEqual([]);
    expect(ones(short)).toEqual([[0, 19]]);
  });
});

describe('mouth', () => {
  const cues = [
    { start: 0, end: 0.5, value: 'X' }, { start: 0.5, end: 1, value: 'D' }, { start: 1, end: 1.2, value: 'A' },
    { start: 1.2, end: 1.6, value: 'F' }, { start: 1.6, end: 3, value: 'X' },
  ];
  const all = new Uint8Array(90).fill(1);

  test('the cue table is fixed as in §4', () => {
    expect(CUE_TABLE).toMatchObject({ A: { open: 0, form: null }, X: { open: 0, form: null }, B: { open: 0.3, form: -0.85 }, C: { open: 0.62, form: -0.4 }, D: { open: 0.9, form: 0 }, E: { open: 0.55, form: 0.55 }, F: { open: 0.4, form: 0.9 } });
    expect([cueAt(cues, 0.49), cueAt(cues, 0.5), cueAt(cues, 1.59), cueAt(cues, 5)]).toEqual(['X', 'D', 'F', 'X']);
  });

  test('opening ~40 ms and closing ~70 ms; form switches at once and A/X hold it', () => {
    const m = buildMouthTrack(cues, all, [], 90);
    expect(m.open[14]).toBe(0);
    expect(m.open[15]).toBeCloseTo(0.833, 2);      // 1 frame opens 33/40 of a unit
    expect(m.open[16]).toBeCloseTo(0.9, 5);
    expect(m.open[30]).toBeCloseTo(0.9 - 1 / 30 / 0.07, 4);
    expect(m.open[31]).toBe(0);                     // closed within ~70 ms
    expect(m.form[15]).toBe(0);
    expect(m.form[31]).toBe(0);                     // A holds D's form
    expect(m.form[36]).toBeCloseTo(0.9, 6);           // F
    expect(m.form[60]).toBeCloseTo(0.9, 6);           // X holds F's form
  });

  test('frames that are not Talking are gated to X', () => {
    const talking = new Uint8Array(90); talking.fill(1, 0, 20);
    const m = buildMouthTrack(cues, talking, [], 90);
    expect(m.open[16]).toBeCloseTo(0.9, 5);
    expect(m.open[25]).toBe(0);
  });

  test('a silent Avatar hands its closed mouth back to the face tracks', () => {
    const talking = new Uint8Array(90); talking.fill(1, 0, 20);
    const m = buildMouthTrack(cues, talking, [], 90);
    expect(m.weight[16]).toBe(1);
    expect(m.open[21]).toBe(0);                      // closed within ~70 ms of Talking ending
    expect(m.weight[24]).toBe(0);                    // then the face tracks rule (a listener keeps its smile)
    expect(mouthAt(m, -1)).toEqual({ open: 0, form: 0, weight: 0 });
    expect(buildMouthTrack(null, null, [], 10).weight.every(w => w === 0)).toBe(true);
  });

  test('Mute-mouth weight is 0 inside, with a 3-frame smoothstep at the edges', () => {
    const ranges = [{ id: 'm', start: 20, end: 30 }];
    expect([16, 17, 18, 19].map(f => muteWeight(ranges, f))).toEqual([1, expect.closeTo(0.84375, 5), 0.5, expect.closeTo(0.15625, 5)]);
    expect([20, 25, 29].map(f => muteWeight(ranges, f))).toEqual([0, 0, 0]);
    expect([30, 31, 32, 33].map(f => muteWeight(ranges, f))).toEqual([expect.closeTo(0.15625, 5), 0.5, expect.closeTo(0.84375, 5), 1]);
    expect(buildMouthTrack(cues, all, ranges, 90).weight[25]).toBe(0);
  });

  test('the engine takes lipOpen/lipForm by weight', () => {
    const rig = parseRig(fixture);
    const run = (lip: { open: number; form: number; weight: number } | null) => {
      const sim = createAvatarSimulation(rig, createRig(rig), { seed: 1 });
      sim.motion.setLip(lip);
      return sim.step(1 / 30).P as Record<string, number>;
    };
    const free = run(null), full = run({ open: 0.9, form: -0.4, weight: 1 }), muted = run({ open: 0.9, form: -0.4, weight: 0 });
    expect(full.mouthOpen).toBeCloseTo(0.9, 5);
    expect(full.mouthForm).toBeCloseTo(-0.4, 5);
    expect(muted.mouthOpen).toBeCloseTo(free.mouthOpen, 5);
    expect(muted.mouthForm).toBeCloseTo(free.mouthForm, 5);
    const track = buildMouthTrack(cues, all, [], 90);
    expect(mouthAt(track, 16)).toEqual({ open: track.open[16], form: track.form[16], weight: 1 });
  });
});

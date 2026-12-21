import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import fixture from '../samples/miko-qipao/rig.json';
import { parseRig } from '../src/rig/validate';
import { createRig } from '../src/engine/rig.js';
import { physicsSubsteps } from '../src/engine/physics.js';
import { createAvatarSimulation } from '../src/engine/simulation.js';
import { createRandom, hash32 } from '../src/engine/random.js';

const rig = parseRig(fixture);
const engine = createRig(rig);
const DT = 1 / 30;
// fixed sample points over the image, deformed each frame as a stand-in for every mesh vertex
const points = Array.from({ length: 64 }, (_, i) => [200 + (i % 8) * 110, 150 + Math.floor(i / 8) * 130]);

const SHAPES = ['none', 'open', 'eyes_half', 'eyes_closed', 'eyes_smile', 'a', 'aHalf', 'i', 'u', 'e', 'o'];
/** Every number in a nested structure, in a stable order. */
function walk(value: unknown, out: number[]) {
  if (typeof value === 'number') out.push(value);
  else if (Array.isArray(value)) for (const v of value) walk(v, out);
  else if (value && typeof value === 'object') for (const key of Object.keys(value).sort()) walk((value as Record<string, unknown>)[key], out);
}
type Sim = ReturnType<typeof createAvatarSimulation>;
function newSim(seed = 7) { return createAvatarSimulation(rig, engine, { seed, sprites: true }); }

/** Drive a simulation for frames [from, to) and record every output number as float64. */
function record(sim: Sim, from: number, to: number) {
  const out: number[] = [];
  const tmp = [0, 0];
  for (let f = from; f < to; f++) {
    // speech on/off and a voice level that depend only on the frame
    sim.motion.setSpeaking(f % 300 > 150);
    sim.motion.setVoiceLevel((Math.sin(f * 0.7) + 1) / 2);
    if (f === 200) sim.motion.playMotion('nod');
    const { P, phys, sprite } = sim.step(DT);
    for (const [, value] of Object.entries(P as Record<string, number>).sort(([x], [y]) => x.localeCompare(y))) out.push(value);
    walk(phys, out);
    for (const [x, y] of points) out.push(...engine.deformBase(x, y, engine.baseWeights(x, y, 0), P, phys, tmp));
    if (!sprite) throw new Error('sprite state expected');
    for (const eye of sprite.eyes) out.push(SHAPES.indexOf(eye.cur), SHAPES.indexOf(eye.prev), eye.t, eye.k);
    out.push(SHAPES.indexOf(sprite.mouth ?? 'none'));
  }
  return new Float64Array(out);
}
const bits = (a: Float64Array) => Buffer.from(a.buffer);

test('a 1/30 s frame runs 8 physics substeps of 1/240 s', () => {
  expect(physicsSubsteps(1 / 30)).toBe(8);
  expect(physicsSubsteps(1 / 60)).toBe(4);
  expect(physicsSubsteps(0)).toBe(1);
});

test('the engine reads neither Math.random nor the clock outside the rig editor preview loop', () => {
  const dir = new URL('../src/engine/', import.meta.url);
  for (const name of readdirSync(dir).filter(n => /\.(js|ts)$/.test(n))) {
    // only the rig editor's display-time loop may read the clock
    const source = readFileSync(new URL(name, dir), 'utf8').replace('let raf = 0, last = performance.now(), destroyed = false;', '');
    expect(source, name).not.toMatch(/Math\.random|Date\.now|performance\.now|new Date\(/);
  }
});

test('two runs with the same seed are bit-identical over 60 s', () => {
  const a = record(newSim(), 0, 1800), b = record(newSim(), 0, 1800);
  expect(a.length).toBeGreaterThan(1800 * 100);
  expect(bits(a).equals(bits(b))).toBe(true);
});

test('restoring a mid-run state continues bit-identically', () => {
  const full = newSim();
  record(full, 0, 600);
  const snapshot = structuredClone(full.getState());
  const tail = record(full, 600, 1200);
  const resumed = newSim();
  record(resumed, 0, 37);            // a different history, overwritten by setState
  resumed.setState(snapshot);
  expect(bits(record(resumed, 600, 1200)).equals(bits(tail))).toBe(true);
});

test('restoring a snapshot keeps the caller listener and resets missing sprite state', () => {
  const headless = createAvatarSimulation(rig, engine, { seed: 7, sprites: false });
  for (let f = 0; f < 10; f++) headless.step(DT);
  const target = newSim();
  const seen: (string | null)[] = [];
  target.motion.onMotion = (id: string | null) => seen.push(id);
  target.setState(headless.getState());
  target.motion.playMotion('nod');
  expect(seen).toEqual(['nod']);
  expect(() => createAvatarSimulation({ ...rig, strands: [] }, createRig({ ...rig, strands: [] })).setState(target.getState())).toThrow(/different rig/);
});

test('different seeds give different idle behaviour', () => {
  expect(bits(record(newSim(1), 0, 900)).equals(bits(record(newSim(2), 0, 900)))).toBe(false);
});

test('seeded generator and hash are stable', () => {
  const r = createRandom(42), values = [r(), r(), r()];
  const s = createRandom(42); expect([s(), s(), s()]).toEqual(values);
  const saved = r.getState(); const next = r(); r.setState(saved); expect(r()).toBe(next);
  expect(hash32(1, 2, 3)).toBe(hash32(1, 2, 3));
  expect(hash32(1, 2, 3)).not.toBe(hash32(1, 2, 4));
});

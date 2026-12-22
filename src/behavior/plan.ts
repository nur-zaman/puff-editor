// Behavior plan (build spec §5): every automatic event of one Avatar, precomputed.
// Randomness comes only from hash(seed, stream, window) over fixed 10 s windows. Filtering
// only drops candidate events and never moves them, so an edit changes its own neighbourhood.
// Random streams are evaluated at plan time (frame + behaviorOffsetFrames); talking, markers
// and Pose switches are in Episode frames.
import { hash01 } from '../engine/random.js';
import { IDLE_MOTIONS, MOTIONS } from '../engine/motions.js';

export const FPS = 30;
export const WINDOW_FRAMES = 10 * FPS;
export const EXCLUSION_FRAMES = FPS;          // ±1 s around manual Motions and Pose switches
export const NOD_GAIN = 0.5;                  // listening nods: head tracks only, reduced amplitude
export const NOD_AFTER_FRAMES = 3 * FPS;      // a nod needs the other Avatar's talk run to be this long
export const STREAM = { blink: 1, glance: 2, breath: 3, tap: 4, idle: 5, idlePick: 6, nod: 7, listenPick: 8 } as const;
export const IDLE_IDS = Object.keys(IDLE_MOTIONS);
/**
 * Idle motions that read as paying attention, so they may play while an Avatar is listening (#114):
 * Sway, Peek (leaning in) and Listen (the head bobbing along). The others look away, drift off or
 * fidget (look around, side glance, daydream, drowsy, stretch, sigh, read script, fidget), and Tap
 * looks off to the side for 4 s, which fights the listening gaze; they stay blocked while listening.
 */
export const ATTENTIVE_IDLE_IDS: readonly string[] = ['sway', 'lean', 'hum'];

const sstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const motionDur = (id: string) => (MOTIONS as Record<string, { dur: number }>)[id]?.dur ?? (IDLE_MOTIONS as Record<string, { dur: number }>)[id]?.dur ?? 0;
/** Frames a Motion plays for. */
export const motionFrames = (id: string) => Math.ceil(motionDur(id) * FPS);

/**
 * Events of one stream inside one window: the first lands at `first` (as [min, max) seconds
 * from the window start), later ones `gap` seconds apart, until the window ends. Times in
 * seconds of plan time. `k` numbers each event's random draws.
 */
function windowEvents(seed: number, stream: number, w: number, first: [number, number], gap: [number, number]) {
  const out: { t: number; r: number; k: number }[] = [];
  const end = (w + 1) * 10;
  let k = 0;
  let t = w * 10 + first[0] + hash01(seed, stream, w, k * 4) * (first[1] - first[0]);
  while (t < end) {
    out.push({ t, r: hash01(seed, stream, w, k * 4 + 1), k });
    k++;
    t += gap[0] + hash01(seed, stream, w, k * 4) * (gap[1] - gap[0]);
  }
  return out;
}

/** Lazily cached per-window lists, so lookups near any frame cost O(1) windows. */
function windowed<T>(make: (w: number) => T) {
  const cache = new Map<number, T>();
  return (w: number) => { if (!cache.has(w)) cache.set(w, make(w)); return cache.get(w)!; };
}

/**
 * Drops events closer than `minGap` seconds to the previous window's last event, so window
 * edges keep the stream's spacing (each window is still generated on its own).
 */
function spaced<T extends { t: number }>(get: (w: number) => T[], minGap: number) {
  return windowed(w => {
    const prev = w > 0 ? get(w - 1) : [];
    const last = prev.length ? prev[prev.length - 1].t : -Infinity;
    return get(w).filter(e => e.t - last >= minGap);
  });
}

/** Latest event at or before t (seconds), searching this window and the one before. */
function latest<T extends { t: number }>(get: (w: number) => T[], t: number): T | null {
  const w = Math.floor(t / 10);
  for (const ww of [w, w - 1]) {
    if (ww < 0) continue;
    const list = get(ww);
    for (let i = list.length - 1; i >= 0; i--) if (list[i].t <= t) return list[i];
  }
  return null;
}

export interface PlanInput {
  seed: number;
  behaviorOffsetFrames: number;
  lengthFrames: number;
  idleMotions: boolean;
  listeningReactions: boolean;
  /** Manual Motion markers (Episode frames; `at` may be negative). */
  motions: readonly { at: number; motion: string }[];
  /** Expression ranges: auto motions inside them play without face tracks. */
  expressions: readonly { start: number; end: number }[];
  /** Pose switch frames. */
  poseSwitches: readonly number[];
  /** Per Episode frame: this Avatar is Talking. */
  talking: ArrayLike<number | boolean>;
  /** Per Episode frame: this Avatar is listening (not Talking while another Avatar is). */
  listening: ArrayLike<number | boolean>;
  /** Per Episode frame: frames since another Avatar's talk run began, short pauses bridged (for nods). */
  otherTalkRun: ArrayLike<number>;
  /** Per Episode frame: listening gaze bias −1..1 toward the talker, or NaN for none. */
  listenBias?: ArrayLike<number>;
}

export interface PlannedMotion {
  id: string;
  start: number;          // Episode frame (may be negative for a manual marker)
  frames: number;
  manual: boolean;
  gain: number;           // amplitude of head/body tracks
  headOnly: boolean;      // only head tracks (listening nods)
  noFace: boolean;        // without face tracks (auto motion inside an Expression range)
}

export interface BehaviorPlan {
  /** Eye openness multiplier from blinking (1 = open). */
  blink(frame: number): number;
  /** Idle gaze target [x, y]. */
  glance(frame: number): [number, number];
  /** Breathing 0..1. */
  breath(frame: number): number;
  /** Chin-tap finger value 0..1. */
  tap(frame: number): number;
  /** The Motion playing at this frame (a manual one always wins), or null. */
  motionAt(frame: number): PlannedMotion | null;
  /** Listening gaze bias −1..1, or null. */
  listenBias(frame: number): number | null;
  /** Every planned motion in time order (for the timeline and tests). */
  readonly motions: readonly PlannedMotion[];
  /** Raw idle candidates with their picks, before filtering (for tests). */
  idleCandidates(): { frame: number; id: string }[];
}

const truthy = (a: ArrayLike<number | boolean>, f: number) => f >= 0 && f < a.length && !!a[f];

export function buildBehaviorPlan(input: PlanInput): BehaviorPlan {
  const { seed, behaviorOffsetFrames: offset } = input;
  const planSec = (frame: number) => (frame + offset) / FPS;
  const toFrame = (t: number) => Math.round(t * FPS) - offset;

  // --- pure time functions (never filtered; blink always applies on top) ---
  const blinks = spaced(windowed(w => windowEvents(seed, STREAM.blink, w, [0, 3], [1.8, 6]).map(e => ({ t: e.t, double: hash01(seed, STREAM.blink, w, e.k * 4 + 2) < 0.18 }))), 1.8);
  const blinkShape = (dt: number) => { const x = dt / 0.17; return x < 0 || x >= 1 ? 1 : x < 0.45 ? 1 - x / 0.45 : (x - 0.45) / 0.55; };
  const glances = spaced(windowed(w => windowEvents(seed, STREAM.glance, w, [0, 0.8], [0.8, 3.3]).map(e => {
    const a = hash01(seed, STREAM.glance, w, e.k * 4 + 2), b = hash01(seed, STREAM.glance, w, e.k * 4 + 3);
    return { t: e.t, x: e.r < 0.45 ? 0 : (a * 2 - 1) * 0.8, y: e.r < 0.45 ? 0 : (b * 2 - 1) * 0.5 };
  })), 0.8);
  const taps = windowed(w => windowEvents(seed, STREAM.tap, w, [4, 9], [5, 11]));
  // breath: one period per window (3.2–4.6 s), phase continuous across windows
  const period = (w: number) => 3.2 + hash01(seed, STREAM.breath, w) * 1.4;
  const phaseAt: number[] = [0];
  const breathPhase = (t: number) => {
    const w = Math.max(0, Math.floor(t / 10));
    while (phaseAt.length <= w) phaseAt.push(phaseAt[phaseAt.length - 1] + 10 / period(phaseAt.length - 1));
    return phaseAt[w] + (t - w * 10) / period(w);
  };

  // --- idle candidates: every 5–10 s, picks avoid the previous candidate's pick ---
  const rawIdle = windowed(w => windowEvents(seed, STREAM.idle, w, [0, 5], [5, 10]).map(e => e.t));
  const idleSlots = (w: number) => {
    // a candidate closer than 5 s to the previous window's last raw candidate is not generated
    const prev = w > 0 ? rawIdle(w - 1) : [];
    const last = prev.length ? prev[prev.length - 1] : -Infinity;
    return rawIdle(w).filter(t => t - last >= 5);
  };
  // Each candidate also gets the pick it plays while listening (#114): its own pick if that is
  // attentive, else a seeded attentive one that avoids the previous candidate's. Both sequences
  // depend only on the seed: listening changes which of the two plays, never the sequences.
  const picks: string[] = [];
  const candidates: { t: number; id: string; listenId: string }[] = [];
  const lastPlanSec = planSec(Math.max(0, input.lengthFrames));
  const nA = ATTENTIVE_IDLE_IDS.length;
  for (let w = 0; w * 10 <= lastPlanSec; w++) for (const t of idleSlots(w)) {
    const n = IDLE_IDS.length, h = Math.floor(hash01(seed, STREAM.idlePick, w, candidates.length) * (n - (picks.length ? 1 : 0)));
    const prev = picks.length ? IDLE_IDS.indexOf(picks[picks.length - 1]) : -1;
    const index = prev < 0 ? h : (prev + 1 + h) % n;     // any id except the previous pick
    const id = IDLE_IDS[index];
    picks.push(id);
    let listenId = id;
    if (!ATTENTIVE_IDLE_IDS.includes(id)) {
      const before = candidates.length ? ATTENTIVE_IDLE_IDS.indexOf(candidates[candidates.length - 1].listenId) : -1;
      const ha = Math.floor(hash01(seed, STREAM.listenPick, w, candidates.length) * (nA - (before < 0 ? 0 : 1)));
      listenId = ATTENTIVE_IDLE_IDS[before < 0 ? ha : (before + 1 + ha) % nA];
    }
    candidates.push({ t, id, listenId });
  }

  // --- manual motions win; build exclusion spans ---
  const manual: PlannedMotion[] = input.motions.filter(m => motionFrames(m.motion) > 0).map(m => ({
    id: m.motion, start: m.at, frames: motionFrames(m.motion), manual: true, gain: 1, headOnly: false, noFace: false,
  })).sort((a, b) => a.start - b.start);
  // a later manual Motion replaces an earlier one for good: the earlier one is cut at its start
  for (let i = 0; i + 1 < manual.length; i++) manual[i].frames = Math.max(0, Math.min(manual[i].frames, manual[i + 1].start - manual[i].start));
  const blocked = (start: number, frames: number) => {
    const end = start + frames;
    if (manual.some(m => start < m.start + m.frames + EXCLUSION_FRAMES && end > m.start - EXCLUSION_FRAMES)) return true;
    return input.poseSwitches.some(at => start < at + EXCLUSION_FRAMES && end > at - EXCLUSION_FRAMES);
  };
  const any = (a: ArrayLike<number | boolean>, start: number, frames: number) => { for (let f = start; f < start + frames; f++) if (truthy(a, f)) return true; return false; };
  const inExpression = (start: number, frames: number) => input.expressions.some(r => start < r.end && start + frames > r.start);

  // listening nods first: they have priority over idle motions (#114)
  const nods: PlannedMotion[] = [];
  if (input.listeningReactions) {
    const nodFrames = motionFrames('nod');
    for (let w = 0; w * 10 <= lastPlanSec; w++) for (const e of windowEvents(seed, STREAM.nod, w, [0, 8], [8, 15])) {
      const start = toFrame(e.t);
      // inside another Avatar's talk run (short pauses bridged, #107), and not Talking during the nod
      if (start < 0 || start >= input.lengthFrames) continue;
      if ((input.otherTalkRun[start] ?? 0) < NOD_AFTER_FRAMES || blocked(start, nodFrames) || any(input.talking, start, nodFrames)) continue;
      // nods across a window edge: the earlier one keeps playing, the later is dropped
      const prev = nods[nods.length - 1];
      if (prev && start < prev.start + prev.frames) continue;
      nods.push({ id: 'nod', start, frames: nodFrames, manual: false, gain: NOD_GAIN, headOnly: true, noFace: true });
    }
  }
  const overlapsNod = (start: number, frames: number) => nods.some(n => start < n.start + n.frames && start + frames > n.start);
  const idle: PlannedMotion[] = [];
  if (input.idleMotions) for (const c of candidates) {
    const start = toFrame(c.t);
    if (start < 0 || start >= input.lengthFrames) continue;
    // while listening only an attentive idle motion plays: the slot keeps its time and plays its
    // listening pick instead
    const id = any(input.listening, start, motionFrames(c.id)) ? c.listenId : c.id;
    const frames = motionFrames(id);
    if (blocked(start, frames) || any(input.talking, start, frames) || overlapsNod(start, frames)) continue;
    // overlapping idle one-shots: the earlier one keeps playing, the later is dropped
    const prev = idle[idle.length - 1];
    if (prev && start < prev.start + prev.frames) continue;
    idle.push({ id, start, frames, manual: false, gain: 1, headOnly: false, noFace: inExpression(start, frames) });
  }
  const kept = [...nods, ...idle].sort((a, b) => a.start - b.start);
  const all = [...manual.filter(m => m.frames > 0), ...kept].sort((a, b) => a.start - b.start || Number(b.manual) - Number(a.manual));

  return {
    motions: all,
    idleCandidates: () => candidates.map(c => ({ frame: toFrame(c.t), id: c.id })),
    blink(frame) {
      const t = planSec(frame), b = latest(blinks, t);
      if (!b) return 1;
      const first = blinkShape(t - b.t);
      return b.double ? Math.min(first, blinkShape(t - b.t - 0.24)) : first;
    },
    glance(frame) { const g = latest(glances, planSec(frame)); return g ? [g.x, g.y] : [0, 0]; },
    breath(frame) {
      const x = breathPhase(Math.max(0, planSec(frame))) % 1;
      // inhale ~40% of the cycle, a slower exhale, a short pause at the bottom
      return x < 0.4 ? sstep(0, 0.4, x) : x < 0.88 ? 1 - sstep(0.4, 0.88, x) : 0;
    },
    tap(frame) {
      const t = planSec(frame), e = latest(taps, t);
      if (!e || t >= e.t + 1.1) return 0;
      return Math.max(0, Math.sin((e.t + 1.1 - t) * Math.PI * 3.6)) ** 2;
    },
    motionAt(frame) {
      let found: PlannedMotion | null = null;
      for (const m of all) {
        if (m.start > frame) break;
        // a later manual marker replaces an earlier one; autos never overlap a manual one
        if (frame < m.start + m.frames && (m.manual || !found?.manual)) found = m;
      }
      return found;
    },
    listenBias(frame) {
      const v = input.listenBias?.[frame];
      return v === undefined || Number.isNaN(v) ? null : v;
    },
  };
}

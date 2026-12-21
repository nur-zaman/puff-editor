// State checkpoints (spec §9): one per Avatar every 60 frames, and which of them an edit drops.
import type { Avatar, Episode } from '../episode/types';

export const CHECKPOINT_EVERY = 60;
/** The behavior plan's random windows (10 s): an edit invalidates from the start of its window. */
export const PLAN_WINDOW = 300;
/** Manual Motions and Pose switches drop idle slots within ±1 s of them (§5). */
const EXCLUSION = 30;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const windowStart = (f: number) => Math.max(0, Math.floor(f / PLAN_WINDOW) * PLAN_WINDOW);

/** The earliest frame where two lists of items (by id) differ, or Infinity. */
function earliestChange<T extends { id: string }>(a: readonly T[], b: readonly T[], frameOf: (x: T) => number): number {
  const byId = new Map(b.map(x => [x.id, x]));
  let first = Infinity;
  for (const x of a) { const y = byId.get(x.id); if (!y || !same(x, y)) first = Math.min(first, frameOf(x), y ? frameOf(y) : Infinity); byId.delete(x.id); }
  for (const y of byId.values()) first = Math.min(first, frameOf(y));
  return first;
}

/**
 * Per Avatar id, the first frame whose checkpoints an edit from `before` to `after` invalidates
 * (absent: nothing to drop). Undo and redo are the same diff.
 */
export function invalidation(before: Episode, after: Episode): Map<string, number> {
  const out = new Map<string, number>();
  const all = (frame: number) => { for (const a of after.avatars) out.set(a.id, Math.min(out.get(a.id) ?? Infinity, frame)); };
  // everyone listens to everyone: gate, Layout (listening glances look at positions), frame size, offset
  // a Speaker's noise floor feeds the gate, so it changes Talking (and everyone's listening) too
  if (!same(before.gate, after.gate) || before.behaviorOffsetFrames !== after.behaviorOffsetFrames || before.width !== after.width
    || !same(before.avatars.map(a => [a.id, a.layout, a.speaker.noiseFloorDb ?? null]), after.avatars.map(a => [a.id, a.layout, a.speaker.noiseFloorDb ?? null]))) all(0);
  const old = new Map(before.avatars.map(a => [a.id, a]));
  for (const a of after.avatars) {
    const b = old.get(a.id);
    if (!b) { out.set(a.id, 0); continue; }
    const speakerMedia = (x: Avatar, e: Episode) => [x.speaker.media, e.media[x.speaker.media]?.sha256];
    if (a.seed !== b.seed || a.idleMotions !== b.idleMotions || a.listeningReactions !== b.listeningReactions || a.initialPoseId !== b.initialPoseId
      || a.characterId !== b.characterId || !same(speakerMedia(a, after), speakerMedia(b, before))) { out.set(a.id, 0); continue; }
    // a newly used Pose's physics must run from frame 0
    const used = (x: Avatar) => [...new Set(x.poseSwitches.map(s => s.poseId))].sort();
    if (!same(used(a), used(b))) { out.set(a.id, 0); continue; }
    const first = Math.min(
      earliestChange(b.motions, a.motions, m => Math.max(0, m.at) - EXCLUSION),
      earliestChange(b.poseSwitches, a.poseSwitches, s => s.at - EXCLUSION),
      earliestChange(b.expressions, a.expressions, x => x.start),
      earliestChange(b.muteMouth, a.muteMouth, r => r.start),
    );
    if (first < Infinity) out.set(a.id, Math.min(out.get(a.id) ?? Infinity, windowStart(first)));
  }
  // another Avatar's speaker media changes everyone's listening
  for (const a of after.avatars) {
    const b = old.get(a.id);
    if (b && (b.speaker.media !== a.speaker.media || before.media[b.speaker.media]?.sha256 !== after.media[a.speaker.media]?.sha256)) { all(0); break; }
  }
  if (before.avatars.length !== after.avatars.length || before.avatars.some((a, i) => after.avatars[i]?.id !== a.id)) all(0);
  return out;
}

/** An invalidation of one Avatar: the generation it started and the frame it dropped after. */
export interface Cutoff { generation: number; from: number }
/**
 * Whether a checkpoint the worker made in `generation` is still valid: every later invalidation
 * must have spared its frame (a drop from 0 spares nothing).
 */
export const checkpointValid = (cutoffs: readonly Cutoff[], generation: number, frame: number) =>
  cutoffs.every(c => c.generation <= generation || (c.from > 0 && frame <= c.from));

/** A Pose hot-reload drops every checkpoint of every Avatar of that Character using the Pose. */
export function poseReloadInvalidation(episode: Episode, characterId: string, poseId: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of episode.avatars) if (a.characterId === characterId && (a.initialPoseId === poseId || a.poseSwitches.some(s => s.poseId === poseId))) out.set(a.id, 0);
  return out;
}

/** Checkpoints of one Episode: per Avatar, states at frames 0, 60, 120, … */
export class CheckpointStore<S = unknown> {
  private states = new Map<string, Map<number, S>>();
  put(avatarId: string, frame: number, state: S) {
    let m = this.states.get(avatarId);
    if (!m) this.states.set(avatarId, m = new Map());
    m.set(frame, state);
  }
  /** Drops states after `from` (a state at `from` itself is from before the edit and stays). */
  drop(avatarId: string, from: number) {
    const m = this.states.get(avatarId);
    if (m) for (const f of [...m.keys()]) if (f > from) m.delete(f);
  }
  forget(avatarId: string) { this.states.delete(avatarId); }
  /** The latest state at or before `frame`. */
  nearest(avatarId: string, frame: number): { frame: number; state: S } | null {
    const m = this.states.get(avatarId);
    if (!m) return null;
    let best = -1;
    for (const f of m.keys()) if (f <= frame && f > best) best = f;
    return best < 0 ? null : { frame: best, state: m.get(best)! };
  }
  /** The first checkpoint frame not yet filled (the worker's fill front). */
  front(avatarId: string): number {
    const m = this.states.get(avatarId);
    let f = 0;
    while (m?.has(f)) f += CHECKPOINT_EVERY;
    return f;
  }
}

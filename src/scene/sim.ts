// The Episode's Avatars as simulations (spec §6, §9). The preview's main thread and the checkpoint
// worker both run this exact code with the same DT, so a checkpoint the worker makes restores to
// the state the main thread would have reached itself. DOM-free.
import { createAvatarRuntime, type AvatarRuntime, type PoseRig } from '../avatar/runtime';
import { createRig } from '../engine/rig.js';
import type { Episode } from '../episode/types';
import type { Rig } from '../rig/types';
import { CHECKPOINT_EVERY, CheckpointStore } from './checkpoints';
import type { SpeakerCache } from './derive';
import { sceneInputs, type SceneInputs } from './inputs';

/** A built Pose of the Library, by `characterId/poseId`. */
export interface PoseSource { rig: Rig; sprites: boolean }
export interface SceneSource {
  episode: Episode;
  caches: Record<string, SpeakerCache>;
  poses: Record<string, PoseSource>;
  /** Each Character's Pose ids in Library order. */
  characterPoses: Record<string, string[]>;
}
export type AvatarState = ReturnType<AvatarRuntime['getState']>;
export const poseKey = (characterId: string, poseId: string) => `${characterId}/${poseId}`;

/** The Avatar runtimes of one SceneSource; Pose engines are made once per Pose and Rig. */
export class SceneSim {
  readonly inputs: SceneInputs;
  readonly runtimes = new Map<string, AvatarRuntime>();
  private static engines = new WeakMap<Rig, PoseRig['engine']>();

  constructor(readonly source: SceneSource) {
    this.inputs = sceneInputs(source.episode, source.caches);
    for (const a of this.inputs.avatars) this.runtimes.set(a.avatar.id, this.create(a.avatar.id));
  }

  get length() { return this.inputs.length; }

  /** A fresh runtime for one Avatar at frame 0. */
  create(avatarId: string): AvatarRuntime {
    const a = this.inputs.avatars.find(x => x.avatar.id === avatarId);
    if (!a) throw new Error(`No Avatar ${avatarId}.`);
    const characterPoses = this.source.characterPoses[a.avatar.characterId] ?? [];
    const poses = new Map<string, PoseRig>();
    for (const poseId of characterPoses) {
      const p = this.source.poses[poseKey(a.avatar.characterId, poseId)];
      if (!p) continue;
      let engine = SceneSim.engines.get(p.rig);
      if (!engine) SceneSim.engines.set(p.rig, engine = createRig(p.rig));
      poses.set(poseId, { rig: p.rig, engine, sprites: p.sprites, gazeCenter: p.rig.view?.gazeCenter ?? [p.rig.head.cx, p.rig.head.cy] });
    }
    return createAvatarRuntime({ avatar: a.avatar, poses, characterPoses, plan: a.plan, mouth: a.mouth, talking: a.talking, levels: a.levels });
  }

  /**
   * Moves to a new source. Avatars not in `invalidated` keep their state (their simulation inputs
   * did not change); the others start over at frame 0 and are listed in the result.
   */
  static next(previous: SceneSim | null, source: SceneSource, invalidated: ReadonlyMap<string, number>): SceneSim {
    const sim = new SceneSim(source);
    for (const [id, rt] of sim.runtimes) {
      const old = previous?.runtimes.get(id);
      if (!old || invalidated.has(id)) continue;
      try { rt.setState(old.getState()); } catch { /* the Poses it uses changed: it stays at frame 0 */ }
    }
    return sim;
  }
}

/**
 * Fills checkpoints eagerly from the first invalid one (the worker's loop, here so it can be
 * tested): every Avatar's state at frames 0, 60, 120, … up to the Episode's end.
 */
export class CheckpointFiller {
  sim: SceneSim | null = null;
  readonly store = new CheckpointStore<AvatarState>();
  /** Per Avatar: bumped when its checkpoints are dropped, so stale ones in flight are ignored. */
  readonly generation = new Map<string, number>();

  constructor(private emit: (avatarId: string, generation: number, frame: number, state: AvatarState) => void = () => undefined) {}

  /** A new source; drops each invalidated Avatar's checkpoints after its frame (all of them from 0). */
  update(source: SceneSource, invalidated: ReadonlyMap<string, number>) {
    const previous = this.sim;
    for (const [id, from] of invalidated) {
      if (from <= 0) this.store.forget(id); else this.store.drop(id, from);
      this.generation.set(id, (this.generation.get(id) ?? 0) + 1);
    }
    this.sim = SceneSim.next(previous, source, invalidated);
    // an invalidated Avatar resumes from its latest kept checkpoint
    for (const [id, rt] of this.sim.runtimes) {
      if (previous?.runtimes.has(id) && !invalidated.has(id)) continue;
      const kept = this.store.nearest(id, Infinity);
      if (kept) try { rt.setState(kept.state); } catch { this.store.forget(id); }
    }
  }

  /** Steps the Avatar furthest behind up to its next checkpoint; false when everything is filled. */
  work(): boolean {
    const sim = this.sim;
    if (!sim) return false;
    let behind: [string, AvatarRuntime] | null = null;
    for (const entry of sim.runtimes) if (entry[1].frame <= sim.length && (!behind || entry[1].frame < behind[1].frame)) behind = entry;
    if (!behind) return false;
    const [id, rt] = behind;
    if (rt.frame % CHECKPOINT_EVERY === 0) this.record(id, rt);
    const target = Math.min(sim.length + 1, (Math.floor(rt.frame / CHECKPOINT_EVERY) + 1) * CHECKPOINT_EVERY);
    rt.simulateTo(target);
    return true;
  }

  private record(id: string, rt: AvatarRuntime) {
    const state = rt.getState();
    this.store.put(id, rt.frame, state);
    this.emit(id, this.generation.get(id) ?? 0, rt.frame, state);
  }
}

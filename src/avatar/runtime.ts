// Headless Avatar runtime (spec §3, §6): one Motion "brain" per Avatar drives every Pose it uses;
// each used Pose steps its own physics (and sprite frame state) every frame from 0, visible or not.
// No DOM: the preview, the checkpoint worker and the render all step this same code.
import type { Avatar, ExpressionRange } from '../episode/types';
import type { BehaviorPlan } from '../behavior/plan';
import { mouthAt, type MouthTrack } from '../lipsync/mouth';
import { createPhysics } from '../engine/physics.js';
import { createSpriteModule } from '../engine/sprites.js';
import { Motion } from '../engine/motion.js';
import { resolvePoses, type VisiblePose } from './poses';
import type { Rig } from '../rig/types';
import type { createRig } from '../engine/rig.js';

export const DT = 1 / 30;
/** Loudness (LUFS-like dB) mapped to the brain's 0..1 voice level: −50 dB is silent, −15 dB is full. */
export const voiceLevel = (db: number) => Math.min(1, Math.max(0, (db + 50) / 35));

const smoothstep = (x: number) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
/** The Expression in effect at frame f, with its fades and intensity folded into one weight. */
export function expressionAt(ranges: readonly ExpressionRange[], f: number): { expr: string; weight: number } | null {
  for (const r of ranges) {
    if (f < r.start || f >= r.end) continue;
    const fadeIn = r.fadeInFrames > 0 ? smoothstep((f - r.start + 1) / r.fadeInFrames) : 1;
    const fadeOut = r.fadeOutFrames > 0 ? smoothstep((r.end - f) / r.fadeOutFrames) : 1;
    return { expr: r.expr, weight: Math.min(fadeIn, fadeOut) * r.intensity };
  }
  return null;
}

// engine modules are plain JS; these are the parts used here
interface EngineRig { readonly rig: Rig; readonly engine: ReturnType<typeof createRig> }
type BrainState = Parameters<Motion['setState']>[0];
interface PhysicsInstance { step(P: Record<string, number>, dt: number): unknown; chains: unknown[]; getState(): unknown; setState(s: unknown): void }
interface SpriteState { step(P: Record<string, number>, dt: number): unknown; getState(): unknown; setState(s: unknown): void }

export interface PoseRig extends EngineRig {
  /** The Pose's rig.view.gazeCenter or head centre, for the brain's gaze. */
  gazeCenter: [number, number];
  sprites: boolean;
}

export interface AvatarInputs {
  avatar: Avatar;
  /** Loaded Poses of the Character by id; a Pose absent here is missing or failed to load. */
  poses: ReadonlyMap<string, PoseRig>;
  /** The Character's Pose ids in Library order. */
  characterPoses: readonly string[];
  plan: BehaviorPlan;
  mouth: MouthTrack | null;
  talking: ArrayLike<number> | null;
  levels: ArrayLike<number> | null;
}

/** A visible Pose's physics output, tassel chains and sprite frame (live objects: deform before the next step). */
export interface PoseFrame extends VisiblePose { phys: unknown; chains: unknown[]; sprite: unknown }
export interface AvatarFrame { frame: number; P: Record<string, number>; visible: PoseFrame[] }

/**
 * A snapshot made while the Avatar used other Poses can't be restored: a newly used Pose's physics
 * must run from frame 0. Callers drop such checkpoints (compare `resolution.used`) and re-simulate.
 */
export class StaleCheckpointError extends Error {}

export function createAvatarRuntime(inputs: AvatarInputs, startFrame = 0) {
  const { avatar, poses, plan } = inputs;
  const resolution = resolvePoses(avatar.initialPoseId, avatar.poseSwitches, id => poses.has(id), inputs.characterPoses);
  const first = resolution.initial ? poses.get(resolution.initial)! : null;
  // the gaze centre only aims pointer tracking, which Episodes don't use
  const brain = new Motion(first?.gazeCenter ?? [0, 0], { seed: avatar.seed });
  brain.setPlan(plan, startFrame);
  const perPose = new Map(resolution.used.map(id => {
    const p = poses.get(id)!;
    const { Physics } = createPhysics(p.engine, p.rig);
    const sprites: SpriteState | null = p.sprites ? createSpriteModule(p.engine, p.rig).createSpriteState() : null;
    return [id, { physics: new Physics() as PhysicsInstance, sprites }] as const;
  }));
  let frame = startFrame;

  /** Advances one 1/30 s frame: brain → every used Pose's physics → the visible Poses. */
  function step(): AvatarFrame {
    const f = frame++;
    const talks = !!(inputs.talking && inputs.talking[f]);
    brain.setSpeaking(talks);
    brain.setVoiceLevel(talks && inputs.levels && f < inputs.levels.length ? voiceLevel(inputs.levels[f]) : 0);
    brain.setLip(inputs.mouth ? mouthAt(inputs.mouth, f) : null);
    brain.setExpressionFrame(expressionAt(avatar.expressions, f));
    const P = brain.update(DT) as unknown as Record<string, number>;
    const out = new Map<string, { phys: unknown; chains: unknown[]; sprite: unknown }>();
    for (const [id, s] of perPose) out.set(id, { phys: s.physics.step(P, DT), chains: s.physics.chains, sprite: s.sprites ? s.sprites.step(P, DT) : null });
    return { frame: f, P, visible: resolution.visibleAt(f).map(v => ({ ...v, ...out.get(v.poseId)! })) };
  }

  /** Steps without anyone drawing, up to (not including) `target`. */
  function simulateTo(target: number) { while (frame < target) step(); }

  return {
    resolution,
    get frame() { return frame; },
    step, simulateTo,
    /** Everything that evolves over time, structured-cloneable (§9 checkpoints). */
    getState() {
      const posesState: Record<string, { physics: unknown; sprites: unknown }> = {};
      for (const [id, s] of perPose) posesState[id] = { physics: s.physics.getState(), sprites: s.sprites?.getState() ?? null };
      return { frame, used: [...resolution.used], brain: brain.getState() as BrainState, poses: posesState };
    },
    setState(state: { frame: number; used: string[]; brain: BrainState; poses: Record<string, { physics: unknown; sprites: unknown }> }) {
      if (state.used.length !== resolution.used.length || resolution.used.some(id => !state.used.includes(id)))
        throw new StaleCheckpointError(`The snapshot was made with Poses ${state.used.join(', ')}; the Avatar now uses ${resolution.used.join(', ')}.`);
      brain.setState(state.brain);
      for (const [id, s] of perPose) { s.physics.setState(state.poses[id].physics); s.sprites?.setState(state.poses[id].sprites); }
      frame = state.frame;
      brain.setPlan(plan, frame);
    },
  };
}
export type AvatarRuntime = ReturnType<typeof createAvatarRuntime>;

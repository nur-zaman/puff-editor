// Everything an Avatar runtime needs for one Episode (spec §4, §5): Talking, the gated mouth,
// loudness, listening, and the behavior plan. Pure and DOM-free (preview, worker and render).
import { buildBehaviorPlan, type BehaviorPlan, type PlannedMotion } from '../behavior/plan';
import { listeningInputs } from '../behavior/listening';
import type { Avatar, Episode } from '../episode/types';
import type { MouthTrack } from '../lipsync/mouth';
import { derive, type Derived, type SpeakerCache } from './derive';

export interface AvatarSceneInputs { avatar: Avatar; plan: BehaviorPlan; mouth: MouthTrack | null; talking: Uint8Array; levels: ArrayLike<number> | null }
export interface SceneInputs { length: number; talking: Uint8Array[]; avatars: AvatarSceneInputs[] }

/** @param derived the Episode's derived Talking and mouths, if already made */
export function sceneInputs(episode: Episode, caches: Record<string, SpeakerCache>, derived: Derived = derive(episode, caches)): SceneInputs {
  const { length, talking, mouths } = derived;
  const levels = episode.avatars.map(a => caches[episode.media[a.speaker.media]?.sha256 ?? '']?.loudness?.db ?? null);
  const listening = listeningInputs(talking, levels.map(l => l ?? []), episode.avatars.map(a => ({ x: a.layout.x, flip: a.layout.flip, listeningReactions: a.listeningReactions })), episode.width, length);
  const avatars = episode.avatars.map((avatar, i) => ({
    avatar, mouth: mouths[i] ?? null, talking: talking[i], levels: levels[i],
    plan: buildBehaviorPlan({
      seed: avatar.seed, behaviorOffsetFrames: episode.behaviorOffsetFrames, lengthFrames: length,
      idleMotions: avatar.idleMotions, listeningReactions: avatar.listeningReactions,
      motions: avatar.motions, expressions: avatar.expressions, poseSwitches: avatar.poseSwitches.map(s => s.at),
      talking: talking[i], listening: listening[i].listening, otherTalkRun: listening[i].otherTalkRun, listenBias: listening[i].listenBias,
    }),
  }));
  return { length, talking, avatars };
}

/**
 * Each Avatar's automatic Motions (idle one-shots and listening nods) as the behavior plan places
 * them, for the timeline (#66): they follow the seed, the behaviour toggles and Talking.
 */
export function automaticMotions(episode: Episode, caches: Record<string, SpeakerCache>, derived?: Derived): PlannedMotion[][] {
  return sceneInputs(episode, caches, derived).avatars.map(a => a.plan.motions.filter(m => !m.manual));
}

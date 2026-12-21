import type { Rig } from '../rig/types';
import { parseRig } from '../rig/validate';
import { createMeshAvatarImpl } from './createMeshAvatar.js';

export interface MeshAvatarOptions {
  rig: Rig;
  assetsBase?: string;
  assets?: Record<string, string>;
  manual?: boolean;
  padTop?: number;
  padSide?: number;
  fit?: 'contain' | 'cover';
  preserveMouthForm?: boolean;
  /** Seed of the engine's random generator (default 1). */
  seed?: number;
}
/** Opaque, structured-cloneable snapshot of an avatar's evolving state. */
export type MeshAvatarState = { readonly motion: unknown; readonly physics: unknown; readonly sprites: unknown; readonly parameters: Record<string, number>; readonly parameterWeight: number; readonly lastParameters: Record<string, number> };
export interface MeshAvatar {
  readonly motions: { id: string; label: string; idle: boolean }[];
  setParameters(parameters: Record<string, number>, weight?: number): void;
  getParameters(): Record<string, number>;
  setVoiceLevel(value: number): void;
  setSpeaking(on: boolean): void;
  setEmotion(tag: string | null, options?: { playMotion?: boolean }): void;
  setTalkGain(gain: number): void;
  play(id: string): void;
  speakKana(text: string, options?: { speed?: number; loop?: boolean }): void;
  holdMouth(vowel: 'a' | 'i' | 'u' | 'e' | 'o' | 'n'): void;
  stopLipSync(): void;
  getLipSyncState(): { active: boolean; open: number; form: number };
  setAutoIdle(on: boolean): void;
  setAutoMotion(on: boolean): void;
  setSwayGain(gain: number): void;
  onMotion(listener: (id: string | null) => void): () => void;
  advance(seconds: number, fps?: number): void;
  advanceParameters(seconds: number): void;
  /** Step `frames` fixed steps of 1/fps (default 30) without deforming or drawing. */
  simulate(frames: number, fps?: number): void;
  getState(): MeshAvatarState;
  setState(state: MeshAvatarState): void;
  destroy(): void;
}

export async function createMeshAvatar(
  canvas: HTMLCanvasElement,
  options: MeshAvatarOptions,
): Promise<MeshAvatar> {
  return createMeshAvatarImpl(canvas, { ...options, rig: parseRig(options.rig) });
}

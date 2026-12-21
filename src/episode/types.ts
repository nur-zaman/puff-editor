// The Episode file (episode.json), schemaVersion 1. See docs/build-spec.md §2.
// All times are integer frames at 30 fps; a range [start, end) excludes its end.

export const SCHEMA_VERSION = 1;
export const FPS = 30;

export type MediaKind = 'audio' | 'video' | 'image';
export interface MediaEntry {
  file: string;              // relative to the Episode folder, e.g. media/nur.wav
  kind: MediaKind;
  sha256: string;
  durationFrames: number;    // ceil(seconds × 30); 0 for still images
  width?: number;
  height?: number;
  proxy?: string;            // cache/proxy/<sha>.mp4 for video the browser can't decode
}

export interface Gate { bleedMarginDb: number; floorOffsetDb: number; startFrames: number; holdFrames: number }
export interface Speaker { media: string; volumeDb: number; noiseFloorDb?: number; volumeSetByHand?: boolean }
export interface AvatarLayout { x: number; y: number; scale: number; flip: boolean }
export interface MotionMarker { id: string; at: number; motion: string }
export interface ExpressionRange { id: string; start: number; end: number; expr: string; fadeInFrames: number; fadeOutFrames: number; intensity: number }
export interface PoseSwitch { id: string; at: number; poseId: string; transition: 'cut' | 'crossfade'; fadeFrames: number }
export interface FrameRange { id: string; start: number; end: number }

export interface Avatar {
  id: string;
  /** Display name; absent means the Character's name (a build-time addition, ADR 0008). */
  name?: string;
  characterId: string;
  initialPoseId: string;
  seed: number;
  idleMotions: boolean;
  listeningReactions: boolean;
  speaker: Speaker;
  layout: AvatarLayout;     // places the Pose anchor, in output px
  motions: MotionMarker[];
  expressions: ExpressionRange[];
  poseSwitches: PoseSwitch[];
  muteMouth: FrameRange[];  // sorted, never overlapping or touching
}

export interface Clip { id: string; media: string; start: number; end: number; sourceIn: number; loop: boolean }
export type Placement = 'above' | 'behind' | 'cutaway';
export interface Box { x: number; y: number; w: number; h: number }
export interface OverlayClip extends Clip { placement: Placement; box?: Box }

export interface Episode {
  schemaVersion: number;
  fps: number;
  width: number;
  height: number;
  derivedFrom?: { episodeId: string; inFrame: number; outFrame: number };
  behaviorOffsetFrames: number;
  gate: Gate;
  media: Record<string, MediaEntry>;
  avatars: Avatar[];
  background: Clip[];
  overlays: OverlayClip[][];
}

export const DEFAULT_GATE: Gate = { bleedMarginDb: 12, floorOffsetDb: 10, startFrames: 2, holdFrames: 9 };
export const DEFAULT_EXPRESSION_FADE = 8;
export const DEFAULT_CROSSFADE_FRAMES = 15;

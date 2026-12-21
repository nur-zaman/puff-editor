import { DEFAULT_GATE, SCHEMA_VERSION, type Episode } from './types';

/** A new, empty Episode: 1920×1080, or 1080×1920 for a Short. */
export function createEpisode(kind: 'landscape' | 'short' = 'landscape'): Episode {
  return {
    schemaVersion: SCHEMA_VERSION, fps: 30,
    width: kind === 'short' ? 1080 : 1920, height: kind === 'short' ? 1920 : 1080,
    behaviorOffsetFrames: 0, gate: { ...DEFAULT_GATE }, media: {}, avatars: [], background: [], overlays: [[], []],
  };
}

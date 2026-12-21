import type { Avatar, Episode, ExpressionRange, FrameRange, PoseSwitch } from './types';
import { FPS } from './types';

/** Sorts Mute-mouth ranges and merges ranges that overlap or touch (spec §2, §4). Keeps the first id. */
export function normalizeMuteMouth(ranges: readonly FrameRange[]): FrameRange[] {
  const sorted = ranges.filter(r => r.end > r.start).map(r => ({ ...r })).sort((a, b) => a.start - b.start || a.end - b.end);
  const out: FrameRange[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push(r);
  }
  return out;
}

/**
 * Fits an Expression range among the others of its Avatar (which never overlap): it is clamped
 * to the free gap that contains its start. Returns null when its start is inside another range.
 */
export function fitExpression(others: readonly ExpressionRange[], range: ExpressionRange): ExpressionRange | null {
  const rest = others.filter(r => r.id !== range.id);
  if (rest.some(r => range.start >= r.start && range.start < r.end)) return null;
  const nextStart = Math.min(Infinity, ...rest.filter(r => r.start >= range.start).map(r => r.start));
  const end = Math.min(range.end, nextStart);
  return end > range.start ? { ...range, end } : null;
}

/** Pose switches in time order (switch points; a Pose holds until the next one). */
export const sortedSwitches = (switches: readonly PoseSwitch[]) => [...switches].sort((a, b) => a.at - b.at);

/** Frames of a media duration in seconds: ceil(seconds × 30). */
export const secondsToFrames = (seconds: number) => Math.ceil(seconds * FPS - 1e-9);

/** Episode length: the longest Speaker track, in frames. Not stored (spec §2). */
export function episodeLength(episode: Episode): number {
  return Math.max(0, ...episode.avatars.map(a => episode.media[a.speaker.media]?.durationFrames ?? 0));
}

/** Replaces one Avatar by id, returning a new Episode. */
export function updateAvatar(episode: Episode, id: string, change: (a: Avatar) => Avatar): Episode {
  return { ...episode, avatars: episode.avatars.map(a => (a.id === id ? change(a) : a)) };
}

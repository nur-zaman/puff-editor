// Pose switch resolution (spec §6): which Poses an Avatar shows at a frame, and with what weight.
import type { PoseSwitch } from '../episode/types';

export interface VisiblePose { poseId: string; weight: number }
export interface ResolvedSwitch { id: string; at: number; from: string; to: string; fade: number }
export interface SkippedSwitch { id: string; reason: 'missing-pose' | 'same-pose' | 'same-frame' }

const smoothstep = (x: number) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);

/**
 * @param initialPoseId  the Avatar's initial Pose
 * @param switches       its Pose switches
 * @param usable         whether a Pose exists and loads
 * @param characterPoses the Character's Poses in Library order (fallback for a missing initial Pose)
 */
export function resolvePoses(initialPoseId: string, switches: readonly PoseSwitch[], usable: (poseId: string) => boolean, characterPoses: readonly string[]) {
  let initial = usable(initialPoseId) ? initialPoseId : characterPoses.find(usable) ?? null;
  // with no usable Character Pose at all, the Avatar appears at its first usable switch
  let startAt = -Infinity, promoted: string | null = null;
  const skipped: SkippedSwitch[] = [];
  const kept: { s: PoseSwitch; from: string }[] = [];
  let current = initial;
  for (const s of [...switches].sort((a, b) => a.at - b.at)) {
    if (!usable(s.poseId)) { skipped.push({ id: s.id, reason: 'missing-pose' }); continue; }
    if (current === null) { initial = current = s.poseId; startAt = s.at; promoted = s.id; continue; }
    // of two switches on one frame only the later counts, from the Pose that was showing
    const last = kept[kept.length - 1];
    if (last && last.s.at === s.at) { skipped.push({ id: last.s.id, reason: 'same-frame' }); kept.pop(); current = last.from; }
    if (s.poseId === current) { skipped.push({ id: s.id, reason: 'same-pose' }); continue; }
    kept.push({ s, from: current });
    current = s.poseId;
  }
  // a crossfade never runs into the next switch, so at most two Poses are ever blended
  const resolved: ResolvedSwitch[] = kept.map(({ s, from }, i) => {
    const next = kept[i + 1]?.s.at ?? Infinity;
    const fade = s.transition === 'cut' ? 0 : Math.max(0, Math.min(s.fadeFrames, next - s.at));
    return { id: s.id, at: s.at, from, to: s.poseId, fade };
  });
  const used = [...new Set([...(initial ? [initial] : []), ...resolved.map(r => r.to)])];

  /** Visible Poses at frame f, back to front; weights are mix(A, B, t) factors. */
  function visibleAt(f: number): VisiblePose[] {
    if (initial === null || f < startAt) return [];
    let lo = 0, hi = resolved.length - 1, last = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (resolved[mid].at <= f) { last = mid; lo = mid + 1; } else hi = mid - 1; }
    if (last < 0) return [{ poseId: initial, weight: 1 }];
    const r = resolved[last];
    if (r.fade > 0 && f < r.at + r.fade) {
      const t = smoothstep((f - r.at) / r.fade);
      return [{ poseId: r.from, weight: 1 - t }, { poseId: r.to, weight: t }];
    }
    return [{ poseId: r.to, weight: 1 }];
  }
  /** startAt: where the Avatar appears (−∞, or the first usable switch when no Pose was usable); promoted: that switch. */
  return { initial, startAt, promoted, used, switches: resolved, skipped, visibleAt };
}
export type PoseResolution = ReturnType<typeof resolvePoses>;

// Lane layout and what each lane shows (spec §8). Pure, so the page only draws.
import { resolvePoses } from '../avatar/poses';
import type { Avatar, Episode } from '../episode/types';

export type GroupKind = 'voice' | 'lipsync' | 'motions' | 'expressions' | 'pose' | 'mute' | 'overlays' | 'background';
export const GROUPS: { kind: GroupKind; label: string; perAvatar: boolean; height: number }[] = [
  { kind: 'voice', label: 'Voice', perAvatar: true, height: 30 },
  { kind: 'lipsync', label: 'Lip sync', perAvatar: true, height: 20 },
  { kind: 'motions', label: 'Motions', perAvatar: true, height: 22 },
  { kind: 'expressions', label: 'Expressions', perAvatar: true, height: 24 },
  { kind: 'pose', label: 'Pose', perAvatar: true, height: 22 },
  { kind: 'mute', label: 'Mute-mouth', perAvatar: true, height: 18 },
  { kind: 'overlays', label: 'Overlays', perAvatar: false, height: 24 },
  { kind: 'background', label: 'Background', perAvatar: false, height: 24 },
];
export const SUMMARY_HEIGHT = 20;

export interface LaneRow { key: string; group: GroupKind; avatarId: string | null; label: string; height: number; summary: boolean; lane?: number }
/**
 * Rows top to bottom: each group has one sub-row per Avatar (or per Overlay lane), or a single
 * summary row when collapsed.
 */
export function laneRows(episode: Pick<Episode, 'avatars' | 'overlays'>, collapsed: ReadonlySet<GroupKind>, names: (a: Avatar) => string): LaneRow[] {
  const rows: LaneRow[] = [];
  for (const g of GROUPS) {
    if (collapsed.has(g.kind)) { rows.push({ key: `${g.kind}:summary`, group: g.kind, avatarId: null, label: g.label, height: SUMMARY_HEIGHT, summary: true }); continue; }
    if (g.perAvatar) {
      for (const a of episode.avatars) rows.push({ key: `${g.kind}:${a.id}`, group: g.kind, avatarId: a.id, label: names(a), height: g.height, summary: false });
      if (!episode.avatars.length) rows.push({ key: `${g.kind}:none`, group: g.kind, avatarId: null, label: '', height: g.height, summary: false });
    } else if (g.kind === 'overlays') {
      const lanes = Math.max(1, episode.overlays.length);
      for (let i = 0; i < lanes; i++) rows.push({ key: `overlays:${i}`, group: 'overlays', avatarId: null, label: `Lane ${i + 1}`, height: g.height, summary: false, lane: i });
    } else rows.push({ key: g.kind, group: g.kind, avatarId: null, label: '', height: g.height, summary: false });
  }
  return rows;
}

/** A held Pose or a crossfade; `switchId` is the Pose switch that starts it (none for the initial Pose). */
export interface PoseSegment { start: number; end: number; poseId: string; fadeTo?: string; switchId?: string }
export interface PoseMarker { id: string; at: number; label: string; error?: string }
/**
 * The Pose lane of one Avatar: held Poses as tinted segments, crossfades as segments that fade
 * into the next Pose, and a marker per switch ("→ Pose, cut" or "⤳ N f"); skipped switches are
 * marked as errors.
 */
export function poseLane(avatar: Avatar, length: number, poseNames: (id: string) => string, usable: (id: string) => boolean, characterPoses: readonly string[]) {
  const r = resolvePoses(avatar.initialPoseId, avatar.poseSwitches, usable, characterPoses);
  const segments: PoseSegment[] = [];
  if (r.initial !== null) {
    // with no usable initial Pose the Avatar appears at its first usable switch
    let at = Math.max(0, r.startAt), pose = r.initial, from: string | undefined = r.promoted ?? undefined;
    for (const s of r.switches) {
      if (s.at > at) segments.push({ start: at, end: s.at, poseId: pose, switchId: from });
      if (s.fade > 0) segments.push({ start: s.at, end: s.at + s.fade, poseId: s.from, fadeTo: s.to, switchId: s.id });
      at = s.at + s.fade; pose = s.to; from = s.id;
    }
    if (length > at) segments.push({ start: at, end: length, poseId: pose, switchId: from });
  }
  const markers: PoseMarker[] = r.switches.map(s => ({ id: s.id, at: s.at, label: s.fade > 0 ? `⤳ ${s.fade} f → ${poseNames(s.to)}` : `→ ${poseNames(s.to)}, cut` }));
  if (r.promoted && r.initial) markers.push({ id: r.promoted, at: r.startAt, label: `→ ${poseNames(r.initial)}, appears` });
  const reasons = { 'missing-pose': 'Pose missing; the switch is skipped', 'same-pose': 'Already showing this Pose', 'same-frame': 'Another switch on the same frame wins' };
  for (const k of r.skipped) {
    const s = avatar.poseSwitches.find(x => x.id === k.id)!;
    markers.push({ id: s.id, at: s.at, label: `→ ${poseNames(s.poseId)}`, error: reasons[k.reason] });
  }
  markers.sort((a, b) => a.at - b.at);
  return { segments, markers };
}

/** Item frames per Avatar for the overview's ticks (Motions, Expression starts, Pose switches). */
export function itemTicks(avatar: Avatar): number[] {
  return [...avatar.motions.map(m => m.at), ...avatar.expressions.map(e => e.start), ...avatar.poseSwitches.map(s => s.at)].sort((a, b) => a - b);
}

/**
 * Every frame where something starts or ends (↑/↓ jump between them), sorted, unique. Pose
 * switches count as the lane draws them: `switchesOf` gives the resolved ones (clamped fades,
 * skipped switches left out); without it every switch and its full fade counts.
 */
export function editPoints(episode: Pick<Episode, 'avatars' | 'overlays' | 'background'>, length: number, switchesOf?: (a: Avatar) => { at: number; fade: number }[]): number[] {
  const points = new Set<number>([0, length]);
  for (const a of episode.avatars) {
    for (const m of a.motions) points.add(m.at);
    for (const x of a.expressions) { points.add(x.start); points.add(x.end); }
    const switches = switchesOf ? switchesOf(a) : a.poseSwitches.map(s => ({ at: s.at, fade: s.transition === 'crossfade' ? s.fadeFrames : 0 }));
    for (const s of switches) { points.add(s.at); if (s.fade > 0) points.add(s.at + s.fade); }
    for (const r of a.muteMouth) { points.add(r.start); points.add(r.end); }
  }
  for (const c of [...episode.background, ...episode.overlays.flat()]) { points.add(c.start); points.add(c.end); }
  return [...points].filter(f => f >= 0).sort((a, b) => a - b);
}
/** The next edit point after `frame` (dir 1) or before it (dir −1); stays put at the ends. */
export function stepEditPoint(points: readonly number[], frame: number, dir: 1 | -1): number {
  if (dir > 0) return points.find(p => p > frame) ?? frame;
  for (let i = points.length - 1; i >= 0; i--) if (points[i] < frame) return points[i];
  return frame;
}

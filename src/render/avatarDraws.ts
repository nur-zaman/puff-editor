// The Avatars' part of a frame for the compositor (spec §6, §7), shared by the preview and the
// render so both draw the same thing: each visible Pose deformed for the frame, at its Layout.
import type { AvatarFrame } from '../avatar/runtime';
import type { Episode } from '../episode/types';
import { poseTransform, type AvatarDraw, type PoseDrawable } from './compositor';
import type { LoadedPose } from './poseDrawable';

export interface Align { anchor: [number, number]; scale: number }

/**
 * @param drawable the loaded Pose of an Avatar (null while loading or missing: not drawn)
 * @param align    Pose alignment by `characterId/poseId`
 * @param scale    output px per Episode px (the preview draws at its panel's size)
 */
export function avatarDraws(episode: Episode, frames: ReadonlyMap<string, AvatarFrame>, drawable: (avatarId: string, characterId: string, poseId: string) => LoadedPose | null,
  align: Readonly<Record<string, Align>>, width: number, height: number, scale = 1): AvatarDraw[] {
  return episode.avatars.map(a => {
    const frame = frames.get(a.id);
    return {
      poses: (frame?.visible ?? []).flatMap(v => {
        const d = drawable(a.id, a.characterId, v.poseId);
        const al = align[`${a.characterId}/${v.poseId}`];
        if (!d || !al || !frame) return [];
        d.update(frame.P, v);
        const layout = { x: a.layout.x * scale, y: a.layout.y * scale, scale: a.layout.scale * scale, flip: a.layout.flip };
        return [{ drawable: d as PoseDrawable, transform: poseTransform(al, layout, width, height), weight: v.weight }];
      }),
    };
  });
}

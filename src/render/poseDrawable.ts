// A Pose instance drawn by the compositor: its built layers in the shared WebGL2 context, deformed
// each frame from the Avatar runtime's parameters and that Pose's own physics.
import { createRenderer } from '../engine/renderer.js';
import { createRig } from '../engine/rig.js';
import { loadPoseInstance } from '../engine/poseInstance.js';
import type { Rig } from '../rig/types';
import type { PoseFrame } from '../avatar/runtime';
import type { PoseDrawable } from './compositor';

export interface LoadedPose extends PoseDrawable {
  rig: Rig;
  engine: ReturnType<typeof createRig>;
  size: { width: number; height: number };
  hasSprites: boolean;
  /** Deforms the meshes for this frame (call before draw). */
  update(P: Record<string, number>, frame: Pick<PoseFrame, 'phys' | 'chains' | 'sprite'>): void;
  destroy(): void;
}

/** @param asset URL of one of the Pose's built files (`layers.json`, `base.png`, `sprites/…`). */
export async function loadPoseDrawable(gl: WebGL2RenderingContext, rig: Rig, asset: (name: string, build?: string) => string): Promise<LoadedPose> {
  const engine = createRig(rig);
  const { Drawable, buildGrid } = createRenderer(engine, rig);
  const drawable = new Drawable(gl);
  const pose = await loadPoseInstance(drawable, rig, engine, asset, buildGrid);
  let state: unknown = null;
  return {
    rig, engine, size: { width: pose.IMG.w, height: pose.IMG.h }, hasSprites: pose.hasSprites(),
    update(P, frame) { pose.deform(P, frame.phys, frame.sprite, frame.chains); state = pose.drawState(P); },
    draw(scale, offset) { if (state) drawable.drawLayers(state, scale, offset); },
    destroy() { drawable.destroy(); },
  };
}

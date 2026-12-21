// Pose compatibility (spec §6): any Pose that loads is usable; the Library only warns about
// differences that show across a switch, mainly missing mouth or eye sprites.
export interface PoseInfo { id: string; name: string; status: { built: boolean; draft: boolean; rigged: boolean; hasSource: boolean; sprites: string[] } }

const has = (sprites: string[], prefix: string) => sprites.some(s => s.startsWith(prefix));

/** Warnings per Pose id, comparing each Pose with the initial (first) Pose. */
export function compatibilityWarnings(poses: PoseInfo[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const initial = poses[0];
  for (const pose of poses) {
    const w: string[] = [];
    if (!pose.status.hasSource) w.push('No source image.');
    else if (!pose.status.built) w.push(pose.status.draft ? 'Not rigged yet: ask the agent to rig it, then build it.' : 'Not built yet: it cannot be shown in an Episode.');
    if (initial && pose !== initial && pose.status.built && initial.status.built) {
      for (const [prefix, what] of [['mouth_', 'mouth'], ['eyes_', 'eye']] as const) {
        const mine = has(pose.status.sprites, prefix), theirs = has(initial.status.sprites, prefix);
        if (theirs && !mine) w.push(`No drawn ${what} sprites, but ${initial.name} has them: the ${what} changes style across a switch.`);
        if (mine && !theirs) w.push(`Has drawn ${what} sprites, but ${initial.name} does not: the ${what} changes style across a switch.`);
      }
    }
    out[pose.id] = w;
  }
  return out;
}

/** Pose alignment (spec §6): pose pixel q is drawn at L + (q − anchor) × scale × view. */
export interface Align { anchor: [number, number]; scale: number }
export function dragAnchor(align: Align, dx: number, dy: number, view: number): Align {
  const k = align.scale * view;
  return { anchor: [align.anchor[0] - dx / k, align.anchor[1] - dy / k], scale: align.scale };
}

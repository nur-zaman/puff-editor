// A new Pose's draft rig: tools/new-project.py's skeleton, in TypeScript so the server can make
// one without Python. Regions are placeholders and the eye polygons are empty: the agent guide
// (docs/agent-guide.md) fills them in before the first build.
export interface DraftTemplate { mesh: unknown; view: Record<string, unknown> }

export function draftRig(w: number, h: number, template: DraftTemplate) {
  const ellipse = (x: number, y: number, rx: number, ry: number) => ({ cx: w * x, cy: h * y, rx: w * rx, ry: h * ry });
  const face: Record<string, Record<string, unknown>> = {};
  for (const name of ['nose', 'mouth', 'eyeA', 'eyeB', 'earL', 'earR', 'brow', 'jaw']) face[name] = ellipse(0.5, 0.35, 0.04, 0.03);
  for (const part of ['brow', 'jaw']) face[part].band = [h * 0.4, h * 0.45];
  // engine defaults are kept, but not the example illustration's gaze origin
  const { gazeCenter: _unused, ...view } = template.view;
  void _unused;
  return {
    version: 1,
    image: { width: w, height: h },
    head: { ...ellipse(0.5, 0.3, 0.3, 0.3), shiftX: 0, shiftY: 0, pivotX: w / 2, pivotY: h * 0.55, maxRoll: 0.15, weightBand: [h * 0.5, h * 0.65], turnBand: [h * 0.5, h * 0.7] },
    body: { pivotX: w / 2, pivotY: h, maxRoll: 0.035, breathBand: [h * 0.6, h], rollBand: [h * 0.5, h], chest: ellipse(0.5, 0.75, 0.3, 0.25), shoulders: [] },
    face,
    eyes: [{ opening: [], roi: [] }, { opening: [], roi: [] }],
    mouth: { cx: w / 2, cy: h * 0.45, angle: 0, halfLen: w * 0.04, bow: 0, area: { ...ellipse(0.5, 0.45, 0.06, 0.03), angle: 0 } },
    cheeks: [[w * 0.4, h * 0.4], [w * 0.6, h * 0.4]],
    mesh: template.mesh,
    view,
  };
}

/** Width and height of a PNG from its IHDR chunk, or null when the bytes are not a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((b, i) => bytes[i] !== b)) return null;
  if (String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16), height = view.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

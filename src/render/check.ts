// Compositor check page (dev only, /dev/compositor.html): renders a two-Avatar frame with the real
// engine and reports pixel checks, the MSAA comparison (§13.3) and per-frame cost (§13.2).
import sample from 'virtual:sample-rig';
import { parseRig } from '../rig/validate';
import { buildBehaviorPlan } from '../behavior/plan';
import { createAvatarRuntime, type PoseRig } from '../avatar/runtime';
import type { Avatar } from '../episode/types';
import { createCompositor, poseTransform, type AvatarDraw, type CompositeMode, type Compositor, type FrameLayers } from './compositor';
import { loadPoseDrawable, type LoadedPose } from './poseDrawable';

const W = 1920, H = 1080, LEN = 600;
const rig = parseRig(sample);
const asset = (name: string, build?: string) => `/miko-qipao/built/${name}${build === undefined ? '' : `?b=${build}`}`;

function avatar(id: string, seed: number, x: number, flip: boolean, switches: Avatar['poseSwitches']): Avatar {
  return { id, characterId: 'miko', initialPoseId: 'standing', seed, idleMotions: true, listeningReactions: true,
    speaker: { media: '', volumeDb: 0 }, layout: { x, y: H, scale: 0.62, flip }, motions: [], expressions: [], poseSwitches: switches, muteMouth: [] };
}

function background() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgb(200,40,40)'; g.fillRect(0, 0, 64, 32);
  g.fillStyle = 'rgb(40,40,200)'; g.fillRect(0, 32, 64, 32);
  return c;
}

async function setup(canvas: HTMLCanvasElement, msaa: number) {
  const comp = createCompositor(canvas, { width: W, height: H, msaa });
  const poseRig = (): PoseRig => ({ rig, engine: undefined as never, gazeCenter: rig.view?.gazeCenter ?? [rig.head.cx, rig.head.cy], sprites: true });
  // two Avatars; the second crossfades between two Poses (same art, different alignment)
  const avatars = [avatar('a1', 1, 600, false, []), avatar('a2', 2, 1340, true, [{ id: 's', at: 30, poseId: 'leaning', transition: 'crossfade', fadeFrames: 30 }])];
  const loaded = new Map<string, LoadedPose>();
  for (const key of ['a1/standing', 'a2/standing', 'a2/leaning']) loaded.set(key, await loadPoseDrawable(comp.gl, rig, asset));
  const align = (poseId: string) => poseId === 'leaning'
    ? { anchor: [loaded.get('a2/leaning')!.size.width * 0.42, loaded.get('a2/leaning')!.size.height] as [number, number], scale: 0.9 }
    : { anchor: [loaded.get('a1/standing')!.size.width / 2, loaded.get('a1/standing')!.size.height] as [number, number], scale: 1 };
  const runtimes = avatars.map(a => {
    const engines = new Map([['standing', { ...poseRig(), engine: loaded.get(`${a.id}/standing`)!.engine }], ...(a.id === 'a2' ? [['leaning', { ...poseRig(), engine: loaded.get('a2/leaning')!.engine }] as const] : [])]);
    const plan = buildBehaviorPlan({ seed: a.seed, behaviorOffsetFrames: 0, lengthFrames: LEN, idleMotions: true, listeningReactions: true, motions: [], expressions: [],
      poseSwitches: a.poseSwitches.map(s => s.at), talking: new Uint8Array(LEN), listening: new Uint8Array(LEN), otherTalkRun: new Uint32Array(LEN) });
    return { a, rt: createAvatarRuntime({ avatar: a, poses: engines, characterPoses: ['standing', 'leaning'], plan, mouth: null, talking: null, levels: null }) };
  });
  const bg = background();
  /** Steps every Avatar one frame and builds the frame's layers (weights can be overridden). */
  function stepFrame(weights?: [number, number]): FrameLayers {
    const draws: AvatarDraw[] = runtimes.map(({ a, rt }) => {
      const out = rt.step();
      return { poses: out.visible.map((v, i) => {
        const pose = loaded.get(`${a.id}/${v.poseId}`)!;
        pose.update(out.P, v);
        return { drawable: pose, transform: poseTransform(align(v.poseId), a.layout, W, H), weight: weights && out.visible.length === 2 ? weights[i] : v.weight };
      }) };
    });
    return { background: [{ source: bg, x: 0, y: 0, w: W, h: H }], behind: [], avatars: draws, above: [], cutaways: [] };
  }
  /** Frees the loaded Poses, then the compositor. */
  const destroy = () => { for (const l of loaded.values()) l.destroy(); comp.destroy(); };
  return { comp, stepFrame, runtimes, destroy };
}

const show = (canvas: HTMLCanvasElement, bytes: Uint8Array) => {
  canvas.width = W; canvas.height = H;
  canvas.getContext('2d')!.putImageData(new ImageData(Uint8ClampedArray.from(bytes), W, H), 0, 0);
};
const px = (b: Uint8Array, x: number, y: number) => Array.from(b.subarray((y * W + x) * 4, (y * W + x) * 4 + 4));

async function render(comp: Compositor, layers: FrameLayers, mode: CompositeMode, withBackground = true) {
  comp.drawFrame(withBackground ? layers : { ...layers, background: [] }, mode);
  return comp.readback(mode);
}

export async function runCheck() {
  const gpu = document.createElement('canvas'), out = document.getElementById('out') as HTMLCanvasElement;
  const results: Record<string, unknown> = {};
  const { comp, stepFrame, runtimes, destroy } = await setup(gpu, 0);
  for (const { rt } of runtimes) rt.simulateTo(44);
  const layers = stepFrame();                 // frame 44: a2 is mid-crossfade (t = 0.5 at frame 45)
  results.crossfadeWeights = layers.avatars[1].poses.map(p => +p.weight.toFixed(3));
  const mp4 = await render(comp, layers, 'mp4');
  show(out, mp4);
  results.mp4 = { topLeft: px(mp4, 4, 4), bottomLeft: px(mp4, 4, H - 4), length: mp4.length };
  const alpha = await render(comp, layers, 'alpha');
  results.alpha = { topLeft: px(alpha, 4, 4), bottomLeft: px(alpha, 4, H - 4) };
  // straight alpha: the premultiplied MP4 render over black equals straight colour × alpha
  const black = await render(comp, layers, 'mp4', false);
  let checked = 0, worst = 0, covered = 0;
  for (let i = 0; i < W * H; i++) {
    const a = alpha[i * 4 + 3];
    if (a > 0) covered++;
    if (a < 24 || a > 232) continue;
    checked++;
    for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(alpha[i * 4 + c] * a / 255 - black[i * 4 + c]));
  }
  results.straightAlpha = { checked, worstError: +worst.toFixed(2), coveredPixels: covered };
  // three readbacks in flight, each followed at once by a different frame: every one returns its own frame
  comp.drawFrame(layers, 'mp4'); const r1 = comp.readback('mp4');
  comp.drawFrame(layers, 'alpha'); const r2 = comp.readback('alpha');
  comp.drawFrame(layers, 'mp4'); const r3 = comp.readback('mp4');
  comp.drawFrame(layers, 'alpha');
  results.inFlight = (await Promise.all([r1, r2, r3])).map(b => px(b, 4, 4));
  // an Avatar whose only Pose has weight 0 draws nothing
  comp.drawFrame({ ...layers, avatars: [{ poses: [{ ...layers.avatars[0].poses[0], weight: 0 }] }] }, 'alpha');
  results.zeroWeightCovered = (await comp.readback('alpha')).reduce((n, v, i) => n + (i % 4 === 3 && v > 0 ? 1 : 0), 0);
  // destroying one Pose of a context leaves the others' shared programs alive
  (await loadPoseDrawable(comp.gl, rig, asset)).destroy();
  const again = await render(comp, layers, 'mp4');
  results.afterDestroyMatches = again.every((v, k) => v === mp4[k]);
  // the crossfade is mix(A, B, t) of whole premultiplied Poses
  const frameAt = async (w: [number, number]) => { comp.drawFrame({ ...layers, background: [], avatars: [{ poses: layers.avatars[1].poses.map((p, i) => ({ ...p, weight: w[i] })) }] }, 'mp4'); return comp.readback('mp4'); };
  const p0 = await frameAt([1, 0]), p1 = await frameAt([0, 1]), ph = await frameAt([0.5, 0.5]);
  let mixErr = 0, mixPixels = 0;
  for (let i = 0; i < p0.length; i++) { if (p0[i] === p1[i]) continue; mixPixels++; mixErr = Math.max(mixErr, Math.abs(ph[i] - (p0[i] + p1[i]) / 2)); }
  results.crossfadeMix = { differingChannels: mixPixels, worstError: mixErr };
  // §13.3: the same frame with 4× MSAA targets
  const msaaCanvas = document.createElement('canvas');
  const m = await setup(msaaCanvas, 4);
  for (const { rt } of m.runtimes) rt.simulateTo(44);
  const msaa = await render(m.comp, m.stepFrame(), 'mp4');
  let diffSum = 0, over8 = 0, maxDiff = 0;
  for (let i = 0; i < msaa.length; i += 4) for (let c = 0; c < 3; c++) {
    const d = Math.abs(msaa[i + c] - mp4[i + c]); diffSum += d; maxDiff = Math.max(maxDiff, d); if (d > 8) over8++;
  }
  results.msaa = { samples: m.comp.samples, meanAbsDiff: +(diffSum / (W * H * 3)).toFixed(4), channelsOver8: over8, maxDiff };
  (window as unknown as Record<string, unknown>).__msaa = msaa;
  (window as unknown as Record<string, unknown>).__nomsaa = mp4;
  m.destroy();
  // §13.2: per-frame cost at 1080p, two Avatars (simulate + deform + draw + 8 MB readback)
  const frames = 90;
  let sim = 0, draw = 0, read = 0;
  for (let i = 0; i < frames; i++) {
    const t0 = performance.now();
    const l = stepFrame();
    const t1 = performance.now();
    comp.drawFrame(l, 'mp4');
    const t2 = performance.now();
    await comp.readback('mp4');
    const t3 = performance.now();
    sim += t1 - t0; draw += t2 - t1; read += t3 - t2;
  }
  // pipelined: the next frame is drawn while the previous readback is in flight
  const p0t = performance.now();
  let inflight: Promise<Uint8Array> | null = null;
  for (let i = 0; i < frames; i++) { comp.drawFrame(stepFrame(), 'mp4'); const r = comp.readback('mp4'); if (inflight) await inflight; inflight = r; }
  await inflight;
  const pipelined = (performance.now() - p0t) / frames;
  results.perFrameMs = { simulateAndDeform: +(sim / frames).toFixed(2), draw: +(draw / frames).toFixed(2), readback: +(read / frames).toFixed(2), sequentialTotal: +((sim + draw + read) / frames).toFixed(2), pipelinedTotal: +pipelined.toFixed(2), fps: +(1000 / pipelined).toFixed(1) };
  results.renderer = (() => { const ext = comp.gl.getExtension('WEBGL_debug_renderer_info'); return ext ? comp.gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown'; })();
  destroy();
  return results;
}

/** Shows the MSAA or plain render on the page (for screenshots). */
export function showRender(which: 'msaa' | 'nomsaa') {
  show(document.getElementById('out') as HTMLCanvasElement, (window as unknown as Record<string, Uint8Array>)[`__${which}`]);
}

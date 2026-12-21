// Mesh avatar engine: turns a pre-split single illustration (see public/avatar/miko-qipao/) into a
// 2D mesh avatar animated on a WebGL2 canvas. No UI and no framework: the app drives it
// through the small API returned by createMeshAvatar().
import { createRig } from './rig.js';
import { createRenderer } from './renderer.js';
import { loadPoseInstance } from './poseInstance.js';
import { createAvatarSimulation } from './simulation.js';
import { MOTIONS, IDLE_MOTIONS } from './motions.js';

/** @param {HTMLCanvasElement} canvas
 * @param {import('./index').MeshAvatarOptions} options */
export async function createMeshAvatarImpl(canvas, options) {
  const rig = options.rig;
  const engine = createRig(rig);
  const { Renderer, buildGrid } = createRenderer(engine, rig);
  const base = (options.assetsBase ?? '/miko-qipao/built/').replace(/\/?$/, '/');
  const asset = (name, build) => {
    if (options.assets) {
      if (!options.assets[name]) throw new Error(`Missing project asset: ${name}`);
      return options.assets[name];
    }
    return `${base}${name}${build === undefined ? '' : `?b=${build}`}`;
  };
  // The source image is cut flat at its top edge (crown and right bun). A negative top margin
  // keeps the top ~88px (7%) above the canvas, which the layout puts at the top of the panel:
  // the cut stays off screen even at the deepest head tilt.
  const R = new Renderer(canvas, { padTop: options.padTop ?? rig.view.padTop, padSide: options.padSide ?? rig.view.padSide, fit: options.fit });
  const pose = await loadPoseInstance(R, rig, engine, asset, buildGrid);

  const sim = createAvatarSimulation(rig, engine, { seed: options.seed, sprites: pose.hasSprites(), preserveMouthForm: options.preserveMouthForm });
  const { motion, physics } = sim;
  const listeners = new Set();
  motion.onMotion = id => { for (const fn of listeners) fn(id); };

  // One fixed step of the simulation: parameters, physics and sprite frame state. With `draw`
  // false nothing is deformed or drawn (simulate-only stepping for checkpoints and seeking).
  function step(dt, draw = true) {
    const { P, phys, sprite } = sim.step(dt);
    if (!draw) return;
    pose.deform(P, phys, sprite, physics.chains);
    drawFrame(P);
  }
  const drawFrame = P => R.draw(pose.drawState(P));

  // `manual: true` runs no animation loop: the caller advances time with advance()
  // (offline video rendering, one call per frame)
  // The interactive rig-editor preview runs on display time; Episodes never use this loop.
  let raf = 0, last = performance.now(), destroyed = false;
  const frame = now => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    step(dt);
    raf = requestAnimationFrame(frame);
  };
  if (!options.manual) raf = requestAnimationFrame(frame);

  const motionList = [
    ...Object.entries(MOTIONS).map(([id, m]) => ({ id, label: m.label, idle: false })),
    ...Object.entries(IDLE_MOTIONS).map(([id, m]) => ({ id, label: m.label, idle: true })),
  ];

  return {
    motions: motionList,
    setParameters(values, weight = 1) { sim.setParameters(values, weight); },
    getParameters() { return sim.getParameters(); },
    /** 0..1 loudness of the voice being played (e.g. normalised RMS). */
    setVoiceLevel(v) { motion.setVoiceLevel(v); },
    /** true while TTS audio is playing: idle motions pause and the head nods along. */
    setSpeaking(on) { motion.setSpeaking(on); },
    /** AITuber OnAir emotion tag: happy / sad / angry / surprised / relaxed / neutral (or null). */
    setEmotion(tag, opts) { motion.setEmotion(tag, opts); },
    /** How much the head moves with the voice while speaking (1 = default, calmer below). */
    setTalkGain(g) { motion.talkGain = Math.max(0, Number(g) || 0); },
    /** Play a motion or idle motion by id (see `motions`). */
    play(id) { if (motion.hasMotion(id)) motion.playMotion(id); },
    /** Move the mouth through the vowels of kana text (no audio; for previews). */
    speakKana(text, options) { motion.speakKana(String(text ?? ''), options); },
    holdMouth(vowel) { motion.holdMouth(vowel); },
    stopLipSync() { motion.stopLipSync(); },
    getLipSyncState() { return motion.getLipSyncState(); },
    setAutoIdle(on) { motion.autoIdle = !!on; },
    setAutoMotion(on) { motion.autoMotion = !!on; },
    /** Hair / tassel sway multiplier (1 = default). */
    setSwayGain(g) { physics.gain = g; },
    /** Called with the motion id when a motion starts and with null when it ends. */
    onMotion(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** Advance the simulation by `sec` in fixed steps of 1/fps and draw the last one. */
    advance(sec, fps = 60) {
      if (destroyed) return;
      if (sec === 0) { step(0); return; }
      const n = Math.round(sec * fps);
      for (let i = 0; i < n; i++) step(1 / fps, i === n - 1);
    },
    /** Step `frames` fixed steps of 1/fps without deforming or drawing. */
    simulate(frames, fps = 30) {
      if (destroyed) return;
      for (let i = 0; i < frames; i++) step(1 / fps, false);
    },
    /** Snapshot of everything that evolves over time (brain, physics, sprite frames). */
    getState() { return sim.getState(); },
    setState(state) { sim.setState(state); },
    /** Update motion and lip sync without drawing a hidden preview. */
    advanceParameters(sec) { if (!destroyed) sim.updateParameters(sec); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(raf);
      listeners.clear();
      R.destroy();
      // the GL context is not lost on purpose: the canvas may already be reused by a new
      // instance (React StrictMode mounts twice) and a canvas only ever has one context
    },
  };
}

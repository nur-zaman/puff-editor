// Headless avatar simulation: the brain (Motion), the Pose's physics and the sprite frame state.
// It needs no DOM, canvas or images, so the checkpoint worker runs exactly the code the drawing
// engine runs (createMeshAvatar wraps this and only adds deforming and drawing).
import { createPhysics } from './physics.js';
import { createSpriteModule } from './sprites.js';
import { Motion } from './motion.js';

/**
 * @param {import('../rig/types').Rig} rig  parsed rig
 * @param {ReturnType<import('./rig.js').createRig>} engine  createRig(rig)
 * @param {{ seed?: number, sprites?: boolean, preserveMouthForm?: boolean }} [options]
 */
export function createAvatarSimulation(rig, engine, options = {}) {
  const { Physics } = createPhysics(engine, rig);
  const motion = new Motion(rig.view.gazeCenter ?? [rig.head.cx, rig.head.cy], { seed: options.seed ?? 1 });
  const physics = new Physics();
  const spriteState = options.sprites ? createSpriteModule(engine, rig).createSpriteState() : null;
  let parameters = {}, parameterWeight = 1, lastParameters = {};

  function updateParameters(dt) {
    const P = { ...motion.update(dt) };
    for (const [key, value] of Object.entries(parameters)) P[key] = parameterWeight === 1 ? value : (P[key] ?? 0) + (value - (P[key] ?? 0)) * parameterWeight;
    // Speech owns the mouth while active; explicit pose sliders still own all other parameters.
    if (motion.lipOpen !== null) {
      P.mouthOpen = motion.P.mouthOpen;
      if (!options.preserveMouthForm || parameters.mouthForm === undefined) P.mouthForm = motion.P.mouthForm;
    }
    lastParameters = P;
    return P;
  }

  return {
    motion, physics,
    get spritesEnabled() { return spriteState !== null; },
    /** One fixed step: returns parameters P, physics output and the sprite frame (or null). */
    step(dt) {
      const P = updateParameters(dt);
      const phys = physics.step(P, dt);
      const sprite = spriteState ? spriteState.step(P, dt) : null;
      return { P, phys, sprite };
    },
    updateParameters,
    setParameters(values, weight = 1) { parameters = { ...values }; parameterWeight = Math.min(1, Math.max(0, Number(weight) || 0)); },
    getParameters() { return { ...lastParameters }; },
    /** Snapshot of everything that evolves over time, structured-cloneable. */
    getState() {
      return { motion: motion.getState(), physics: physics.getState(), sprites: spriteState?.getState() ?? null,
        parameters: { ...parameters }, parameterWeight, lastParameters: { ...lastParameters } };
    },
    setState(state) {
      motion.setState(state.motion); physics.setState(state.physics);
      spriteState?.setState(state.sprites);
      parameters = { ...state.parameters }; parameterWeight = state.parameterWeight; lastParameters = { ...state.lastParameters };
    },
  };
}

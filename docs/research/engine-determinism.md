# Can the engine step deterministically offline?

Research for issue #2, part of map #1. Source: upstream mesh-avatar-studio at
`E:\Projects\mesh-studio`, commit `0d1ecf0`. Paths below are relative to that repo.
Line numbers are for that commit.

## Answer

**Yes, with small changes.** At a fixed 1/30 s step the engine is deterministic, except for
`Math.random`. All of the randomness is in `src/engine/motion.js`. I seeded `Math.random`
and stepped the upstream `Motion` + `Physics` for 3,600 frames (2 min, with a speaking
section) twice. The runs were **bit-identical**. Without seeding, two runs split apart at
frame 43.

The engine already has an offline mode: `manual: true` plus `advance(1/30, 30)` runs
exactly one 1/30 s tick per call, with no rAF and no wall clock.

**Seeking can't be done exactly as the code stands.** All the state depends on the path
taken to reach it: springs, physics, RNG draw order and scheduled timers. It has to be
simulated forward. Recommendations:

1. **Rendering:** simulate every Avatar from frame 0 at a fixed `dt = 1/30` with a
   seeded per-Avatar RNG. That cost is fine: 30 min = 54,000 frames of motion + physics
   (no drawing) took **~3.6 s** per Avatar in Node.
2. **Preview seek:** keep **state checkpoints** (snapshots of Motion + Physics + sprite
   state + RNG state, taken every few seconds) while simulating. To seek, restore the
   nearest checkpoint at or before t and step forward. That gives the same frames as the
   render. When the timeline changes at time t, throw away the checkpoints after t.
3. If an approximate seek is ever acceptable (e.g. during fast scrubbing), physics needs
   **~7 s of warm-up** to come within 0.01 px. The slow tassel pendulum sets that figure.
   Motion springs need ~2.2 s. This only works if `physics.time` is set to t; otherwise
   the wind phase is wrong forever (see Seeking).

The preview must also step at 1/30 s. Every smoother uses `exp(-dt*k)` or Euler with `dt`,
so a 60 fps preview would not match a 30 fps render.

## What drives time today

| Thing | Where | Deterministic at fixed dt? | Change needed |
|---|---|---|---|
| rAF loop with `performance.now()` deltas, clamped to 0.05 s | `src/engine/createMeshAvatar.js:201-208` | No (wall clock) | Always create with `manual: true` (`createMeshAvatar.js:199-200,208`). |
| `advance(sec, fps)` runs `Math.round(sec*fps)` ticks of `1/fps` | `createMeshAvatar.js:241-245` | Yes | Call `advance(1/30, 30)` once per frame. Better: add a `step()` that takes a frame index. |
| `advanceParameters(sec)`: one motion update with the whole `sec` as dt, **no physics** | `createMeshAvatar.js:247` | Yes, but not the same as ticking | Don't use it for seeking. Add a "simulate without drawing" tick that runs motion + physics but skips deformation and `R.draw`. |
| Upstream callers feed wall-clock dt | `src/live/avatar-view.ts:23,26`, `src/editor/Preview.tsx:87` | No | App code only; Puff doesn't copy this pattern. |

`tick(dt)` (`createMeshAvatar.js:155-197`) runs `motion.update`, then `physics.step`, then
mesh deformation, then `sprites.update`, then `R.draw`. Nothing else in the engine reads a
clock. Only `motion.js` and `createMeshAvatar.js:201` match `Math.random|performance.now|Date.now`.

## Sources of nondeterminism and what to change

### 1. `Math.random` (all in `motion.js`)

| Use | Line | Change |
|---|---|---|
| Vowel picked per syllable in voice-level lip sync | `motion.js:176-177` | Puff uses Rhubarb visemes, so don't use this path (see 5). If it stays, use the seeded RNG. |
| Breath period re-rolled each cycle (3.2-4.6 s) | `motion.js:195` | Seeded RNG |
| Which random idle motion or reaction plays | `motion.js:205` (`playRandom`) | Seeded RNG |
| Blink interval (1.8-6 s) and double blink (18%) | `motion.js:221` | Seeded RNG |
| Glance target and next glance time | `motion.js:246-249` | Seeded RNG |
| Next chin-tap time | `motion.js:254` | Seeded RNG |
| Next reaction and next idle-motion time | `motion.js:270,274` | Seeded RNG |

Fix: give `Motion` its own RNG (e.g. mulberry32, seeded per Avatar from Episode seed +
Avatar id) in place of the global `Math.random`. The global must not be monkey-patched,
because several Avatars and the UI share it. An RNG's state is a single integer, so it can
be snapshotted.

Draws happen in an order that depends on the path. For example, a glance draws 1 or 3
values depending on `r < 0.45` (`motion.js:246-248`), and a talk turn pushes
`nextIdle`/`nextAuto` (`motion.js:257-259`). So the RNG state at time t is only known by
replaying everything before t. A sturdier option for Puff: **generate idle event
timelines up front** from the seed (blink times, glance times and targets, breath periods,
idle-motion picks). Then the events at time t are a lookup, and editing a Listening
reaction or Motion marker doesn't move every later blink.

### 2. Already deterministic, and a pure function of t

- Idle wander: `fbm` value noise of `t` with fixed seeds (`motion.js:18-24`, used at
  `motion.js:237-243,263-264`). This is a hash of `sin`, with no state.
- Motion keyframe tracks: `sampleTrack(keys, t)`, a cubic Hermite (`src/engine/motions.js:346-358`).
- Hair/bun/tassel wind: sines of `physics.time` (`src/engine/physics.js:85,107,152`).

These cost nothing to seek. The only catch is that their clocks (`motion.t`, `physics.time`)
are float sums of `dt` (`motion.js:228`, `physics.js:171`). They are deterministic but drift
slightly from `frame/30`. For a seekable design, derive `t = frame / 30` instead of
accumulating it.

### 3. Spring and exponential smoothing (deterministic at fixed dt, but depends on dt and on history)

- Parameter springs, semi-implicit Euler: `motion.js:326-344`, with constants in `motion.js:54-59`.
  The softest are `bodyAngleZ` [12, 0.9] and `bodyAngleX` [14, 0.9], which decay at about
  3.1 /s. At dt = 1/30 the stiffest spring (gaze, 260 → ω·dt ≈ 0.54) is stable.
- Expression blend `1 - exp(-9 dt)`: `motion.js:319-323`.
- Talk nod: `motion.js:261`. Mouth attack/release: `motion.js:162,169,185`.
- Sprite eye cross-fade over `EYE_FADE_SEC = 0.06` (`src/engine/sprites.js:45,131-134`) and
  mouth-shape hysteresis through `lastShape` (`sprites.js:97,154-155`).

None of these are random. They matter for two reasons: (a) the **preview must use the same
dt (1/30)** as the render, and (b) they are state that a seek has to restore or warm up.

### 4. Hair physics (`physics.js`)

- Substeps: `sub = ceil(dt / (1/240))`, `h = min(dt, 0.05) / sub` (`physics.js:69-70`).
  At dt = 1/30 that is exactly 8 substeps of 1/240 s, so it is already a fixed-substep
  integrator when dt is fixed. A quirk: for dt > 0.05, `h` is capped but `this.time += dt`
  (`physics.js:171`) is not, so time is lost. This can't happen at 1/30.
- Strands: 4-node spring chains, damping `c = 7·1.6·√1.7 ≈ 14.6` (`physics.js:21,29,89-93`).
- Buns: k = 260, c = 11 (`physics.js:38,111-116`).
- Tassels: two-joint pendulum, **0.7 Hz, ζ = 0.22** (`physics.js:34,154-161`). The decay rate
  is ζω ≈ 0.97 /s, the slowest state in the engine. It is driven by knot acceleration,
  low-passed with `1 - exp(-6 dt)` and finite-differenced with dt (`physics.js:143-147`), so it
  needs a constant dt.
- First-step lazy init: `st.p`, `s.p`, `ch.st` are set from the first frame's targets
  (`physics.js:77,110,140`). A fresh `Physics` is "at rest at whatever pose it first sees".

### 5. Lip sync input

The voice-level path (`setSpeaking` / `setVoiceLevel` → `speechMouth`, `motion.js:105-115,167-188`)
picks vowels at random and is driven by audio loudness. Puff's lip sync is Rhubarb visemes,
so feed mouth shapes per frame (e.g. through `setParameters({mouthOpen, mouthForm})`,
`createMeshAvatar.js:146,217`). Leave `motion.lipOpen` null: when it isn't null, motion
overrides the mouth (`createMeshAvatar.js:148-151`). Mouth-shape picking in the sprites still
has hysteresis (`sprites.js:154-155`), which is deterministic.

Listening reactions in Puff would use `setSpeaking`/`setVoiceLevel` for nodding
(`motion.js:257-265`). If so, the voice level has to be computed from the Speaker track at
the frame time, not from a live analyser.

### 6. GPU output

`R.draw` clears the canvas every frame (`src/engine/renderer.js:283-284`) and keeps no state
between frames. Pixels are a pure function of the mesh positions and uniforms. The context
uses MSAA (`antialias: true`, `renderer.js:204`) and `highp` in the main shader
(`renderer.js:16`). The same machine, browser and driver should give the same pixels.
**Bit-identical pixels across different GPUs/drivers are not guaranteed.** I didn't test
this; it only matters if renders are compared across machines.

JS `Math.sin/exp/pow` precision depends on the implementation in the spec. A single
browser/Node build gives the same results run to run (confirmed by the bit-identical test).

## Seeking

**Exact seek to an arbitrary t without simulating isn't possible** with the current code.
The state at t includes:

- `Motion`: `cur`/`vel` springs, `exprMix`, `blink`, `gaze`, `tap`, `breathPhase/Period`,
  `play`, `nextAuto/nextIdle/lastAuto`, `talkNod`, mouth smoothers, `t` (`motion.js:63-98`
  plus lazily added fields at `motion.js:194,261`).
- `Physics`: strand/bun/tassel positions and velocities, smoothed knot accel, `time`
  (`physics.js:42-59,140`).
- Sprite closure state: `eyeState`, `lastShape` (`sprites.js:97-98`).
- The RNG state, which depends on every earlier draw.

All of it is plain numbers and arrays, so it can be snapshotted. The sprite state and
`parameters`/`lastParameters` live in closures (`createMeshAvatar.js:142`), so Puff's copy
needs a small refactor to expose `getState()/setState()`.

**Measured warm-up** (`miko-qipao` sample rig, dt = 1/30). For physics, the same
parameter stream was fed to a physics run from 0 and to a fresh `Physics` started at
10/30/50 s **with `time` set to match**:

| Max position difference stays below | after warm-up of |
|---|---|
| 0.5 px | 2.4-3.4 s |
| 0.1 px | 3.8-4.9 s |
| 0.01 px | 6.1-7.2 s |
| 1e-6 px | 15.6-16.6 s |

Without aligning `physics.time` the difference **never** settles (the wind phase is wrong forever).

Motion springs (identical RNG stream, angles/gaze pushed off by +10 position and +20 velocity):
below 0.1 after 1.7 s, below 0.01 after 2.2 s, below 1e-6 after 4.6 s.

So approximate seeking needs about **7 s of warm-up** for sub-pixel agreement. Even then it
is never bit-identical to a render from 0, and it still needs the RNG/timer state at t.
Checkpoints avoid both problems.

## Cost

In Node 24, 54,000 frames (30 min at 30 fps) of `Motion.update` + `Physics.step` for one
Avatar, without deformation or drawing, took **~3.6 s**. Resimulating from 0 is fine for
render; for interactive seeking, use checkpoints (e.g. every 2 s: at most 60 steps, under 5 ms,
to reach any frame).

## Changes for Puff's copy of the engine

1. Per-Avatar seeded RNG injected into `Motion`, replacing all 12 `Math.random` calls.
2. Remove the rAF loop, or never use it. Expose `step(frame)` with a fixed dt = 1/30 and
   time derived from the frame index (`t = frame/30` for `motion.t` and `physics.time`).
3. A `simulate(frame)` that runs motion + physics + sprite state without deforming or drawing,
   and a `render()` that deforms and draws the current state.
4. `getState()/setState()` covering Motion, Physics, sprite closures and the RNG, for checkpoints.
5. Optional: precomputed idle event timelines from the seed, so timeline edits don't shift
   every later blink or glance.
6. Mouth from Rhubarb visemes through parameters; don't use the random-vowel voice path.

## Method

The figures above come from a Node script (`node --experimental-strip-types`). It imports the
upstream `src/rig/validate.ts`, `src/engine/rig.js`, `physics.js` and `motion.js` read-only,
the same way `tests/regression.test.ts:16,170` and `tests/lip-sync.test.ts:6` do. It replaces
`Math.random` with mulberry32 inside the script only. Then it:
(a) compares two seeded 3,600-frame runs bit for bit (with a speaking section from frame 600);
(b) compares two unseeded runs;
(c) times 54,000 frames;
(d) feeds one recorded parameter stream to a physics run from 0 and to a fresh physics run
started at 10/30/50 s, and records when the max difference stays under each threshold;
(e) does the same for perturbed Motion springs.

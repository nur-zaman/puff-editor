# Can several avatars and pose crossfades render in one frame?

Research ticket: [#3](https://github.com/nur-zaman/puff-editor/issues/3) (part of map #1). Engine read: upstream mesh-studio `src/engine/` (one-time copy source, see ADR 0001). Line numbers refer to `E:\Projects\mesh-studio\src\engine\*` as of this research.

## Answer

**Yes, and the cost is moderate.** Use **one WebGL2 context per output frame**: an offscreen canvas or framebuffer of exactly 1920x1080 (or 1080x1920). Load every Avatar's Poses into that one context as separate instances. Then:

- **Normal frames:** each Avatar is drawn straight into the frame, back to front. Position, scale and flip go into the vertex transform the shader already has (`uScale`/`uOffset`).
- **Pose crossfade:** render each of the two Poses into its own offscreen texture (a framebuffer object), then composite them with one full-frame quad: `mix(A, B, t)` on premultiplied colour. Lowering the alpha of each layer is **not** a correct crossfade, because the avatar's own layers would show through one another (details below).
- **Alpha export:** works. Clear to `(0,0,0,0)` and read back with `readPixels(RGBA, UNSIGNED_BYTE)`, which every WebGL implementation must accept. The bytes come back **premultiplied** and **bottom-up**, so they must be un-premultiplied and flipped before they go to ffmpeg.
- **Several canvases composited in 2D: reject.** Chromium allows only 16 live WebGL contexts per page (8 on Android) and silently loses the oldest when more are made. Textures can't be shared between contexts, and each canvas costs an extra copy per frame.

GPU memory is small. One Pose is about **8.5 MB** of textures, so 4 Avatars x 3 Poses is about 100 MB. Each full-frame 1080p RGBA8 render target adds **8.3 MB**. Texture size limits aren't a concern: the frame and assets are well under the 4096 that effectively every system supports.

**Code changes needed** (details in section 5): split the `Renderer` into a shared *context* and per-avatar *instances*; remove the per-draw `clear` and `resize`-from-the-DOM; add a per-instance transform; split simulation from drawing in `tick()`; add a render-target/compositor module. Seeded randomness is also needed for repeatable renders, but that belongs to ticket #2.

## 1. How the engine is built today (one avatar = one canvas = one context)

| Fact | Source |
|---|---|
| `createMeshAvatar(canvas, options)` takes a canvas; the public API has no way to pass a shared context or a transform. | `index.ts:37-42`, `index.ts:5-14` |
| The `Renderer` constructor calls `canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: true, alpha: true, preserveDrawingBuffer: true })`, so each avatar owns a context. | `renderer.js:201-206` |
| Each `Renderer` compiles its own two shader programs. | `renderer.js:207-208` |
| Blending is premultiplied: `blendFunc(ONE, ONE_MINUS_SRC_ALPHA)`; textures are uploaded with `UNPACK_PREMULTIPLY_ALPHA_WEBGL`; the fragment shader outputs `c * uAlpha`. | `renderer.js:210-211`, `renderer.js:217`, `renderer.js:122` |
| `draw()` always calls `resize()` (reads `canvas.clientWidth` and `window.devicePixelRatio`, fits the image to the canvas), sets the viewport to the whole canvas and **clears it to transparent**. A second avatar drawn this way would wipe out the first. | `renderer.js:279-284`, `renderer.js:267-277` |
| The image-to-clip transform is just `uScale` / `uOffset` in the vertex shader. | `renderer.js:9-13`, `renderer.js:287` |
| Per-rig uniforms (eye curves, mouth, cheeks) are set on every `draw()`, so several rigs can share one program as long as each sets its uniforms before drawing. | `renderer.js:288-296` |
| No depth test and no face culling. Only `BLEND` is enabled, so a negative x-scale (flip) needs no winding change. | `renderer.js:210` (the only `gl.enable` in the engine) |
| Layers are drawn in insertion order (back to front). Each one has its own `alpha` (used for eye parts, sprite fades). | `renderer.js:299-302`, `createMeshAvatar.js:170`, `sprites.js:141,161` |
| `tick(dt)` does motion, physics, CPU mesh deformation **and** `R.draw()` in one call. `advance(sec, fps)` runs `round(sec*fps)` ticks. `manual: true` disables the rAF loop. | `createMeshAvatar.js:155-197`, `:241-245`, `:199-208` |
| `destroy()` frees textures, buffers and programs but deliberately does not lose the context. | `createMeshAvatar.js:248-256`, `renderer.js:255-265` |
| Images and JSON are cached at module level by URL (`imageCache`, `jsonCache`), so two instances of one Pose decode the PNGs once, but each instance uploads its own GPU textures. | `createMeshAvatar.js:13-29` |
| Idle behaviour uses `Math.random()` (blinks, breathing period, gaze, idle-motion choice). | `motion.js:176,195,205,221,246-249,254,270,274` |

Both upstream callers (`src/editor/Preview.tsx:43`, `src/live/avatar-view.ts:16`) create one avatar per canvas and already use `manual: true`.

## 2. Options compared

### A. One shared context, several avatar instances (recommended base)
- Textures, buffers and programs all live in one context. Drawing N avatars is N passes through `drawLayer()` with different uniforms and VAOs.
- The engine doesn't touch the default framebuffer directly (only `clear` and `viewport`), so the same code can draw into a framebuffer object for offline rendering.
- **Limit:** without an intermediate target this can't make a correct crossfade. See B.

### B. Render to an offscreen texture, then composite (needed for crossfades only)
- During a Pose switch crossfade, draw Pose A into texture `TA` and Pose B into `TB` (both cleared to transparent, same transform), then draw a quad with `out = mix(TA, TB, t)`. Because both are premultiplied, `mix` is a correct dissolve: where both are opaque the result stays opaque, and where only one is present it fades linearly.
- **Why not just set the alpha of each layer to `1-t` and `t`?** The engine multiplies each layer by `uAlpha` and blends with `ONE, ONE_MINUS_SRC_ALPHA` (`renderer.js:122`, `:211`). At 50% alpha, a front layer such as the hand or tassels (`createMeshAvatar.js:127-135`) would let the base layer behind it show through. The avatar would look like stacked semi-transparent cut-outs, not one image fading. Rendering to a texture first makes each Pose a single flat image, so it fades as a whole.
- WebGL2 framebuffer objects with `RGBA8` textures are core features. `blitFramebuffer` resolves a multisampled renderbuffer into a single-sampled one ("the samples corresponding to each pixel location in the source are converted to a single sample", [WebGL 2.0 spec, blitFramebuffer, citing ES 3.0.6 §4.3.3](https://registry.khronos.org/webgl/specs/latest/2.0/)). So MSAA is possible in a framebuffer object if needed.
- MSAA probably matters little here. `buildGrid` keeps only cells containing alpha > 3, plus a 2 px margin (`renderer.js:181-188`), so mesh edges mostly fall on transparent texels and the visible outline comes from texture filtering, not triangle edges. This should be checked visually on the first prototype.
- The same targets also cover any later "whole avatar opacity" need, e.g. fading an Avatar in or out.

### C. Several canvases, composited in 2D (reject)
- Every canvas has its own WebGL context, and WebGL objects can't be used across contexts (passing a buffer "generated by a different `WebGLRenderingContext`" raises `INVALID_OPERATION`, [WebGL 1.0 spec, Buffer objects](https://registry.khronos.org/webgl/specs/latest/1.0/)). Each Avatar therefore pays for its own textures and shader compiles, and a crossfade needs a second canvas.
- **Hard limit:** Chromium sets `max_active_webgl_contexts = 16u` (Android: `8u`) and `max_active_webgl_contexts_on_worker = 4u` ([content/renderer/webgraphicscontext3d_provider_impl.cc](https://github.com/chromium/chromium/blob/main/content/renderer/webgraphicscontext3d_provider_impl.cc)). Past that limit it prints "WARNING: Too many active WebGL contexts. Oldest context will be lost." and drops the oldest one ([webgl_rendering_context_base.cc](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/modules/webgl/webgl_rendering_context_base.cc)). The editor UI will also hold contexts of its own (rig-editor preview, timeline preview), so this budget runs out quickly and the failure is silent.
- Compositing needs `drawImage(webglCanvas)` per avatar per frame. This depends on `preserveDrawingBuffer: true` (already set, `renderer.js:204`). The WebGL spec makes reads from the drawing buffer after it has been presented undefined without that flag ([WebGL 1.0 spec, The Drawing Buffer](https://registry.khronos.org/webgl/specs/latest/1.0/)).

## 3. GPU memory and texture limits

**Per Pose (measured on `projects/my-avatar/built/`):**
- `base.png` 1086x1448 RGBA8 = 6.29 MB. Mipmaps are generated for every layer (`renderer.js:219-220`) and add about 1/3 ([MDN, WebGL best practices](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices): "about 33% overhead"), so **about 8.4 MB**.
- The 8 eye layers (59-93 px wide), 6 eye sprites and 4 mouth sprites (about 90x45 to 93x86) add up to roughly 0.2 MB with mipmaps.
- `hairmask.png` is loaded but only read on the CPU (`createMeshAvatar.js:83-84`), never uploaded.
- Vertex buffers are a few hundred KB at most (grid meshes, `renderer.js:165-196`).
- **About 8.5-9 MB of GPU memory per loaded Pose.** For example, 4 Avatars x 3 Poses ≈ 100-110 MB.

**Render targets:** a 1920x1080 RGBA8 target is 8.29 MB. A 4x MSAA renderbuffer would be about 33 MB. A crossfade needs 2 extra targets; up to 2 Avatars crossfading at once needs 4. Targets can be reused within a frame, or sized to the avatar's bounding box instead of the full frame.

**CPU memory per Pose:** the decoded `Image`s plus the per-layer `Uint8Array` alpha masks (`createMeshAvatar.js:31-41`; 1.5 MB for the base) and the full-size hair mask.

**Limits:** WebGL gives no portable way to ask how much VRAM is available ("WebGL doesn't offer APIs to query the maximum amount of video memory", MDN best practices). In practice "effectively all systems support at least" `MAX_TEXTURE_SIZE: 4096`, `MAX_RENDERBUFFER_SIZE: 4096`, `MAX_VIEWPORT_DIMS: [4096,4096]`, `MAX_TEXTURE_IMAGE_UNITS: 8` (same MDN page). A 1920x1080 frame, a 1080x1920 frame and the 1086x1448 base texture are all well inside these. The shader uses one sampler (`renderer.js:18`), so texture units aren't a concern.

**Uniform budget:** the fragment shader declares `uEyeTop[48]` + `uEyeBot[48]` floats plus a few vec4s (`renderer.js:19-29`). This already runs today, it doesn't grow with the number of avatars, and uniforms are per program, not per scene.

## 4. Reading back with a transparent background (Alpha export)

- **Format:** `readPixels` with `RGBA` / `UNSIGNED_BYTE` is one of the two combinations every implementation must accept. The other is whatever `IMPLEMENTATION_COLOR_READ_FORMAT`/`TYPE` reports ([WebGL 1.0 spec, Read Operations](https://registry.khronos.org/webgl/specs/latest/1.0/); WebGL2 inherits it).
- **Transparency:** the engine already clears to `(0,0,0,0)` (`renderer.js:283-284`) and creates its context with `alpha: true`. A framebuffer-object render target keeps alpha on its own. For an Alpha export the background track and overlays are simply not drawn.
- **Premultiplied data:** every pixel the engine writes is premultiplied (premultiplied upload `renderer.js:217`, `ONE, ONE_MINUS_SRC_ALPHA` blending `renderer.js:211`). The WebGL spec says that with `premultipliedAlpha: true` "the page compositor will assume the drawing buffer contains colors with premultiplied alpha" ([WebGL 1.0 spec, context creation parameters](https://registry.khronos.org/webgl/specs/latest/1.0/)). `readPixels` returns those bytes unchanged, so before handing straight-alpha `rgba` to ffmpeg, divide RGB by A (on the CPU, or in a last shader pass into the readback target). 8-bit precision is lost at very low alpha, but only on near-invisible pixels.
- **Orientation:** `readPixels` coordinates start "from the lower left corner" ([MDN readPixels](https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/readPixels)). Rows come back bottom-up. Either flip the Y axis of the final composite pass or flip on the ffmpeg side (`vflip`).
- **Cost:** a 1080p frame is 8.29 MB. Plain `readPixels` to CPU memory means "finish + round-trip". MDN recommends reading into a `PIXEL_PACK_BUFFER` and fetching it asynchronously with fences ([MDN best practices, async data readback](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices)). For a 30-minute Episode (54,000 frames at 30 fps) that is about 450 GB of raw RGBA going through the pipe. That is fine for streaming, but it should be streamed, not buffered.

## 5. Code changes needed (in our copy of the engine)

1. **Split `Renderer` into a context and instances** (`renderer.js:198-358`). A `RenderContext` owns `gl`, the two compiled programs and the blend state, created once from a canvas (`renderer.js:204-211`). An `AvatarDrawable` owns the layers, textures and VAOs (`addLayer`, `texture`, `destroy`) and draws into whatever framebuffer is bound.
2. **Remove the implicit `resize()` / `viewport` / `clear` from `draw()`** (`renderer.js:281-284`). The frame compositor sets the viewport and clears once per frame (or once per target). `resize()` reads `clientWidth` and `devicePixelRatio` (`renderer.js:268-270`), which have no meaning offline. Keep that logic only for the interactive rig-editor preview.
3. **Per-instance transform.** Compute `uScale`/`uOffset` (`renderer.js:274-275`, `:287`) from the Avatar's Layout (position, scale, flip) and the output size instead of fit-to-canvas. Flip = negate x-scale; this is safe because culling is off (`renderer.js:210`). The `padTop`/`padSide`/`fit` options (`renderer.js:201-203`) become irrelevant for Episode rendering.
4. **Separate simulation from drawing in `createMeshAvatar`** (`createMeshAvatar.js:155-197`). `tick(dt)` should update parameters, physics and meshes, and a separate `draw(target, transform)` should issue GL calls. A crossfade then simulates both Poses with the same parameters (all Poses share parameter ids, per `CONTEXT.md`) and draws each into its own target. `advanceParameters` (`:247`) shows half of this split already exists.
5. **Constructor takes a context, not a canvas** (`index.ts:37-42`, `createMeshAvatar.js:63`, `:89`). Asset loading can stay as it is; the module caches stay valid inside one context.
6. **New compositor module:** a pool of RGBA8 render targets, a full-screen-quad program for `mix(A,B,t)` (and later backgrounds and overlays if they're drawn in GL), and the readback path (un-premultiply, flip, optional PBO async).
7. **Determinism** (owned by #2): replace `Math.random()` in `motion.js` (lines above) with a seeded RNG per Avatar instance, and step with a fixed `dt = 1/30` via `advance(1/30, 30)` (`createMeshAvatar.js:241-245`). For a crossfade, both Pose instances must follow the same motion state. Simplest is one `Motion` driving both, which suggests `Motion`/`Physics` should be per *Avatar*, not per *Pose* instance.

## 6. Not verified / open

- Whether ProRes 4444 via ffmpeg (`prores_ks`) and DaVinci Resolve expect **straight or premultiplied** alpha. This is the ffmpeg/export side (#4 / #10), not checked here. The engine side can produce either.
- Whether MSAA in the framebuffer-object path visibly matters for these meshes (argued above that it mostly doesn't; needs a prototype screenshot).
- Physics and motion state during a crossfade: should the incoming Pose's physics (hair, tassels) be pre-warmed? That's a Pose-switch design question (#9).
- Where backgrounds and overlays (videos) get composited, in this GL context or in ffmpeg, is a render pipeline question (#10). Option A/B works either way.

// The one WebGL2 compositor shared by preview and render (spec §3, §6, §7). It draws a frame's
// layers into an offscreen scene target, then either presents it to the canvas (preview) or
// reads it back through a flip pass into double-buffered PBOs (render).
//
// Conventions: everything is premultiplied alpha. Clip-space y = +1 is the picture's top.
// Pose px are placed by Layout ∘ Pose alignment (poseTransform).

export interface Quad {
  /** Straight-alpha image, video frame or canvas. */
  source: TexImageSource;
  /** Output px box. */
  x: number; y: number; w: number; h: number;
  opacity?: number;
}
/** Draws one deformed Pose with a Pose-px → clip transform; it must not clear or set the viewport. */
export interface PoseDrawable { draw(scale: [number, number], offset: [number, number]): void }
export interface PoseDraw { drawable: PoseDrawable; transform: PoseTransform; weight: number }
/** One Avatar: one Pose, or two being crossfaded (weights are mix(A, B, t): 1 − t and t). */
export interface AvatarDraw { poses: PoseDraw[] }
export interface FrameLayers { background: Quad[]; behind: Quad[]; avatars: AvatarDraw[]; above: Quad[]; cutaways: Quad[] }
export type CompositeMode = 'mp4' | 'alpha';

export interface PoseTransform { scale: [number, number]; offset: [number, number] }
/**
 * Layout ∘ alignment as the shader's uScale/uOffset: the Pose's anchor lands on (layout.x, layout.y)
 * in output px, scaled by layout.scale × align.scale; flip mirrors around the anchor.
 */
export function poseTransform(align: { anchor: [number, number]; scale: number }, layout: { x: number; y: number; scale: number; flip: boolean }, width: number, height: number): PoseTransform {
  const s = layout.scale * align.scale, sx = layout.flip ? -s : s;
  const [ax, ay] = align.anchor;
  return {
    scale: [2 * sx / width, -2 * s / height],
    offset: [2 * (layout.x - sx * ax) / width - 1, 1 - 2 * (layout.y - s * ay) / height],
  };
}

const QUAD_VS = `#version 300 es
in vec2 aUnit; uniform vec4 uRect; uniform bool uFlipV; out vec2 vUv;
void main() {
  vUv = vec2(aUnit.x, uFlipV ? 1.0 - aUnit.y : aUnit.y);
  gl_Position = vec4(mix(uRect.xy, uRect.zw, aUnit), 0.0, 1.0);
}`;
const BLIT_FS = `#version 300 es
precision highp float; in vec2 vUv; out vec4 o;
uniform sampler2D uTex; uniform float uOpacity;
void main() { o = texture(uTex, vUv) * uOpacity; }`;
const MIX_FS = `#version 300 es
precision highp float; in vec2 vUv; out vec4 o;
uniform sampler2D uA; uniform sampler2D uB; uniform float uT;
void main() { o = mix(texture(uA, vUv), texture(uB, vUv), uT); }`;
const FINAL_FS = `#version 300 es
precision highp float; in vec2 vUv; out vec4 o;
uniform sampler2D uTex; uniform bool uStraight;
void main() {
  vec4 c = texture(uTex, vUv);
  // the Alpha export carries straight (un-premultiplied) alpha
  o = uStraight ? (c.a > 0.0 ? vec4(c.rgb / c.a, c.a) : vec4(0.0)) : c;
}`;

type GL = WebGL2RenderingContext;
function program(gl: GL, vs: string, fs: string) {
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    gl.attachShader(p, s); gl.deleteShader(s);
  }
  gl.bindAttribLocation(p, 0, 'aUnit');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
  const u = (name: string) => gl.getUniformLocation(p, name);
  return { p, u };
}

/** A render target: a texture to sample, plus (with MSAA) a multisampled renderbuffer resolved into it. */
function target(gl: GL, width: number, height: number, samples: number) {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
    gl.texParameteri(gl.TEXTURE_2D, k, v);
  const resolve = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, resolve);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  let draw = resolve, rb: WebGLRenderbuffer | null = null;
  if (samples > 0) {
    rb = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, width, height);
    draw = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, draw);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
  }
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Render target is incomplete.');
  return {
    tex, draw,
    /** After drawing: with MSAA, resolve the samples into the texture. */
    finish() {
      if (draw === resolve) return;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, draw);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolve);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    },
    destroy() { gl.deleteTexture(tex); gl.deleteFramebuffer(resolve); if (draw !== resolve) gl.deleteFramebuffer(draw); if (rb) gl.deleteRenderbuffer(rb); },
  };
}

/** Resolves on the next macrotask without timers or rAF (a MessageChannel hop). */
const yieldTask = () => new Promise<void>(resolve => { const ch = new MessageChannel(); ch.port1.onmessage = () => { ch.port1.close(); resolve(); }; ch.port2.postMessage(0); });

export function createCompositor(canvas: HTMLCanvasElement | OffscreenCanvas, size: { width: number; height: number; msaa?: number }) {
  let { width, height } = size;
  const msaa = size.msaa ?? 0;
  canvas.width = width; canvas.height = height;
  // on a dual-GPU machine, ask for the discrete GPU (#80); the browser may still pick another one
  const context = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: false, depth: false, stencil: false, powerPreference: 'high-performance' }) as GL | null;
  if (!context) throw new Error('WebGL2 is not available.');
  const gl: GL = context;
  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
  /** The GPU that draws (e.g. "ANGLE (Intel, Intel(R) Arc(TM) B580 Graphics … D3D11)"). */
  const gpu = String(gl.getParameter(debugInfo ? debugInfo.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? 'unknown');
  const samples = Math.min(msaa, gl.getParameter(gl.MAX_SAMPLES) as number);
  const blit = program(gl, QUAD_VS, BLIT_FS), mixer = program(gl, QUAD_VS, MIX_FS), final = program(gl, QUAD_VS, FINAL_FS);
  const unit = gl.createBuffer()!, vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, unit);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  let scene = target(gl, width, height, samples), poseA = target(gl, width, height, samples), poseB = target(gl, width, height, samples);
  let out = target(gl, width, height, 0);
  const quadTex = gl.createTexture()!;
  const pbos = [gl.createBuffer()!, gl.createBuffer()!];
  for (const b of pbos) { gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.bufferData(gl.PIXEL_PACK_BUFFER, width * height * 4, gl.STREAM_READ); }
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  interface Pending { fence: WebGLSync; resolve(b: Uint8Array): void; reject(e: unknown): void }
  const pending: (Pending | null)[] = [null, null];
  /** Copies a slot's PBO out and settles its promise; stalls only if the GPU isn't done yet. */
  function settle(slot: number) {
    const job = pending[slot];
    if (!job) return;
    pending[slot] = null;
    try {
      const bytes = new Uint8Array(width * height * 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbos[slot]);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, bytes);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      job.resolve(bytes);
    } catch (e) { job.reject(e); } finally { gl.deleteSync(job.fence); }
  }
  let nextPbo = 0;

  const fullScreen = [-1, -1, 1, 1] as const;
  function quadPass(prog: ReturnType<typeof program>, rect: readonly number[], flipV: boolean) {
    gl.useProgram(prog.p);
    gl.uniform4fv(prog.u('uRect'), rect);
    gl.uniform1i(prog.u('uFlipV'), flipV ? 1 : 0);
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  const begin = (fb: WebGLFramebuffer | null, w = width, h = height) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, w, h);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  };
  const clear = (r: number, g: number, b: number, a: number) => { gl.clearColor(r, g, b, a); gl.clear(gl.COLOR_BUFFER_BIT); };

  /**
   * Stills (ImageBitmaps) never change: each is uploaded once (premultiplying a 1080p image on
   * every frame cost ~100 ms). A texture not drawn for STILL_IDLE_FRAMES frames is deleted.
   */
  const stills = new Map<object, { tex: WebGLTexture; used: number }>();
  const STILL_IDLE_FRAMES = 150;
  let frameCount = 0;
  const upload = (source: TexImageSource) => {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };

  function drawQuad(q: Quad) {
    gl.activeTexture(gl.TEXTURE0);
    const still = typeof ImageBitmap !== 'undefined' && q.source instanceof ImageBitmap;
    if (still) {
      let entry = stills.get(q.source);
      if (!entry) {
        entry = { tex: gl.createTexture()!, used: frameCount };
        gl.bindTexture(gl.TEXTURE_2D, entry.tex);
        upload(q.source);
        stills.set(q.source, entry);
      }
      entry.used = frameCount;
      gl.bindTexture(gl.TEXTURE_2D, entry.tex);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, quadTex);
      upload(q.source);
    }
    gl.useProgram(blit.p);
    gl.uniform1i(blit.u('uTex'), 0);
    gl.uniform1f(blit.u('uOpacity'), q.opacity ?? 1);
    const x0 = 2 * q.x / width - 1, x1 = 2 * (q.x + q.w) / width - 1;
    const yTop = 1 - 2 * q.y / height, yBottom = 1 - 2 * (q.y + q.h) / height;
    // image row 0 (its top) goes to the box's top
    quadPass(blit, [x0, yTop, x1, yBottom], false);
  }

  function drawAvatar(a: AvatarDraw) {
    const visible = a.poses.filter(p => p.weight > 0);
    if (a.poses.length > 2) throw new Error('An Avatar draws at most two Poses (one crossfade).');
    if (!visible.length) return;
    if (a.poses.length === 1) {
      visible[0].drawable.draw(visible[0].transform.scale, visible[0].transform.offset);
      return;
    }
    // a crossfade: both Poses with their own transforms into premultiplied offscreen targets,
    // then mix(A, B, t) over the scene; per-layer alpha would let each Pose's layers show through
    const [A, B] = a.poses;
    for (const [pose, t] of [[A, poseA], [B, poseB]] as const) {
      begin(t.draw); clear(0, 0, 0, 0);
      if (pose) pose.drawable.draw(pose.transform.scale, pose.transform.offset);
      t.finish();
    }
    begin(scene.draw);
    gl.useProgram(mixer.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, poseA.tex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, poseB.tex);
    gl.uniform1i(mixer.u('uA'), 0); gl.uniform1i(mixer.u('uB'), 1);
    gl.uniform1f(mixer.u('uT'), B ? B.weight : 0);
    quadPass(mixer, fullScreen, false);
    gl.activeTexture(gl.TEXTURE0);
  }

  return {
    gl, samples, gpu,
    get width() { return width; },
    get height() { return height; },
    /** A new output size (the preview follows its panel): the targets are remade, Poses stay loaded. */
    resize(w: number, h: number) {
      if (w === width && h === height) return;
      for (const job of pending) if (job) { gl.deleteSync(job.fence); job.reject(new Error('Compositor resized.')); }
      pending.fill(null);
      for (const t of [scene, poseA, poseB, out]) t.destroy();
      width = w; height = h;
      canvas.width = w; canvas.height = h;
      scene = target(gl, w, h, samples); poseA = target(gl, w, h, samples); poseB = target(gl, w, h, samples);
      out = target(gl, w, h, 0);
      for (const b of pbos) { gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ); }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    },
    /**
     * Composites one frame into the scene target. MP4: Background → behind overlays → Avatars (in
     * order, later on top) → above overlays → cutaways, over opaque black. Alpha: Avatars only,
     * on a transparent clear.
     */
    drawFrame(layers: FrameLayers, mode: CompositeMode) {
      frameCount++;
      for (const [source, { tex, used }] of stills) if (frameCount - used > STILL_IDLE_FRAMES) { gl.deleteTexture(tex); stills.delete(source); }
      begin(scene.draw);
      if (mode === 'alpha') clear(0, 0, 0, 0); else clear(0, 0, 0, 1);
      if (mode === 'mp4') for (const q of [...layers.background, ...layers.behind]) drawQuad(q);
      for (const a of layers.avatars) { drawAvatar(a); begin(scene.draw); }
      if (mode === 'mp4') for (const q of [...layers.above, ...layers.cutaways]) drawQuad(q);
      scene.finish();
    },
    /** Preview: shows the scene on the canvas. */
    present() {
      begin(null, width, height); clear(0, 0, 0, 0);
      gl.disable(gl.BLEND);
      gl.useProgram(final.p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, scene.tex);
      gl.uniform1i(final.u('uTex'), 0); gl.uniform1i(final.u('uStraight'), 0);
      quadPass(final, fullScreen, false);
    },
    /**
     * Render: flip pass (rows come out top first) with straight alpha for Alpha, then an async
     * readPixels into one of two PBOs, guarded by a fence. Resolves with W×H×4 RGBA bytes.
     */
    /**
     * Reads the current scene back as top-first RGBA rows (straight alpha in Alpha mode). The
     * flip pass and readPixels are issued now, so the bytes are this call's frame even if the
     * caller draws the next frame before awaiting; only the copy out of the PBO waits on a fence.
     */
    readback(mode: CompositeMode): Promise<Uint8Array> {
      const slot = nextPbo; nextPbo = (nextPbo + 1) % 2;
      settle(slot);                     // a third frame in flight: finish the oldest first
      begin(out.draw); gl.disable(gl.BLEND); clear(0, 0, 0, 0);
      gl.useProgram(final.p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, scene.tex);
      gl.uniform1i(final.u('uTex'), 0); gl.uniform1i(final.u('uStraight'), mode === 'alpha' ? 1 : 0);
      quadPass(final, fullScreen, true);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, out.draw);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbos[slot]);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
      gl.flush();
      return new Promise<Uint8Array>((resolve, reject) => {
        const job: Pending = { fence, resolve, reject };
        pending[slot] = job;
        void (async () => {
          while (pending[slot] === job) {
            const status = gl.clientWaitSync(fence, 0, 0);
            if (status === gl.WAIT_FAILED) {
              pending[slot] = null; gl.deleteSync(fence);
              reject(new Error(gl.isContextLost() ? 'The WebGL context was lost.' : 'GPU readback failed.'));
              return;
            }
            if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) { settle(slot); return; }
            await yieldTask();
          }
        })();
      });
    },
    /** Frees the compositor's own GPU objects; loaded Poses are destroyed by their owner. */
    destroy() {
      for (const job of pending) if (job) { gl.deleteSync(job.fence); job.reject(new Error('Compositor destroyed.')); }
      pending.fill(null);
      for (const t of [scene, poseA, poseB, out]) t.destroy();
      gl.deleteTexture(quadTex);
      for (const { tex } of stills.values()) gl.deleteTexture(tex);
      stills.clear();
      for (const b of pbos) gl.deleteBuffer(b);
      gl.deleteBuffer(unit); gl.deleteVertexArray(vao);
      for (const p of [blit, mixer, final]) gl.deleteProgram(p.p);
    },
  };
}
export type Compositor = ReturnType<typeof createCompositor>;

// The preview (spec §9): the render's compositor at the panel's pixel size, always full quality.
// Seeks restore a checkpoint and step forward (at most 59 steps); playback steps every tick up to
// the clock and draws only the latest frame. A Web Worker fills the checkpoints.
import { StaleCheckpointError, type AvatarFrame, type AvatarRuntime } from '../avatar/runtime';
import { avatarDraws, type Align } from '../render/avatarDraws';
import { createCompositor, type Compositor, type Quad } from '../render/compositor';
import { loadPoseDrawable, type LoadedPose } from '../render/poseDrawable';
import { clipQuadsAt, type ClipQuads } from '../media/clipFrames';
import { createMediaPool, type MediaPool } from '../media/decoder';
import { CHECKPOINT_EVERY, CheckpointStore, checkpointValid, invalidation, type Cutoff } from '../scene/checkpoints';
import { poseKey, SceneSim, type AvatarState, type SceneSource } from '../scene/sim';
import type { FromWorker, ToWorker } from '../scene/checkpoint.worker';
import { avatarRect } from '../scene/layout';
import type { Box, Episode } from '../episode/types';

export type { Align };
export interface PreviewSource extends SceneSource {
  episodeId: string;
  /** Pose alignment by `characterId/poseId`. */
  align: Record<string, Align>;
  /** URL of a built file of a Pose. */
  asset: (characterId: string, poseId: string) => (name: string, build?: string) => string;
}
export interface PreviewStatus { simulating: boolean; dropping: boolean; error: string | null }

const EMPTY: ClipQuads = { background: [], behind: [], above: [], cutaways: [] };
/** Within this many frames ahead, a stepped runtime is moved forward instead of restored. */
const STEP_AHEAD = CHECKPOINT_EVERY;
/** Video clips are opened this far before they enter (§9). */
const PREROLL = 60;

export class Preview {
  private comp: Compositor;
  private worker: Worker;
  private store = new CheckpointStore<AvatarState>();
  private generation = new Map<string, number>();
  /**
   * Per Avatar, each invalidation (by the generation it started) and its frame: a checkpoint the
   * worker sent before handling it is still valid at or before that frame (unless it was 0).
   */
  private cutoffs = new Map<string, Cutoff[]>();
  private destroyed = false;
  private sim: SceneSim | null = null;
  /** The runtime drawing each Avatar: the sim's own, or (playing, after an edit) the old one. */
  private driving = new Map<string, AvatarRuntime>();
  /** Edited Avatars that swap to the sim's runtime at the next refilled checkpoint boundary. */
  private pending = new Set<string>();
  private source: PreviewSource | null = null;
  /** A Layout or Overlay box being dragged: drawn without touching the simulation (spec §8). */
  private override: Episode | null = null;
  /** What is drawn: the source's Episode, or the one with a drag in progress. */
  private get scene(): Episode | null { return this.override ?? this.source?.episode ?? null; }
  private drawables = new Map<string, Promise<LoadedPose | null>>();
  private loaded = new Map<string, LoadedPose>();
  private pool: MediaPool | null = null;
  private clips: ClipQuads = EMPTY;
  private clipFrame = -1;
  private clipsBusy = false;
  private waiting: { frame: number; resolve(ok: boolean): void } | null = null;
  private drawn = -1;
  /** The frame shown while paused (redrawn when Poses load or the source changes). */
  private shown = -1;
  private playing = false;
  /** Frames stepped but not drawn, with when (ms), over the last second. */
  private dropped: { at: number; n: number }[] = [];
  private status: PreviewStatus = { simulating: false, dropping: false, error: null };
  private size = { width: 1, height: 1 };

  constructor(private canvas: HTMLCanvasElement, private onStatus: (s: PreviewStatus) => void) {
    this.comp = createCompositor(canvas, { width: 1, height: 1 });
    this.worker = new Worker(new URL('../scene/checkpoint.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.fromWorker(e.data);
  }

  private setStatus(patch: Partial<PreviewStatus>) {
    const next = { ...this.status, ...patch };
    if (next.simulating === this.status.simulating && next.dropping === this.status.dropping && next.error === this.status.error) return;
    this.status = next;
    this.onStatus(next);
  }

  private fromWorker(m: FromWorker) {
    if (this.destroyed) return;
    if (m.type === 'error') { this.setStatus({ error: `Simulation failed: ${m.message}` }); return; }
    if (m.type !== 'checkpoint') return;
    // a checkpoint made before a later invalidation is kept when that invalidation spared its frame
    if (!checkpointValid(this.cutoffs.get(m.avatarId) ?? [], m.generation, m.frame)) return;
    this.store.put(m.avatarId, m.frame, m.state as AvatarState);
    if (this.waiting) void this.show(this.waiting.frame).then(ok => { if (ok && this.waiting) { this.waiting.resolve(true); this.waiting = null; } });
  }

  /** Every checkpoint frame the worker has sent for an Avatar so far (the e2e reads it). */
  front(avatarId: string) { return this.store.front(avatarId); }

  /** The panel's pixel size (DPR-aware); the compositor matches it. */
  resize(width: number, height: number) {
    width = Math.max(1, Math.round(width)); height = Math.max(1, Math.round(height));
    if (width === this.size.width && height === this.size.height) return;
    this.size = { width, height };
    this.comp.resize(width, height);
    this.drawn = -1;
    // resizing clears the canvas: show the paused frame again
    if (!this.playing && this.shown >= 0) void this.show(this.shown);
  }

  /** A new Episode, Characters or caches: diffs per Avatar and drops only invalid checkpoints. */
  setSource(source: PreviewSource, poseReloads: ReadonlySet<string> = new Set()) {
    const previous = this.source;
    const invalid = previous ? invalidation(previous.episode, source.episode) : new Map(source.episode.avatars.map(a => [a.id, 0]));
    for (const a of source.episode.avatars) {
      const used = [a.initialPoseId, ...a.poseSwitches.map(s => s.poseId)];
      if (used.some(p => poseReloads.has(poseKey(a.characterId, p))) || previous?.caches !== source.caches) invalid.set(a.id, 0);
    }
    let sim: SceneSim;
    try { sim = SceneSim.next(this.sim, source, invalid); }
    catch (e) { this.setStatus({ error: `The Episode could not be simulated: ${e instanceof Error ? e.message : e}` }); return; }
    if (this.status.error?.startsWith('The Episode could not be simulated')) this.setStatus({ error: null });
    for (const [id, from] of invalid) {
      if (from <= 0) this.store.forget(id); else this.store.drop(id, from);
      const generation = (this.generation.get(id) ?? 0) + 1;
      this.generation.set(id, generation);
      this.cutoffs.set(id, [...(this.cutoffs.get(id) ?? []).slice(-15), { generation, from }]);
    }
    if (poseReloads.size) for (const key of [...this.drawables.keys()]) if ([...poseReloads].some(k => key.endsWith(`|${k}`))) this.unload(key);
    this.source = source;
    const driving = new Map<string, AvatarRuntime>();
    for (const [id, rt] of sim.runtimes) {
      const old = this.driving.get(id);
      // an edited Avatar (now, or still waiting from an earlier edit) plays on its old runtime
      // until the next refilled checkpoint boundary
      if (old && (invalid.has(id) || this.pending.has(id))) { driving.set(id, old); this.pending.add(id); }
      else { driving.set(id, rt); this.pending.delete(id); }
    }
    this.driving = driving;
    this.sim = sim;
    if (!this.pool) this.pool = createMediaPool(source.episodeId);
    this.clipFrame = -1;
    this.drawn = -1;
    if (!this.playing && this.shown >= 0) void this.showWhenReady(this.shown);
    const message: ToWorker = { type: 'source', source: { episode: source.episode, caches: source.caches, poses: source.poses, characterPoses: source.characterPoses }, invalidated: [...invalid] };
    this.worker.postMessage(message);
  }

  /** Paused or scrubbing: an edited Avatar swaps to its new runtime at once. */
  private current(id: string): AvatarRuntime {
    const rt = this.sim!.runtimes.get(id)!;
    if (this.pending.delete(id)) this.driving.set(id, rt);
    return rt;
  }

  private drawable(avatarId: string, characterId: string, poseId: string): LoadedPose | null {
    const key = `${avatarId}|${poseKey(characterId, poseId)}`;
    const ready = this.loaded.get(key);
    if (ready) return ready;
    if (!this.drawables.has(key)) {
      const src = this.source!, pose = src.poses[poseKey(characterId, poseId)];
      if (!pose) return null;
      const p = loadPoseDrawable(this.comp.gl, pose.rig, src.asset(characterId, poseId)).then(d => {
        if (this.destroyed || this.drawables.get(key) !== p) { d.destroy(); return null; }
        this.loaded.set(key, d);
        this.drawn = -1;
        if (!this.playing && this.shown >= 0) void this.show(this.shown);
        return d;
      }, e => { this.setStatus({ error: `Could not load Pose ${poseId}: ${e instanceof Error ? e.message : e}` }); return null; });
      this.drawables.set(key, p);
    }
    return null;
  }
  private unload(key: string) { this.loaded.get(key)?.destroy(); this.loaded.delete(key); this.drawables.delete(key); }
  /** Resolves when every Pose drawable needed so far has loaded. */
  async ready() { await Promise.all(this.drawables.values()); }

  /**
   * Shows the exact frame f (paused or scrubbing): per Avatar, restore the nearest checkpoint (or
   * keep stepping when it is close ahead) and step to f. False while the worker has yet to reach f.
   */
  async show(f: number): Promise<boolean> {
    if (this.destroyed) return true;
    this.shown = f;
    const token = ++this.showToken;
    // clips first: a runtime's frame output is valid only until its next step, so stepping and
    // drawing happen together, after the last await
    await this.fetchClips(f);
    const sim = this.sim;
    if (this.destroyed || token !== this.showToken || this.playing) return true;
    if (!sim) return false;
    // check every Avatar can reach f before stepping any
    const plan: [string, AvatarRuntime, AvatarState | null][] = [];
    for (const id of sim.runtimes.keys()) {
      const rt = this.current(id);
      if (rt.frame <= f && f - rt.frame < STEP_AHEAD) { plan.push([id, rt, null]); continue; }
      const c = this.store.nearest(id, f);
      if (!c || f - c.frame >= STEP_AHEAD) { this.setStatus({ simulating: true }); return false; }
      plan.push([id, rt, c.state]);
    }
    try {
      for (const [id, rt, state] of plan) {
        if (state && !this.restore(id, rt, state)) { this.setStatus({ simulating: true }); return false; }
        rt.simulateTo(f);
        this.out.set(id, rt.step());
      }
    } catch (e) { this.setStatus({ error: `Simulation failed: ${e instanceof Error ? e.message : e}` }); return true; }
    this.setStatus({ simulating: false });
    this.draw(this.out, f);
    return true;
  }
  private showToken = 0;
  /** Each Avatar's latest stepped frame (valid until its runtime steps again). */
  private out = new Map<string, AvatarFrame>();

  /** Restores a checkpoint; one made with other Poses is dropped (the worker refills it). */
  private restore(id: string, rt: AvatarRuntime, state: AvatarState): boolean {
    try { rt.setState(state); return true; }
    catch (e) { if (e instanceof StaleCheckpointError) { this.store.forget(id); return false; } throw e; }
  }

  /** Waits (with "Simulating…") until the worker has reached f, then shows it. */
  showWhenReady(f: number): Promise<boolean> {
    return this.show(f).then(ok => ok || new Promise<boolean>(resolve => {
      this.waiting?.resolve(false);
      this.waiting = { frame: f, resolve };
    }));
  }

  /**
   * Playback: steps every Avatar through every tick up to frame f and draws only the latest.
   * Motion stays exact; a frame that can't be drawn in time is dropped (and counted).
   */
  advance(f: number, rate = 1) {
    const sim = this.sim;
    if (this.destroyed || !sim) return;
    this.playing = true;
    this.showToken++;
    this.waiting?.resolve(false); this.waiting = null;
    let stepped = 0, missing = 0, fresh = 0;
    try {
      for (const id of sim.runtimes.keys()) {
        let rt = this.driving.get(id)!;
        if (rt.frame === f + 1 && this.out.has(id)) continue;          // already at f
        if (rt.frame > f + 1 || f - rt.frame > STEP_AHEAD) {
          // a jump (a seek during playback, a loop wrap, reverse play): restore like a seek
          const c = this.store.nearest(id, f);
          if (!c || f - c.frame >= STEP_AHEAD) { missing++; continue; }
          rt = this.current(id);
          if (!this.restore(id, rt, c.state)) { missing++; continue; }
        }
        let n = 0;
        while (rt.frame <= f) {
          // an edited Avatar swaps in at the first checkpoint boundary the worker has refilled
          if (this.pending.has(id) && rt.frame % CHECKPOINT_EVERY === 0) {
            const c = this.store.nearest(id, rt.frame);
            if (c && c.frame === rt.frame) { const next = this.current(id); if (this.restore(id, next, c.state)) rt = next; }
          }
          this.out.set(id, rt.step()); n++;
        }
        stepped = Math.max(stepped, n);
        if (n) fresh++;
      }
    } catch (e) { this.setStatus({ error: `Simulation failed: ${e instanceof Error ? e.message : e}` }); return; }
    // every tick stepped but not drawn is a dropped frame; at 4× and 8× skipping is by design
    const now = performance.now();
    if (Math.abs(rate) <= 2 && stepped > 1) this.dropped.push({ at: now, n: stepped - 1 });
    while (this.dropped.length && now - this.dropped[0].at > 1000) this.dropped.shift();
    this.setStatus({ dropping: this.dropped.reduce((a, d) => a + d.n, 0) >= 3, simulating: missing > 0 });
    if (missing || !fresh) return;
    this.latest = f;
    if (!this.hasClips()) { this.draw(this.out, f); return; }
    // clips decode asynchronously: draw when this frame's clips are ready, with the Avatars as
    // they are then (their latest stepped frames); while a fetch is in flight, this frame is dropped
    if (this.clipsBusy) return;
    void this.fetchClips(f).then(() => { if (this.playing && !this.destroyed && this.latest !== null) this.draw(this.out, this.latest); });
  }
  private latest: number | null = null;

  /** Playback ended or paused: the dropping indicator resets. */
  stopped() { this.playing = false; this.latest = null; this.dropped = []; this.setStatus({ dropping: false }); }

  private hasClips() { const e = this.source?.episode; return !!e && (e.background.length > 0 || e.overlays.some(l => l.length > 0)); }

  /** The Background and Overlay quads at f (one fetch at a time: a decoder is sequential). */
  private async fetchClips(f: number) {
    let e = this.scene;
    if (!e || !this.pool || !this.hasClips()) { this.clips = EMPTY; return; }
    // open video decoders ~2 s before their clips enter
    for (const c of [...e.background, ...e.overlays.flat()]) if (c.start > f && c.start <= f + PREROLL && e.media[c.media]) void this.pool.get(c.id, c.media, e.media[c.media]).catch(() => undefined);
    while (this.clipsBusy) await new Promise(done => setTimeout(done, 5));
    this.clipsBusy = true;
    // waiters are released in any order: the latest drag draft is the one to fetch, not the one
    // current when this call began
    e = this.scene ?? e;
    try { this.clips = await clipQuadsAt(e, f, this.pool); this.clipFrame = f; } catch { this.clips = EMPTY; } finally { this.clipsBusy = false; }
  }

  private draw(frames: ReadonlyMap<string, AvatarFrame>, f: number) {
    if (this.destroyed) return;
    const src = this.source!, e = this.scene!;
    const s = this.size.width / e.width;
    const scale = (q: Quad): Quad => ({ ...q, x: q.x * s, y: q.y * s, w: q.w * s, h: q.h * s });
    const avatars = avatarDraws(e, frames, (id, c, p) => this.drawable(id, c, p), src.align, this.size.width, this.size.height, s);
    const c = this.clips;
    this.comp.drawFrame({ background: c.background.map(scale), behind: c.behind.map(scale), avatars, above: c.above.map(scale), cutaways: c.cutaways.map(scale) }, 'mp4');
    this.comp.present();
    this.drawn = f;
    this.canvas.dataset.frame = String(f);
    // the Layout handles follow paused draws (during playback they are hidden)
    if (!this.playing) for (const fn of this.drawListeners) fn();
  }

  get drawnFrame() { return this.drawn; }

  private drawListeners = new Set<() => void>();
  /** Called after each paused draw; returns the unsubscribe. */
  onDrawn(fn: () => void) { this.drawListeners.add(fn); return () => { this.drawListeners.delete(fn); }; }

  /**
   * Draws with these Layouts and Overlay boxes while a drag is in progress (null: the source's
   * again). Only drawing changes, so a paused frame redraws at once without simulating.
   */
  setDrawOverride(episode: Episode | null) {
    if (episode === this.override) return;
    this.override = episode;
    if (this.playing || this.drawn < 0) return;
    const f = this.drawn, token = this.showToken;
    void this.fetchClips(f).then(() => { if (!this.playing && !this.destroyed && token === this.showToken && this.drawn === f) this.draw(this.out, f); });
  }

  /** Where each Avatar's art is in Episode px (its strongest visible Pose; the initial one before any frame). */
  avatarRects(): { id: string; rect: Box }[] {
    const src = this.source, e = this.scene;
    if (!src || !e) return [];
    return e.avatars.flatMap(a => {
      const visible = this.out.get(a.id)?.visible ?? [];
      const poseId = visible.length ? visible.reduce((x, y) => y.weight > x.weight ? y : x).poseId : a.initialPoseId;
      const key = poseKey(a.characterId, poseId), rig = src.poses[key]?.rig, align = src.align[key];
      if (!rig || !align) return [];
      return [{ id: a.id, rect: avatarRect(a.layout, { width: rig.image.width, height: rig.image.height, anchor: align.anchor, alignScale: align.scale }) }];
    });
  }

  destroy() {
    this.destroyed = true;
    this.waiting?.resolve(false);
    this.worker.terminate();
    for (const d of this.loaded.values()) d.destroy();
    this.pool?.close();
    this.comp.destroy();
  }
}

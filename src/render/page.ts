// The /render page (spec §11): its own lean entry, open in its own tab. It works through the
// Workspace's render queue one job at a time and draws every frame with the real engine and the
// compositor. The loop waits only on decode, readback and POST promises: never rAF or timers.
import './page.css';
import type { AvatarFrame } from '../avatar/runtime';
import type { Episode } from '../episode/types';
import type { CharacterDetail } from '../library/api';
import { clipQuadsAt } from '../media/clipFrames';
import { createMediaPool } from '../media/decoder';
import { parseRig } from '../rig/validate';
import { SceneSim, type PoseSource } from '../scene/sim';
import type { SpeakerCache } from '../scene/derive';
import type { RenderJob } from '../server/render/jobs';
import { HEARTBEAT_MS, RENDER_RUNNER_LOCK, segments, TAKEN } from '../server/render/jobs';
import { loadCharacter, loadSpeakerCache } from '../timeline/data';
import { avatarDraws, type Align } from './avatarDraws';
import type { UploadReply, UploadRequest } from './upload.worker';
import { createCompositor } from './compositor';
import { loadPoseDrawable, type LoadedPose } from './poseDrawable';

/** Frames per POST (§11: about 4). */
const BATCH = 4;
const e = encodeURIComponent;

class Cancelled extends Error {}
const CONTEXT_LOST = 'The GPU context was lost (a graphics driver reset, or the GPU ran out of memory). Resume the job to continue from the last finished segment.';
const isContextLoss = (err: unknown) => err instanceof Error && /context was lost|context lost/i.test(err.message);
/**
 * A 409 saying the job isn't this tab's to run any more (cancelled, already resumed or discarded,
 * or held by a /render tab in another browser, #103): this run stops quietly.
 */
const stopped = (status: number, error: unknown) => status === 409 && (/^The job (was cancelled|is \w+)\.$/.test(String(error)) || error === TAKEN);
/** This tab, as a runner: the server lets only the runner that holds a job drive it (#103). */
const runner = crypto.randomUUID();
const RUNNER = { 'X-Render-Runner': runner };

// frame batches go through a worker (see upload.worker.ts)
const uploader = new Worker(new URL('./upload.worker.ts', import.meta.url), { type: 'module' });
const uploads = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
let uploadId = 0;
uploader.onmessage = (event: MessageEvent<UploadReply>) => {
  const { id, status, error } = event.data;
  const u = uploads.get(id);
  uploads.delete(id);
  if (!u) return;
  if (status >= 200 && status < 300) u.resolve();
  else if (stopped(status, error)) u.reject(new Cancelled(error));
  else u.reject(new Error(error ?? `upload failed (${status})`));
};
function upload(url: string, body: ArrayBuffer): Promise<void> {
  const id = ++uploadId;
  return new Promise((resolve, reject) => { uploads.set(id, { resolve, reject }); uploader.postMessage({ id, url, body, runner } satisfies UploadRequest, [body]); });
}
async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(path, { ...init, headers: { ...init.headers as Record<string, string>, ...RUNNER } });
  const data = await r.json().catch(() => ({}));
  if (stopped(r.status, data.error)) throw new Cancelled(data.error);
  if (!r.ok) throw new Error(data.error ?? `${r.status} ${r.statusText}`);
  return data as T;
}
const post = <T>(path: string, value: unknown = {}) => call<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });

// ---- the page ----
const root = document.getElementById('render')!;
root.innerHTML = `
  <h1>Render</h1>
  <p class="muted">Keep this tab open while it renders. Jobs are queued from the Episode editor.</p>
  <section class="current" aria-label="Current job">
    <h2 data-testid="render-title">Waiting for a render job…</h2>
    <p data-testid="render-phase" class="phase"></p>
    <progress data-testid="render-progress" max="1" value="0"></progress>
    <p data-testid="render-stats" class="stats muted"></p>
    <p data-testid="render-cost" class="stats muted"></p>
    <p data-testid="render-hardware" class="stats muted"></p>
    <div data-testid="render-warnings" class="warnings"></div>
    <div class="actions">
      <button type="button" data-action="cancel" disabled>Cancel</button>
    </div>
    <div data-testid="render-question" class="question" hidden></div>
  </section>
  <section aria-label="Queue"><h2>Queue</h2><ul data-testid="render-queue" class="queue"></ul></section>
  <section aria-label="Finished"><h2>Finished</h2><ul data-testid="render-done" class="done"></ul></section>`;
const $ = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const cancelButton = root.querySelector<HTMLButtonElement>('[data-action="cancel"]')!;
let current: RenderJob | null = null;
/** Rejects whatever the job is waiting on that no request would end (the changed-Poses question). */
let interrupt: ((err: Error) => void) | null = null;
cancelButton.onclick = () => {
  if (!current) return;
  void post(`/api/render/jobs/${current.id}/cancel`).catch(() => undefined);
  interrupt?.(new Cancelled('The job was cancelled.'));
};

function setPhase(text: string) { $('render-phase').textContent = text; }
function warn(text: string) { const p = document.createElement('p'); p.className = 'warning'; p.textContent = text; $('render-warnings').append(p); }
/** Asks a question with buttons; resolves with the chosen label. */
function ask(text: string, choices: string[]): Promise<string> {
  const box = $('render-question');
  box.hidden = false;
  box.replaceChildren(Object.assign(document.createElement('p'), { textContent: text }));
  return new Promise<string>((resolve, reject) => {
    interrupt = err => { box.hidden = true; reject(err); };
    for (const label of choices) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
      b.onclick = () => { box.hidden = true; resolve(label); };
      box.append(b);
    }
  }).finally(() => { interrupt = null; });
}

/** The queue list, with Resume and Discard for stopped jobs. */
async function showQueue() {
  const { jobs } = await call<{ jobs: Omit<RenderJob, 'snapshot'>[] }>('/api/render/jobs');
  const list = $('render-queue');
  list.replaceChildren(...jobs.map(j => {
    const li = document.createElement('li');
    li.dataset.state = j.state;
    li.textContent = `${j.episodeId} · ${j.kind === 'mp4' ? 'MP4' : 'Alpha'} · frames ${j.range.start}–${j.range.end} · ${j.state}${j.error ? ` (${j.error})` : ''} `;
    if (j.state === 'cancelled' || j.state === 'failed') {
      const resume = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Resume' });
      resume.onclick = () => void post(`/api/render/jobs/${j.id}/resume`).then(showQueue);
      li.append(resume);
    }
    if (j.state !== 'running') {
      const discard = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Discard' });
      discard.onclick = () => void call(`/api/render/jobs/${j.id}`, { method: 'DELETE' }).then(showQueue);
      li.append(discard);
    }
    return li;
  }));
}

// a job queued (or resumed) while idle wakes the loop; an event that comes while the loop is
// between asking and waiting is remembered, and a reconnect (events may have been missed) wakes it too
let wake: (() => void) | null = null, pending = false;
const poke = () => { pending = true; wake?.(); };
const events = new EventSource(`/api/events?runner=${runner}`);
// render events come with every batch of frames: refresh the list at most one at a time
let refreshing: Promise<void> | null = null, again = false;
const refresh = () => {
  if (refreshing) { again = true; return; }
  refreshing = showQueue().catch(() => undefined).finally(() => { refreshing = null; if (again) { again = false; refresh(); } });
};
events.addEventListener('render', event => {
  refresh(); poke();
  // cancelled from another tab or the editor while a question is open
  const data = JSON.parse((event as MessageEvent).data) as { id: string; state?: string; removed?: boolean };
  if (current && data.id === current.id && (data.state === 'cancelled' || data.removed)) interrupt?.(new Cancelled('The job was cancelled.'));
  if (busyDone && data.id === busyDone.id && (data.removed || (data.state && data.state !== 'running'))) busyDone.resolve();
});
/** While another browser's /render tab runs a job: ends this tab's wait when that job stops or finishes. */
let busyDone: { id: string; resolve: () => void } | null = null;
events.addEventListener('open', poke);

// ---- one job ----
interface Loaded { sim: SceneSim; align: Record<string, Align>; missing: string[] }

/** Loads the Avatars into `drawables` (the caller destroys them, also after a failure part-way). */
async function loadScene(job: RenderJob, gl: WebGL2RenderingContext, drawables: Map<string, LoadedPose>): Promise<Loaded> {
  const episode = job.snapshot;
  const caches: Record<string, SpeakerCache> = {};
  for (const a of episode.avatars) {
    const sha = episode.media[a.speaker.media]?.sha256;
    if (sha && !caches[sha]) caches[sha] = await loadSpeakerCache(job.episodeId, sha);
  }
  const characters: Record<string, CharacterDetail> = {};
  for (const id of new Set(episode.avatars.map(a => a.characterId))) { const c = await loadCharacter(id); if (c) characters[id] = c; }
  const poses: Record<string, PoseSource> = {}, align: Record<string, Align> = {}, characterPoses: Record<string, string[]> = {};
  const poseUrl = (c: string, p: string) => `/files/library/${e(c)}/poses/${e(p)}/`;
  for (const c of Object.values(characters)) {
    characterPoses[c.id] = c.poses.map(p => p.id);
    for (const p of c.poses) {
      align[`${c.id}/${p.id}`] = p.align;
      if (!c.poseStatus[p.id]?.built) continue;
      const r = await fetch(`${poseUrl(c.id, p.id)}rig.json`, { cache: 'no-store' });
      if (r.ok) poses[`${c.id}/${p.id}`] = { rig: parseRig(await r.json()), sprites: (c.poseStatus[p.id]?.sprites.length ?? 0) > 0 };
    }
  }
  const sim = new SceneSim({ episode, caches, poses, characterPoses });
  // one drawable per Avatar and Pose it uses (each deforms on its own); a Pose that can't draw
  // leaves its Avatar out of those frames, so it is reported
  const missing: string[] = [];
  for (const a of episode.avatars) {
    const rt = sim.runtimes.get(a.id)!;
    if (!characters[a.characterId]) { missing.push(`Avatar ${a.id}: Character ${a.characterId} is not in the Library; it is left out of the video.`); continue; }
    for (const poseId of new Set([a.initialPoseId, ...a.poseSwitches.map(w => w.poseId)])) {
      if (!rt.resolution.used.includes(poseId)) missing.push(`Avatar ${a.id}: Pose ${poseId} is not built; ${rt.resolution.used.length ? 'its switches are skipped' : 'the Avatar is left out of the video'}.`);
    }
    for (const poseId of rt.resolution.used) {
      const src = poses[`${a.characterId}/${poseId}`];
      if (!src) continue;
      if (!align[`${a.characterId}/${poseId}`]) missing.push(`Avatar ${a.id}: Pose ${poseId} has no alignment; it is left out of the video.`);
      drawables.set(`${a.id}|${poseId}`, await loadPoseDrawable(gl, src.rig, (name, build) => `${poseUrl(a.characterId, poseId)}built/${name}${build === undefined ? '' : `?b=${build}`}`));
    }
  }
  return { sim, align, missing };
}

async function runJob(job: RenderJob) {
  current = job;
  cancelButton.disabled = false;
  setPhase('Starting…');
  $('render-warnings').replaceChildren();
  ($('render-progress') as HTMLProgressElement).value = 0;
  $('render-stats').textContent = '';
  $('render-cost').textContent = '';
  $('render-hardware').textContent = '';
  $('render-title').textContent = `${job.episodeId} · ${job.kind === 'mp4' ? 'MP4' : 'Alpha export'} · frames ${job.range.start}–${job.range.end}`;
  for (const w of job.warnings) warn(w);
  // renew the claim while a slow request (Prepare building lip sync) or the question below waits;
  // a tab in another browser that took the job over stops this one
  const id = job.id;
  const beat = setInterval(() => void post(`/api/render/jobs/${id}/heartbeat`).catch(err => { if (err instanceof Cancelled) interrupt?.(err); }), HEARTBEAT_MS);
  try { await runSteps(job); } finally { clearInterval(beat); }
}

async function runSteps(job: RenderJob) {
  // resuming always uses the snapshot; a Library Pose that changed since is worth a restart
  const { changed } = await call<{ changed: string[] }>(`/api/render/jobs/${job.id}/changed-poses`);
  if (changed.length && job.segmentsDone.length) {
    const choice = await ask(`These Poses changed since this render started: ${changed.join(', ')}. Finished segments show the old Poses.`, ['Restart with the new Poses', 'Continue anyway']);
    if (choice.startsWith('Restart')) job = (await post<{ job: RenderJob }>(`/api/render/jobs/${job.id}/restart`)).job;
  }
  setPhase('Preparing caches…');
  job = (await post<{ job: RenderJob }>(`/api/render/jobs/${job.id}/prepare`)).job;
  setPhase('Mixing audio…');
  job = (await post<{ job: RenderJob }>(`/api/render/jobs/${job.id}/audio`)).job;
  if (job.audio?.warning) warn(job.audio.warning);

  setPhase('Loading the Avatars…');
  const episode: Episode = job.snapshot;
  const canvas = document.createElement('canvas');
  // a lost context draws nothing and its readbacks fail: the job fails with a clear message
  let contextLost = false;
  canvas.addEventListener('webglcontextlost', () => { contextLost = true; });
  const comp = createCompositor(canvas, { width: episode.width, height: episode.height });
  const pool = createMediaPool(job.episodeId);
  const mode = job.kind === 'alpha' ? 'alpha' : 'mp4';
  const drawables = new Map<string, LoadedPose>();
  try {
    const loaded = await loadScene(job, comp.gl, drawables);
    for (const m of loaded.missing) warn(m);
    const all = segments(job.range, job.segmentFrames);
    const total = job.range.end - job.range.start;
    let done = all.filter(s => job.segmentsDone.includes(s.index)).reduce((n, s) => n + s.end - s.start, 0);
    const started = performance.now();
    let drawnHere = 0;
    const cost = { sim: 0, clips: 0, draw: 0, issue: 0, readback: 0, post: 0 };
    const progress = $('render-progress') as HTMLProgressElement;
    const runtimes = [...loaded.sim.runtimes];
    setPhase('Rendering video…');
    for (const seg of all) {
      if (job.segmentsDone.includes(seg.index)) continue;
      // simulate without drawing up to the segment (from 0: the range's in-point or the resume point)
      for (const [, rt] of runtimes) rt.simulateTo(seg.start);
      const { frameBytes, encoder } = await post<{ frameBytes: number; encoder: { name: string; hardware: boolean } }>(`/api/render/jobs/${job.id}/segments/${seg.index}/start`);
      // which GPU drew the frames and which encoder (GPU or CPU) encodes them (#80)
      const hw = $('render-hardware');
      hw.textContent = `Drawing on ${comp.gpu} · Encoding with ${encoder.name} (${encoder.hardware ? 'GPU' : 'CPU'})`;
      hw.dataset.gpu = comp.gpu; hw.dataset.encoder = encoder.name;
      // in flight at once: two readbacks (the compositor's two PBOs) and one POST, so drawing,
      // the GPU copy and the encoder overlap; frames still reach ffmpeg strictly in order
      let batch: Uint8Array[] = [];
      const readbacks: Promise<Uint8Array>[] = [];
      let sending: Promise<unknown> = Promise.resolve();
      const flush = async () => {
        if (!batch.length) return;
        const body = new Uint8Array(batch.length * frameBytes);
        batch.forEach((b, i) => body.set(b, i * frameBytes));
        batch = [];
        const t = performance.now();
        await sending;
        cost.post += performance.now() - t;
        sending = upload(`/api/render/jobs/${job.id}/segments/${seg.index}/frames`, body.buffer);
        sending.catch(() => undefined);
      };
      const collect = async (keep: number) => {
        while (readbacks.length > keep) {
          const t = performance.now();
          batch.push(await readbacks.shift()!);
          cost.readback += performance.now() - t;
          if (batch.length >= BATCH) await flush();
        }
      };
      for (let f = seg.start; f < seg.end; f++) {
        if (contextLost) throw new Error(CONTEXT_LOST);
        // decoders of clips that ended are closed now and then
        if ((f - seg.start) % 30 === 0) pool.retain(clipsFrom(episode, f));
        let t = performance.now();
        const quads = await clipQuadsAt(episode, f, pool, (clip, err) => warn(`Clip ${clip}: ${err instanceof Error ? err.message : err}`));
        cost.clips += performance.now() - t; t = performance.now();
        const frames = new Map<string, AvatarFrame>();
        for (const [id, rt] of runtimes) frames.set(id, rt.step());
        cost.sim += performance.now() - t; t = performance.now();
        const avatars = avatarDraws(episode, frames, (id, _c, p) => drawables.get(`${id}|${p}`) ?? null, loaded.align, episode.width, episode.height);
        comp.drawFrame({ ...quads, avatars }, mode);
        cost.draw += performance.now() - t; t = performance.now();
        const read = comp.readback(mode);
        // a job that stops leaves these unread; the compositor's destroy rejects them
        read.catch(() => undefined);
        if (contextLost) throw new Error(CONTEXT_LOST);
        readbacks.push(read);
        cost.issue += performance.now() - t;
        await collect(1);
        done++; drawnHere++;
        if (drawnHere % 15 === 0 || f === seg.end - 1) {
          const seconds = (performance.now() - started) / 1000, fps = drawnHere / seconds;
          progress.value = done / total;
          $('render-stats').textContent = `${done} / ${total} frames · ${fps.toFixed(1)} fps · ETA ${fmt((total - done) / Math.max(fps, 0.01))}`;
          const per = (ms: number) => (ms / drawnHere).toFixed(1);
          const browser = cost.sim + cost.clips + cost.draw + cost.issue + cost.readback;
          $('render-cost').textContent = `Browser per frame: ${per(browser)} ms (rig ${per(cost.sim)}, video ${per(cost.clips)}, draw ${per(cost.draw)}, readback ${per(cost.issue + cost.readback)}: issue ${per(cost.issue)} + wait ${per(cost.readback)}) · waiting on the encoder ${per(cost.post)} ms`;
          $('render-cost').dataset.msPerFrame = per(browser);
        }
      }
      await collect(0);
      await flush();
      await sending;
      job = (await post<{ job: RenderJob }>(`/api/render/jobs/${job.id}/segments/${seg.index}/end`)).job;
    }
    setPhase('Finalizing…');
    const result = await post<{ output: string; warnings: string[] }>(`/api/render/jobs/${job.id}/finalize`);
    const li = document.createElement('li');
    const warnings = [...loaded.missing, ...result.warnings];
    li.textContent = `${job.episodeId}: ${result.output}${warnings.length ? ` (${warnings.length} warning${warnings.length > 1 ? 's' : ''}: ${warnings.join(' ')})` : ''}`;
    li.dataset.output = result.output;
    $('render-done').append(li);
    setPhase(`Done: ${result.output}`);
  } finally {
    for (const d of drawables.values()) d.destroy();
    pool.close();
    comp.destroy();
    current = null;
    cancelButton.disabled = true;
  }
}

/** The clips on the timeline at or after frame f, for the media pool to keep open. */
function clipsFrom(episode: Episode, f: number) {
  return [...episode.background, ...episode.overlays.flat()].filter(c => c.end > f && episode.media[c.media])
    .map(c => ({ clipId: c.id, mediaId: c.media, media: episode.media[c.media] }));
}

const fmt = (s: number) => { const m = Math.floor(s / 60); return `${m}:${String(Math.round(s % 60)).padStart(2, '0')}`; };

async function main() {
  await showQueue();
  for (;;) {
    pending = false;
    const { job, busy } = await post<{ job: RenderJob | null; busy?: { id: string; episodeId: string } }>('/api/render/next');
    if (busy) {
      // a /render tab in another browser or profile runs it (the Web Lock only sees this profile's
      // tabs): wait, and take over if that tab stops renewing its claim
      $('render-title').textContent = `${TAKEN} This tab takes over if that one stops.`;
      $('render-title').dataset.busy = busy.id;
      // on a timer, not on every render event (those come with each batch the other tab sends);
      // the job stopping or finishing ends the wait at once
      await new Promise<void>(resolve => { busyDone = { id: busy.id, resolve }; setTimeout(resolve, HEARTBEAT_MS / 2); });
      busyDone = null;
      continue;
    }
    delete $('render-title').dataset.busy;
    if (!job) {
      // the last job's outcome (done, cancelled, failed) stays shown while waiting
      $('render-title').textContent = 'Waiting for a render job…';
      if (!pending) await new Promise<void>(resolve => { wake = resolve; });
      wake = null;
      continue;
    }
    try { await runJob(job); }
    catch (err) {
      if (err instanceof Cancelled) { setPhase(/cancelled/.test(err.message) ? 'Cancelled. The job can be resumed from the queue.' : `Stopped: ${err.message}`); continue; }
      const message = isContextLoss(err) ? CONTEXT_LOST : err instanceof Error ? err.message : String(err);
      setPhase(`Failed: ${message}`);
      await post(`/api/render/jobs/${job.id}/fail`, { error: message }).catch(() => undefined);
    }
    await showQueue();
  }
}
// one /render tab runs the queue: two would drive the same job, each segment start killing the
// other's encoder. A second tab waits here and takes over when the first closes.
// a closing tab lets go of its job at once, so a waiting tab in another browser need not wait for the claim to lapse
addEventListener('pagehide', () => navigator.sendBeacon(`/api/render/runners/${runner}/release`));
if ('locks' in navigator) {
  const waiting = setTimeout(() => { $('render-title').textContent = 'Another render tab is running the queue. This tab takes over when it closes.'; }, 300);
  void navigator.locks.request(RENDER_RUNNER_LOCK, async () => { clearTimeout(waiting); await main(); });
} else void main();

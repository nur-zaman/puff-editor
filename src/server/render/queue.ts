// The Workspace's render queue (spec §11): one job at a time, run by the /render page. Jobs live at
// episodes/<id>/exports/.jobs/<jobId>/job.json, so a stopped server or a closed page resumes.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import type { Episode } from '../../episode/types';
import { renderAlphaAudio, renderMasterAudio } from '../audio/mix';
import type { MediaPipeline } from '../media/pipeline';
import { missingToolMessage, rhubarbAvailable, startError, tools } from '../media/tools';
import { StoreError, type WorkspaceStore } from '../workspace/store';
import { chooseEncoder, type EncoderChoice } from './encoder';
import { audioFile, encoderArgs, isHardwareEncoder, estimateBytes, finalizeArgs, outputName, segmentFile, segments, SEGMENT_FRAMES, TAKEN, type RenderJob, type RenderKind } from './jobs';

/** A job that left the queue: finished (with its output) or discarded. */
export interface RemovedJob { id: string; episodeId: string; removed: true; output?: string; warnings?: string[] }

interface Writing { jobId: string; index: number; child: ChildProcessWithoutNullStreams; part: string; frames: number; done: Promise<void>; stderr: string; watchdog?: NodeJS.Timeout }

/** sha256 over a Pose's rig.json and every file under built/ (names and bytes). */
async function hashPose(dir: string): Promise<string | null> {
  const hash = createHash('sha256');
  const files: string[] = [];
  const walk = async (rel: string) => {
    for (const entry of await readdir(join(dir, rel), { withFileTypes: true }).catch(() => [])) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path); else files.push(path);
    }
  };
  if (!existsSync(join(dir, 'rig.json'))) return null;
  files.push('rig.json');
  await walk('built');
  for (const file of files.sort()) { hash.update(file); hash.update('\0'); hash.update(await readFile(join(dir, file))); }
  return hash.digest('hex');
}

const usedPoses = (episode: Episode) => {
  const keys = new Set<string>();
  for (const a of episode.avatars) for (const poseId of [a.initialPoseId, ...a.poseSwitches.map(s => s.poseId)]) keys.add(`${a.characterId}/${poseId}`);
  return [...keys].sort();
};

/** Frames per POST at most (the page sends 4; each 1080p frame is 8 MB). */
export const MAX_BATCH_FRAMES = 16;
/** An open segment that gets no frames for this long fails its job: the /render tab hung, crashed or was closed. */
export const STALL_MS = 120_000;
/**
 * A /render tab's claim on the running job lasts this long after its last request or heartbeat
 * (the page beats every 10 s). Only one runner holds a job (#103): a Web Lock covers the tabs of
 * one browser profile, this covers two browsers or profiles.
 */
export const CLAIM_MS = 60_000;

/** What next() hands a runner: the job it now holds, or null; `busy` when another runner holds the running job. */
export interface NextJob { job: RenderJob | null; busy?: { id: string; episodeId: string; until: string } }

export class RenderQueue {
  private jobs = new Map<string, RenderJob>();
  private writing: Writing | null = null;
  private loaded: Promise<void>;

  constructor(private store: WorkspaceStore, private media: MediaPipeline, private notify: (event: RenderJob | RemovedJob) => void,
    private options: { segmentFrames?: number; now?: () => Date; stallMs?: number; videoEncoder?: string; claimMs?: number; clock?: () => number } = {}) {
    this.loaded = this.load();
  }
  private encoderChoice: Promise<EncoderChoice> | null = null;
  /** Job id → the runner (a /render tab's id) that holds it, until when (ms). In memory: a restarted server queues running jobs again. */
  private claims = new Map<string, { runner: string; until: number }>();
  private clock() { return this.options.clock?.() ?? Date.now(); }

  /**
   * The runner's claim on a running job, renewed. A job held by another runner is refused, even
   * once that claim lapsed: only next() hands a lapsed job over, so a stale tab can't write into
   * the segment its successor opened.
   */
  private hold(id: string, runner: string) {
    const claim = this.claims.get(id);
    // a released tab's requests still in flight (a frames batch, a heartbeat) don't take the claim back
    if ((claim && claim.runner !== runner) || this.released.has(runner)) throw new StoreError(409, TAKEN);
    this.claims.set(id, { runner, until: this.clock() + (this.options.claimMs ?? CLAIM_MS) });
  }

  /** A heartbeat from the runner that holds the job (the page sends one every 10 s, also while it waits on a slow request). */
  async heartbeat(id: string, runner: string) { await this.running(id, runner); return { held: true }; }

  /** A closing /render tab lets go of its jobs at once, so another tab can take over without waiting for the claim to lapse. */
  release(runner: string) {
    this.released.add(runner);
    for (const c of this.claims.values()) if (c.runner === runner) c.until = 0;
  }
  /** Runners that let go (their tab closed); one that asks next() again (a reconnected or restored tab) is back. */
  private released = new Set<string>();

  /**
   * The MP4 encoder new jobs use, probed once (#80). The app calls this at startup so the probe is
   * done before the first render; a bad PUFF_VIDEO_ENCODER fails the first MP4 segment with its message.
   */
  async videoEncoder() {
    this.encoderChoice ??= chooseEncoder(this.options.videoEncoder ?? process.env.PUFF_VIDEO_ENCODER);
    try { return await this.encoderChoice; } catch (e) { throw new StoreError(500, e instanceof Error ? e.message : String(e)); }
  }

  private jobDir(job: Pick<RenderJob, 'episodeId' | 'id'>) { return join(this.store.episodeDir(job.episodeId), 'exports', '.jobs', job.id); }

  /** Every job on disk; one left running by a stopped server is queued again. */
  private async load() {
    for (const episodeId of await readdir(this.store.episodes).catch(() => [])) {
      const jobs = join(this.store.episodes, episodeId, 'exports', '.jobs');
      for (const id of await readdir(jobs).catch(() => [])) {
        try {
          const job = JSON.parse(await readFile(join(jobs, id, 'job.json'), 'utf8')) as RenderJob;
          if (job.state === 'running') job.state = 'queued';
          this.jobs.set(job.id, job);
        } catch { /* not a job folder */ }
      }
    }
  }

  /** One job.json write at a time per job: two at once (a /render tab's next() during create) share the .tmp file. */
  private saving = new Map<string, Promise<void>>();
  private save(job: RenderJob) {
    const write = (this.saving.get(job.id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      await mkdir(this.jobDir(job), { recursive: true });
      const file = join(this.jobDir(job), 'job.json');
      await writeFile(`${file}.tmp`, JSON.stringify(job, null, 2));
      await rename(`${file}.tmp`, file);
      this.notify(job);
    });
    this.saving.set(job.id, write);
    void write.finally(() => { if (this.saving.get(job.id) === write) this.saving.delete(job.id); }).catch(() => undefined);
    return write;
  }

  async list() { await this.loaded; return [...this.jobs.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }

  /** Episodes with a queued or running job (their deletion is refused). */
  renderingEpisodes() { return new Set([...this.jobs.values()].filter(j => j.state === 'queued' || j.state === 'running').map(j => j.episodeId)); }

  async get(id: string) {
    await this.loaded;
    const job = this.jobs.get(id);
    if (!job) throw new StoreError(404, 'Render job not found.');
    return job;
  }

  async create(episodeId: string, kind: RenderKind, snapshot: Episode, range: { start: number; end: number }) {
    await this.loaded;
    if (!(range.end > range.start) || range.start < 0) throw new StoreError(400, 'The render range is empty.');
    // a render never goes ahead without lip sync (#76); lip sync already made for every Speaker needs no Rhubarb (#108)
    if (!rhubarbAvailable() && await this.lipsyncMissing(episodeId, snapshot)) throw new StoreError(424, missingToolMessage('rhubarb'));
    const poseHashes: Record<string, string> = {};
    for (const key of usedPoses(snapshot)) {
      const [c, p] = key.split('/');
      const hash = await hashPose(this.store.poseDir(c, p)).catch(() => null);
      if (hash) poseHashes[key] = hash;
    }
    const frames = range.end - range.start;
    const estimate = estimateBytes(kind, snapshot.width, snapshot.height, frames);
    const warnings: string[] = [];
    const free = await this.freeBytes(this.store.episodeDir(episodeId));
    if (free !== null && free < estimate) warnings.push(`This render needs about ${gb(estimate)} and only ${gb(free)} is free.`);
    const job: RenderJob = {
      id: `${(this.options.now?.() ?? new Date()).toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`,
      episodeId, kind, range, snapshot, poseHashes, createdAt: (this.options.now?.() ?? new Date()).toISOString(),
      state: 'queued', phase: null, segmentFrames: this.options.segmentFrames ?? SEGMENT_FRAMES, segmentsDone: [], audio: null, rendered: 0, error: null,
      estimateBytes: estimate, warnings,
    };
    this.jobs.set(job.id, job);
    await this.save(job);
    return job;
  }

  /** A Speaker track with audio whose lip sync cache isn't there yet: making it needs Rhubarb. */
  private async lipsyncMissing(episodeId: string, episode: Episode) {
    const speakers = speakerAudio(episode);
    if (!speakers.length) return false;
    const status = await this.media.status(this.store.episodeDir(episodeId), speakers);
    return speakers.some(m => !status[m.sha256]?.lipsync);
  }

  private async freeBytes(dir: string) {
    try { const s = await statfs(dir); return s.bavail * s.bsize; } catch { return null; }
  }

  /**
   * The job for this runner: the running one, else the oldest queued (now running). Calls are
   * serialized, so two can't both take one queued job. A running job another runner holds is not
   * handed out (`busy`) until that claim lapses.
   */
  next(runner = ''): Promise<NextJob> {
    const result = this.nextChain.then(() => this.nextNow(runner));
    this.nextChain = result.then(() => undefined, () => undefined);
    return result;
  }
  private nextChain: Promise<void> = Promise.resolve();
  private async nextNow(runner: string): Promise<NextJob> {
    this.released.delete(runner);
    const jobs = await this.list();
    const job = jobs.find(j => j.state === 'running') ?? jobs.find(j => j.state === 'queued') ?? null;
    if (!job) return { job: null };
    const claim = this.claims.get(job.id);
    if (job.state === 'running' && claim && claim.runner !== runner && claim.until > this.clock())
      return { job: null, busy: { id: job.id, episodeId: job.episodeId, until: new Date(claim.until).toISOString() } };
    // a released or lapsed claim (the tab closed, hung or crashed): the new runner starts the open
    // segment over, and its stall timer goes with it
    if (claim && claim.runner !== runner) { this.claims.delete(job.id); await this.killWriting(job.id); }
    this.hold(job.id, runner);
    if (job.state !== 'running') { job.state = 'running'; await this.save(job); }
    return { job };
  }

  /** The job, if it is running and this runner holds it (or nobody does yet). Without `runner`, the server's own call. */
  private async running(id: string, runner?: string) {
    const job = await this.get(id);
    if (job.state !== 'running') throw new StoreError(409, job.state === 'cancelled' ? 'The job was cancelled.' : `The job is ${job.state}.`);
    if (runner !== undefined) this.hold(id, runner);
    return job;
  }

  /** Library Poses whose files changed since the job was made (resume warns about them). */
  async changedPoses(id: string) {
    const job = await this.get(id);
    const changed: string[] = [];
    for (const key of usedPoses(job.snapshot)) {
      const [c, p] = key.split('/');
      if ((await hashPose(this.store.poseDir(c, p)).catch(() => null) ?? undefined) !== job.poseHashes[key]) changed.push(key);
    }
    return changed;
  }

  /** Starts over with the current Library: drops the segments and records the new Pose hashes. */
  async restart(id: string, runner = '') {
    const job = await this.get(id);
    if (job.state === 'running') this.hold(id, runner);
    await this.killWriting(id);
    for (const s of segments(job.range, job.segmentFrames)) await rm(join(this.jobDir(job), segmentFile(job.kind, s.index)), { force: true });
    job.segmentsDone = []; job.rendered = 0; job.error = null; delete job.encoder;
    for (const key of usedPoses(job.snapshot)) {
      const [c, p] = key.split('/');
      const hash = await hashPose(this.store.poseDir(c, p)).catch(() => null);
      if (hash) job.poseHashes[key] = hash; else delete job.poseHashes[key];
    }
    await this.save(job);
    return job;
  }

  async setPhase(id: string, phase: RenderJob['phase'], runner = '') { const job = await this.running(id, runner); job.phase = phase; await this.save(job); return job; }

  /** Prepare: builds any missing cache the snapshot needs, through the normal pipeline. */
  async prepare(id: string, runner = '') {
    const job = await this.setPhase(id, 'prepare', runner);
    // a job queued before Rhubarb went missing fails here instead of rendering without lip sync
    if (!rhubarbAvailable() && await this.lipsyncMissing(job.episodeId, job.snapshot)) {
      const message = missingToolMessage('rhubarb');
      await this.fail(id, message);
      throw new StoreError(424, message);
    }
    const errors = await this.media.prepare(this.store.episodeDir(job.episodeId), Object.values(job.snapshot.media));
    if (errors.length) { job.warnings.push(...errors.map(e => `Prepare: ${typeof e === 'string' ? e : JSON.stringify(e)}`)); await this.save(job); }
    return job;
  }

  /** Audio (§10): the mix over the job's range, mastered for MP4, plain for Alpha. */
  async audio(id: string, runner = '') {
    const job = await this.setPhase(id, 'audio', runner);
    if (job.audio && existsSync(join(this.jobDir(job), job.audio.file))) return job;
    const dir = this.store.episodeDir(job.episodeId);
    const inputs = job.snapshot.avatars.flatMap(a => {
      const m = job.snapshot.media[a.speaker.media];
      return m ? [{ path: join(dir, m.file), volumeDb: a.speaker.volumeDb }] : [];
    });
    const file = audioFile(job.kind), out = join(this.jobDir(job), file);
    const result = job.kind === 'mp4' ? await renderMasterAudio(inputs, job.range, out) : await renderAlphaAudio(inputs, job.range, out);
    job.audio = { file, warning: result.warning };
    if (result.warning) job.warnings.push(result.warning);
    await this.save(job);
    return job;
  }

  /** Video: opens segment `index`'s encoder (a partial one from before is replaced). */
  async startSegment(id: string, index: number, runner = '') {
    const job = await this.setPhase(id, 'video', runner);
    const seg = segments(job.range, job.segmentFrames)[index];
    if (!seg) throw new StoreError(400, 'No such segment.');
    await this.killWriting(id);
    // every segment of a job uses one encoder, so Finalize can join them with -c copy
    if (!job.encoder) { job.encoder = job.kind === 'mp4' ? (await this.videoEncoder()).encoder : 'prores_ks'; await this.save(job); }
    const final = join(this.jobDir(job), segmentFile(job.kind, index)), part = `${final}.part`;
    const h264 = job.encoder === 'prores_ks' ? undefined : job.encoder;
    const child = spawn(tools.ffmpeg, encoderArgs(job.kind, job.snapshot.width, job.snapshot.height, part, h264), { windowsHide: true });
    const writing: Writing = { jobId: id, index, child, part, frames: 0, stderr: '', done: Promise.resolve() };
    child.stderr.on('data', (c: Buffer) => { writing.stderr = (writing.stderr + c.toString('utf8')).slice(-8000); });
    child.stdin.on('error', () => undefined);   // a killed encoder: the frames POST reports it
    writing.done = new Promise((done, fail) => {
      child.on('error', e => fail(new StoreError(500, startError(tools.ffmpeg, e).message)));
      child.on('close', code => code === 0 ? done() : fail(new StoreError(500, `ffmpeg exited with ${code}: ${writing.stderr.trim().split('\n').slice(-2).join(' ')}`)));
    });
    writing.done.catch(() => undefined);
    this.writing = writing;
    this.watch(writing);
    return { segment: seg, frameBytes: job.snapshot.width * job.snapshot.height * 4, encoder: { name: job.encoder, hardware: isHardwareEncoder(job.encoder) } };
  }

  /** Writes a batch of raw frames to the open encoder, honouring backpressure (never buffered whole). */
  async frames(id: string, index: number, req: IncomingMessage, runner = '') {
    // checked before the body is read: a runner without the claim never reaches the encoder
    const job = await this.running(id, runner);
    const w = this.writing;
    if (!w || w.jobId !== id || w.index !== index) throw new StoreError(409, 'That segment is not open.');
    const frameBytes = job.snapshot.width * job.snapshot.height * 4;
    // gather the batch (a few frames) and write it whole: writing each small socket chunk and
    // waiting for drain made the pipe ~40× slower on Windows
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > MAX_BATCH_FRAMES * frameBytes) throw new StoreError(413, `Send at most ${MAX_BATCH_FRAMES} frames per batch.`);
      chunks.push(chunk);
    }
    if (bytes % frameBytes) throw new StoreError(400, 'A batch must hold whole frames.');
    this.watch(w);
    const cancelled = () => new StoreError(409, 'The job was cancelled.');
    if (this.writing !== w) throw cancelled();
    // a Cancel kills ffmpeg while this waits for drain: that is a cancel, not an encoder failure
    try { if (!w.child.stdin.write(Buffer.concat(chunks, bytes))) await Promise.race([once(w.child.stdin, 'drain'), w.done]); }
    catch (error) { throw this.writing !== w ? cancelled() : error; }
    if (this.writing !== w) throw cancelled();
    w.frames += bytes / frameBytes;
    this.watch(w);
    job.rendered = job.segmentsDone.reduce((n, i) => n + (segments(job.range, job.segmentFrames)[i].end - segments(job.range, job.segmentFrames)[i].start), 0) + w.frames;
    this.notify(job);
    return { frames: w.frames };
  }

  /** Closes the segment's encoder; the segment counts only once ffmpeg finished it. */
  async endSegment(id: string, index: number, runner = '') {
    const job = await this.running(id, runner);
    const w = this.writing;
    if (!w || w.jobId !== id || w.index !== index) throw new StoreError(409, 'That segment is not open.');
    const seg = segments(job.range, job.segmentFrames)[index];
    if (w.frames !== seg.end - seg.start) { await this.killWriting(id); throw new StoreError(400, `Segment ${index} got ${w.frames} of ${seg.end - seg.start} frames.`); }
    clearTimeout(w.watchdog);
    w.child.stdin.end();
    await w.done;
    this.writing = null;
    await rename(w.part, w.part.replace(/\.part$/, ''));
    if (!job.segmentsDone.includes(index)) job.segmentsDone.push(index);
    job.segmentsDone.sort((a, b) => a - b);
    await this.save(job);
    return job;
  }

  /** Finalize: concat (-c copy) + audio → a new file in exports/; the job folder goes on success. */
  async finalize(id: string, runner = '') {
    const job = await this.setPhase(id, 'finalize', runner);
    const all = segments(job.range, job.segmentFrames);
    if (job.segmentsDone.length !== all.length || !job.audio) throw new StoreError(409, 'The job has unfinished segments or no audio.');
    const dir = this.jobDir(job), exports = join(this.store.episodeDir(job.episodeId), 'exports');
    const list = join(dir, 'segments.txt');
    await writeFile(list, all.map(s => `file '${segmentFile(job.kind, s.index)}'`).join('\n') + '\n');
    const taken = new Set(await readdir(exports).catch(() => []));
    const name = outputName(job.episodeId, job.kind, this.options.now?.() ?? new Date(), n => taken.has(n) || taken.has(`.${n}.part`));
    const part = join(exports, `.${name}.part`);
    await runFfmpeg(finalizeArgs(job.kind, list, join(dir, job.audio.file), part));
    await rename(part, join(exports, name));
    await rm(dir, { recursive: true, force: true });
    this.jobs.delete(job.id);
    this.claims.delete(job.id);
    this.notify({ id: job.id, episodeId: job.episodeId, removed: true, output: `exports/${name}`, warnings: job.warnings });
    return { output: `exports/${name}`, warnings: job.warnings };
  }

  /** (Re)arms the open segment's stall timer: no frames for STALL_MS fails the job. */
  private watch(w: Writing) {
    clearTimeout(w.watchdog);
    const ms = this.options.stallMs ?? STALL_MS;
    w.watchdog = setTimeout(() => {
      if (this.writing !== w) return;
      const s = Math.round(ms / 1000);
      void this.fail(w.jobId, `The render page sent no frames for ${s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`}: it hung, crashed or was closed. Finished segments are kept; Resume continues from the last one.`).catch(() => undefined);
    }, ms);
    w.watchdog.unref?.();
  }

  private async killWriting(jobId: string) {
    const w = this.writing;
    if (!w || w.jobId !== jobId) return;
    this.writing = null;
    clearTimeout(w.watchdog);
    w.child.stdin.destroy();
    w.child.kill();
    await w.done.catch(() => undefined);
    await rm(w.part, { force: true });
  }

  /** Cancel: stops the current segment, deletes it, keeps the job resumable. */
  async cancel(id: string) {
    const job = await this.get(id);
    await this.killWriting(id);
    this.claims.delete(id);
    job.state = 'cancelled'; job.phase = null;
    await this.save(job);
    return job;
  }

  async resume(id: string) {
    const job = await this.get(id);
    if (job.state === 'running') return job;
    this.claims.delete(id);
    job.state = 'queued'; job.error = null;
    await this.save(job);
    return job;
  }

  /** Fails a running job; `runner` is a /render tab reporting it (refused unless it holds the job), none the server itself. */
  async fail(id: string, error: string, runner?: string) {
    const job = await this.get(id);
    // only a running job fails: a request that lost the race with Cancel (or a Resume after it)
    // may report a failure, and the job stays as it is
    if (job.state !== 'running') return job;
    const claim = this.claims.get(id);
    if (runner !== undefined && claim && claim.runner !== runner) throw new StoreError(409, TAKEN);
    this.claims.delete(id);
    await this.killWriting(id);
    job.state = 'failed'; job.error = error;
    await this.save(job);
    return job;
  }

  /** Discard: deletes the job and its folder. */
  async discard(id: string) {
    const job = await this.get(id);
    await this.killWriting(id);
    await rm(this.jobDir(job), { recursive: true, force: true });
    this.jobs.delete(id);
    this.claims.delete(id);
    this.notify({ id, episodeId: job.episodeId, removed: true });
  }

  async close() { if (this.writing) await this.killWriting(this.writing.jobId); }
}

/** The Speaker tracks with audio: each gets lip sync. */
const speakerAudio = (episode: Episode) => episode.avatars.flatMap(a => { const m = episode.media[a.speaker.media]; return m?.kind === 'audio' ? [m] : []; });

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

function runFfmpeg(args: string[]) {
  return new Promise<void>((done, fail) => {
    const child = spawn(tools.ffmpeg, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (c: Buffer) => { stderr = (stderr + c.toString('utf8')).slice(-8000); });
    child.on('error', e => fail(new StoreError(500, startError(tools.ffmpeg, e).message)));
    child.on('close', code => code === 0 ? done() : fail(new StoreError(500, `ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-2).join(' ')}`)));
  });
}

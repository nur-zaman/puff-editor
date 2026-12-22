// Import and the per-Episode media cache (spec §2, §4, §11).
// A cache entry is valid if and only if its file exists, so deleting cache/ is always safe:
// prepare() rebuilds whatever is missing.
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { MediaEntry } from '../../episode/types';
import { analyzeAudio } from './analyze';
import { DECODABLE_VIDEO, mediaEntry, probe, sha256File } from './probe';
import { missingToolMessage, MissingToolError, RHUBARB_VERSION, rhubarbAvailable, run, tools } from './tools';
import { cacheFile, type CacheKind } from '../../media/cache-files';
export { cacheFile, type CacheKind };


/** Which caches a media entry needs: Speaker-capable audio gets lip sync, loudness and peaks; undecodable video a proxy. */
export function neededCaches(entry: MediaEntry): CacheKind[] {
  // lip sync is needed even without Rhubarb: its job then fails, naming Rhubarb and how to install it
  if (entry.kind === 'audio') return ['lipsync', 'loudness', 'peaks'];
  if (entry.kind === 'video' && entry.proxy) return ['proxy'];
  return [];
}

export type Progress = (event: { sha256: string; step: CacheKind; value: number }) => void;
const exists = (path: string) => stat(path).then(() => true, () => false);

async function writeAtomic(path: string, data: string | Buffer) {
  await mkdir(join(path, '..'), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, data);
  await rename(temporary, path);
}

/** Names a copied file after the original, made safe and unique inside media/. */
export function safeName(name: string) {
  const ext = extname(basename(name)).toLowerCase().replace(/[^.a-z0-9]/g, '');
  const stem = basename(name, extname(name)).normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'media';
  // Windows device names can't be file names
  return (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem) ? `${stem}_` : stem) + ext;
}

/** Lip sync can't be made because Rhubarb isn't installed. */
export class RhubarbMissing extends MissingToolError {}

export class MediaPipeline {
  private running = new Map<string, Promise<void>>();
  private imports = new Map<string, Promise<unknown>>();
  private lipsyncGeneration = new Map<string, number>();
  /** The last failure of each cache job (episodeDir, sha, kind), until it succeeds. */
  private failures = new Map<string, { message: string; rhubarb: boolean }>();
  constructor(private onProgress: (episodeDir: string, event: Parameters<Progress>[0]) => void = () => undefined) {}

  /**
   * Copies an incoming file into `media/` (hashing on the way), probes it and returns its media
   * table entry. A file whose content is already there is reused instead of copied twice.
   */
  async importStream(episodeDir: string, source: Readable, originalName: string): Promise<MediaEntry> {
    const mediaDir = join(episodeDir, 'media');
    await mkdir(mediaDir, { recursive: true });
    const incoming = join(mediaDir, `.incoming-${randomUUID()}`);
    const hash = createHash('sha256');
    /** The file this import added to media/ (not one with the same content that was there already). */
    let added: string | null = null;
    try {
      await pipeline(source, async function* (chunks: AsyncIterable<Buffer>) { for await (const chunk of chunks) { hash.update(chunk); yield chunk; } }, createWriteStream(incoming));
      const sha = hash.digest('hex');
      // one import per Episode places its file at a time, so two same-named files can't collide
      const placed = await this.serialImport(episodeDir, () => this.place(mediaDir, incoming, sha, safeName(originalName)));
      const file = placed.file;
      if (!placed.reused) added = file;
      const info = await probe(join(mediaDir, file));
      const entry = mediaEntry(`media/${file}`, sha, info);
      if (info.kind === 'video' && !DECODABLE_VIDEO.has(info.videoCodec ?? '')) entry.proxy = cacheFile(sha, 'proxy');
      return entry;
    } catch (error) {
      // a refused import (a file ffprobe can't read, a missing ffprobe) leaves nothing in media/ (#108)
      await rm(incoming, { force: true });
      if (added) await rm(join(mediaDir, added), { force: true });
      throw error;
    }
  }

  private serialImport<T>(episodeDir: string, work: () => Promise<T>): Promise<T> {
    const next = (this.imports.get(episodeDir) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.imports.set(episodeDir, next);
    return next;
  }

  /** Moves an incoming copy into media/, reusing a file with the same content under any name. */
  private async place(mediaDir: string, incoming: string, sha: string, name: string): Promise<{ file: string; reused: boolean }> {
    const size = (await stat(incoming)).size;
    for (const existing of (await readdir(mediaDir)).sort()) {
      if (existing.startsWith('.')) continue;
      const path = join(mediaDir, existing);
      if ((await stat(path)).size === size && await sha256File(path) === sha) { await rm(incoming, { force: true }); return { file: existing, reused: true }; }
    }
    const ext = extname(name), stem = name.slice(0, name.length - ext.length);
    for (let n = 1; ; n++) {
      const file = n === 1 ? name : `${stem}-${n}${ext}`;
      if (!await exists(join(mediaDir, file))) { await rename(incoming, join(mediaDir, file)); return { file, reused: false }; }
    }
  }

  /** Builds every missing cache file for these media entries; concurrent calls share the work. */
  /** @param only build just these kinds of cache (default: all a media entry needs) */
  async prepare(episodeDir: string, media: Iterable<MediaEntry>, only?: readonly CacheKind[]): Promise<string[]> {
    const jobs: Promise<void>[] = [];
    const entries = [...media];
    for (const entry of entries) for (const kind of neededCaches(entry)) if (!only || only.includes(kind)) jobs.push(this.ensure(episodeDir, entry, kind));
    // one failing cache doesn't stop the others; the errors are reported together, each once
    const failed = (await Promise.allSettled(jobs)).flatMap(r => r.status === 'rejected' ? [(r.reason as Error).message] : []);
    return [...new Set(failed)];
  }

  /** Why caches of these media entries are missing: a missing tool, or the last failure of a cache job. */
  errors(episodeDir: string, media: Iterable<MediaEntry>) {
    const out: string[] = [];
    for (const entry of media) for (const kind of neededCaches(entry)) {
      const failure = this.failures.get(this.key(episodeDir, entry, kind));
      // a missing Rhubarb that has been installed since is no longer a reason
      if (failure && !(failure.rhubarb && rhubarbAvailable())) out.push(failure.message);
    }
    return [...new Set(out)];
  }

  /** Cache files that exist now, per media sha. */
  async status(episodeDir: string, media: Iterable<MediaEntry>) {
    const out: Record<string, Partial<Record<CacheKind, boolean>>> = {};
    for (const entry of media) {
      const row: Partial<Record<CacheKind, boolean>> = {};
      for (const kind of neededCaches(entry)) row[kind] = await exists(join(episodeDir, cacheFile(entry.sha256, kind)));
      out[entry.sha256] = row;
    }
    return out;
  }

  /** The "clear lip-sync cache" action. */
  async clearLipsync(episodeDir: string) {
    // a lip sync job still running drops its result instead of writing it back
    this.lipsyncGeneration.set(episodeDir, (this.lipsyncGeneration.get(episodeDir) ?? 0) + 1);
    await rm(join(episodeDir, 'cache', 'lipsync'), { recursive: true, force: true }); }

  // loudness and peaks come from one decode pass, so they share a job
  private key(episodeDir: string, entry: MediaEntry, kind: CacheKind) { return `${episodeDir}\0${entry.sha256}\0${kind === 'peaks' ? 'loudness' : kind}`; }

  private ensure(episodeDir: string, entry: MediaEntry, kind: CacheKind): Promise<void> {
    const key = this.key(episodeDir, entry, kind);
    const pending = this.running.get(key);
    if (pending) return pending;
    const job = this.build(episodeDir, entry, kind === 'peaks' ? 'loudness' : kind).then(
      () => { this.failures.delete(key); },
      (error: Error) => {
        // a missing tool is the same message for every file; any other failure names its file
        const message = error instanceof MissingToolError ? error.message : `${entry.file}: ${error.message}`;
        this.failures.set(key, { message, rhubarb: error instanceof RhubarbMissing });
        throw new Error(message);
      },
    ).finally(() => this.running.delete(key));
    this.running.set(key, job);
    return job;
  }

  private async build(episodeDir: string, entry: MediaEntry, kind: CacheKind) {
    const sha = entry.sha256, source = join(episodeDir, entry.file);
    const outputs = kind === 'loudness' ? [cacheFile(sha, 'loudness'), cacheFile(sha, 'peaks')] : [cacheFile(sha, kind)];
    if ((await Promise.all(outputs.map(o => exists(join(episodeDir, o))))).every(Boolean)) return;
    // an Episode that was deleted (moved to trash) gets no cache folder recreated
    const alive = () => exists(join(episodeDir, 'episode.json'));
    if (!await alive()) return;
    const generation = this.lipsyncGeneration.get(episodeDir) ?? 0;
    let last = -1;
    const progress = (step: CacheKind, value: number) => {
      const pct = Math.floor(value * 100);
      if (pct !== last) { last = pct; this.onProgress(episodeDir, { sha256: sha, step, value: pct / 100 }); }
    };
    if (kind === 'lipsync' && !rhubarbAvailable()) throw new RhubarbMissing(missingToolMessage('rhubarb'));
    progress(kind, 0);
    if (kind === 'lipsync') {
      const cues = await lipsync(source, episodeDir, v => progress('lipsync', v));
      if (!await alive() || generation !== (this.lipsyncGeneration.get(episodeDir) ?? 0)) return;
      await writeAtomic(join(episodeDir, outputs[0]), JSON.stringify(cues));
    } else if (kind === 'loudness') {
      const { loudness, peaks } = await analyzeAudio(source, entry.durationFrames / 30, v => progress('loudness', v));
      if (!await alive()) return;
      await writeAtomic(join(episodeDir, outputs[0]), JSON.stringify(loudness));
      await writeAtomic(join(episodeDir, outputs[1]), JSON.stringify(peaks));
    } else if (kind === 'proxy') await makeProxy(source, join(episodeDir, outputs[0]), entry.durationFrames / 30, v => progress('proxy', v));
    progress(kind, 1);
  }
}

/** Rhubarb with the §4 command, on a 16 kHz mono WAV made by ffmpeg (Rhubarb reads only WAV/OGG). */
export async function lipsync(source: string, episodeDir: string, onProgress?: (value: number) => void) {
  const scratch = join(episodeDir, 'cache', `.work-${randomUUID()}`);
  await mkdir(scratch, { recursive: true });
  try {
    const wav = join(scratch, 'speech.wav'), out = join(scratch, 'cues.json');
    await run(tools.ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-i', source, '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
    await run(tools.rhubarb, ['-r', 'phonetic', '-f', 'json', '--extendedShapes', 'X', '--machineReadable', '-o', out, wav], {
      onStderrLine(line) {
        try { const event = JSON.parse(line); if (event.type === 'progress') onProgress?.(Number(event.value) || 0); } catch { /* not a JSON event */ }
      },
    });
    const raw = JSON.parse(await readFile(out, 'utf8')) as { metadata?: { duration?: number }; mouthCues: { start: number; end: number; value: string }[] };
    return { rhubarb: RHUBARB_VERSION, duration: raw.metadata?.duration ?? null, mouthCues: raw.mouthCues };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The §11 import proxy for video the browser can't decode. */
export async function makeProxy(source: string, target: string, durationSeconds: number, onProgress?: (value: number) => void) {
  await mkdir(join(target, '..'), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp.mp4`;
  try {
    await run(tools.ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-progress', 'pipe:2', '-i', source, '-c:v', 'libx264', '-preset', 'fast', '-crf', '16', '-pix_fmt', 'yuv420p', '-g', '30', '-an', temporary], {
      onStderrLine(line) {
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m && durationSeconds > 0) onProgress?.(Math.min(1, Number(m[1]) / 1e6 / durationSeconds));
      },
    });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Leftover scratch from a crash (incoming copies, Rhubarb work folders) is cleared on start. */
export async function sweepScratch(episodeDir: string) {
  for (const entry of await readdir(join(episodeDir, 'media')).catch(() => [])) if (entry.startsWith('.incoming-')) await rm(join(episodeDir, 'media', entry), { force: true });
  for (const entry of await readdir(join(episodeDir, 'cache')).catch(() => [])) if (entry.startsWith('.work-')) await rm(join(episodeDir, 'cache', entry), { recursive: true, force: true });
}

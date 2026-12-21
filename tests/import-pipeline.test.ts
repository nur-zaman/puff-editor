import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createEpisode } from '../src/episode/create';
import type { MediaEntry } from '../src/episode/types';
import { createAnalyzer, SAMPLE_RATE } from '../src/server/media/analyze';
import { cacheFile, safeName } from '../src/server/media/pipeline';
import { rhubarbAvailable } from '../src/server/media/tools';
import { createWorkspaceServer, MAX_IMPORT_BYTES, type WorkspaceServer } from '../src/server/workspace/http';
import { userMediaScratch } from './helpers/scratch';

// real speech for the Rhubarb test; the test is skipped where it (or Rhubarb) is missing
const SPEECH = process.env.PUFF_TEST_SPEECH || 'E:/puff-tools/lipsync-test/clip_bn.wav';
const scratch = userMediaScratch('media-src-');
const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args]);
const tone = join(scratch, 'tone.wav');
const clip = join(scratch, 'Clip one.avi');
const speech = join(scratch, 'speech.wav');

let root: string, ws: WorkspaceServer, http: Server, base: string, token: string;
const events: { event: string; data: Record<string, unknown> }[] = [];
beforeAll(async () => {
  // 2 s of 1 kHz at half scale, then 1 s of silence
  ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=2', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-filter_complex', '[0]volume=0.6366[a];[1]atrim=duration=1[b];[a][b]concat=n=2:v=0:a=1', '-c:a', 'pcm_s16le', tone);
  ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=30:duration=1', '-c:v', 'mpeg4', clip);
  if (existsSync(SPEECH)) ffmpeg('-i', SPEECH, '-t', '12', '-c', 'copy', speech);
  root = userMediaScratch('media-ws-');
  ws = createWorkspaceServer(root, { watch: false });
  ws.events.send = (event, data) => { events.push({ event, data: data as Record<string, unknown> }); };
  http = createServer((req, res) => { void ws.handle(req, res); });
  await new Promise<void>(done => http.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  await ws.ready;
  await ws.store.createEpisode('ep1', 'landscape');
  token = ws.locks.acquire('episode:ep1').token!;
}, 60_000);
afterAll(async () => {
  ws.close(); http.closeAllConnections(); http.close();
  // background cache jobs started by the last opens finish (or skip) before the folder goes
  await ws.media.prepare(join(root, 'episodes/ep1'), []);
  await new Promise(r => setTimeout(r, 1000));
  rmSync(scratch, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const upload = async (path: string, name: string, withToken = true) => {
  const res = await fetch(`${base}/api/episodes/ep1/media?name=${encodeURIComponent(name)}`, { method: 'POST', body: readFileSync(path), headers: withToken ? { 'X-Lock-Token': token } : {} });
  return { status: res.status, data: await res.json() as { entry: MediaEntry; error?: string } };
};
const post = async (path: string, body: unknown) => (await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
const dir = () => join(root, 'episodes/ep1');
const waitFor = async (check: () => boolean, ms = 60_000) => { const until = Date.now() + ms; while (!check()) { if (Date.now() > until) throw new Error('timed out'); await new Promise(r => setTimeout(r, 50)); } };

describe('analyzer', () => {
  test('per-frame loudness at 30 fps and min/max peaks at 100/s and coarser', () => {
    const a = createAnalyzer();
    const sine = new Float32Array(SAMPLE_RATE).map((_, i) => 0.5 * Math.sin(2 * Math.PI * 1000 * i / SAMPLE_RATE));
    a.push(sine); a.push(new Float32Array(SAMPLE_RATE / 2));
    const { loudness, peaks } = a.finish();
    expect(loudness.db).toHaveLength(45);
    // BS.1770's −0.691 offset cancels the K-filter's gain at 1 kHz: 10·log10(0.5²/2) ≈ −9.0
    for (const v of loudness.db.slice(2, 29)) expect(v).toBeCloseTo(-9.0, 0);
    for (const v of loudness.db.slice(32)) expect(v).toBe(-100);
    expect(peaks.levels.map(l => [l.perSecond, l.minMax.length / 2])).toEqual([[100, 150], [20, 30], [4, 6], [1, 2]]);
    expect(peaks.levels[0].minMax.slice(0, 2)).toEqual([-63, 64]);  // ±63.5 rounds half up
    expect(peaks.levels[0].minMax.slice(-2)).toEqual([0, 0]);
  });
  test('file names are made safe', () => {
    expect(safeName('../../My Clip (1).WAV')).toBe('My-Clip-1.wav');
    expect(safeName('???.mp3')).toBe('media.mp3');
  });
});

describe('import', () => {
  let entry: MediaEntry;
  test('needs the Episode lock', async () => {
    expect((await upload(tone, 'tone.wav', false)).status).toBe(423);
  });

  test('an empty file gets 400 and a file over the limit 413, before anything is copied', async () => {
    const empty = await fetch(`${base}/api/episodes/ep1/media?name=empty.wav`, { method: 'POST', body: new Uint8Array(0), headers: { 'X-Lock-Token': token } });
    expect(empty.status).toBe(400);
    expect((await empty.json()).error).toBe('empty.wav is empty.');
    // a declared length over the limit is refused without reading the body
    const status = await new Promise<number>((done, fail) => {
      const req = request(`${base}/api/episodes/ep1/media?name=huge.mp4`, { method: 'POST', headers: { 'X-Lock-Token': token, 'Content-Length': String(MAX_IMPORT_BYTES + 1) } }, res => { res.resume(); done(res.statusCode ?? 0); });
      req.on('error', fail);
      req.flushHeaders();
    });
    expect(status).toBe(413);
    expect(existsSync(join(dir(), 'media')) ? readdirSync(join(dir(), 'media')) : []).toEqual([]);
  });

  test('copies the file into media/ and returns its media table entry', async () => {
    const res = await upload(tone, 'My tone.wav');
    expect(res.status).toBe(201);
    entry = res.data.entry;
    const sha = createHash('sha256').update(readFileSync(tone)).digest('hex');
    expect(entry).toEqual({ file: 'media/My-tone.wav', kind: 'audio', sha256: sha, durationFrames: 90 });
    expect(statSync(join(dir(), entry.file)).size).toBe(statSync(tone).size);
    // the same content again is reused, not copied twice
    expect((await upload(tone, 'My tone.wav')).data.entry.file).toBe('media/My-tone.wav');
    expect((await upload(tone, 'other name.wav')).data.entry.file).toBe('media/My-tone.wav');
    expect(readdirSync(join(dir(), 'media'))).toEqual(['My-tone.wav']);
  });

  test('caches loudness (30 fps) and peaks, keyed by sha256', async () => {
    const result = await post('/api/episodes/ep1/prepare', { media: { m1: entry } }) as { status: Record<string, Record<string, boolean>> };
    expect(result.status[entry.sha256]).toEqual({ lipsync: rhubarbAvailable(), loudness: true, peaks: true });
    const loudness = JSON.parse(readFileSync(join(dir(), cacheFile(entry.sha256, 'loudness')), 'utf8'));
    expect(loudness.fps).toBe(30);
    expect(loudness.db).toHaveLength(90);
    expect(loudness.db[30]).toBeCloseTo(-25.0, 0);         // ffmpeg's sine is 1/8 scale: 0.6366/8 amplitude
    expect(loudness.db[80]).toBe(-100);
    const peaks = JSON.parse(readFileSync(join(dir(), cacheFile(entry.sha256, 'peaks')), 'utf8'));
    expect(peaks.levels[0]).toMatchObject({ perSecond: 100 });
    expect(peaks.levels[0].minMax).toHaveLength(600);
    expect(cacheFile(entry.sha256, 'lipsync')).toBe(`cache/lipsync/${entry.sha256}.rhubarb-1.14.0.json`);
  }, 60_000);

  test.skipIf(!rhubarbAvailable() || !existsSync(SPEECH))('Rhubarb runs on real speech, with progress, and caches the raw cues', async () => {
    events.length = 0;
    const res = await upload(speech, 'speech.wav');
    const sha = res.data.entry.sha256;
    await waitFor(() => existsSync(join(dir(), cacheFile(sha, 'lipsync'))));
    const cues = JSON.parse(readFileSync(join(dir(), cacheFile(sha, 'lipsync')), 'utf8'));
    expect(cues.rhubarb).toBe('1.14.0');
    expect(cues.mouthCues.length).toBeGreaterThan(20);
    expect(new Set(cues.mouthCues.map((c: { value: string }) => c.value)).size).toBeGreaterThan(3);
    expect(cues.mouthCues.every((c: { value: string }) => 'ABCDEFGHX'.includes(c.value))).toBe(true);
    const progress = events.filter(e => e.event === 'media-progress' && e.data.step === 'lipsync' && e.data.sha256 === sha).map(e => e.data.value as number);
    expect(progress[0]).toBe(0);
    expect(progress.at(-1)).toBe(1);
    expect(progress.some(v => v > 0 && v < 1)).toBe(true);
  }, 120_000);

  test('video the browser cannot decode gets an H.264 proxy', async () => {
    const res = await upload(clip, 'Clip one.avi');
    const video = res.data.entry;
    expect(video).toMatchObject({ kind: 'video', width: 160, height: 120, durationFrames: 30, proxy: `cache/proxy/${video.sha256}.mp4` });
    await post('/api/episodes/ep1/prepare', { media: { v1: video } });
    const codec = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,pix_fmt', '-of', 'csv=p=0', join(dir(), video.proxy!)]).toString().trim();
    expect(codec).toBe('h264,yuv420p');
  }, 60_000);

  test('deleting cache/ then reopening the Episode rebuilds everything', async () => {
    const episode = createEpisode();
    const media: Record<string, MediaEntry> = {};
    for (const file of readdirSync(join(dir(), 'media'))) {
      const res = await upload(join(dir(), 'media', file), file);
      media[file] = res.data.entry;
    }
    episode.media = media;
    await ws.store.saveEpisode('ep1', episode, 'save');
    await post('/api/episodes/ep1/prepare', { media });
    rmSync(join(dir(), 'cache'), { recursive: true, force: true });
    const before = await post('/api/episodes/ep1/cache-status', { media }) as { status: Record<string, Record<string, boolean>> };
    expect(Object.values(before.status).flatMap(Object.values).some(Boolean)).toBe(false);
    await fetch(`${base}/api/episodes/ep1`);
    await waitFor(() => Object.values(media).every(m => (m.kind === 'audio' ? (rhubarbAvailable() ? ['lipsync', 'loudness', 'peaks'] as const : ['loudness', 'peaks'] as const) : m.proxy ? ['proxy'] as const : []).every(k => existsSync(join(dir(), cacheFile(m.sha256, k))))), 120_000);
    const after = await post('/api/episodes/ep1/cache-status', { media }) as { status: Record<string, Record<string, boolean>> };
    // without Rhubarb lip sync stays missing (and is reported as a media error)
    expect(Object.values(after.status).flatMap(row => Object.entries(row).filter(([k]) => rhubarbAvailable() || k !== 'lipsync').map(([, v]) => v)).every(Boolean)).toBe(true);
  }, 180_000);

  test('same-named different files never overwrite each other; device names are avoided', async () => {
    const a = join(scratch, 'a.wav'), b = join(scratch, 'b.wav');
    ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=300:duration=0.5', a);
    ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=600:duration=0.5', b);
    const [ra, rb] = await Promise.all([upload(a, 'take.wav'), upload(b, 'take.wav')]);
    expect(new Set([ra.data.entry.file, rb.data.entry.file])).toEqual(new Set(['media/take.wav', 'media/take-2.wav']));
    for (const r of [ra, rb]) expect(createHash('sha256').update(readFileSync(join(dir(), r.data.entry.file))).digest('hex')).toBe(r.data.entry.sha256);
    expect(safeName('nul.wav')).toBe('nul_.wav');
    expect(safeName('My..clip.wav')).toBe('My..clip.wav');
    const dots = await post('/api/episodes/ep1/cache-status', { media: { d: { file: 'media/My..clip.wav', kind: 'image', sha256: 'a'.repeat(64), durationFrames: 0 } } }) as { status?: unknown };
    expect(dots.status).toBeDefined();
  }, 60_000);

  test('prepare on a missing Episode is refused and creates nothing', async () => {
    expect((await fetch(`${base}/api/episodes/nope/prepare`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ media: {} }) })).status).toBe(404);
    expect(existsSync(join(root, 'episodes/nope'))).toBe(false);
  });

  test('clear lip-sync cache, and media entries must stay inside media/', async () => {
    expect((await fetch(`${base}/api/episodes/ep1/cache/lipsync`, { method: 'DELETE', headers: { 'X-Lock-Token': token } })).status).toBe(200);
    expect(existsSync(join(dir(), 'cache/lipsync'))).toBe(false);
    const bad = await fetch(`${base}/api/episodes/ep1/prepare`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ media: { x: { file: 'media/../../x.wav', kind: 'audio', sha256: 'a'.repeat(64), durationFrames: 1 } } }) });
    expect(bad.status).toBe(400);
  });
});

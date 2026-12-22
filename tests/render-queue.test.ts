// The render queue against the real ffmpeg (spec §11): segments, encoders, finalize, cancel,
// resume, discard and Pose hash checks, at a tiny frame size so it runs quickly.
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createWorkspaceServer, type WorkspaceServer } from '../src/server/workspace/http';
import { createEpisode } from '../src/episode/create';
import { encoderArgs, estimateBytes, outputName, parseEncoderOverride, segments } from '../src/server/render/jobs';
import { chooseEncoder } from '../src/server/render/encoder';

const W = 64, H = 36, FRAME = W * H * 4;
/** An open segment fails its job after this long without frames (the real one is 2 min). */
const STALL_MS = 5000;
/** A /render tab's claim on its job lapses after this long without requests (the real one is 60 s). */
const CLAIM_MS = 1500;
let root: string, ws: WorkspaceServer, http: Server, base: string, token: string;

const api = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(`${base}${path}`, init);
  const data = await r.json();
  if (!r.ok) throw Object.assign(new Error(`${r.status} ${data.error}`), { status: r.status });
  return data;
};
const post = (path: string, value?: unknown) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Lock-Token': token }, body: JSON.stringify(value ?? {}) });
/** n frames of one colour, alpha 255 (left half) and 0 (right half). */
const frames = (n: number, rgb: [number, number, number]) => {
  const b = Buffer.alloc(n * FRAME);
  for (let f = 0; f < n; f++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = f * FRAME + (y * W + x) * 4;
    b[i] = rgb[0]; b[i + 1] = rgb[1]; b[i + 2] = rgb[2]; b[i + 3] = x < W / 2 ? 255 : 0;
  }
  return b;
};
const sendFrames = (job: string, seg: number, bytes: Buffer) => api(`/api/render/jobs/${job}/segments/${seg}/frames`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(bytes) });
const probe = (file: string) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-count_frames', '-of', 'json', file], { encoding: 'utf8' })) as { streams: Record<string, string | number>[] };

function episode() {
  const e = createEpisode('landscape');
  e.width = W; e.height = H;
  e.media = { s: { file: 'media/voice.wav', kind: 'audio', sha256: 'a'.repeat(64), durationFrames: 30 } };
  e.avatars = [{ id: 'a', characterId: 'nur', initialPoseId: 'standing', seed: 1, idleMotions: true, listeningReactions: true, speaker: { media: 's', volumeDb: 0 },
    layout: { x: 32, y: 36, scale: 0.02, flip: false }, motions: [], expressions: [], poseSwitches: [], muteMouth: [] }];
  return e;
}

/** Runs a whole job through the routes the /render page uses. */
async function run(kind: 'mp4' | 'alpha', range?: { start: number; end: number }) {
  const { job } = await post('/api/episodes/ep/render', { kind, episode: episode(), range });
  expect((await post('/api/render/next')).job.id).toBe(job.id);
  await post(`/api/render/jobs/${job.id}/audio`);
  for (const s of segments(job.range, job.segmentFrames)) {
    const { frameBytes, encoder } = await post(`/api/render/jobs/${job.id}/segments/${s.index}/start`);
    expect(frameBytes).toBe(FRAME);
    expect(encoder).toEqual(kind === 'mp4' ? { name: 'libx264', hardware: false } : { name: 'prores_ks', hardware: false });
    // batches of ~4 frames, as the page sends them
    for (let f = s.start; f < s.end; f += 4) await sendFrames(job.id, s.index, frames(Math.min(4, s.end - f), [200, 40, 40]));
    await post(`/api/render/jobs/${job.id}/segments/${s.index}/end`);
  }
  return { job, ...(await post(`/api/render/jobs/${job.id}/finalize`)) as { output: string } };
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'puff-render-'));
  ws = createWorkspaceServer(root, { watch: false, segmentFrames: 10, renderStallMs: STALL_MS, renderClaimMs: CLAIM_MS, videoEncoder: 'libx264' });
  await ws.ready;
  http = createServer((req, res) => { void ws.handle(req, res); });
  await new Promise<void>(done => http.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  await api('/api/episodes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'ep' }) });
  mkdirSync(join(root, 'episodes/ep/media'), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '16000', join(root, 'episodes/ep/media/voice.wav')]);
  const pose = join(root, 'library/characters/nur/poses/standing');
  mkdirSync(join(pose, 'built'), { recursive: true });
  writeFileSync(join(pose, 'rig.json'), '{"a":1}');
  writeFileSync(join(pose, 'built/layers.json'), '{}');
  token = (await api('/api/locks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'episode', id: 'ep' }) })).token;
}, 60_000);
// the Episode lock lapses ~15 s after its last heartbeat, and the tests together run longer
beforeEach(async () => {
  token = (await api('/api/locks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'episode', id: 'ep', takeOver: true }) })).token;
});
afterAll(async () => { ws.close(); await new Promise(done => http.close(done)); rmSync(root, { recursive: true, force: true }); });

describe('render jobs (pure)', () => {
  test('segments of 300 frames, outputs never overwrite, the encoders of §11', () => {
    // 10 s segments: a stopped render resumes losing at most 10 s (#75)
    expect(segments({ start: 100, end: 700 })).toEqual([{ index: 0, start: 100, end: 400 }, { index: 1, start: 400, end: 700 }]);
    expect(segments({ start: 0, end: 301 }).map(s => s.end - s.start)).toEqual([300, 1]);
    const when = new Date(2026, 11, 21, 9, 5);
    expect(outputName('ep', 'mp4', when, () => false)).toBe('ep-2026-12-21-0905.mp4');
    expect(outputName('ep', 'alpha', when, n => n === 'ep-2026-12-21-0905-alpha.mov')).toBe('ep-2026-12-21-0905-2-alpha.mov');
    expect(encoderArgs('mp4', 1920, 1080, 'o').join(' ')).toContain('setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709');
    expect(encoderArgs('mp4', 1920, 1080, 'o').join(' ')).toContain('-c:v libx264 -preset medium -crf 18 -profile:v high -an');
    expect(encoderArgs('alpha', 1920, 1080, 'o').join(' ')).toContain('-c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le -alpha_bits 16 -vendor apl0');
    // a GPU encoder (#80): NV12 in, quality close to CRF 18, the BT.709 tags as options too
    const qsv = encoderArgs('mp4', 1920, 1080, 'o', 'h264_qsv').join(' ');
    expect(qsv).toContain('format=nv12,setparams=range=tv');
    expect(qsv).toContain('-c:v h264_qsv -preset medium -global_quality 20 -profile:v high -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv -an');
    expect(encoderArgs('mp4', 1920, 1080, 'o', 'h264_nvenc').join(' ')).toContain('-c:v h264_nvenc -preset p5 -tune hq -rc vbr -cq 19 -b:v 0');
    expect(encoderArgs('mp4', 1920, 1080, 'o', 'h264_amf').join(' ')).toContain('-c:v h264_amf -quality quality -rc cqp -qp_i 18');
    // 30 min of ProRes 4444 at 1080p is tens of GB
    expect(estimateBytes('alpha', 1920, 1080, 54_000) / 1e9).toBeGreaterThan(20);
  });
});

describe('the MP4 encoder (#80)', () => {
  test('PUFF_VIDEO_ENCODER takes ffmpeg names and short ones; anything else is refused', () => {
    expect(parseEncoderOverride(undefined)).toBeNull();
    expect(parseEncoderOverride(' ')).toBeNull();
    expect(parseEncoderOverride('qsv')).toBe('h264_qsv');
    expect(parseEncoderOverride('H264_AMF')).toBe('h264_amf');
    expect(parseEncoderOverride('nvenc')).toBe('h264_nvenc');
    expect(parseEncoderOverride('x264')).toBe('libx264');
    expect(parseEncoderOverride('cpu')).toBe('libx264');
    expect(() => parseEncoderOverride('hevc_qsv')).toThrow(/PUFF_VIDEO_ENCODER=hevc_qsv is not one of/);
  });

  test('the first GPU encoder that encodes wins, in the order nvenc, qsv, amf; else libx264; an override skips the probe', async () => {
    const tried: string[] = [];
    const probe = (works: string[]) => async (e: string) => { tried.push(e); return works.includes(e); };
    expect(await chooseEncoder('', probe(['h264_qsv', 'h264_amf']))).toMatchObject({ encoder: 'h264_qsv', hardware: true });
    expect(tried).toEqual(['h264_nvenc', 'h264_qsv']);
    expect(await chooseEncoder(undefined, probe([]))).toMatchObject({ encoder: 'libx264', hardware: false });
    tried.length = 0;
    expect(await chooseEncoder('amf', probe([]))).toEqual({ encoder: 'h264_amf', hardware: true, reason: 'set by PUFF_VIDEO_ENCODER' });
    expect(tried).toEqual([]);
  });
});

describe('render queue with ffmpeg', () => {
  test('an MP4 range render: 25 frames in 3 segments, joined, mastered AAC, BT.709 tags; the job folder goes', async () => {
    const { job, output } = await run('mp4', { start: 3, end: 28 });
    const file = join(root, 'episodes/ep', output);
    expect(existsSync(file)).toBe(true);
    const [video, audio] = probe(file).streams;
    expect(video).toMatchObject({ codec_name: 'h264', profile: 'High', pix_fmt: 'yuv420p', color_range: 'tv', color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709', width: W, height: H, r_frame_rate: '30/1', nb_read_frames: '25' });
    expect(audio).toMatchObject({ codec_name: 'aac', sample_rate: '48000', channels: 2 });
    expect(Number(audio.duration)).toBeCloseTo(25 / 30, 1);
    expect(existsSync(join(root, 'episodes/ep/exports/.jobs', job.id))).toBe(false);
    // a second render never overwrites the first
    const again = await run('mp4', { start: 3, end: 28 });
    expect(again.output).not.toBe(output);
    expect(existsSync(file)).toBe(true);
  }, 120_000);

  test('an Alpha render: ProRes 4444 with alpha and pcm_s24le', async () => {
    const { output } = await run('alpha', { start: 0, end: 12 });
    expect(output).toMatch(/-alpha\.mov$/);
    const [video, audio] = probe(join(root, 'episodes/ep', output)).streams;
    // encoded 10-bit 4:4:4:4; ffmpeg's ProRes decoder reports its 12-bit output format
    expect(String(video.pix_fmt)).toMatch(/^yuva444p1[02]le$/);
    expect(video).toMatchObject({ codec_name: 'prores', profile: '4444', nb_read_frames: '12', color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709' });
    // the colour comes back as sent (BT.709 both ways)
    const rgb = execFileSync('ffmpeg', ['-v', 'error', '-i', join(root, 'episodes/ep', output), '-frames:v', '1', '-vf', 'scale=in_color_matrix=bt709:in_range=tv,format=rgb24', '-f', 'rawvideo', '-']);
    const px = [...rgb.subarray((2 * W + 4) * 3, (2 * W + 4) * 3 + 3)];
    expect(Math.max(...px.map((v, i) => Math.abs(v - [200, 40, 40][i])))).toBeLessThan(6);
    expect(audio).toMatchObject({ codec_name: 'pcm_s24le', sample_rate: '48000', channels: 2 });
    // the straight-alpha halves survive: decode the first frame's alpha plane
    const alpha = execFileSync('ffmpeg', ['-v', 'error', '-i', join(root, 'episodes/ep', output), '-frames:v', '1', '-vf', 'alphaextract,format=gray', '-f', 'rawvideo', '-']);
    expect(alpha[2 * W + 4]).toBeGreaterThan(250);
    expect(alpha[2 * W + W - 4]).toBeLessThan(5);
  }, 120_000);

  test('cancel deletes the partial segment and keeps the job resumable; discard deletes it', async () => {
    const { job } = await post('/api/episodes/ep/render', { kind: 'mp4', episode: episode(), range: { start: 0, end: 25 } });
    await post('/api/render/next');
    const dir = join(root, 'episodes/ep/exports/.jobs', job.id);
    await post(`/api/render/jobs/${job.id}/segments/0/start`);
    await sendFrames(job.id, 0, frames(10, [0, 0, 0]));
    await post(`/api/render/jobs/${job.id}/segments/0/end`);
    await post(`/api/render/jobs/${job.id}/segments/1/start`);
    await sendFrames(job.id, 1, frames(4, [0, 0, 0]));
    expect((await post(`/api/render/jobs/${job.id}/cancel`)).job.state).toBe('cancelled');
    expect(readdirSync(dir)).not.toContain('seg_001.mp4.part');
    expect(readdirSync(dir)).toContain('seg_000.mp4');
    // the page's next POST learns it was cancelled
    await expect(sendFrames(job.id, 1, frames(1, [0, 0, 0]))).rejects.toMatchObject({ status: 409 });
    // a failure reported by a request that lost the race with Cancel leaves it cancelled
    expect((await post(`/api/render/jobs/${job.id}/fail`, { error: 'ffmpeg exited with null' })).job.state).toBe('cancelled');
    // queued or running jobs protect their Episode from deletion
    expect((await post(`/api/render/jobs/${job.id}/resume`)).job.state).toBe('queued');
    expect((await post(`/api/render/jobs/${job.id}/fail`, { error: 'The job is queued.' })).job.state).toBe('queued');
    expect(ws.renders.renderingEpisodes().has('ep')).toBe(true);
    const resumed = (await post('/api/render/next')).job;
    expect(resumed.segmentsDone).toEqual([0]);
    // a changed Library Pose is reported, and a restart drops the segments
    expect((await api(`/api/render/jobs/${job.id}/changed-poses`)).changed).toEqual([]);
    writeFileSync(join(root, 'library/characters/nur/poses/standing/rig.json'), '{"a":2}');
    expect((await api(`/api/render/jobs/${job.id}/changed-poses`)).changed).toEqual(['nur/standing']);
    expect((await post(`/api/render/jobs/${job.id}/restart`)).job.segmentsDone).toEqual([]);
    expect((await api(`/api/render/jobs/${job.id}/changed-poses`)).changed).toEqual([]);
    await api(`/api/render/jobs/${job.id}`, { method: 'DELETE' });
    expect(existsSync(dir)).toBe(false);
    expect(ws.renders.renderingEpisodes().has('ep')).toBe(false);
  }, 60_000);

  test('a segment that gets no frames fails its job with a message; Resume keeps the finished segments (#75)', async () => {
    const { job } = await post('/api/episodes/ep/render', { kind: 'mp4', episode: episode(), range: { start: 0, end: 25 } });
    await post('/api/render/next');
    const dir = join(root, 'episodes/ep/exports/.jobs', job.id);
    await post(`/api/render/jobs/${job.id}/segments/0/start`);
    await sendFrames(job.id, 0, frames(10, [0, 0, 0]));
    await post(`/api/render/jobs/${job.id}/segments/0/end`);
    await post(`/api/render/jobs/${job.id}/segments/1/start`);
    await sendFrames(job.id, 1, frames(2, [0, 0, 0]));
    // the /render tab hangs: no more frames come
    await expect.poll(async () => (await api(`/api/render/jobs/${job.id}`)).job.state, { timeout: STALL_MS + 10_000, interval: 250 }).toBe('failed');
    const failed = (await api(`/api/render/jobs/${job.id}`)).job;
    expect(failed.error).toMatch(/^The render page sent no frames for 5 s: it hung, crashed or was closed\./);
    expect(readdirSync(dir)).toContain('seg_000.mp4');
    expect(readdirSync(dir)).not.toContain('seg_001.mp4.part');
    // a page that wakes up learns the job stopped
    await expect(sendFrames(job.id, 1, frames(1, [0, 0, 0]))).rejects.toMatchObject({ status: 409 });
    expect((await post(`/api/render/jobs/${job.id}/resume`)).job.state).toBe('queued');
    expect((await post('/api/render/next')).job.segmentsDone).toEqual([0]);
    await api(`/api/render/jobs/${job.id}`, { method: 'DELETE' });
  }, 60_000);

  test('next() is serialized: calls at once all get the same job, and only one job runs', async () => {
    const a = (await post('/api/episodes/ep/render', { kind: 'mp4', episode: episode(), range: { start: 0, end: 5 } })).job;
    const b = (await post('/api/episodes/ep/render', { kind: 'mp4', episode: episode(), range: { start: 5, end: 10 } })).job;
    const got = await Promise.all([post('/api/render/next'), post('/api/render/next'), post('/api/render/next')]);
    expect(got.map(g => g.job.id)).toEqual([a.id, a.id, a.id]);
    expect((await api('/api/render/jobs')).jobs.filter((j: { state: string }) => j.state === 'running')).toHaveLength(1);
    for (const j of [a, b]) await api(`/api/render/jobs/${j.id}`, { method: 'DELETE' });
  }, 60_000);

  test('a /render tab polling next() while a job is being queued: both saves of job.json land (#63)', async () => {
    // queuing opens /render first, so its next() can take the job while create() is still writing it
    for (let i = 0; i < 10; i++) {
      let queued = false;
      const statuses: number[] = [];
      const poll = (async () => { while (!queued) statuses.push((await fetch(`${base}/api/render/next`, { method: 'POST' })).status); })();
      const created = await post('/api/episodes/ep/render', { kind: 'mp4', episode: episode(), range: { start: 0, end: 5 } }).finally(() => { queued = true; });
      await poll;
      statuses.push((await fetch(`${base}/api/render/next`, { method: 'POST' })).status);
      expect(statuses.filter(s => s !== 200)).toEqual([]);
      await api(`/api/render/jobs/${created.job.id}`, { method: 'DELETE' });
    }
  }, 60_000);

  test('one runner holds a job: a /render tab in another browser waits, its frames are refused, and it takes over a lapsed or released claim (#103)', async () => {
    const as = (runner: string) => ({ 'X-Render-Runner': runner });
    const postAs = (runner: string, path: string, value?: unknown) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...as(runner) }, body: JSON.stringify(value ?? {}) });
    const framesAs = (runner: string, job: string, seg: number, bytes: Buffer) => api(`/api/render/jobs/${job}/segments/${seg}/frames`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...as(runner) }, body: new Uint8Array(bytes) });
    const taken = { status: 409, message: '409 Another /render tab is running this job.' };
    const { job } = await post('/api/episodes/ep/render', { kind: 'mp4', episode: episode(), range: { start: 0, end: 15 } });
    // both tabs ask at once (the issue's two browsers): one gets the job, the other is told it is taken
    const [a, b] = await Promise.all([postAs('tab-a', '/api/render/next'), postAs('tab-b', '/api/render/next')]);
    expect(a.job.id).toBe(job.id);
    expect(b).toMatchObject({ job: null, busy: { id: job.id, episodeId: 'ep' } });
    await postAs('tab-a', `/api/render/jobs/${job.id}/audio`);
    await postAs('tab-a', `/api/render/jobs/${job.id}/segments/0/start`);
    await framesAs('tab-a', job.id, 0, frames(6, [9, 9, 9]));
    // the other tab can't open the segment again, add frames to it, or fail the job
    await expect(postAs('tab-b', `/api/render/jobs/${job.id}/segments/0/start`)).rejects.toMatchObject(taken);
    await expect(framesAs('tab-b', job.id, 0, frames(4, [9, 9, 9]))).rejects.toMatchObject(taken);
    await expect(postAs('tab-b', `/api/render/jobs/${job.id}/fail`, { error: 'Segment 0 got 14 of 10 frames.' })).rejects.toMatchObject(taken);
    await expect(postAs('tab-b', `/api/render/jobs/${job.id}/heartbeat`)).rejects.toMatchObject(taken);
    expect((await postAs('tab-a', `/api/render/jobs/${job.id}/heartbeat`)).held).toBe(true);
    // so the segment gets exactly its frames (the bug: "Segment 0 got 336 of 300 frames")
    await framesAs('tab-a', job.id, 0, frames(4, [9, 9, 9]));
    expect((await postAs('tab-a', `/api/render/jobs/${job.id}/segments/0/end`)).job.segmentsDone).toEqual([0]);
    // the holder stops renewing (hung or closed without a word): the claim lapses and the other tab takes over
    await postAs('tab-a', `/api/render/jobs/${job.id}/segments/1/start`);
    expect((await postAs('tab-b', '/api/render/next')).busy?.id).toBe(job.id);
    await new Promise(done => setTimeout(done, CLAIM_MS + 200));
    expect((await postAs('tab-b', '/api/render/next')).job).toMatchObject({ id: job.id, state: 'running', segmentsDone: [0] });
    // the stale tab is refused from then on, even though tab-b hasn't sent anything yet
    await expect(framesAs('tab-a', job.id, 1, frames(1, [9, 9, 9]))).rejects.toMatchObject(taken);
    expect((await postAs('tab-a', '/api/render/next')).busy?.id).toBe(job.id);
    // a closing tab releases its claim (sendBeacon) mid-segment, so a waiting one takes over at once
    await postAs('tab-b', `/api/render/jobs/${job.id}/segments/1/start`);
    await framesAs('tab-b', job.id, 1, frames(2, [9, 9, 9]));
    await post('/api/render/runners/tab-b/release');
    expect((await postAs('tab-a', '/api/render/next')).job.id).toBe(job.id);
    // the closed tab's open segment went with the hand-over: its stall timer doesn't fail the job
    await new Promise(done => setTimeout(done, STALL_MS + 500));
    expect((await api(`/api/render/jobs/${job.id}`)).job.state).toBe('running');
    await postAs('tab-a', `/api/render/jobs/${job.id}/segments/1/start`);
    await framesAs('tab-a', job.id, 1, frames(5, [9, 9, 9]));
    await postAs('tab-a', `/api/render/jobs/${job.id}/segments/1/end`);
    const { output } = await postAs('tab-a', `/api/render/jobs/${job.id}/finalize`);
    expect(probe(join(root, 'episodes/ep', output)).streams[0]).toMatchObject({ nb_read_frames: '15' });
    // Cancel and Resume come from any tab or the editor and drop the claim
    const second = (await post('/api/episodes/ep/render', { kind: 'mp4', episode: episode(), range: { start: 0, end: 5 } })).job;
    expect((await postAs('tab-a', '/api/render/next')).job.id).toBe(second.id);
    await post(`/api/render/jobs/${second.id}/cancel`);
    await post(`/api/render/jobs/${second.id}/resume`);
    expect((await postAs('tab-b', '/api/render/next')).job.id).toBe(second.id);
    await api(`/api/render/jobs/${second.id}`, { method: 'DELETE' });
  }, 60_000);

  test("a /render tab's event stream closing lets go of its job at once (#103)", async () => {
    const { job } = await post('/api/episodes/ep/render', { kind: 'mp4', episode: episode(), range: { start: 0, end: 5 } });
    const as = (runner: string) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Render-Runner': runner }, body: '{}' });
    const stream = new AbortController();
    const events = await fetch(`${base}/api/events?runner=tab-x`, { signal: stream.signal });
    expect(events.status).toBe(200);
    expect((await api('/api/render/next', as('tab-x'))).job.id).toBe(job.id);
    expect((await api('/api/render/next', as('tab-y'))).busy.id).toBe(job.id);
    stream.abort();
    // a request the closed tab had in flight doesn't take the job back
    await expect.poll(async () => (await fetch(`${base}/api/render/jobs/${job.id}/heartbeat`, as('tab-x'))).status, { timeout: 5000, interval: 100 }).toBe(409);
    expect((await api('/api/render/next', as('tab-y'))).job.id).toBe(job.id);
    await api(`/api/render/jobs/${job.id}`, { method: 'DELETE' });
  }, 30_000);

  test('a short segment is refused, and only whole frames are accepted', async () => {
    const { job } = await post('/api/episodes/ep/render', { kind: 'mp4', episode: episode(), range: { start: 0, end: 5 } });
    await post('/api/render/next');
    await post(`/api/render/jobs/${job.id}/segments/0/start`);
    await expect(sendFrames(job.id, 0, Buffer.alloc(FRAME + 3))).rejects.toMatchObject({ status: 400 });
    await post(`/api/render/jobs/${job.id}/segments/0/start`);
    await sendFrames(job.id, 0, frames(3, [1, 2, 3]));
    await expect(post(`/api/render/jobs/${job.id}/segments/0/end`)).rejects.toMatchObject({ status: 400 });
    await api(`/api/render/jobs/${job.id}`, { method: 'DELETE' });
  }, 60_000);
});

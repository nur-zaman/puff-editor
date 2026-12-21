// Make short from range on disk (spec §12), with the real ffmpeg: trimmed WAVs, sliced cues
// cached under the new hash, copied media, the parent's noise floor, art-fitted Layout.
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createWorkspaceServer, type WorkspaceServer } from '../src/server/workspace/http';
import { createEpisode } from '../src/episode/create';
import { cacheFile } from '../src/media/cache-files';
import { noiseFloor } from '../src/lipsync/talking';
import type { Episode } from '../src/episode/types';

let root: string, ws: WorkspaceServer, http: Server, base: string;
const api = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(`${base}${path}`, init);
  const data = await r.json();
  if (!r.ok) throw Object.assign(new Error(`${r.status} ${data.error}`), { status: r.status });
  return data;
};
const post = (path: string, value?: unknown) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value ?? {}) });
const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const ep = (...p: string[]) => join(root, 'episodes', ...p);

let parent: Episode, voiceSha: string, levels: number[];

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'puff-short-'));
  ws = createWorkspaceServer(root, { watch: false });
  await ws.ready;
  http = createServer((req, res) => { void ws.handle(req, res); });
  await new Promise<void>(done => http.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  await post('/api/episodes', { id: 'ep' });
  mkdirSync(ep('ep', 'media'), { recursive: true });
  // 4 s of 48 kHz stereo, 16-bit
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4:sample_rate=48000', '-ac', '2', '-c:a', 'pcm_s16le', ep('ep', 'media/voice.wav')]);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x32', '-frames:v', '1', ep('ep', 'media/logo.png')]);
  writeFileSync(ep('ep', 'media/unused.png'), readFileSync(ep('ep', 'media/logo.png')));
  voiceSha = sha(ep('ep', 'media/voice.wav'));
  // the parent's caches (so no Rhubarb or analysis runs here)
  levels = Array.from({ length: 120 }, (_, i) => -60 + (i % 7));
  mkdirSync(ep('ep', 'cache/loudness'), { recursive: true });
  mkdirSync(ep('ep', 'cache/peaks'), { recursive: true });
  mkdirSync(ep('ep', 'cache/lipsync'), { recursive: true });
  writeFileSync(ep('ep', cacheFile(voiceSha, 'loudness')), JSON.stringify({ fps: 30, db: levels }));
  writeFileSync(ep('ep', cacheFile(voiceSha, 'peaks')), JSON.stringify({ levels: [] }));
  writeFileSync(ep('ep', cacheFile(voiceSha, 'lipsync')), JSON.stringify({ rhubarb: '1.14.0', duration: 4, mouthCues: [
    { start: 0, end: 1.5, value: 'X' }, { start: 1.5, end: 2.2, value: 'B' }, { start: 2.2, end: 4, value: 'X' }] }));
  // a Library Character whose Pose art is 1000×1200, anchored 100 px above its bottom
  const pose = join(root, 'library/characters/nur/poses/standing');
  mkdirSync(pose, { recursive: true });
  writeFileSync(join(pose, 'rig.json'), JSON.stringify({ version: 1, image: { width: 1000, height: 1200 } }));
  writeFileSync(join(root, 'library/characters/nur/character.json'), JSON.stringify({ name: 'Nur', poses: [{ id: 'standing', name: 'Standing', align: { anchor: [500, 1100], scale: 0.8 } }] }));

  parent = createEpisode('landscape');
  parent.media = {
    voice: { file: 'media/voice.wav', kind: 'audio', sha256: voiceSha, durationFrames: 120 },
    logo: { file: 'media/logo.png', kind: 'image', sha256: sha(ep('ep', 'media/logo.png')), durationFrames: 0, width: 64, height: 32 },
    unused: { file: 'media/unused.png', kind: 'image', sha256: sha(ep('ep', 'media/unused.png')), durationFrames: 0, width: 64, height: 32 },
  };
  parent.avatars = [{ id: 'a', characterId: 'nur', initialPoseId: 'standing', seed: 4, idleMotions: true, listeningReactions: true, speaker: { media: 'voice', volumeDb: 1.5 },
    layout: { x: 960, y: 1080, scale: 1, flip: false }, motions: [], expressions: [], poseSwitches: [], muteMouth: [] }];
  parent.overlays = [[{ id: 'o1', media: 'logo', start: 0, end: 120, sourceIn: 0, loop: false, placement: 'above', box: { x: 100, y: 100, w: 640, h: 320 } },
    { id: 'o2', media: 'unused', start: 100, end: 120, sourceIn: 0, loop: false, placement: 'above', box: { x: 0, y: 0, w: 64, h: 32 } }], []];
  writeFileSync(ep('ep', 'episode.json'), JSON.stringify(parent, null, 2));
}, 60_000);
afterAll(async () => { ws.close(); await new Promise(done => http.close(done)); rmSync(root, { recursive: true, force: true }); });

test('a Short of frames [45, 75): trimmed 24-bit WAV, sliced cues under its hash, copied media, parent noise floor, fitted Layout', async () => {
  const { id, warnings } = await post('/api/episodes/ep/short', { id: 'ep-short', inFrame: 45, outFrame: 75 });
  expect(id).toBe('ep-short');
  expect(warnings).toEqual([]);
  const short = JSON.parse(readFileSync(ep('ep-short', 'episode.json'), 'utf8')) as Episode;
  expect([short.width, short.height]).toEqual([1080, 1920]);
  expect(short.derivedFrom).toEqual({ episodeId: 'ep', inFrame: 45, outFrame: 75 });
  // the WAV: exactly one second at 48 kHz, stereo, 24-bit
  const wav = ep('ep-short', short.media.voice.file);
  const stream = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', wav], { encoding: 'utf8' })).streams[0];
  expect(stream).toMatchObject({ codec_name: 'pcm_s24le', sample_rate: '48000', channels: 2, duration_ts: 48000 });
  expect(short.media.voice).toMatchObject({ kind: 'audio', sha256: sha(wav), durationFrames: 30 });
  // its first sample is the parent's sample 72000 (1.5 s): a 440 Hz sine at that phase
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', wav, '-f', 's16le', '-ac', '1', '-']);
  const first = pcm.readInt16LE(0) / 32768;
  const expected = Math.sin(2 * Math.PI * 440 * 72000 / 48000) * 0.125;
  expect(Math.abs(first - expected)).toBeLessThan(0.002);
  // cues sliced to [1.5 s, 2.5 s) and cached under the new hash, so Rhubarb doesn't run
  expect(JSON.parse(readFileSync(ep('ep-short', cacheFile(sha(wav), 'lipsync')), 'utf8'))).toEqual({ rhubarb: '1.14.0', duration: 1,
    mouthCues: [{ start: 0, end: 0.7, value: 'B' }, { start: 0.7, end: 1, value: 'X' }] });
  // the parent's computed floor, so the gate matches frame for frame
  expect(short.avatars[0].speaker).toEqual({ media: 'voice', volumeDb: 1.5, noiseFloorDb: noiseFloor(levels) });
  expect(short.avatars[0].seed).toBe(4);
  // stacked (one Avatar fills the frame): art 800 px wide at align scale grows to 90% of the 1080 px
  // width, bottom-aligned, stored rounded
  const scale = Math.round(1080 * 0.9 / 800 * 1000) / 1000;
  expect(short.avatars[0].layout).toEqual({ x: 540, y: Math.round(1920 - 100 * 0.8 * (1080 * 0.9 / 800)), scale, flip: false });
  // only media used in the range was copied
  expect(readdirSync(ep('ep-short', 'media')).sort()).toEqual(['logo.png', 'voice.wav']);
  expect(Object.keys(short.media).sort()).toEqual(['logo', 'voice']);
  expect(short.overlays[0][0].box).toEqual({ x: 220, y: Math.round(260 / 1080 * 1920 - 160), w: 640, h: 320 });
  // the Home list shows it under its parent
  const { episodes } = await api('/api/episodes');
  expect(episodes.find((e: { id: string }) => e.id === 'ep-short').parentId).toBe('ep');
}, 60_000);

test('refused: an existing id, a bad range, a bad name; nothing is left behind', async () => {
  await expect(post('/api/episodes/ep/short', { id: 'ep-short', inFrame: 0, outFrame: 30 })).rejects.toMatchObject({ status: 409 });
  await expect(post('/api/episodes/ep/short', { id: 'ep-2', inFrame: 30, outFrame: 30 })).rejects.toMatchObject({ status: 400 });
  await expect(post('/api/episodes/ep/short', { id: 'Bad Name', inFrame: 0, outFrame: 30 })).rejects.toMatchObject({ status: 400 });
  expect(existsSync(ep('ep-2'))).toBe(false);
});

test('two Speaker tracks with one file stem get two WAVs; a media path outside the folder is refused', async () => {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=4:sample_rate=48000', '-c:a', 'aac', ep('ep', 'media/voice.m4a')]);
  const two = structuredClone(parent);
  two.media.voice2 = { file: 'media/voice.m4a', kind: 'audio', sha256: sha(ep('ep', 'media/voice.m4a')), durationFrames: 120 };
  two.avatars.push({ ...structuredClone(two.avatars[0]), id: 'b', speaker: { media: 'voice2', volumeDb: 0 } });
  // the m4a has no cues yet: the Short is made without waiting for Rhubarb, and says so
  const { warnings } = await post('/api/episodes/ep/short', { id: 'ep-two', inFrame: 0, outFrame: 30, episode: two });
  expect(warnings).toEqual(['No lip sync for media/voice.m4a yet: the Short makes its own.']);
  expect(existsSync(ep('ep', cacheFile(two.media.voice2.sha256, 'lipsync')))).toBe(false);
  const short = JSON.parse(readFileSync(ep('ep-two', 'episode.json'), 'utf8')) as Episode;
  expect([short.media.voice.file, short.media.voice2.file]).toEqual(['media/voice.wav', 'media/voice-2.wav']);
  expect(short.media.voice.sha256).not.toBe(short.media.voice2.sha256);
  expect(short.media.voice2.sha256).toBe(sha(ep('ep-two', 'media/voice-2.wav')));

  for (const file of ['../other/x.png', 'C:/x.png', '/etc/x.png']) {
    const bad = structuredClone(parent);
    bad.media.logo = { ...bad.media.logo, file };
    await expect(post('/api/episodes/ep/short', { id: 'ep-bad', inFrame: 0, outFrame: 30, episode: bad })).rejects.toMatchObject({ status: 400 });
  }
  expect(existsSync(ep('ep-bad'))).toBe(false);
}, 60_000);

test('a failure part-way removes the claimed folder', async () => {
  const broken = structuredClone(parent);
  broken.media.voice = { ...broken.media.voice, file: 'media/missing.wav' };
  await expect(post('/api/episodes/ep/short', { id: 'ep-broken', inFrame: 0, outFrame: 30, episode: broken })).rejects.toMatchObject({ status: 500 });
  expect(existsSync(ep('ep-broken'))).toBe(false);
  expect((await api('/api/episodes')).episodes.map((e: { id: string }) => e.id)).not.toContain('ep-broken');
});

test('the editor\'s current document is used when sent, and a range in it is cut', async () => {
  const edited = structuredClone(parent);
  edited.avatars[0].motions = [{ id: 'm', at: 50, motion: 'nod' }];
  await post('/api/episodes/ep/short', { id: 'ep-short-2', inFrame: 30, outFrame: 90, episode: edited });
  const short = JSON.parse(readFileSync(ep('ep-short-2', 'episode.json'), 'utf8')) as Episode;
  expect(short.avatars[0].motions).toEqual([{ id: 'm', at: 20, motion: 'nod' }]);
  expect(short.behaviorOffsetFrames).toBe(30);
});

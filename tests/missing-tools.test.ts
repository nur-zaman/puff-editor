// A missing ffmpeg, ffprobe or Rhubarb is named with its fix in cache and render errors, and
// unknown server errors are logged instead of swallowed (issue #76).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { createEpisode } from '../src/episode/create';
import type { MediaEntry } from '../src/episode/types';
import { cacheFile } from '../src/media/cache-files';
import { defaultRhubarb, missingToolMessage, tools } from '../src/server/media/tools';
import { createWorkspaceServer, type WorkspaceServer } from '../src/server/workspace/http';

const NOPE = { ffmpeg: 'C:/nope/ffmpeg.exe', ffprobe: 'C:/nope/ffprobe.exe', rhubarb: 'C:/nope/rhubarb.exe' };
const ENV = { ffmpeg: 'PUFF_FFMPEG', ffprobe: 'PUFF_FFPROBE', rhubarb: 'PUFF_RHUBARB' } as const;
const saved = { tools: { ...tools }, env: Object.fromEntries(Object.values(ENV).map(k => [k, process.env[k]])) };
let root: string, ws: WorkspaceServer, http: Server, base: string, token: string, voice: MediaEntry;

const api = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(`${base}${path}`, init);
  return { status: r.status, data: await r.json() as Record<string, unknown> };
};
const post = (path: string, value?: unknown) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Lock-Token': token }, body: JSON.stringify(value ?? {}) });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'puff-notools-'));
  ws = createWorkspaceServer(root, { watch: false });
  ws.events.send = () => undefined;
  await ws.ready;
  http = createServer((req, res) => { void ws.handle(req, res); });
  await new Promise<void>(done => http.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  await ws.store.createEpisode('ep', 'landscape');
  mkdirSync(join(root, 'episodes/ep/media'), { recursive: true });
  // made with the real ffmpeg before the tools go missing
  const file = join(root, 'episodes/ep/media/voice.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '16000', file]);
  voice = { file: 'media/voice.wav', kind: 'audio', sha256: createHash('sha256').update(readFileSync(file)).digest('hex'), durationFrames: 30 };
  token = ws.locks.acquire('episode:ep').token!;
  for (const name of ['ffmpeg', 'ffprobe', 'rhubarb'] as const) { tools[name] = NOPE[name]; process.env[ENV[name]] = NOPE[name]; }
}, 60_000);
afterAll(async () => {
  Object.assign(tools, saved.tools);
  for (const [k, v] of Object.entries(saved.env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  ws.close(); http.closeAllConnections(); await new Promise(done => http.close(done));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('missing tools', () => {
  test('the message names the tool, where it was looked for and the fix', () => {
    expect(missingToolMessage('ffmpeg')).toContain('ffmpeg was not found at PUFF_FFMPEG=C:/nope/ffmpeg.exe');
    expect(missingToolMessage('ffprobe')).toContain('PUFF_FFPROBE=C:/nope/ffprobe.exe');
    expect(missingToolMessage('ffmpeg')).toContain('ffmpeg (with ffprobe) is a prerequisite: see "Running it" in the README.');
    // a PUFF_RHUBARB of the user's own is never installed into: the message says to point it at rhubarb.exe
    expect(missingToolMessage('rhubarb')).toBe("Rhubarb was not found at PUFF_RHUBARB=C:/nope/rhubarb.exe, so lip sync can't be made. Point PUFF_RHUBARB at rhubarb.exe, or unset it and install Rhubarb into vendor/rhubarb: run `npm run setup`, or start.bat.");
    const env = { ffmpeg: process.env.PUFF_FFMPEG, rhubarb: process.env.PUFF_RHUBARB };
    delete process.env.PUFF_FFMPEG; delete process.env.PUFF_RHUBARB; tools.rhubarb = defaultRhubarb;
    try {
      expect(missingToolMessage('ffmpeg')).toMatch(/^ffmpeg was not found on PATH\..*set PUFF_FFMPEG.*prerequisite/);
      expect(missingToolMessage('rhubarb')).toBe(`Rhubarb was not found at ${defaultRhubarb}, so lip sync can't be made. To install it, run \`npm run setup\`, or start.bat (or use Install Rhubarb in the editor).`);
    } finally { process.env.PUFF_FFMPEG = env.ffmpeg; process.env.PUFF_RHUBARB = env.rhubarb; tools.rhubarb = NOPE.rhubarb; }
  });

  test('preparing caches reports the missing ffmpeg and Rhubarb once each, and cache-status keeps reporting them', async () => {
    const media = { s1: voice, s2: { ...voice } };
    const prepared = await post('/api/episodes/ep/prepare', { media });
    expect(prepared.status).toBe(200);
    expect(prepared.data.errors).toEqual([missingToolMessage('rhubarb'), missingToolMessage('ffmpeg')]);
    const status = await post('/api/episodes/ep/cache-status', { media });
    expect(status.data.errors).toEqual([missingToolMessage('rhubarb'), missingToolMessage('ffmpeg')]);
  }, 30_000);

  test('importing without ffprobe names ffprobe', async () => {
    const r = await api('/api/episodes/ep/media?name=x.wav', { method: 'POST', body: readFileSync(join(root, 'episodes/ep/media/voice.wav')), headers: { 'X-Lock-Token': token } });
    expect(r.status).toBe(422);
    expect(r.data.error).toBe(`Could not import x.wav: ${missingToolMessage('ffprobe')}`);
    // the same content was there already (voice.wav): that file stays
    expect(readdirSync(join(root, 'episodes/ep/media'))).toEqual(['voice.wav']);
  });

  test('a refused import leaves no file in media/ (#108)', async () => {
    const r = await api('/api/episodes/ep/media?name=host.wav', { method: 'POST', body: Buffer.from('RIFF not really a wave file'), headers: { 'X-Lock-Token': token } });
    expect(r.status).toBe(422);
    expect(r.data.error).toBe(`Could not import host.wav: ${missingToolMessage('ffprobe')}`);
    expect(readdirSync(join(root, 'episodes/ep/media'))).toEqual(['voice.wav']);
  });

  const speaking = () => {
    const episode = createEpisode('landscape');
    episode.media = { s: voice };
    episode.avatars = [{ id: 'a', characterId: 'nur', initialPoseId: 'standing', seed: 1, idleMotions: true, listeningReactions: true, speaker: { media: 's', volumeDb: 0 },
      layout: { x: 960, y: 1080, scale: 0.5, flip: false }, motions: [], expressions: [], poseSwitches: [], muteMouth: [] }];
    return episode;
  };
  /** Any file that exists stands in for an installed Rhubarb (it is never run in these tests). */
  const withRhubarb = async <T>(work: () => Promise<T>) => { tools.rhubarb = process.execPath; try { return await work(); } finally { tools.rhubarb = NOPE.rhubarb; } };

  test('without Rhubarb a render with a Speaker is refused, naming Rhubarb and how to install it', async () => {
    const r = await post('/api/episodes/ep/render', { kind: 'mp4', episode: speaking() });
    expect(r).toEqual({ status: 424, data: { error: missingToolMessage('rhubarb') } });
    expect((await api('/api/render/jobs')).data.jobs).toEqual([]);
  });

  test('without Rhubarb a render goes ahead when every Speaker already has its lip sync, and is refused when one is missing (#108)', async () => {
    const lipsync = join(root, 'episodes/ep', cacheFile(voice.sha256, 'lipsync'));
    mkdirSync(join(lipsync, '..'), { recursive: true });
    writeFileSync(lipsync, JSON.stringify({ rhubarb: '1.14.0', duration: 1, mouthCues: [] }));
    try {
      const { status, data } = await post('/api/episodes/ep/render', { kind: 'mp4', episode: speaking() });
      expect(status).toBe(201);
      const id = (data.job as { id: string }).id;
      await post('/api/render/next');
      // Prepare doesn't fail it either (ffmpeg is missing too here: that is only a warning at Prepare)
      const prepared = await post(`/api/render/jobs/${id}/prepare`);
      expect(prepared.status).toBe(200);
      await post(`/api/render/jobs/${id}/cancel`);
      await api(`/api/render/jobs/${id}`, { method: 'DELETE' });
      // a second Speaker whose lip sync was never made: refused, as before
      const two = speaking();
      two.media.t = { ...voice, file: 'media/other.wav', sha256: 'b'.repeat(64) };
      two.avatars.push({ ...two.avatars[0], id: 'b', speaker: { media: 't', volumeDb: 0 } });
      expect(await post('/api/episodes/ep/render', { kind: 'mp4', episode: two })).toEqual({ status: 424, data: { error: missingToolMessage('rhubarb') } });
    } finally { rmSync(lipsync, { force: true }); }
  }, 30_000);

  test('a job queued while Rhubarb was there fails at Prepare once it is gone, instead of rendering without lip sync', async () => {
    const { data } = await withRhubarb(() => post('/api/episodes/ep/render', { kind: 'mp4', episode: speaking() }));
    const id = (data.job as { id: string }).id;
    await post('/api/render/next');
    const prepared = await post(`/api/render/jobs/${id}/prepare`);
    expect(prepared).toEqual({ status: 424, data: { error: missingToolMessage('rhubarb') } });
    expect((await api(`/api/render/jobs/${id}`)).data.job).toMatchObject({ state: 'failed', error: missingToolMessage('rhubarb') });
    await api(`/api/render/jobs/${id}`, { method: 'DELETE' });
  });

  test('a render whose audio step has no ffmpeg fails with the tool message, not the generic one, and logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await withRhubarb(async () => {
      const { data } = await post('/api/episodes/ep/render', { kind: 'mp4', episode: speaking() });
      expect(data.error).toBeUndefined();
      const id = (data.job as { id: string }).id;
      await post('/api/render/next');
      const prepared = await post(`/api/render/jobs/${id}/prepare`);
      expect((prepared.data.job as { warnings: string[] }).warnings).toContain(`Prepare: ${missingToolMessage('ffmpeg')}`);
      const audio = await post(`/api/render/jobs/${id}/audio`);
      expect(audio.status).toBe(500);
      expect(audio.data.error).toBe(missingToolMessage('ffmpeg'));
      expect(log).toHaveBeenCalledWith(expect.stringContaining(missingToolMessage('ffmpeg')));
      await post(`/api/render/jobs/${id}/cancel`);
    });
  }, 30_000);

  test('a missing Rhubarb that is installed later stops being reported', async () => {
    const media = { s1: voice };
    await post('/api/episodes/ep/prepare', { media });
    expect((await post('/api/episodes/ep/cache-status', { media })).data.errors).toContain(missingToolMessage('rhubarb'));
    await withRhubarb(async () => {
      expect((await post('/api/episodes/ep/cache-status', { media })).data.errors).toEqual([missingToolMessage('ffmpeg')]);
    });
  });

  test('an unknown error is logged with its stack and answered with the generic message', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const boom = new Error('boom');
    vi.spyOn(ws.store, 'listEpisodes').mockRejectedValue(boom);
    const r = await api('/api/episodes');
    expect(r).toEqual({ status: 500, data: { error: 'Workspace operation failed.' } });
    expect(log).toHaveBeenCalledWith('[workspace] GET /api/episodes failed:', boom);
  });
});

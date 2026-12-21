// A missing ffmpeg, ffprobe or Rhubarb is named with its fix in cache and render errors, and
// unknown server errors are logged instead of swallowed (issue #76).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { createEpisode } from '../src/episode/create';
import type { MediaEntry } from '../src/episode/types';
import { missingToolMessage, tools } from '../src/server/media/tools';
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
    expect(missingToolMessage('rhubarb')).toMatch(/^Rhubarb was not found at PUFF_RHUBARB=C:\/nope\/rhubarb.exe.*npm run setup/);
    const env = process.env.PUFF_FFMPEG;
    delete process.env.PUFF_FFMPEG;
    try { expect(missingToolMessage('ffmpeg')).toMatch(/^ffmpeg was not found on PATH\..*set PUFF_FFMPEG/); }
    finally { process.env.PUFF_FFMPEG = env; }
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
  });

  test('a render whose audio step has no ffmpeg fails with the tool message, not the generic one, and logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const episode = createEpisode('landscape');
    episode.media = { s: voice };
    episode.avatars = [{ id: 'a', characterId: 'nur', initialPoseId: 'standing', seed: 1, idleMotions: true, listeningReactions: true, speaker: { media: 's', volumeDb: 0 },
      layout: { x: 960, y: 1080, scale: 0.5, flip: false }, motions: [], expressions: [], poseSwitches: [], muteMouth: [] }];
    const { data } = await post('/api/episodes/ep/render', { kind: 'mp4', episode });
    expect(data.error).toBeUndefined();
    const id = (data.job as { id: string }).id;
    await post('/api/render/next');
    const prepared = await post(`/api/render/jobs/${id}/prepare`);
    expect((prepared.data.job as { warnings: string[] }).warnings).toContain(`Prepare: ${missingToolMessage('rhubarb')}`);
    const audio = await post(`/api/render/jobs/${id}/audio`);
    expect(audio.status).toBe(500);
    expect(audio.data.error).toBe(missingToolMessage('ffmpeg'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining(missingToolMessage('ffmpeg')));
    await post(`/api/render/jobs/${id}/cancel`);
  }, 30_000);

  test('an unknown error is logged with its stack and answered with the generic message', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const boom = new Error('boom');
    vi.spyOn(ws.store, 'listEpisodes').mockRejectedValue(boom);
    const r = await api('/api/episodes');
    expect(r).toEqual({ status: 500, data: { error: 'Workspace operation failed.' } });
    expect(log).toHaveBeenCalledWith('[workspace] GET /api/episodes failed:', boom);
  });
});

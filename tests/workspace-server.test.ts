import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createWorkspaceServer, type WorkspaceServer } from '../src/server/workspace/http';
import { EventHub, poseOfChange, POSE_DEBOUNCE_MS } from '../src/server/workspace/events';
import { LockTable, LOCK_TTL_MS } from '../src/server/workspace/locks';
import { workspaceRoot } from '../src/server/workspace/plugin';
import { createEpisode } from '../src/episode/create';
import { cacheFile } from '../src/media/cache-files';

let root: string, ws: WorkspaceServer, http: Server, base: string;
let rendering = new Set<string>();
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'puff-ws-'));
  rendering = new Set();
  ws = createWorkspaceServer(root, { renderingEpisodes: () => rendering, watch: false });
  http = createServer((req, res) => { void ws.handle(req, res).then(h => { if (!h) { res.statusCode = 404; res.end(); } }); });
  await new Promise<void>(done => http.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
});
afterEach(() => { ws.close(); http.closeAllConnections(); http.close(); });

async function api(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, headers: res.headers };
}
const lock = async (id: string, takeOver = false) => (await api('/api/locks', 'POST', { kind: 'episode', id, takeOver })).data as { token: string | null; readOnly: boolean };

describe('Workspace root', () => {
  test('PUFF_WORKSPACE wins, else ./workspace beside the app', () => {
    expect(workspaceRoot('/app', { PUFF_WORKSPACE: '/data/ws' })).toBe(resolve('/data/ws'));
    expect(workspaceRoot('/app', {}).endsWith(join('app', 'workspace'))).toBe(true);
  });
  test('the context route shows the path, and the folders exist', async () => {
    expect((await api('/api/context')).data.workspacePath).toBe(root);
    for (const dir of ['library/characters', 'episodes', '.trash']) expect(existsSync(join(root, dir))).toBe(true);
  });
  test('cross-origin and non-local requests are refused', async () => {
    expect((await api('/api/context', 'GET', undefined, { Origin: 'http://evil.example' })).status).toBe(403);
  });
});

describe('Library', () => {
  test('create, list, rename, align, and refuse bad slugs', async () => {
    expect((await api('/api/library', 'POST', { id: 'Nur Z', name: 'x' })).status).toBe(400);
    expect((await api('/api/library', 'POST', { id: 'nur', name: 'Nur' })).status).toBe(201);
    expect((await api('/api/library', 'POST', { id: 'nur', name: 'Nur' })).status).toBe(409);
    await ws.store.addPose('nur', 'standing', 'Standing', { width: 1000, height: 1400 });
    const listed = (await api('/api/library')).data.characters as { id: string; name: string; poses: { align: unknown }[] }[];
    expect(listed[0]).toMatchObject({ id: 'nur', name: 'Nur', poses: [{ id: 'standing', align: { anchor: [500, 1400], scale: 1 } }] });
    const patched = await api('/api/library/nur', 'PATCH', { name: 'Nur Z', poses: [{ id: 'standing', align: { anchor: [480, 1390], scale: 1.1 } }] });
    expect(patched.data).toMatchObject({ name: 'Nur Z', poses: [{ align: { anchor: [480, 1390], scale: 1.1 } }] });
    expect((await api('/api/library/nur', 'PATCH', { poses: [{ id: 'standing', align: { anchor: [1], scale: 0 } }] })).status).toBe(400);
  });

  test('deleting a Character or Pose in use is refused and lists the Episodes', async () => {
    await api('/api/library', 'POST', { id: 'nur', name: 'Nur' });
    await ws.store.addPose('nur', 'standing', 'Standing', null);
    await ws.store.addPose('nur', 'sitting', 'Sitting', null);
    const episode = createEpisode();
    episode.media.m1 = { file: 'media/a.wav', kind: 'audio', sha256: 'x', durationFrames: 30 };
    episode.avatars.push({ id: 'a1', characterId: 'nur', initialPoseId: 'standing', seed: 1, idleMotions: true, listeningReactions: true,
      speaker: { media: 'm1', volumeDb: 0 }, layout: { x: 0, y: 0, scale: 1, flip: false }, motions: [], expressions: [],
      poseSwitches: [{ id: 's1', at: 10, poseId: 'sitting', transition: 'cut', fadeFrames: 0 }], muteMouth: [] });
    await ws.store.createEpisode('ep1', 'landscape', episode);
    const refused = await api('/api/library/nur', 'DELETE');
    expect(refused).toMatchObject({ status: 409, data: { detail: { episodes: ['ep1'] } } });
    expect((await api('/api/library/nur/poses/sitting', 'DELETE')).status).toBe(409);
    await ws.store.addPose('nur', 'spare', 'Spare', null);
    expect((await api('/api/library/nur/poses/spare', 'DELETE')).status).toBe(200);
    expect(((await api('/api/library/nur')).data.poses as { id: string }[]).map(p => p.id)).toEqual(['standing', 'sitting']);
  });

  test('Pose files are served, with byte ranges', async () => {
    await api('/api/library', 'POST', { id: 'nur', name: 'Nur' });
    await ws.store.addPose('nur', 'standing', 'Standing', null);
    writeFileSync(join(root, 'library/characters/nur/poses/standing/rig.json'), '0123456789');
    const whole = await fetch(`${base}/files/library/nur/poses/standing/rig.json`);
    expect(await whole.text()).toBe('0123456789');
    const part = await fetch(`${base}/files/library/nur/poses/standing/rig.json`, { headers: { Range: 'bytes=2-5' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(await part.text()).toBe('2345');
    expect((await fetch(`${base}/files/library/nur/poses/standing/..%2F..%2Fcharacter.json`)).status).toBe(400);
  });
});

describe('Episodes', () => {
  test('create, list, open, and save only with the lock', async () => {
    expect((await api('/api/episodes', 'POST', { id: 'ep1' })).status).toBe(201);
    expect((await api('/api/episodes', 'POST', { id: 'short1', kind: 'short' })).status).toBe(201);
    const list = (await api('/api/episodes')).data.episodes as { id: string; short: boolean }[];
    expect(list.map(e => [e.id, e.short])).toEqual([['ep1', false], ['short1', true]]);
    const opened = await api('/api/episodes/ep1');
    expect(opened.data).toMatchObject({ readOnly: false, errors: [] });
    const episode = { ...(opened.data.episode as object), behaviorOffsetFrames: 7 };
    expect((await api('/api/episodes/ep1', 'PUT', { episode })).status).toBe(423);
    const { token } = await lock('ep1');
    expect((await api('/api/episodes/ep1', 'PUT', { episode }, { 'X-Lock-Token': token! })).status).toBe(200);
    expect(((await api('/api/episodes/ep1')).data.episode as { behaviorOffsetFrames: number }).behaviorOffsetFrames).toBe(7);
    expect((await api('/api/episodes/ep1/autosave', 'PUT', { episode: { ...episode, behaviorOffsetFrames: 8 } }, { 'X-Lock-Token': token! })).status).toBe(200);
    expect((await api('/api/episodes/ep1?autosave=1')).data.episode).toMatchObject({ behaviorOffsetFrames: 8 });
    expect((await api('/api/episodes/ep1', 'PUT', { episode: { ...episode, fps: 25 } }, { 'X-Lock-Token': token! })).status).toBe(400);
  });

  test('a second tab is read-only until it takes over; the first then loses the lock', async () => {
    await api('/api/episodes', 'POST', { id: 'ep1' });
    const first = await lock('ep1');
    expect(first.readOnly).toBe(false);
    expect(await lock('ep1')).toEqual({ token: null, readOnly: true });
    const second = await lock('ep1', true);
    expect(second.readOnly).toBe(false);
    expect((await api(`/api/locks/${first.token}/heartbeat`, 'POST')).data.held).toBe(false);
    expect((await api(`/api/locks/${second.token}/heartbeat`, 'POST')).data.held).toBe(true);
  });

  test('deleting moves the Episode to .trash; refused while rendering; Empty trash', async () => {
    await api('/api/episodes', 'POST', { id: 'ep1' });
    rendering.add('ep1');
    expect((await api('/api/episodes/ep1', 'DELETE')).status).toBe(409);
    rendering.delete('ep1');
    const trashed = await api('/api/episodes/ep1', 'DELETE');
    expect(trashed.data.trashedTo).toMatch(/^\.trash\/episode-ep1-\d{8}-\d{6}$/);
    expect(existsSync(join(root, 'episodes/ep1'))).toBe(false);
    expect(readdirSync(join(root, '.trash'))).toHaveLength(1);
    await api('/api/trash/empty', 'POST');
    expect(readdirSync(join(root, '.trash'))).toHaveLength(0);
  });

  test('media is served from the Episode folder', async () => {
    await api('/api/episodes', 'POST', { id: 'ep1' });
    writeFileSync(join(root, 'episodes/ep1/media/a.wav'), Buffer.alloc(100, 7));
    const res = await fetch(`${base}/files/episodes/ep1/media/a.wav`, { headers: { Range: 'bytes=90-' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-type')).toBe('audio/wav');
    expect((await res.arrayBuffer()).byteLength).toBe(10);
  });

  test("a Speaker track's caches come in one answer, null while one is still being made, never a 404 (#108)", async () => {
    await api('/api/episodes', 'POST', { id: 'ep1' });
    const sha = 'c'.repeat(64);
    expect(await api(`/api/episodes/ep1/speaker-cache/${sha}`)).toMatchObject({ status: 200, data: { loudness: null, peaks: null, lipsync: null } });
    mkdirSync(join(root, 'episodes/ep1/cache/peaks'), { recursive: true });
    writeFileSync(join(root, 'episodes/ep1', cacheFile(sha, 'peaks')), JSON.stringify({ levels: [] }));
    expect((await api(`/api/episodes/ep1/speaker-cache/${sha}`)).data).toEqual({ loudness: null, peaks: { levels: [] }, lipsync: null });
    expect((await api('/api/episodes/ep1/speaker-cache/..%2Fepisode.json')).status).toBe(400);
  });
});

describe('review follow-ups', () => {
  test('bad ranges get 416; non-object bodies get 400; a malformed Character is skipped', async () => {
    await api('/api/library', 'POST', { id: 'nur', name: 'Nur' });
    await ws.store.addPose('nur', 'standing', 'Standing', null);
    writeFileSync(join(root, 'library/characters/nur/poses/standing/rig.json'), '0123456789');
    for (const range of ['bytes=200-', 'bytes=5-3']) expect((await fetch(`${base}/files/library/nur/poses/standing/rig.json`, { headers: { Range: range } })).status).toBe(416);
    expect((await api('/api/locks', 'POST', null)).status).toBe(400);
    expect((await api('/api/library/nur', 'PATCH', { poses: {} })).status).toBe(400);
    expect((await api('/api/library/nur', 'PATCH', { poses: [{ id: 'standing', align: { anchor: [0, 0], scale: '2' } }] })).status).toBe(400);
    mkdirSync(join(root, 'library/characters/broken'));
    writeFileSync(join(root, 'library/characters/broken/character.json'), '{"name":"x"}');
    expect(((await api('/api/library')).data.characters as { id: string }[]).map(c => c.id)).toEqual(['nur']);
  });
  test('concurrent Character edits all land', async () => {
    await api('/api/library', 'POST', { id: 'nur', name: 'Nur' });
    await Promise.all(['a', 'b', 'c', 'd'].map(id => ws.store.addPose('nur', id, id, null)));
    expect(((await api('/api/library/nur')).data.poses as unknown[]).length).toBe(4);
  });
  test('two deletes in the same second both reach the trash; the lock is dropped', async () => {
    for (let i = 0; i < 2; i++) {
      await api('/api/episodes', 'POST', { id: 'ep1' });
      const { token } = await lock('ep1');
      expect((await api('/api/episodes/ep1', 'DELETE', undefined, { 'X-Lock-Token': token! })).status).toBe(200);
    }
    expect(readdirSync(join(root, '.trash'))).toHaveLength(2);
    expect((await lock('ep1')).readOnly).toBe(false);
  });
});

describe('locks expire', () => {
  test('a lock without heartbeats expires after ~15 s', () => {
    let now = 0;
    const table = new LockTable(() => now);
    const a = table.acquire('episode:x');
    now += LOCK_TTL_MS - 1;
    expect(table.heartbeat(a.token!)).toBe(true);
    expect(table.acquire('episode:x').readOnly).toBe(true);
    now += LOCK_TTL_MS + 1;
    expect(table.acquire('episode:x').readOnly).toBe(false);
    expect(table.heartbeat(a.token!)).toBe(false);
  });
});

describe('hot-reload', () => {
  test('only rig.json and built/ changes of a Pose count', () => {
    expect(poseOfChange('nur/poses/standing/rig.json')).toEqual(['nur', 'standing']);
    expect(poseOfChange('nur\\poses\\standing\\built\\base.png')).toEqual(['nur', 'standing']);
    expect(poseOfChange('nur/poses/standing/rig.draft.json')).toBeNull();
    expect(poseOfChange('nur/character.json')).toBeNull();
    expect(poseOfChange('nur/poses/standing/work/x.png')).toBeNull();
  });

  test('bursts of changes send one debounced pose-changed event per Pose', () => {
    vi.useFakeTimers();
    try {
      const hub = new EventHub();
      const sent: unknown[] = [];
      hub.send = (event, data) => { sent.push([event, data]); };
      for (const f of ['rig.json', 'built/a.png', 'built/b.png']) hub.libraryChanged(`nur/poses/standing/${f}`);
      hub.libraryChanged('nur/poses/sitting/rig.json');
      vi.advanceTimersByTime(POSE_DEBOUNCE_MS + 1);
      expect(sent).toEqual([['pose-changed', { characterId: 'nur', poseId: 'standing' }], ['pose-changed', { characterId: 'nur', poseId: 'sitting' }]]);
      hub.close();
    } finally { vi.useRealTimers(); }
  });

  test('the Library watcher reaches open tabs over SSE', async () => {
    const live = createWorkspaceServer(mkdtempSync(join(tmpdir(), 'puff-ws-live-')));
    const server = createServer((req, res) => { void live.handle(req, res); });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    try {
      await live.ready;
      mkdirSync(join(live.root, 'library/characters/nur/poses/standing'), { recursive: true });
      const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/events`);
      const reader = res.body!.getReader();
      let text = '';
      const until = Date.now() + 5000;
      setTimeout(() => writeFileSync(join(live.root, 'library/characters/nur/poses/standing/rig.json'), '{}'), 200);
      while (!text.includes('pose-changed') && Date.now() < until) text += new TextDecoder().decode((await reader.read()).value);
      expect(text).toContain('event: pose-changed');
      expect(text).toContain('"poseId":"standing"');
      // the Library folder deleted and recreated (a restore, a test reset): hot-reload keeps working
      rmSync(join(live.root, 'library'), { recursive: true, force: true });
      await new Promise(done => setTimeout(done, POSE_DEBOUNCE_MS + 200));
      text = '';
      mkdirSync(join(live.root, 'library/characters/sam/poses/sitting'), { recursive: true });
      setTimeout(() => writeFileSync(join(live.root, 'library/characters/sam/poses/sitting/rig.json'), '{}'), 200);
      const again = Date.now() + 5000;
      while (!text.includes('"poseId":"sitting"') && Date.now() < again) text += new TextDecoder().decode((await reader.read()).value);
      expect(text).toContain('"characterId":"sam","poseId":"sitting"');
      await reader.cancel();
    } finally { live.close(); server.closeAllConnections(); server.close(); }
  });
});

describe('New Pose', () => {
  const png = () => readFileSync('samples/miko-qipao/source.png');
  const post = (path: string, bytes: Buffer, type = 'image/png') => fetch(base + path, { method: 'POST', headers: { 'Content-Type': type }, body: new Blob([new Uint8Array(bytes)]) });
  test('creates the folder with source.png and a draft rig, aligned by its bottom centre', async () => {
    await api('/api/library', 'POST', { id: 'nur', name: 'Nur' });
    const r = await post('/api/library/nur/poses?id=standing&name=Standing', png());
    expect(r.status).toBe(201);
    const dir = join(root, 'library/characters/nur/poses/standing');
    expect(readFileSync(join(dir, 'source.png')).equals(png())).toBe(true);
    const draft = JSON.parse(readFileSync(join(dir, 'rig.draft.json'), 'utf8'));
    const sample = JSON.parse(readFileSync('samples/miko-qipao/rig.json', 'utf8'));
    expect(draft.image).toEqual(sample.image);
    expect(draft.eyes).toEqual([{ opening: [], roi: [] }, { opening: [], roi: [] }]);
    expect(existsSync(join(dir, 'work'))).toBe(true);
    const character = (await api('/api/library/nur')).data as { poses: { id: string; name: string; align: unknown }[]; poseStatus: Record<string, unknown> };
    expect(character.poses).toEqual([{ id: 'standing', name: 'Standing', align: { anchor: [sample.image.width / 2, sample.image.height], scale: 1 } }]);
    expect(character.poseStatus.standing).toEqual({ rigged: false, draft: true, hasSource: true, built: false, sprites: [] });
  });

  test('refuses non-PNG bodies, bad slugs, duplicates and missing Characters', async () => {
    await api('/api/library', 'POST', { id: 'nur', name: 'Nur' });
    expect((await post('/api/library/nur/poses?id=a', Buffer.from('GIF89a-not-a-png-at-all-really'))).status).toBe(400);
    expect((await post('/api/library/nur/poses?id=a', png(), 'application/json')).status).toBe(400);
    expect((await post('/api/library/nur/poses?id=Bad%20Id', png())).status).toBe(400);
    expect((await post('/api/library/nur/poses?id=a', png())).status).toBe(201);
    expect((await post('/api/library/nur/poses?id=a', png())).status).toBe(409);
    expect((await post('/api/library/ghost/poses?id=a', png())).status).toBe(404);
    expect(readdirSync(join(root, 'library/characters/nur/poses'))).toEqual(['a']);
  });

  test('Pose status reports built layers and drawn sprites', async () => {
    await api('/api/library', 'POST', { id: 'nur', name: 'Nur' });
    await ws.store.addPose('nur', 'p', 'P', null);
    const dir = join(root, 'library/characters/nur/poses/p');
    mkdirSync(join(dir, 'built/sprites'), { recursive: true });
    writeFileSync(join(dir, 'rig.json'), '{}');
    writeFileSync(join(dir, 'built/layers.json'), '{}');
    writeFileSync(join(dir, 'built/sprites/sprites.json'), JSON.stringify({ build: 'x', layers: { mouth_a: {}, eyes_closed_0: {} } }));
    const listed = (await api('/api/library')).data.characters as { poseStatus: Record<string, unknown> }[];
    expect(listed[0].poseStatus.p).toEqual({ rigged: true, draft: false, hasSource: false, built: true, sprites: ['eyes_closed_0', 'mouth_a'] });
  });

  test('deleting a Pose drops its rig editor lock', async () => {
    await api('/api/library', 'POST', { id: 'nur', name: 'Nur' });
    await ws.store.addPose('nur', 'p', 'P', null);
    const held = (await api('/api/locks', 'POST', { kind: 'pose', id: 'nur/p' })).data as { token: string };
    expect((await api('/api/library/nur/poses/p', 'DELETE')).status).toBe(200);
    expect((await api(`/api/locks/${held.token}/heartbeat`, 'POST')).data.held).toBe(false);
  });

  test('a hand-edited bad Pose id does not break the Character page', async () => {
    await api('/api/library', 'POST', { id: 'nur', name: 'Nur' });
    await ws.store.addPose('nur', 'p', 'P', null);
    const file = join(root, 'library/characters/nur/character.json');
    const character = JSON.parse(readFileSync(file, 'utf8'));
    character.poses.push({ id: 'Bad Id', name: 'Bad', align: { anchor: [0, 0], scale: 1 } });
    writeFileSync(file, JSON.stringify(character));
    const r = await api('/api/library/nur');
    expect(r.status).toBe(200);
    expect((r.data.poseStatus as Record<string, { built: boolean }>)['Bad Id'].built).toBe(false);
  });
});

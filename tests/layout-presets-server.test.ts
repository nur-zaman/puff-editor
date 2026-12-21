// Layout presets on the Workspace server: <workspace>/layouts.json, the /api/layouts routes and
// the "layouts" event that refreshes open editors.
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createWorkspaceServer, type WorkspaceServer } from '../src/server/workspace/http';

let root: string, ws: WorkspaceServer, http: Server, base: string;
const file = () => join(root, 'layouts.json');
const call = async (method: string, path: string, value?: unknown) => {
  const r = await fetch(`${base}${path}`, value === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  return { status: r.status, data: await r.json() };
};
const avatars = [{ x: 480, y: 1080, scale: 0.8, flip: false }, { x: 1440, y: 1080, scale: 0.8, flip: true }];
const preset = (name: string, width = 1920, height = 1080, a: unknown = avatars) => ({ name, width, height, avatars: a });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'puff-layouts-'));
  ws = createWorkspaceServer(root, { watch: false });
  await ws.ready;
  http = createServer((req, res) => { void ws.handle(req, res); });
  await new Promise<void>(done => http.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
});
afterAll(async () => { ws.close(); await new Promise(done => http.close(done)); rmSync(root, { recursive: true, force: true }); });
beforeEach(() => { rmSync(file(), { force: true }); vi.restoreAllMocks(); });

test('no layouts.json means an empty list', async () => {
  expect(await call('GET', '/api/layouts')).toEqual({ status: 200, data: { presets: [] } });
  expect(existsSync(file())).toBe(false);
});

test('create returns 201 with the preset and its slug id, and sends a layouts event', async () => {
  const sent = vi.spyOn(ws.events, 'send');
  const r = await call('POST', '/api/layouts', preset('Two Hosts, Side by Side'));
  expect(r.status).toBe(201);
  expect(r.data.preset).toEqual({ id: 'two-hosts-side-by-side', ...preset('Two Hosts, Side by Side') });
  expect(sent).toHaveBeenCalledWith('layouts', { presets: [r.data.preset] });
});

test('list is sorted by name', async () => {
  for (const name of ['zeta', 'Alpha', 'mid']) await call('POST', '/api/layouts', preset(name));
  const r = await call('GET', '/api/layouts');
  expect(r.data.presets.map((p: { name: string }) => p.name)).toEqual(['Alpha', 'mid', 'zeta']);
});

test('the same name at another frame size gets a unique id', async () => {
  const a = await call('POST', '/api/layouts', preset('Interview'));
  const b = await call('POST', '/api/layouts', preset('Interview', 1080, 1920));
  const c = await call('POST', '/api/layouts', preset('interview', 1280, 720));
  expect([a.data.preset.id, b.data.preset.id, c.data.preset.id]).toEqual(['interview', 'interview-2', 'interview-3']);
  expect((await call('GET', '/api/layouts')).data.presets).toHaveLength(3);
});

test('the same name (any case) at the same size saves over and keeps the id', async () => {
  await call('POST', '/api/layouts', preset('Interview'));
  await call('POST', '/api/layouts', preset('Other'));
  const moved = [{ x: 100, y: 900, scale: 1.2, flip: true }];
  const r = await call('POST', '/api/layouts', preset('INTERVIEW', 1920, 1080, moved));
  expect(r.status).toBe(201);
  expect(r.data.preset).toEqual({ id: 'interview', name: 'INTERVIEW', width: 1920, height: 1080, avatars: moved });
  const list = (await call('GET', '/api/layouts')).data.presets;
  expect(list.map((p: { id: string }) => p.id)).toEqual(['interview', 'other']);
  expect(list[0].avatars).toEqual(moved);
});

test('invalid input gives 400 and writes nothing', async () => {
  for (const bad of [
    preset('   '),
    preset('Bad scale', 1920, 1080, [{ x: 0, y: 0, scale: 0, flip: false }]),
    preset('No flip', 1920, 1080, [{ x: 0, y: 0, scale: 1 }]),
    preset('Bad size', 0, 1080),
    { name: 'No avatars', width: 1920, height: 1080 },
  ]) {
    const r = await call('POST', '/api/layouts', bad);
    expect(r.status, JSON.stringify(bad)).toBe(400);
    expect(r.data.error).toMatch(/Invalid Layout preset/);
  }
  expect(existsSync(file())).toBe(false);
});

test('delete returns {deleted: true}, then 404', async () => {
  const { data } = await call('POST', '/api/layouts', preset('Gone'));
  const sent = vi.spyOn(ws.events, 'send');
  expect(await call('DELETE', `/api/layouts/${data.preset.id}`)).toEqual({ status: 200, data: { deleted: true } });
  expect(sent).toHaveBeenCalledWith('layouts', { presets: [] });
  expect((await call('DELETE', `/api/layouts/${data.preset.id}`)).status).toBe(404);
  expect((await call('GET', '/api/layouts')).data.presets).toEqual([]);
});

test('layouts.json holds { presets } with only the placement fields', async () => {
  await call('POST', '/api/layouts', preset('Solo', 1920, 1080, [{ x: 960, y: 1080, scale: 1, flip: false, extra: 'dropped' }]));
  expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({
    presets: [{ id: 'solo', name: 'Solo', width: 1920, height: 1080, avatars: [{ x: 960, y: 1080, scale: 1, flip: false }] }],
  });
});

test('a corrupt layouts.json gives 500 and is never overwritten', async () => {
  writeFileSync(file(), '{ "presets": [ broken');
  const get = await call('GET', '/api/layouts');
  expect(get.status).toBe(500);
  expect(get.data.error).toMatch(/layouts\.json/);
  const post = await call('POST', '/api/layouts', preset('New'));
  expect(post.status).toBe(500);
  expect((await call('DELETE', '/api/layouts/new')).status).toBe(500);
  expect(readFileSync(file(), 'utf8')).toBe('{ "presets": [ broken');
});

test('two concurrent POSTs both persist', async () => {
  const [a, b] = await Promise.all([call('POST', '/api/layouts', preset('Same')), call('POST', '/api/layouts', preset('Same', 1080, 1920))]);
  expect([a.status, b.status]).toEqual([201, 201]);
  expect(new Set([a.data.preset.id, b.data.preset.id])).toEqual(new Set(['same', 'same-2']));
  const many = await Promise.all(['p1', 'p2', 'p3', 'p4', 'p5'].map(n => call('POST', '/api/layouts', preset(n))));
  expect(many.every(r => r.status === 201)).toBe(true);
  expect(JSON.parse(readFileSync(file(), 'utf8')).presets).toHaveLength(7);
});

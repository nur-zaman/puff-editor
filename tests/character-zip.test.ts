import { afterAll, beforeAll, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { createWorkspaceServer } from '../src/server/workspace/http';

const root = mkdtempSync(join(tmpdir(), 'puff-character-zip-'));
const library = join(root, 'library/characters');
const ws = createWorkspaceServer(root, { watch: false });
let server: Server, base: string;
const align = { anchor: [10, 20], scale: 1.5 };
const json = (value: unknown) => strToU8(JSON.stringify(value));
const post = async (body: Uint8Array, type = 'application/zip') => {
  const r = await fetch(`${base}/api/library/import`, { method: 'POST', headers: { 'Content-Type': type }, body: Buffer.from(body) });
  return { status: r.status, data: await r.json() as { id?: string; name?: string; error?: string } };
};
const importZip = (files: Zippable) => post(zipSync(files));

beforeAll(async () => {
  const pose = join(library, 'miko/poses/default');
  mkdirSync(join(pose, 'work'), { recursive: true });
  for (const file of ['source.png', 'rig.json', 'built']) cpSync(join('samples/miko-qipao', file), join(pose, file), { recursive: true });
  writeFileSync(join(pose, 'work/scratch.png'), 'x'); writeFileSync(join(pose, 'tool.exe'), 'x');
  mkdirSync(join(library, 'miko/poses/unlisted')); writeFileSync(join(library, 'miko/poses/unlisted/source.png'), 'x');
  writeFileSync(join(library, 'miko/character.json'), JSON.stringify({ name: 'Miko', poses: [{ id: 'default', name: 'Default', align }] }));
  server = createServer((req, res) => { void ws.handle(req, res); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { ws.close(); server.close(); rmSync(root, { recursive: true, force: true }); });

test('an exported Character imports as a copy with every file, and never replaces one', async () => {
  const response = await fetch(`${base}/api/library/miko/export`);
  expect(response.headers.get('content-disposition')).toBe('attachment; filename="miko.zip"');
  const zip = new Uint8Array(await response.arrayBuffer());
  const names = Object.keys(unzipSync(zip));
  expect(names).toContain('miko/poses/default/built/sprites/sprites.json');
  expect(names.filter(n => /work|unlisted|\.exe/.test(n))).toEqual([]);

  expect(await post(zip)).toEqual({ status: 201, data: { id: 'miko-2', name: 'Miko (2)' } });
  expect(await post(zip)).toEqual({ status: 201, data: { id: 'miko-3', name: 'Miko (3)' } });
  for (const file of ['source.png', 'rig.json', 'built/base.png']) expect(readFileSync(join(library, 'miko-2/poses/default', file)).equals(readFileSync(join(library, 'miko/poses/default', file))), file).toBe(true);
  const { characters } = await (await fetch(`${base}/api/library`)).json() as { characters: { id: string; poses: unknown; poseStatus: Record<string, { built: boolean }> }[] };
  const copy = characters.find(c => c.id === 'miko-2')!;
  expect(copy.poses).toEqual([{ id: 'default', name: 'Default', align }]);
  expect(copy.poseStatus.default.built).toBe(true);
});

test('hand-made zips work: \\ separators, no top folder, a folder name that is no slug', async () => {
  const character = json({ name: 'Zoë', poses: [{ id: 'a', name: 'A', align }] });
  expect((await importZip({ 'My Avatar\\character.json': character, 'My Avatar\\poses\\a\\source.png': strToU8('png') })).data).toEqual({ id: 'my-avatar', name: 'Zoë' });
  expect(existsSync(join(library, 'my-avatar/poses/a/source.png'))).toBe(true);
  expect((await importZip({ 'character.json': character, '__MACOSX/x.png': strToU8('x') })).data).toEqual({ id: 'zoe', name: 'Zoë (2)' });
});

test('bad zips are refused and leave nothing behind', async () => {
  const before = readdirSync(library);
  const good = json({ name: 'X', poses: [{ id: 'a', name: 'A', align }] });
  const cases: [Zippable, RegExp][] = [
    [{ 'x/readme.txt': strToU8('hi') }, /no character\.json/],
    [{ 'x/character.json': strToU8('{') }, /not valid JSON/],
    [{ 'x/character.json': json({ name: 'X', poses: [{ id: '../up', align }] }) }, /bad or repeated id/],
    [{ 'x/character.json': json({ name: 'X', poses: [{ id: 'a' }] }) }, /alignment/],
    [{ 'x/character.json': good, 'x/poses/a/../../../../evil.png': strToU8('x') }, /unsafe name/],
    [{ 'x/character.json': good, 'x/poses/a/C:evil.png': strToU8('x') }, /unsafe name/],
    [{ 'x/character.json': good, 'x/poses/a/nul.png': strToU8('x') }, /unsafe name/],
    [{ 'x/character.json': good, 'x/poses/a/rig.json': json({}) }, /rig of Pose a is invalid/],
  ];
  for (const [files, reason] of cases) {
    const { status, data } = await importZip(files);
    expect(status).toBe(400); expect(data.error).toMatch(reason);
  }
  expect((await post(strToU8('not a zip'))).data.error).toMatch(/not a \.zip/);
  expect((await post(zipSync({}), 'text/plain')).status).toBe(400);
  expect(readdirSync(library)).toEqual(before);
  expect(readdirSync(root).filter(n => n.startsWith('.import-'))).toEqual([]);
});

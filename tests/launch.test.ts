import { afterAll, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bundledTools, chosenWorkspace, findRunning } from '../tools/launch.mjs';

const app = mkdtempSync(join(tmpdir(), 'puff-launch-'));
const servers: Server[] = [];
afterAll(() => { servers.forEach(s => s.close()); rmSync(app, { recursive: true, force: true }); });

test('the Workspace is PUFF_WORKSPACE, else workspace.txt (with or without a BOM), else beside the app', () => {
  expect(chosenWorkspace(app, {})).toBe(join(app, 'workspace'));
  const chosen = join(app, 'My Wörkspace');
  for (const bom of ['', '\uFEFF']) {
    writeFileSync(join(app, 'workspace.txt'), `${bom}${chosen}\r\n`);
    expect(chosenWorkspace(app, {})).toBe(chosen);
  }
  expect(chosenWorkspace(app, { PUFF_WORKSPACE: 'elsewhere' })).toBe(resolve('elsewhere'));
});

test('bundled ffmpeg and ffprobe are used only where the user set none', () => {
  expect(bundledTools(app, {})).toEqual({});
  const dir = join(app, 'vendor', 'ffmpeg');
  mkdirSync(dir, { recursive: true });
  for (const name of ['ffmpeg.exe', 'ffprobe.exe']) writeFileSync(join(dir, name), '');
  expect(bundledTools(app, { PUFF_FFMPEG: 'C:/mine/ffmpeg.exe' })).toEqual({ PUFF_FFPROBE: join(dir, 'ffprobe.exe') });
});

test('a running copy is found only for the same Workspace', async () => {
  const server = createServer((_, res) => { res.end(JSON.stringify({ workspacePath: app })); });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  expect(await findRunning(app, port, 1)).toBe(`http://127.0.0.1:${port}/`);
  expect(await findRunning(join(app, 'other'), port, 1)).toBeNull();
});

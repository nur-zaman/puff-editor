// The Install Rhubarb action (#76): POST /api/tools/rhubarb/install runs tools/fetch-rhubarb.mjs's
// own download, sha256 check and unpack. The network fetch is stubbed; nothing touches vendor/.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { defaultRhubarb, tools } from '../src/server/media/tools';
import { createWorkspaceServer, type WorkspaceServerOptions } from '../src/server/workspace/http';
import { RHUBARB_URL, RHUBARB_VERSION } from '../tools/fetch-rhubarb.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'puff-rhubarb-install-'));
const saved = { env: process.env.PUFF_RHUBARB, rhubarb: tools.rhubarb };
const servers: { http: Server; close: () => void }[] = [];
let zip: Buffer;

/** A zip shaped like the release: one top folder with rhubarb.exe and res/sphinx. */
function fakeRelease() {
  const top = join(scratch, 'release', `Rhubarb-Lip-Sync-${RHUBARB_VERSION}-Windows`);
  mkdirSync(join(top, 'res', 'sphinx'), { recursive: true });
  writeFileSync(join(top, 'rhubarb.exe'), 'not really rhubarb');
  writeFileSync(join(top, 'res', 'sphinx', 'model'), 'x');
  const file = join(scratch, 'release.zip');
  execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-cf', file, '-C', join(scratch, 'release'), `Rhubarb-Lip-Sync-${RHUBARB_VERSION}-Windows`]);
  return readFileSync(file);
}

async function serve(rhubarbInstall: WorkspaceServerOptions['rhubarbInstall']) {
  const ws = createWorkspaceServer(mkdtempSync(join(scratch, 'ws-')), { watch: false, rhubarbInstall });
  const events: { event: string; data: Record<string, unknown> }[] = [];
  ws.events.send = (event, data) => { events.push({ event, data: data as Record<string, unknown> }); };
  await ws.ready;
  const http = createServer((req, res) => { void ws.handle(req, res); });
  await new Promise<void>(done => http.listen(0, '127.0.0.1', done));
  servers.push({ http, close: ws.close });
  const base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  const install = async () => { const r = await fetch(`${base}/api/tools/rhubarb/install`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); return { status: r.status, data: await r.json() as Record<string, unknown> }; };
  return { install, events, status: async () => (await fetch(`${base}/api/tools`)).json() };
}
const stubFetch = (bytes: Buffer) => vi.fn(async (url: string) => { expect(url).toBe(RHUBARB_URL); return new Response(new Uint8Array(bytes), { headers: { 'Content-Length': String(bytes.length) } }); });

beforeAll(() => {
  if (process.platform === 'win32') zip = fakeRelease();
  // installing is allowed only into vendor/rhubarb: PUFF_RHUBARB unset (or set to that path)
  delete process.env.PUFF_RHUBARB;
  tools.rhubarb = defaultRhubarb;
});
afterAll(() => {
  if (saved.env === undefined) delete process.env.PUFF_RHUBARB; else process.env.PUFF_RHUBARB = saved.env;
  tools.rhubarb = saved.rhubarb;
  for (const s of servers) { s.close(); s.http.closeAllConnections(); s.http.close(); }
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe.skipIf(process.platform !== 'win32')('Install Rhubarb', () => {
  test('downloads, checks the sha256, unpacks into the target and reports progress', async () => {
    const target = join(scratch, 'vendor-ok'), get = stubFetch(zip);
    const server = await serve({ target, fetch: get, sha256: createHash('sha256').update(zip).digest('hex') });
    expect((await server.status()).rhubarb).toMatchObject({ installable: true, installing: false });
    const r = await server.install();
    expect(r.status).toBe(200);
    expect(get).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(target, 'rhubarb.exe'), 'utf8')).toBe('not really rhubarb');
    expect(existsSync(join(target, 'res', 'sphinx', 'model'))).toBe(true);
    expect(readFileSync(join(target, '.version'), 'utf8').trim()).toBe(RHUBARB_VERSION);
    const states = server.events.filter(e => e.event === 'rhubarb-install').map(e => e.data.state);
    expect(states[0]).toBe('downloading');
    expect(states.slice(-2)).toEqual(['unpacking', 'done']);
    expect(server.events.find(e => e.data.state === 'downloading' && e.data.received === zip.length)?.data.total).toBe(zip.length);
    // already installed: nothing is downloaded again
    expect((await server.install()).status).toBe(200);
    expect(get).toHaveBeenCalledTimes(1);
  });

  test('a download whose sha256 is not the release one is refused and nothing is unpacked', async () => {
    const target = join(scratch, 'vendor-bad');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // the real expected sha256 (no override): the stubbed bytes can't match it
    const server = await serve({ target, fetch: stubFetch(zip) });
    const r = await server.install();
    expect(r.status).toBe(502);
    expect(r.data.error).toMatch(/^Installing Rhubarb failed: sha256 mismatch: expected 62fa416a.*Run `npm run setup`, or start.bat/);
    expect(existsSync(target) ? readdirSync(target) : []).toEqual([]);
    expect(server.events.at(-1)).toMatchObject({ event: 'rhubarb-install', data: { state: 'failed' } });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  test('a PUFF_RHUBARB pointing anywhere but vendor/rhubarb is never installed into', async () => {
    const get = stubFetch(zip), target = join(scratch, 'vendor-never');
    const server = await serve({ target, fetch: get });
    process.env.PUFF_RHUBARB = join(scratch, 'mine', 'rhubarb.exe');
    tools.rhubarb = process.env.PUFF_RHUBARB;
    try {
      expect((await server.status()).rhubarb.installable).toBe(false);
      const r = await server.install();
      expect(r.status).toBe(409);
      expect(r.data.error).toContain('PUFF_RHUBARB points somewhere other than vendor/rhubarb');
      expect(get).not.toHaveBeenCalled();
      expect(existsSync(target)).toBe(false);
      expect(existsSync(join(scratch, 'mine'))).toBe(false);
      // set to the vendor path itself, it is allowed
      process.env.PUFF_RHUBARB = defaultRhubarb; tools.rhubarb = defaultRhubarb;
      expect((await server.status()).rhubarb.installable).toBe(true);
    } finally { delete process.env.PUFF_RHUBARB; tools.rhubarb = defaultRhubarb; }
  });
});

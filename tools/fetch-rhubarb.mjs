// Downloads Rhubarb Lip Sync 1.14.0 for Windows, checks its sha256 and unpacks it into vendor/rhubarb/.
// Usage: node tools/fetch-rhubarb.mjs [--zip <local zip>]   (the binary is git-ignored; LICENSE.md stays beside it)
// The server's "Install Rhubarb" action runs installRhubarb() from here too.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RHUBARB_VERSION = '1.14.0';
const NAME = `Rhubarb-Lip-Sync-${RHUBARB_VERSION}-Windows`;
export const RHUBARB_URL = `https://github.com/DanielSWolf/rhubarb-lip-sync/releases/download/v${RHUBARB_VERSION}/${NAME}.zip`;
export const RHUBARB_SHA256 = '62fa416a8d5e382a3828ee4bef358ce520d0b4cabdeaea75a7ac266d098d1fe3';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Where Rhubarb is installed: vendor/rhubarb beside the app. */
export const RHUBARB_DIR = join(root, 'vendor', 'rhubarb');

/** @param {string} [target] */
export const rhubarbInstalled = (target = RHUBARB_DIR) => existsSync(join(target, 'rhubarb.exe')) && existsSync(join(target, 'res', 'sphinx'))
  && existsSync(join(target, '.version')) && readFileSync(join(target, '.version'), 'utf8').trim() === RHUBARB_VERSION;

/**
 * Downloads the release zip (or reads `zip`), checks its sha256 and unpacks it into `target`.
 * vendor/rhubarb (and its committed LICENSE.md) is only touched once the unpacked binary is confirmed.
 * `fetch`, `sha256` and `target` are for tests; the app and the CLI always use the defaults.
 * @param {{ target?: string; zip?: string; fetch?: (url: string) => Promise<Response>; sha256?: string;
 *   onProgress?: (p: { phase: 'download'; received: number; total: number } | { phase: 'unpack' }) => void; log?: (line: string) => void }} [options]
 * @returns {Promise<{ already: boolean; target: string }>}
 */
export async function installRhubarb({ target = RHUBARB_DIR, zip, fetch: get = globalThis.fetch, sha256 = RHUBARB_SHA256, onProgress = () => undefined, log = () => undefined } = {}) {
  if (process.platform !== 'win32') throw new Error('Puff Editor bundles the Windows build of Rhubarb; install it on Windows.');
  if (rhubarbInstalled(target)) { log(`Rhubarb ${RHUBARB_VERSION} already at ${target}`); return { already: true, target }; }
  let bytes;
  if (zip) bytes = readFileSync(zip);
  else {
    log(`Downloading ${RHUBARB_URL}`);
    const response = await get(RHUBARB_URL);
    if (!response.ok || !response.body) throw new Error(`Download failed: HTTP ${response.status}`);
    const total = Number(response.headers.get('content-length')) || 0, chunks = [];
    let received = 0;
    for await (const chunk of response.body) { chunks.push(chunk); received += chunk.length; onProgress({ phase: 'download', received, total }); }
    bytes = Buffer.concat(chunks);
  }
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== sha256) throw new Error(`sha256 mismatch: expected ${sha256}, got ${hash}`);
  onProgress({ phase: 'unpack' });
  const scratch = mkdtempSync(join(tmpdir(), 'rhubarb-'));
  try {
    const file = join(scratch, `${NAME}.zip`), out = join(scratch, 'out');
    writeFileSync(file, bytes);
    mkdirSync(out);
    // Windows 10+ ships bsdtar, which reads zip files.
    execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', file, '-C', out, '--strip-components=1'], { stdio: 'pipe', windowsHide: true });
    if (!existsSync(join(out, 'rhubarb.exe')) || !existsSync(join(out, 'res', 'sphinx'))) throw new Error('The zip did not contain rhubarb.exe and res/sphinx.');
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(target, { withFileTypes: true }).filter(e => e.name !== 'LICENSE.md')) rmSync(join(target, entry.name), { recursive: true, force: true });
    cpSync(out, target, { recursive: true });
    writeFileSync(join(target, '.version'), `${RHUBARB_VERSION}\n`);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  log(`Rhubarb ${RHUBARB_VERSION} unpacked into ${target}`);
  return { already: false, target };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const zipArg = process.argv.indexOf('--zip');
  installRhubarb({ zip: zipArg > 0 ? process.argv[zipArg + 1] : undefined, log: line => console.log(line) })
    .catch(error => { console.error(error.message); process.exit(1); });
}

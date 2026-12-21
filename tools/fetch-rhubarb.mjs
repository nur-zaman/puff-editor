// Downloads Rhubarb Lip Sync 1.14.0 for Windows, checks its sha256 and unpacks it into vendor/rhubarb/.
// Usage: node tools/fetch-rhubarb.mjs [--zip <local zip>]   (the binary is git-ignored; LICENSE.md stays beside it)
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RHUBARB_VERSION = '1.14.0';
const NAME = `Rhubarb-Lip-Sync-${RHUBARB_VERSION}-Windows`;
const URL_ = `https://github.com/DanielSWolf/rhubarb-lip-sync/releases/download/v${RHUBARB_VERSION}/${NAME}.zip`;
const SHA256 = '62fa416a8d5e382a3828ee4bef358ce520d0b4cabdeaea75a7ac266d098d1fe3';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'vendor', 'rhubarb');
const exe = join(target, process.platform === 'win32' ? 'rhubarb.exe' : 'rhubarb');

async function main() {
  if (existsSync(exe) && existsSync(join(target, 'LICENSE.md'))) { console.log(`Rhubarb ${RHUBARB_VERSION} already at ${target}`); return; }
  if (process.platform !== 'win32') console.warn('Warning: this fetches the Windows build of Rhubarb.');
  const zipArg = process.argv.indexOf('--zip');
  let bytes;
  if (zipArg > 0) bytes = readFileSync(process.argv[zipArg + 1]);
  else {
    console.log(`Downloading ${URL_}`);
    const response = await fetch(URL_);
    if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== SHA256) throw new Error(`sha256 mismatch: expected ${SHA256}, got ${hash}`);
  const zip = join(tmpdir(), `${NAME}-${process.pid}.zip`);
  writeFileSync(zip, bytes);
  try {
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    // Windows 10+ ships bsdtar, which reads zip files.
    execFileSync(process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', zip, '-C', target, '--strip-components=1'], { stdio: 'inherit' });
  } finally { rmSync(zip, { force: true }); }
  if (!existsSync(exe)) throw new Error(`Unpacked, but ${exe} is missing.`);
  console.log(`Rhubarb ${RHUBARB_VERSION} unpacked into ${target}`);
}

main().catch(error => { console.error(error.message); process.exit(1); });

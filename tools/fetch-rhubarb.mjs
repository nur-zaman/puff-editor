// Downloads Rhubarb Lip Sync 1.14.0 for Windows, checks its sha256 and unpacks it into vendor/rhubarb/.
// Usage: node tools/fetch-rhubarb.mjs [--zip <local zip>]   (the binary is git-ignored; LICENSE.md stays beside it)
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RHUBARB_VERSION = '1.14.0';
const NAME = `Rhubarb-Lip-Sync-${RHUBARB_VERSION}-Windows`;
const URL_ = `https://github.com/DanielSWolf/rhubarb-lip-sync/releases/download/v${RHUBARB_VERSION}/${NAME}.zip`;
const SHA256 = '62fa416a8d5e382a3828ee4bef358ce520d0b4cabdeaea75a7ac266d098d1fe3';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'vendor', 'rhubarb');
const marker = join(target, '.version');

const installed = () => existsSync(join(target, 'rhubarb.exe')) && existsSync(join(target, 'res', 'sphinx'))
  && existsSync(marker) && readFileSync(marker, 'utf8').trim() === RHUBARB_VERSION;

async function main() {
  if (process.platform !== 'win32') throw new Error('Puff Editor bundles the Windows build of Rhubarb; run this on Windows.');
  if (installed()) { console.log(`Rhubarb ${RHUBARB_VERSION} already at ${target}`); return; }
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
  // Unpack into a scratch folder; vendor/rhubarb (and its committed LICENSE.md) is only touched
  // once the unpacked binary is confirmed.
  const scratch = mkdtempSync(join(tmpdir(), 'rhubarb-'));
  try {
    const zip = join(scratch, `${NAME}.zip`), out = join(scratch, 'out');
    writeFileSync(zip, bytes);
    mkdirSync(out);
    // Windows 10+ ships bsdtar, which reads zip files.
    execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', out, '--strip-components=1'], { stdio: 'inherit' });
    if (!existsSync(join(out, 'rhubarb.exe')) || !existsSync(join(out, 'res', 'sphinx'))) throw new Error('The zip did not contain rhubarb.exe and res/sphinx.');
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(target, { withFileTypes: true }).filter(e => e.name !== 'LICENSE.md')) rmSync(join(target, entry.name), { recursive: true, force: true });
    cpSync(out, target, { recursive: true });
    writeFileSync(marker, `${RHUBARB_VERSION}\n`);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  console.log(`Rhubarb ${RHUBARB_VERSION} unpacked into ${target}`);
}

main().catch(error => { console.error(error.message); process.exit(1); });

// Builds the Windows installer: release/PuffEditor-Setup-<version>.exe
// Usage: npm run installer [-- --stage-only]
// It stages the app with its runtime dependencies, Node.js, Rhubarb and ffmpeg in release/stage, then packs that
// with Inno Setup 6 (winget install JRSoftware.InnoSetup). Downloads are sha256-checked and kept in release/cache.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installRhubarb, RHUBARB_DIR, rhubarbInstalled } from './fetch-rhubarb.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const release = join(root, 'release'), stage = join(release, 'stage'), cache = join(release, 'cache');

const NODE_VERSION = '24.24.0', FFMPEG_VERSION = '9.1';
const NODE = {
  file: `node-v${NODE_VERSION}-win-x64.zip`, url: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-win-x64.zip`,
  sha256: '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc',
};
const FFMPEG = {
  file: `ffmpeg-${FFMPEG_VERSION}-essentials_build.zip`, url: `https://github.com/GyanD/codexffmpeg/releases/download/${FFMPEG_VERSION}/ffmpeg-${FFMPEG_VERSION}-essentials_build.zip`,
  sha256: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
};
/** What the installed app runs from; git-ignored files under these never get in. */
const APP_FILES = ['src', 'samples', 'tools', 'index.html', 'render.html', 'vite.config.ts', 'tsconfig.json', 'package.json', 'package-lock.json', 'LICENSE', 'README.md'];
const NOT_SHIPPED = /^tools\/(build-installer\.mjs|test_.*\.py)$/;

const step = text => console.log(`\n==> ${text}`);

async function download({ file, url, sha256 }) {
  const path = join(cache, file);
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  if (existsSync(path) && hash(readFileSync(path)) === sha256) return path;
  console.log(`Downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (hash(bytes) !== sha256) throw new Error(`${file}: sha256 mismatch, expected ${sha256}, got ${hash(bytes)}`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${path}.part`, bytes);
  renameSync(`${path}.part`, path);
  return path;
}

/** Unpacks `files` (paths under the zip's one top folder) flat into `target`. */
function unpack(zip, files, target) {
  const out = join(release, 'unpack');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  mkdirSync(target, { recursive: true });
  execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', out, '--strip-components=1'], { stdio: 'inherit' });
  for (const file of files) copyFileSync(join(out, file), join(target, file.split('/').at(-1)));
  rmSync(out, { recursive: true, force: true });
}

function findInnoSetup() {
  const places = [process.env.ISCC, ...[process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'), process.env['ProgramFiles(x86)'], process.env.ProgramFiles]
    .filter(Boolean).map(dir => join(dir, 'Inno Setup 6', 'ISCC.exe'))];
  const found = places.find(path => path && existsSync(path));
  if (!found) throw new Error('Inno Setup 6 was not found. Install it with: winget install JRSoftware.InnoSetup (or set ISCC to the full path of ISCC.exe).');
  return found;
}

function notices() {
  return `Puff Editor includes these third-party programs:

- Node.js ${NODE_VERSION} (vendor/node): MIT and others, see vendor/node/LICENSE. Source: https://github.com/nodejs/node/tree/v${NODE_VERSION}
- ffmpeg and ffprobe ${FFMPEG_VERSION}, the "essentials" build by gyan.dev (vendor/ffmpeg): GPL v3, see vendor/ffmpeg/LICENSE.
  vendor/ffmpeg/README.txt lists the build's configuration and libraries. Source: https://github.com/FFmpeg/FFmpeg/tree/n${FFMPEG_VERSION}
- Rhubarb Lip Sync (vendor/rhubarb): MIT and others, see vendor/rhubarb/LICENSE.md
- mesh-avatar-studio: MIT, see LICENSE
- The Miko sample character (samples/miko-qipao): see samples/miko-qipao/MIKO_ASSET_TERMS.md
- npm packages (node_modules): each package's folder has its licence.
`;
}

async function main() {
  if (process.platform !== 'win32') throw new Error('The installer can only be built on Windows.');
  const stageOnly = process.argv.includes('--stage-only');
  const iscc = stageOnly ? '' : findInnoSetup();
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

  step('Staging the app');
  rmSync(stage, { recursive: true, force: true });
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...APP_FILES], { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 26 }).split('\0');
  for (const file of new Set(listed)) {
    if (!file || NOT_SHIPPED.test(file) || !existsSync(join(root, file))) continue;
    mkdirSync(dirname(join(stage, file)), { recursive: true });
    copyFileSync(join(root, file), join(stage, file));
  }
  copyFileSync(join(root, 'packaging', 'puff.ico'), join(stage, 'puff.ico'));

  step('Installing runtime dependencies');
  execFileSync('npm ci --omit=dev --no-audit --no-fund', { cwd: stage, stdio: 'inherit', shell: true });

  step('Adding Node.js, ffmpeg and Rhubarb');
  unpack(await download(NODE), ['node.exe', 'LICENSE'], join(stage, 'vendor/node'));
  unpack(await download(FFMPEG), ['bin/ffmpeg.exe', 'bin/ffprobe.exe', 'LICENSE', 'README.txt'], join(stage, 'vendor/ffmpeg'));
  await installRhubarb({ log: line => console.log(line) });
  if (!rhubarbInstalled()) throw new Error(`Rhubarb is incomplete at ${RHUBARB_DIR}`);
  const rhubarb = join(stage, 'vendor/rhubarb');
  mkdirSync(rhubarb, { recursive: true });
  // the release's extras/ (plugins for other editors) and tests/ aren't used
  for (const name of readdirSync(RHUBARB_DIR)) if (name !== 'extras' && name !== 'tests') cpSync(join(RHUBARB_DIR, name), join(rhubarb, name), { recursive: true });
  writeFileSync(join(stage, 'THIRD-PARTY-NOTICES.txt'), notices().replaceAll('\n', '\r\n'));
  if (stageOnly) { console.log(`\nStaged in ${stage}`); return; }

  step('Packing the installer');
  execFileSync(iscc, ['/Qp', `/DAppVersion=${version}`, `/DStageDir=${stage}`, `/DOutDir=${release}`, join(root, 'packaging', 'puff-editor.iss')], { stdio: 'inherit' });
  const out = join(release, `PuffEditor-Setup-${version}.exe`);
  console.log(`\n${out} (${Math.round(statSync(out).size / 2 ** 20)} MB)`);
  console.log(`sha256 ${createHash('sha256').update(readFileSync(out)).digest('hex')}`);
}

main().catch(error => { console.error(error.message); process.exit(1); });

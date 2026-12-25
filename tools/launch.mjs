// Starts an installed Puff Editor (the Windows installer's shortcuts run this with the bundled Node.js).
// Usage: node tools/launch.mjs [--no-open]
// The Workspace is $PUFF_WORKSPACE, else the folder in workspace.txt (written by the installer), else ./workspace.
// A copy that already serves this Workspace is reopened in the browser instead of starting a second server.
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const FIRST_PORT = 5173, PORTS = 10;

/** @param {string} appRoot @param {NodeJS.ProcessEnv} [env] */
export function chosenWorkspace(appRoot, env = process.env) {
  if (env.PUFF_WORKSPACE) return resolve(env.PUFF_WORKSPACE);
  const file = join(appRoot, 'workspace.txt');
  const saved = existsSync(file) ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim() : '';
  return resolve(saved || join(appRoot, 'workspace'));
}

/** The bundled ffmpeg and ffprobe, for the ones the user hasn't set. @param {string} appRoot @param {NodeJS.ProcessEnv} [env] */
export function bundledTools(appRoot, env = process.env) {
  /** @type {Record<string, string>} */
  const found = {};
  for (const [key, name] of [['PUFF_FFMPEG', 'ffmpeg.exe'], ['PUFF_FFPROBE', 'ffprobe.exe']]) {
    const file = join(appRoot, 'vendor', 'ffmpeg', name);
    if (!env[key] && existsSync(file)) found[key] = file;
  }
  return found;
}

/** The address of a running Puff Editor that serves `workspace`, or null. @param {string} workspace @param {number} [first] @param {number} [count] */
export async function findRunning(workspace, first = FIRST_PORT, count = PORTS) {
  const wanted = resolve(workspace).toLowerCase();
  const tries = await Promise.all(Array.from({ length: count }, async (_, i) => {
    const url = `http://127.0.0.1:${first + i}/`;
    try {
      const response = await fetch(`${url}api/context`, { signal: AbortSignal.timeout(1500) });
      const { workspacePath } = await response.json();
      return typeof workspacePath === 'string' && resolve(workspacePath).toLowerCase() === wanted ? url : null;
    } catch { return null; }
  }));
  return tries.find(Boolean) ?? null;
}

/** @param {string} url */
function openBrowser(url) {
  // explorer.exe hands the address to the default browser; a failure only means opening it by hand
  spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe'), [url], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
}

async function main() {
  const open = !process.argv.includes('--no-open');
  process.title = 'Puff Editor';
  process.chdir(root);
  const workspace = chosenWorkspace(root);
  const running = await findRunning(workspace);
  if (running) {
    console.log(`Puff Editor is already running at ${running}`);
    if (open) openBrowser(running);
    return;
  }
  // set before Vite loads vite.config.ts: the server reads these once, at import
  Object.assign(process.env, bundledTools(root), { PUFF_WORKSPACE: workspace });
  delete process.env.NODE_ENV; // a machine-wide NODE_ENV=production would turn off the dev-server features the app uses
  const { defaultExample, setupWorkspace } = await import('./setup-workspace.mjs');
  setupWorkspace(workspace, process.env.PUFF_EXAMPLE_AVATAR || defaultExample());
  const { createServer } = await import('vite');
  const server = await createServer({ root, configFile: join(root, 'vite.config.ts'), clearScreen: false, server: { host: '127.0.0.1', port: FIRST_PORT } });
  await server.listen();
  const url = server.resolvedUrls?.local[0] ?? `http://127.0.0.1:${FIRST_PORT}/`;
  console.log(`\n  Puff Editor is running at ${url}\n  Keep this window open while you work. Close it to stop Puff Editor.\n`);
  if (open) openBrowser(url);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`\nPuff Editor could not start: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
    if (!process.stdin.isTTY) return;
    // the shortcut's window would close at once and take the message with it
    console.error('Press Enter to close this window.');
    process.stdin.once('data', () => process.exit(1));
  });
}

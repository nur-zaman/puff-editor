// External tools the server runs: ffmpeg/ffprobe (PATH) and the bundled Rhubarb Lip Sync.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export { RHUBARB_VERSION } from '../../media/cache-files';
const appRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
export const tools = {
  ffmpeg: process.env.PUFF_FFMPEG || 'ffmpeg',
  ffprobe: process.env.PUFF_FFPROBE || 'ffprobe',
  rhubarb: process.env.PUFF_RHUBARB || join(appRoot, 'vendor', 'rhubarb', process.platform === 'win32' ? 'rhubarb.exe' : 'rhubarb'),
};
export const rhubarbAvailable = () => existsSync(tools.rhubarb);

export type ToolName = keyof typeof tools;
const TOOL_ENV: Record<ToolName, string> = { ffmpeg: 'PUFF_FFMPEG', ffprobe: 'PUFF_FFPROBE', rhubarb: 'PUFF_RHUBARB' };

/** What to tell the user when a tool can't be found: which tool, where it was looked for, and how to fix it. */
export function missingToolMessage(name: ToolName) {
  const env = TOOL_ENV[name], set = process.env[env];
  if (name === 'rhubarb') {
    return set
      ? `Rhubarb was not found at ${env}=${set}, so lip sync can't be made. Point ${env} at rhubarb.exe, or unset it and run npm run setup (or start.bat) to fetch Rhubarb into vendor/rhubarb.`
      : `Rhubarb was not found at ${tools.rhubarb}, so lip sync can't be made. Run npm run setup (or start.bat) to fetch it, or set ${env} to rhubarb.exe.`;
  }
  return set
    ? `${name} was not found at ${env}=${set}. Point ${env} at ${name}${process.platform === 'win32' ? '.exe' : ''}, or unset it to use ${name} from PATH.`
    : `${name} was not found on PATH. Install ffmpeg (it includes ffprobe) and put it on PATH, or set ${env} to the full path of ${name}.`;
}

/** A tool that failed to start or exited with an error; its message is meant for the user. */
export class ToolError extends Error {}
/** A tool that isn't there at all (ENOENT): the message names it and the fix. */
export class MissingToolError extends ToolError {}

/** The error for a tool that could not be started: a missing one is named with the fix. */
export function startError(command: string, error: NodeJS.ErrnoException) {
  const name = (Object.keys(tools) as ToolName[]).find(k => tools[k] === command);
  return name && error.code === 'ENOENT' ? new MissingToolError(missingToolMessage(name)) : new ToolError(`${command} could not start: ${error.message}`);
}

/** Runs a tool to completion. `onStderrLine` sees stderr line by line (progress). */
export function run(command: string, args: string[], { onStdout, onStderrLine, signal }: {
  onStdout?: (chunk: Buffer) => void; onStderrLine?: (line: string) => void; signal?: AbortSignal;
} = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { windowsHide: true, signal });
    let stdout = '', stderr = '', pending = '';
    child.stdout.on('data', (chunk: Buffer) => { if (onStdout) onStdout(chunk); else stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      // keep the tail: ffmpeg's summaries (ebur128, astats) come last, after any decode warnings
      stderr = (stderr + text).slice(-64_000);
      if (!onStderrLine) return;
      pending += text;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) onStderrLine(line);
    });
    child.on('error', error => fail(startError(command, error)));
    child.on('close', code => {
      if (pending && onStderrLine) onStderrLine(pending);
      if (code === 0) done({ stdout, stderr });
      else fail(new ToolError(`${command} exited with ${code}: ${stderr.trim().split('\n').slice(-3).join(' ')}`));
    });
  });
}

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

export class ToolError extends Error {}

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
    child.on('error', error => fail(new ToolError(`${command} could not start: ${error.message}`)));
    child.on('close', code => {
      if (pending && onStderrLine) onStderrLine(pending);
      if (code === 0) done({ stdout, stderr });
      else fail(new ToolError(`${command} exited with ${code}: ${stderr.trim().split('\n').slice(-3).join(' ')}`));
    });
  });
}

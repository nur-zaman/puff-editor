// The Episode audio mix (spec §10): one ffmpeg chain per render job.
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { FPS } from '../../episode/types';
import { run, tools } from '../media/tools';

export const MIX_RATE = 48_000;
export const MASTER_LUFS = -14;
export const MASTER_TRUE_PEAK_DB = -1;
/** A mix quieter than this has no programme to normalise (ebur128's absolute gate). */
const SILENT_LUFS = -70;
/** The master never lifts a mix more than this: a near-silent range would otherwise become loud noise. */
export const MAX_MASTER_GAIN_DB = 24;

export interface MixInput { path: string; volumeDb: number }
/** Frames [start, end) of the Episode. */
export interface MixRange { start: number; end: number }

const seconds = (frames: number) => (frames / FPS).toFixed(6);

/**
 * The filter graph: every input timed from its first decoded sample (as the loudness analysis
 * and lip sync are), resampled to 48 kHz stereo (mono is centred) → `volume` →
 * `amix=normalize=0` → trimmed to the range and padded with silence to its exact length.
 * With no inputs the mix is silence of the range's length. Output label: [mix].
 */
export function mixFilter(inputs: MixInput[], range: MixRange): string {
  if (!(range.end > range.start)) throw new Error(`The mix range [${range.start}, ${range.end}) is empty.`);
  const length = seconds(range.end - range.start);
  if (!inputs.length) return `anullsrc=r=${MIX_RATE}:cl=stereo,atrim=duration=${length}[mix]`;
  const chains = inputs.map((input, i) =>
    `[${i}:a:0]asetpts=N/SR/TB,aresample=${MIX_RATE},aformat=sample_fmts=fltp:sample_rates=${MIX_RATE}:channel_layouts=stereo,volume=${input.volumeDb.toFixed(2)}dB[in${i}]`);
  const labels = inputs.map((_, i) => `[in${i}]`).join('');
  const mixed = inputs.length > 1 ? `${labels}amix=inputs=${inputs.length}:normalize=0:duration=longest:dropout_transition=0` : `${labels}anull`;
  return `${chains.join(';')};${mixed},apad,atrim=start=${seconds(range.start)}:end=${seconds(range.end)},asetpts=N/SR/TB[mix]`;
}

const inputArgs = (inputs: MixInput[]) => inputs.flatMap(i => ['-i', i.path]);
/** With no inputs the graph is a source, so ffmpeg needs no -i at all. */
const graph = (inputs: MixInput[], range: MixRange, tail = '') => {
  const base = mixFilter(inputs, range);
  return tail ? `${base};[mix]${tail}[out]` : base.replace(/\[mix\]$/, '[out]');
};

/** Integrated loudness (LUFS) and true peak (dBTP) of the mix (after `tail`), measured by ebur128. */
export async function measureMix(inputs: MixInput[], range: MixRange, tail = '') {
  const { stderr } = await run(tools.ffmpeg, ['-hide_banner', '-nostats', ...inputArgs(inputs),
    '-filter_complex', graph(inputs, range, `${tail ? `${tail},` : ''}ebur128=peak=true:framelog=quiet`), '-map', '[out]', '-f', 'null', '-']);
  const at = stderr.lastIndexOf('Summary:');
  if (at < 0) throw new Error('ffmpeg gave no loudness summary for the mix.');
  const summary = stderr.slice(at);
  const integrated = Number(/I:\s+(-?[\d.]+|-inf) LUFS/.exec(summary)?.[1]);
  const peak = Number(/Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary)?.[1]);
  return { integrated: Number.isFinite(integrated) && integrated > SILENT_LUFS ? integrated : -Infinity, truePeak: Number.isFinite(peak) ? peak : -Infinity };
}

const masterTail = (gain: number) => {
  const limit = 10 ** (MASTER_TRUE_PEAK_DB / 20);
  // 4× oversampled so inter-sample (true) peaks are caught
  return `volume=${gain.toFixed(2)}dB,aresample=${MIX_RATE * 4},alimiter=limit=${limit.toFixed(5)}:level=false:attack=1:release=50,aresample=${MIX_RATE}`;
};

/**
 * MP4 master (§10): measure the exact mix → static gain to −14 LUFS → true-peak limiter at
 * −1 dBTP → AAC 192k, 48 kHz stereo. When the limiter takes enough off loud peaks to pull the
 * result below −14, one correction pass measures the limited mix and adds the shortfall.
 */
export async function renderMasterAudio(inputs: MixInput[], range: MixRange, output: string) {
  const { integrated } = await measureMix(inputs, range);
  let warning: string | null = null;
  let gain = 0;
  if (Number.isFinite(integrated)) {
    gain = MASTER_LUFS - integrated;
    const limited = (await measureMix(inputs, range, masterTail(gain))).integrated;
    if (Number.isFinite(limited) && Math.abs(MASTER_LUFS - limited) > 0.2) gain += MASTER_LUFS - limited;
    if (gain > MAX_MASTER_GAIN_DB) {
      warning = `The mix is very quiet (${integrated.toFixed(1)} LUFS); the master gain is capped at +${MAX_MASTER_GAIN_DB} dB.`;
      gain = MAX_MASTER_GAIN_DB;
    }
  }
  await mkdir(dirname(output), { recursive: true });
  await run(tools.ffmpeg, ['-hide_banner', '-v', 'error', '-y', ...inputArgs(inputs), '-filter_complex', graph(inputs, range, masterTail(gain)),
    '-map', '[out]', '-c:a', 'aac', '-b:a', '192k', '-ar', String(MIX_RATE), '-ac', '2', output]);
  return { measuredLufs: integrated, gainDb: gain, warning };
}

/** Alpha export: track gains and mix only, as pcm_s24le; warns when the mix peaks above 0 dBFS. */
export async function renderAlphaAudio(inputs: MixInput[], range: MixRange, output: string) {
  await mkdir(dirname(output), { recursive: true });
  const { stderr } = await run(tools.ffmpeg, ['-hide_banner', '-nostats', '-y', ...inputArgs(inputs),
    '-filter_complex', graph(inputs, range, 'astats=measure_overall=Peak_level:measure_perchannel=none'), '-map', '[out]', '-c:a', 'pcm_s24le', '-ar', String(MIX_RATE), output]);
  const match = [...stderr.matchAll(/Peak level dB:\s*(-?[\d.]+|-inf)/g)].at(-1);
  if (!match) throw new Error('ffmpeg gave no peak level for the mix.');
  const peakDb = Number.isFinite(Number(match[1])) ? Number(match[1]) : -Infinity;
  return { peakDb, warning: peakDb > 0 ? `The mix peaks at +${peakDb.toFixed(1)} dBFS and will clip; lower a Speaker's gain.` : null };
}

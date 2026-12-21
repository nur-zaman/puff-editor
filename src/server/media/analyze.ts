// One decode pass over an audio track gives both the per-frame loudness (30 fps) and the
// waveform peaks. Both work from mono 48 kHz float samples that ffmpeg decodes.
import { run, tools } from './tools';

export const SAMPLE_RATE = 48_000;
export const FPS = 30;
const FRAME_SAMPLES = SAMPLE_RATE / FPS;                // 1600
export const PEAK_RATES = [100, 20, 4, 1] as const;     // buckets per second, finest first
import { SILENCE_DB } from '../../lipsync/talking';
export { SILENCE_DB };

/** BS.1770 K-weighting at 48 kHz (high shelf, then high pass), as two biquads. */
const K = [
  { b: [1.53512485958697, -2.69169618940638, 1.19839281085285], a: [-1.69065929318241, 0.73248077421585] },
  { b: [1, -2, 1], a: [-1.99004745483398, 0.99007225036621] },
];

export interface Loudness { fps: number; /** K-weighted loudness of each frame, LUFS-like dB (−100 for silence). */ db: number[] }
export interface PeakLevel { perSecond: number; /** Interleaved min/max in −127..127. */ minMax: number[] }
export interface Peaks { levels: PeakLevel[] }

/** Streams samples through the loudness and peak accumulators. Pure, so it is testable without ffmpeg. */
export function createAnalyzer() {
  const state = K.map(() => ({ x1: 0, x2: 0, y1: 0, y2: 0 }));
  const db: number[] = [];
  let energy = 0, count = 0;
  const levels = PEAK_RATES.map(perSecond => ({ perSecond, size: SAMPLE_RATE / perSecond, lo: Infinity, hi: -Infinity, n: 0, minMax: [] as number[] }));
  const q = (v: number) => Math.max(-127, Math.min(127, Math.round(v * 127)));
  const closeFrame = () => { db.push(count ? (energy / count > 1e-10 ? Math.round((-0.691 + 10 * Math.log10(energy / count)) * 100) / 100 : SILENCE_DB) : SILENCE_DB); energy = 0; count = 0; };
  return {
    push(samples: Float32Array) {
      for (let i = 0; i < samples.length; i++) {
        const x = samples[i];
        let v = x;
        for (let s = 0; s < 2; s++) {
          const f = K[s], z = state[s];
          const y = f.b[0] * v + f.b[1] * z.x1 + f.b[2] * z.x2 - f.a[0] * z.y1 - f.a[1] * z.y2;
          z.x2 = z.x1; z.x1 = v; z.y2 = z.y1; z.y1 = y; v = y;
        }
        energy += v * v;
        if (++count === FRAME_SAMPLES) closeFrame();
        for (const l of levels) {
          if (x < l.lo) l.lo = x;
          if (x > l.hi) l.hi = x;
          if (++l.n === l.size) { l.minMax.push(q(l.lo), q(l.hi)); l.lo = Infinity; l.hi = -Infinity; l.n = 0; }
        }
      }
    },
    finish(): { loudness: Loudness; peaks: Peaks } {
      if (count) closeFrame();
      for (const l of levels) if (l.n) { l.minMax.push(q(l.lo), q(l.hi)); l.n = 0; }
      return { loudness: { fps: FPS, db }, peaks: { levels: levels.map(l => ({ perSecond: l.perSecond, minMax: l.minMax })) } };
    },
  };
}

/** Decodes the first audio stream and analyzes it. `onProgress` gets 0..1 of the duration. */
export async function analyzeAudio(path: string, durationSeconds: number, onProgress?: (value: number) => void) {
  const analyzer = createAnalyzer();
  let carry: Buffer = Buffer.alloc(0), samples = 0;
  await run(tools.ffmpeg, ['-hide_banner', '-v', 'error', '-i', path, '-map', '0:a:0', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', 'pipe:1'], {
    onStdout(chunk) {
      const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const whole = data.length - (data.length % 4);
      const copy = new Float32Array(whole / 4);
      for (let i = 0; i < copy.length; i++) copy[i] = data.readFloatLE(i * 4);
      carry = data.subarray(whole);
      analyzer.push(copy);
      samples += copy.length;
      if (durationSeconds > 0) onProgress?.(Math.min(1, samples / SAMPLE_RATE / durationSeconds));
    },
  });
  return analyzer.finish();
}

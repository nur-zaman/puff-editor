// The MP4's H.264 encoder (#80): a GPU encoder when one actually works, else libx264. It is chosen
// once per server by encoding a few frames with each candidate in order (nvenc, qsv, amf): listing
// encoders isn't enough, ffmpeg builds list nvenc on machines without an NVIDIA GPU.
// PUFF_VIDEO_ENCODER overrides the choice. The Alpha export stays ProRes 4444 on the CPU.
import { spawn } from 'node:child_process';
import { tools } from '../media/tools';
import { encoderPixFmt, h264Args, parseEncoderOverride, type H264Encoder } from './jobs';

export const HARDWARE_ENCODERS: H264Encoder[] = ['h264_nvenc', 'h264_qsv', 'h264_amf'];

export interface EncoderChoice { encoder: H264Encoder; hardware: boolean; reason: string }

/** Encodes five 1080p frames with `encoder`; true when ffmpeg exits 0 and wrote packets. */
export function probeEncoder(encoder: H264Encoder, timeoutMs = 30_000): Promise<boolean> {
  return new Promise(done => {
    const args = ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30', '-frames:v', '5',
      '-vf', `format=${encoderPixFmt(encoder)}`, ...h264Args(encoder), '-f', 'null', '-'];
    const child = spawn(tools.ffmpeg, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('error', () => { clearTimeout(timer); done(false); });
    // a failed encoder init can still exit 0 ("Nothing was written into output file")
    child.on('close', code => { clearTimeout(timer); done(code === 0 && !/nothing was written|error|invalid|failed/i.test(stderr)); });
  });
}

/** The override if set, else the first GPU encoder that encodes, else libx264. */
export async function chooseEncoder(override = process.env.PUFF_VIDEO_ENCODER, probe = probeEncoder): Promise<EncoderChoice> {
  const forced = parseEncoderOverride(override);
  if (forced) return { encoder: forced, hardware: forced !== 'libx264', reason: 'set by PUFF_VIDEO_ENCODER' };
  for (const encoder of HARDWARE_ENCODERS) if (await probe(encoder)) return { encoder, hardware: true, reason: 'a GPU encoder that works here' };
  return { encoder: 'libx264', hardware: false, reason: 'no GPU H.264 encoder works here' };
}

// Render jobs (spec §11): what a job is, its segments, its encoders and its output name. Pure.
import type { Episode } from '../../episode/types';

/**
 * Frames per video segment (one ffmpeg process each): 10 s, so a render that stops (a closed or
 * hung /render tab, a server restart) resumes losing at most 10 s of work (#75).
 */
export const SEGMENT_FRAMES = 300;
export type RenderKind = 'mp4' | 'alpha';
/** The Web Lock a /render tab holds while it runs the queue: one runner at a time, and the editor won't reopen it. */
export const RENDER_RUNNER_LOCK = 'puff-render-runner';
/** The 409 a /render tab gets when another one (another browser or profile, which the Web Lock can't see) holds the job (#103). */
export const TAKEN = 'Another /render tab is running this job.';
/** How often a /render tab renews its claim on the job it runs (the server's claim lasts 60 s). */
export const HEARTBEAT_MS = 10_000;
export type JobState = 'queued' | 'running' | 'cancelled' | 'failed';

/** The MP4's H.264 encoders: the GPU ones are probed in this order at startup, libx264 is the fallback (#80). */
export const H264_ENCODERS = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264'] as const;
export type H264Encoder = typeof H264_ENCODERS[number];
export const isHardwareEncoder = (encoder: string) => encoder !== 'libx264' && encoder !== 'prores_ks';
/** The encoder's input: the GPU encoders want NV12 (both are 4:2:0, the stream reads back as yuv420p). */
export const encoderPixFmt = (encoder: H264Encoder) => encoder === 'libx264' ? 'yuv420p' : 'nv12';
/** Rate control comparable to x264 CRF 18 at 1080p. */
export function h264Args(encoder: H264Encoder): string[] {
  switch (encoder) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', '19', '-b:v', '0', '-profile:v', 'high'];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', '20', '-profile:v', 'high'];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '20', '-qp_b', '20', '-profile:v', 'high'];
    default: return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-profile:v', 'high'];
  }
}
/** PUFF_VIDEO_ENCODER: an ffmpeg name (`h264_qsv`) or a short one (`nvenc`, `qsv`, `amf`, `x264`, `cpu`). */
export function parseEncoderOverride(value: string | undefined): H264Encoder | null {
  const v = value?.trim().toLowerCase();
  if (!v) return null;
  if (v === 'x264' || v === 'cpu') return 'libx264';
  const name = v.startsWith('h264_') || v === 'libx264' ? v : `h264_${v}`;
  if ((H264_ENCODERS as readonly string[]).includes(name)) return name as H264Encoder;
  throw new Error(`PUFF_VIDEO_ENCODER=${value} is not one of ${H264_ENCODERS.join(', ')} (or nvenc, qsv, amf, x264, cpu).`);
}
export type Phase = 'prepare' | 'audio' | 'video' | 'finalize';

export interface RenderJob {
  id: string;
  episodeId: string;
  kind: RenderKind;
  /** Frames [start, end): the whole Episode, or [in, out) for a Range render. */
  range: { start: number; end: number };
  /** The Episode as it was when Render was clicked; resuming always uses it. */
  snapshot: Episode;
  /** sha256 of every used Library Pose's files (`characterId/poseId`). */
  poseHashes: Record<string, string>;
  createdAt: string;
  state: JobState;
  phase: Phase | null;
  segmentFrames: number;
  /** Indexes of segments written completely. */
  segmentsDone: number[];
  audio: { file: string; warning: string | null } | null;
  /** Frames rendered so far (of range.end − range.start). */
  rendered: number;
  error: string | null;
  estimateBytes: number;
  warnings: string[];
  /** The video encoder its segments use, fixed by the first segment so a resumed job joins with -c copy. */
  encoder?: H264Encoder | 'prores_ks';
}

export interface Segment { index: number; start: number; end: number }
/** The range cut into segments of `size` frames (the last one shorter). */
export function segments(range: { start: number; end: number }, size = SEGMENT_FRAMES): Segment[] {
  const out: Segment[] = [];
  for (let start = range.start, index = 0; start < range.end; start += size, index++) out.push({ index, start, end: Math.min(range.end, start + size) });
  return out;
}

export const segmentFile = (kind: RenderKind, index: number) => `seg_${String(index).padStart(3, '0')}.${kind === 'mp4' ? 'mp4' : 'mov'}`;
export const audioFile = (kind: RenderKind) => kind === 'mp4' ? 'audio.m4a' : 'audio.wav';

/** `<episode>-<yyyy-mm-dd-hhmm>.mp4` or `…-alpha.mov`; `taken` names get -2, -3, … (never overwrite). */
export function outputName(episodeId: string, kind: RenderKind, when: Date, taken: (name: string) => boolean): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${when.getFullYear()}-${p(when.getMonth() + 1)}-${p(when.getDate())}-${p(when.getHours())}${p(when.getMinutes())}`;
  const ext = kind === 'mp4' ? '.mp4' : '-alpha.mov';
  for (let n = 1; ; n++) {
    const name = `${episodeId}-${stamp}${n > 1 ? `-${n}` : ''}${ext}`;
    if (!taken(name)) return name;
  }
}

/**
 * Bytes the job will write at its peak (segments plus the joined output during Finalize), from
 * typical bitrates: x264 CRF 18 ≈ 0.9 bit/pixel·s at 30 fps scaled, ProRes 4444 ≈ 0.6 bytes/pixel a frame.
 */
export function estimateBytes(kind: RenderKind, width: number, height: number, frames: number): number {
  const perFrame = kind === 'mp4' ? width * height * 0.035 : width * height * 0.62;
  const audioPerFrame = kind === 'mp4' ? 192_000 / 8 / 30 : 48_000 * 2 * 3 / 30;
  return Math.ceil(2 * frames * (perFrame + audioPerFrame));
}

/** One video segment's ffmpeg arguments (§11): raw RGBA on stdin, no audio. */
export function encoderArgs(kind: RenderKind, width: number, height: number, output: string, encoder: H264Encoder = 'libx264'): string[] {
  const input = ['-hide_banner', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-framerate', '30', '-i', 'pipe:0'];
  // the GPU encoders get the tags as options too (they don't all take them from the frames)
  if (kind === 'mp4') return [...input,
    '-vf', `scale=out_color_matrix=bt709:out_range=tv,format=${encoderPixFmt(encoder)},setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709`,
    ...h264Args(encoder), ...(encoder === 'libx264' ? [] : ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv']),
    '-an', '-f', 'mp4', output];
  // the §11 command plus the MP4's conversion chain: with ffmpeg 8 the -colorspace/-color_* options
  // alone leave the stream tags "unknown", and without a matrix RGB→YUV would use BT.601
  return [...input,
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuva444p10le,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-an', '-f', 'mov', output];
}

/** Finalize (§11): join the segments with the concat demuxer (-c copy) and mux the audio in. */
export function finalizeArgs(kind: RenderKind, list: string, audio: string, output: string): string[] {
  return ['-hide_banner', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy',
    ...(kind === 'mp4' ? ['-movflags', '+faststart', '-f', 'mp4'] : ['-f', 'mov']), output];
}

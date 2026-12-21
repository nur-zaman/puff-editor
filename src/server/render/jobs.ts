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
export type JobState = 'queued' | 'running' | 'cancelled' | 'failed';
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
export function encoderArgs(kind: RenderKind, width: number, height: number, output: string): string[] {
  const input = ['-hide_banner', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-framerate', '30', '-i', 'pipe:0'];
  if (kind === 'mp4') return [...input,
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-profile:v', 'high', '-an', '-f', 'mp4', output];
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

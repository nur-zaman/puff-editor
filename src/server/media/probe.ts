import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { extname } from 'node:path';
import { secondsToFrames } from '../../episode/edits';
import type { MediaEntry, MediaKind } from '../../episode/types';
import { run, tools } from './tools';

/** Video codecs WebCodecs decodes (spec §2); anything else gets an H.264 proxy. */
export const DECODABLE_VIDEO = new Set(['av1', 'h264', 'hevc', 'vp8', 'vp9']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export interface Probe { kind: MediaKind; durationSeconds: number; width?: number; height?: number; videoCodec?: string; audioStreams: number }

export async function probe(path: string): Promise<Probe> {
  const { stdout } = await run(tools.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path]);
  const info = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; duration?: string; disposition?: { attached_pic?: number } }[] };
  const streams = info.streams ?? [];
  const video = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.filter(s => s.codec_type === 'audio');
  const duration = Number(info.format?.duration ?? video?.duration ?? 0) || 0;
  const still = !!video && (IMAGE_EXT.has(extname(path).toLowerCase()) || ['png', 'mjpeg', 'webp', 'bmp', 'gif'].includes(video.codec_name ?? '') && duration < 0.05);
  if (still) return { kind: 'image', durationSeconds: 0, width: video!.width, height: video!.height, audioStreams: 0 };
  if (video) return { kind: 'video', durationSeconds: duration, width: video.width, height: video.height, videoCodec: video.codec_name, audioStreams: audio.length };
  if (audio.length) return { kind: 'audio', durationSeconds: duration, audioStreams: audio.length };
  throw new Error('No audio, video or image stream found.');
}

/** The media table entry for an imported file (relative path inside the Episode folder). */
export function mediaEntry(file: string, sha256: string, p: Probe): MediaEntry {
  return { file, kind: p.kind, sha256, durationFrames: p.kind === 'image' ? 0 : secondsToFrames(p.durationSeconds),
    ...(p.width ? { width: p.width, height: p.height } : {}) };
}

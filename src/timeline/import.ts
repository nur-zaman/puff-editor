// Importing a file into the Episode (ADR 0008): one request per file to the existing
// POST /api/episodes/<id>/media route. XMLHttpRequest, because fetch reports no upload progress.
import type { MediaEntry, MediaKind } from '../episode/types';

/** Uploads one file; resolves to its media entry, rejects with the server's message. */
export function importFile(episodeId: string, file: File, token: string | null, onProgress?: (fraction: number) => void): Promise<MediaEntry> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/episodes/${encodeURIComponent(episodeId)}/media?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('X-Lock-Token', token ?? '');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = e => { if (e.lengthComputable && e.total > 0) onProgress?.(e.loaded / e.total); };
    xhr.onload = () => {
      let body: { entry?: MediaEntry; error?: string } = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status === 201 && body.entry) resolve(body.entry);
      else reject(new Error(body.error ?? `Could not import ${file.name} (${xhr.status} ${xhr.statusText}).`));
    };
    xhr.onerror = () => reject(new Error(`Could not import ${file.name}: the Workspace server did not answer.`));
    xhr.send(file);
  });
}

/** The kind a file looks like before the server probes it (null: unknown, the server decides). */
export function guessKind(file: { type: string; name: string }): MediaKind | null {
  const t = file.type.split('/')[0];
  if (t === 'audio' || t === 'video' || t === 'image') return t;
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if (['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus'].includes(ext)) return 'audio';
  if (['mp4', 'mov', 'webm', 'mkv', 'm4v', 'avi'].includes(ext)) return 'video';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext)) return 'image';
  return null;
}

/** Files carried by a drag from the desktop (not a palette item). */
export const dragHasFiles = (dt: DataTransfer | null) => !!dt && Array.from(dt.types).includes('Files');

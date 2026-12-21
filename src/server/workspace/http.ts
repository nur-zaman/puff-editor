// HTTP API of the Workspace server, mounted into Vite (dev) as a middleware.
//   /api/...    JSON routes (Library, Episodes, locks, trash, events)
//   /files/...  Library and Episode files, with byte ranges for media
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';
import { realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { EventHub } from './events';
import { LockTable } from './locks';
import { StoreError, WorkspaceStore, assertSlug } from './store';

const TYPES: Record<string, string> = {
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.bin': 'application/octet-stream',
};
const displayPath = (path: string) => path === homedir() ? '~' : path.startsWith(`${homedir()}${sep}`) ? `~${path.slice(homedir().length)}` : path;
const inside = (base: string, path: string) => { const rel = relative(base, path); return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel)); };

export interface WorkspaceServerOptions {
  /** Episodes with a queued or running Render job (deleting them is refused). */
  renderingEpisodes?: () => Set<string>;
  now?: () => number;
  watch?: boolean;
}

export function createWorkspaceServer(root: string, options: WorkspaceServerOptions = {}) {
  root = resolve(root);
  const store = new WorkspaceStore(root, options.renderingEpisodes);
  const locks = new LockTable(options.now);
  const events = new EventHub();
  const ready = store.ensure().then(() => { if (options.watch !== false) events.watchLibrary(store.library); });

  async function body(req: IncomingMessage, limit = 32 * 1024 * 1024): Promise<Record<string, unknown>> {
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new StoreError(400, 'Send application/json.');
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > limit) throw new StoreError(413, 'Request is too large.'); chunks.push(chunk); }
    let value: unknown;
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new StoreError(400, 'Invalid JSON.'); }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new StoreError(400, 'Send a JSON object.');
    return value as Record<string, unknown>;
  }

  async function serveFile(req: IncomingMessage, res: ServerResponse, base: string, rel: string[]) {
    if (rel.some(p => p === '' || p === '.' || p === '..' || p.startsWith('.'))) throw new StoreError(400, 'Invalid path.');
    const path = join(base, ...rel);
    let real: string;
    try { real = await realpath(path); } catch { throw new StoreError(404, 'File not found.'); }
    if (!inside(await realpath(base), real)) throw new StoreError(400, 'Path must stay inside the Workspace.');
    const info = await stat(real);
    if (!info.isFile()) throw new StoreError(404, 'File not found.');
    const type = TYPES[extname(real).toLowerCase()] ?? 'application/octet-stream';
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'Last-Modified': info.mtime.toUTCString() };
    // a read error (file locked or removed mid-stream) ends this response, never the server
    const send = (stream: ReturnType<typeof createReadStream>) => pipeline(stream, res, () => undefined);
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
      if (start >= info.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); res.end(); return; }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${info.size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') { res.end(); return; }
      send(createReadStream(real, { start, end }));
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': info.size });
    if (req.method === 'HEAD' || info.size === 0) { res.end(); return; }
    send(createReadStream(real));
  }

  const lockResource = (kind: unknown, id: unknown) => {
    if (kind === 'episode' && typeof id === 'string') { assertSlug(id, 'Episode'); return `episode:${id}`; }
    if (kind === 'pose' && typeof id === 'string') { const [c, p] = id.split('/'); assertSlug(c ?? '', 'Character'); assertSlug(p ?? '', 'Pose'); return `pose:${c}/${p}`; }
    throw new StoreError(400, 'Lock kind must be episode or pose.');
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://local');
    const isApi = url.pathname.startsWith('/api/'), isFile = url.pathname.startsWith('/files/');
    if (!isApi && !isFile) return false;
    const json = (status: number, value: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value)); };
    try {
      await ready;
      // only this machine's own pages may call the API
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new StoreError(403, 'Use the local editor origin.');
      const host = /^(\[[^\]]+\]|[^:]+)/.exec(req.headers.host ?? '')?.[1];
      if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') throw new StoreError(403, 'Local requests only.');
      const parts = url.pathname.split('/').slice(2).map(p => { try { return decodeURIComponent(p); } catch { throw new StoreError(400, 'Invalid path encoding.'); } });
      const m = req.method ?? 'GET';
      const route = (method: string, pattern: string) => {
        if (method !== m && !(method === 'GET' && m === 'HEAD')) return null;
        const want = pattern.split('/');
        if (want[want.length - 1] === '*' ? parts.length < want.length - 1 : parts.length !== want.length) return null;
        const params: string[] = [];
        for (let i = 0; i < want.length; i++) {
          if (want[i] === '*') { params.push(parts.slice(i).join('/')); break; }
          if (want[i] === ':') params.push(parts[i]); else if (want[i] !== parts[i]) return null;
        }
        return params;
      };
      let p: string[] | null;

      if (isFile) {
        if ((p = route('GET', 'library/:/poses/:/*'))) { await serveFile(req, res, store.poseDir(p[0], p[1]), p[2].split('/')); return true; }
        if ((p = route('GET', 'episodes/:/*'))) { await serveFile(req, res, store.episodeDir(p[0]), p[1].split('/')); return true; }
        throw new StoreError(404, 'Not found.');
      }
      if ((p = route('GET', 'context'))) { json(200, { workspacePath: root, displayPath: displayPath(root) }); return true; }
      if (m === 'GET' && (p = route('GET', 'events'))) { events.attach(res); return true; }

      // Library
      if ((p = route('GET', 'library'))) { json(200, { characters: await store.listCharacters() }); return true; }
      if ((p = route('POST', 'library'))) {
        const b = await body(req); assertSlug(String(b.id ?? ''), 'Character');
        await store.createCharacter(String(b.id), String(b.name ?? '')); json(201, { id: b.id }); return true;
      }
      if ((p = route('GET', 'library/:'))) { json(200, { id: p[0], ...(await store.readCharacter(p[0])) }); return true; }
      if ((p = route('PATCH', 'library/:'))) { json(200, await store.updateCharacter(p[0], await body(req) as Parameters<WorkspaceStore['updateCharacter']>[1])); return true; }
      if ((p = route('DELETE', 'library/:'))) { await store.deleteCharacter(p[0]); json(200, { deleted: p[0] }); return true; }
      if ((p = route('GET', 'library/:/usage'))) { json(200, { episodes: await store.usage(p[0]) }); return true; }
      if ((p = route('DELETE', 'library/:/poses/:'))) { await store.deletePose(p[0], p[1]); json(200, { deleted: p[1] }); return true; }

      // Episodes
      if ((p = route('GET', 'episodes'))) { json(200, { episodes: await store.listEpisodes() }); return true; }
      if ((p = route('POST', 'episodes'))) {
        const b = await body(req); assertSlug(String(b.id ?? ''), 'Episode');
        await store.createEpisode(String(b.id), b.kind === 'short' ? 'short' : 'landscape'); json(201, { id: b.id }); return true;
      }
      if ((p = route('GET', 'episodes/:'))) { json(200, await store.openEpisode(p[0], url.searchParams.get('autosave') === '1' ? 'autosave' : 'episode')); return true; }
      if ((p = route('PUT', 'episodes/:')) || (p = route('PUT', 'episodes/:/autosave'))) {
        const autosave = parts.length === 3;
        if (!locks.holds(`episode:${p[0]}`, req.headers['x-lock-token'] as string | undefined)) throw new StoreError(423, 'This tab does not hold the Episode lock (read-only).');
        await store.saveEpisode(p[0], (await body(req)).episode, autosave ? 'autosave' : 'save');
        json(200, { saved: true }); return true;
      }
      if ((p = route('DELETE', 'episodes/:'))) {
        if (locks.isLocked(`episode:${p[0]}`) && !locks.holds(`episode:${p[0]}`, req.headers['x-lock-token'] as string | undefined)) throw new StoreError(409, 'The Episode is open in another tab.');
        const trashedTo = relative(root, await store.trashEpisode(p[0])).split(sep).join('/');
        locks.drop(`episode:${p[0]}`);
        json(200, { trashedTo }); return true;
      }
      if ((p = route('POST', 'trash/empty'))) { await store.emptyTrash(); json(200, { emptied: true }); return true; }

      // Locks
      if ((p = route('POST', 'locks'))) { const b = await body(req); json(200, locks.acquire(lockResource(b.kind, b.id), b.takeOver === true)); return true; }
      if ((p = route('POST', 'locks/:/heartbeat'))) { json(200, { held: locks.heartbeat(p[0]) }); return true; }
      if ((p = route('DELETE', 'locks/:'))) { locks.release(p[0]); json(200, { released: true }); return true; }

      throw new StoreError(404, 'Not found.');
    } catch (error) {
      if (res.headersSent) { res.end(); return true; }
      if (error instanceof StoreError) json(error.status, { error: error.message, ...(error.detail ? { detail: error.detail } : {}) });
      else json(500, { error: 'Workspace operation failed.' });
      return true;
    }
  }

  return { root, store, locks, events, ready, handle, close: () => events.close() };
}
export type WorkspaceServer = ReturnType<typeof createWorkspaceServer>;

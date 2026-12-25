// HTTP API of the Workspace server, mounted into Vite (dev) as a middleware.
//   /api/...    JSON routes (Library, Episodes, locks, trash, events)
//   /files/...  Library and Episode files, with byte ranges for media
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';
import { readFile, realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Episode, MediaEntry } from '../../episode/types';
import { episodeLength } from '../../episode/edits';
import { validateEpisode } from '../../episode/validate';
import { RenderQueue } from '../render/queue';
import { MediaPipeline, sweepScratch } from '../media/pipeline';
import { cacheFile } from '../../media/cache-files';
import { rhubarbAvailable, rhubarbInstallable, ToolError } from '../media/tools';
import { installRhubarb } from '../../../tools/fetch-rhubarb.mjs';
import { EventHub } from './events';
import { LockTable } from './locks';
import { StoreError, WorkspaceStore, SLUG, assertSlug } from './store';
import { makeShort } from './short';
import { LayoutPresets } from './layouts';
import { MAX_ZIP_BYTES, unzipCharacter, zipCharacter } from './character-zip';

/** The largest file an import takes (a long recording or video is well under it). */
export const MAX_IMPORT_BYTES = 4 * 2 ** 30;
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
  /** The app folder: the draft rig of a New Pose uses its bundled sample's mesh and view. */
  appRoot?: string;
  /** Frames per render segment (spec §11: 300); smaller only for checks. */
  segmentFrames?: number;
  /** Test-only overrides of the Install Rhubarb download (a stubbed fetch, a scratch target). */
  rhubarbInstall?: Pick<InstallOptions, 'fetch' | 'sha256' | 'target'>;
  /** A render segment with no frames for this long fails its job (default 2 min); shorter only for checks. */
  renderStallMs?: number;
  /** A /render tab's claim on its job lapses this long after its last request (default 60 s, #103); shorter only for checks. */
  renderClaimMs?: number;
  /** The MP4 encoder (an ffmpeg name or nvenc/qsv/amf/x264); default PUFF_VIDEO_ENCODER, else probed (#80). */
  videoEncoder?: string;
}
type InstallOptions = NonNullable<Parameters<typeof installRhubarb>[0]>;

export function createWorkspaceServer(root: string, options: WorkspaceServerOptions = {}) {
  root = resolve(root);
  const rendering = () => new Set([...(options.renderingEpisodes?.() ?? []), ...(renders?.renderingEpisodes() ?? [])]);
  // eslint-disable-next-line prefer-const -- assigned once the events hub exists
  let renders: RenderQueue | undefined;
  const store = new WorkspaceStore(root, rendering,
    async () => JSON.parse(await readFile(join(options.appRoot ?? process.cwd(), 'samples/miko-qipao/rig.json'), 'utf8')));
  const locks = new LockTable(options.now);
  const events = new EventHub();
  const layouts = new LayoutPresets(root);
  // the change is already written: a failed re-read for the event mustn't turn it into an error
  const announceLayouts = () => layouts.list().then(presets => events.send('layouts', { presets }), () => undefined);
  const media = new MediaPipeline((dir, event) => events.send('media-progress', { episodeId: basename(dir), ...event }));
  // builds missing caches in the background; failures reach the editor as events
  const prepareLater = (id: string, entries: Iterable<MediaEntry>) => {
    void media.prepare(store.episodeDir(id), entries).then(errors => { for (const error of errors) events.send('media-error', { episodeId: id, error }); });
  };
  // render events go to every open tab after each batch of frames: they leave out the Episode snapshot
  renders = new RenderQueue(store, media, event => events.send('render', 'snapshot' in event ? { ...event, snapshot: undefined } : event), { segmentFrames: options.segmentFrames, stallMs: options.renderStallMs, claimMs: options.renderClaimMs, videoEncoder: options.videoEncoder });
  const queue = renders;
  // Install Rhubarb (#76): the fetch-rhubarb script's own download, sha256 check and unpack, into
  // vendor/rhubarb only; one install at a time, progress as events
  let installing: Promise<void> | null = null;
  const toolStatus = () => ({ rhubarb: { available: rhubarbAvailable(), installable: rhubarbInstallable(), installing: !!installing } });
  const installRhubarbNow = () => installing ??= (async () => {
    let last = -1;
    try {
      await installRhubarb({
        ...options.rhubarbInstall,
        onProgress: p => {
          if (p.phase === 'unpack') { events.send('rhubarb-install', { state: 'unpacking' }); return; }
          const pct = p.total ? Math.floor(100 * p.received / p.total) : -1;
          if (pct !== last) { last = pct; events.send('rhubarb-install', { state: 'downloading', received: p.received, total: p.total }); }
        },
        log: line => console.log(`[workspace] ${line}`),
      });
      events.send('rhubarb-install', { state: 'done' });
    } catch (error) {
      console.error('[workspace] Installing Rhubarb failed:', error);
      events.send('rhubarb-install', { state: 'failed', error: (error as Error).message });
      throw new StoreError(502, `Installing Rhubarb failed: ${(error as Error).message}. Run \`npm run setup\`, or start.bat, to see the full output.`);
    } finally { installing = null; }
  })();
  const swept = new Set<string>();
  const ready = store.ensure().then(() => { if (options.watch !== false) events.watchLibrary(store.root); });

  async function body(req: IncomingMessage, limit = 32 * 1024 * 1024): Promise<Record<string, unknown>> {
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new StoreError(400, 'Send application/json.');
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > limit) throw new StoreError(413, 'Request is too large.'); chunks.push(chunk); }
    let value: unknown;
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new StoreError(400, 'Invalid JSON.'); }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new StoreError(400, 'Send a JSON object.');
    return value as Record<string, unknown>;
  }

  /** An upload's bytes, of one Content-Type. */
  async function rawBody(req: IncomingMessage, limit: number, type: string, what: string): Promise<Buffer> {
    if (req.headers['content-type']?.split(';')[0] !== type) throw new StoreError(400, `Send the ${what} as ${type}.`);
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > limit) throw new StoreError(413, `The ${what} is too large.`); chunks.push(chunk); }
    return Buffer.concat(chunks);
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

  /** Media entries from a request body, checked so cache work stays inside the Episode folder. */
  const mediaOf = (b: Record<string, unknown>): MediaEntry[] => {
    const table = b.media;
    if (typeof table !== 'object' || table === null || Array.isArray(table)) throw new StoreError(400, 'Send { media: { <id>: entry } }.');
    return Object.values(table as Record<string, MediaEntry>).map(e => {
      if (typeof e?.file !== 'string' || !/^media\/(?!\.\.?$)[^/\\]+$/.test(e.file) || !/^[0-9a-f]{64}$/.test(String(e.sha256)) || !['audio', 'video', 'image'].includes(e.kind))
        throw new StoreError(400, 'Invalid media entry.');
      return e;
    });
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
      const requireLock = (id: string) => {
        if (!locks.holds(`episode:${id}`, req.headers['x-lock-token'] as string | undefined)) throw new StoreError(423, 'This tab does not hold the Episode lock (read-only).');
      };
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
      /** The /render tab making the request (#103); a request without one is one anonymous runner. */
      const runner = () => String(req.headers['x-render-runner'] ?? '').slice(0, 100);
      let p: string[] | null;

      if (isFile) {
        if ((p = route('GET', 'library/:/poses/:/*'))) { await serveFile(req, res, store.poseDir(p[0], p[1]), p[2].split('/')); return true; }
        if ((p = route('GET', 'episodes/:/*'))) { await serveFile(req, res, store.episodeDir(p[0]), p[1].split('/')); return true; }
        throw new StoreError(404, 'Not found.');
      }
      if ((p = route('GET', 'context'))) { json(200, { workspacePath: root, displayPath: displayPath(root) }); return true; }
      if (m === 'GET' && (p = route('GET', 'events'))) {
        events.attach(res);
        // a /render tab's event stream names its runner: the stream closing (the tab closed, crashed
        // or navigated away) lets go of its job at once, beacon or not (#103)
        const tab = url.searchParams.get('runner');
        if (tab) res.on('close', () => renders?.release(tab));
        return true;
      }

      // Library
      if ((p = route('GET', 'library'))) { json(200, { characters: await store.listCharacters() }); return true; }
      if ((p = route('POST', 'library'))) {
        const b = await body(req); assertSlug(String(b.id ?? ''), 'Character');
        await store.createCharacter(String(b.id), String(b.name ?? '')); json(201, { id: b.id }); return true;
      }
      // one Character as a .zip, to move it to another Workspace (ADR 0009)
      if ((p = route('POST', 'library/import'))) {
        json(201, await store.importCharacter(unzipCharacter(await rawBody(req, MAX_ZIP_BYTES, 'application/zip', 'Character')))); return true;
      }
      if ((p = route('GET', 'library/:/export'))) {
        const zip = await zipCharacter(p[0], store.characterDir(p[0]), await store.readCharacter(p[0]));
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip.length, 'Content-Disposition': `attachment; filename="${p[0]}.zip"`, 'Cache-Control': 'no-store' });
        res.end(m === 'HEAD' ? undefined : zip); return true;
      }
      if ((p = route('GET', 'library/:'))) {
        const character = await store.readCharacter(p[0]);
        const poseStatus: Record<string, unknown> = {};
        // a hand-edited bad Pose id gets an empty status instead of breaking the page
        for (const pose of character.poses) poseStatus[pose.id] = SLUG.test(pose.id) ? await store.poseStatus(p[0], pose.id) : { rigged: false, draft: false, hasSource: false, built: false, sprites: [] };
        json(200, { id: p[0], ...character, poseStatus }); return true;
      }
      if ((p = route('POST', 'library/:/poses'))) {
        // the body is the Pose's PNG; ?id= is its slug and ?name= its display name
        const id = url.searchParams.get('id') ?? '';
        assertSlug(id, 'Pose');
        await store.createPose(p[0], id, url.searchParams.get('name') ?? '', await rawBody(req, 64 * 1024 * 1024, 'image/png', 'Pose image'));
        json(201, { id }); return true;
      }
      if ((p = route('PATCH', 'library/:'))) { json(200, await store.updateCharacter(p[0], await body(req) as Parameters<WorkspaceStore['updateCharacter']>[1])); return true; }
      if ((p = route('DELETE', 'library/:'))) { await store.deleteCharacter(p[0]); json(200, { deleted: p[0] }); return true; }
      if ((p = route('GET', 'library/:/usage'))) { json(200, { episodes: await store.usage(p[0]) }); return true; }
      if ((p = route('DELETE', 'library/:/poses/:'))) {
        await store.deletePose(p[0], p[1]);
        locks.drop(`pose:${p[0]}/${p[1]}`);       // an open rig editor turns read-only at its next heartbeat
        json(200, { deleted: p[1] }); return true;
      }

      // Layout presets: Workspace-wide, so no Episode lock; open editors refresh from the event
      if ((p = route('GET', 'layouts'))) { json(200, { presets: await layouts.list() }); return true; }
      if ((p = route('POST', 'layouts'))) {
        const preset = await layouts.save(await body(req));
        await announceLayouts();
        json(201, { preset }); return true;
      }
      if ((p = route('DELETE', 'layouts/:'))) {
        if (!await layouts.delete(p[0])) throw new StoreError(404, `Layout preset ${p[0]} not found.`);
        await announceLayouts();
        json(200, { deleted: true }); return true;
      }

      // Episodes
      if ((p = route('GET', 'episodes'))) { json(200, { episodes: await store.listEpisodes() }); return true; }
      if ((p = route('POST', 'episodes'))) {
        const b = await body(req); assertSlug(String(b.id ?? ''), 'Episode');
        await store.createEpisode(String(b.id), b.kind === 'short' ? 'short' : 'landscape'); json(201, { id: b.id }); return true;
      }
      if ((p = route('GET', 'episodes/:'))) {
        const opened = await store.openEpisode(p[0], url.searchParams.get('autosave') === '1' ? 'autosave' : 'episode');
        // reopening rebuilds any cache file that is missing (a deleted cache/, a missing proxy)
        if (opened.episode && m === 'GET') {
          // leftovers from a crash are swept once per server run, never under a running job
          if (!swept.has(p[0])) { swept.add(p[0]); await sweepScratch(store.episodeDir(p[0])).catch(() => undefined); }
          prepareLater(p[0], Object.values((opened.episode as { media: Record<string, MediaEntry> }).media));
        }
        json(200, opened); return true;
      }
      // a Speaker track's three caches at once, each null while it is still being made: the editor polls
      // them while they build, and a 404 per missing file filled the console with errors (#108)
      if ((p = route('GET', 'episodes/:/speaker-cache/:'))) {
        if (!/^[0-9a-f]{64}$/.test(p[1])) throw new StoreError(400, 'Not a media sha256.');
        const dir = store.episodeDir(p[0]);
        const read = async (kind: 'loudness' | 'peaks' | 'lipsync') => {
          try { return JSON.parse(await readFile(join(dir, cacheFile(p![1], kind)), 'utf8')) as unknown; } catch { return null; }
        };
        const [loudness, peaks, lipsync] = await Promise.all([read('loudness'), read('peaks'), read('lipsync')]);
        json(200, { loudness, peaks, lipsync }); return true;
      }
      if ((p = route('POST', 'episodes/:/media'))) {
        requireLock(p[0]);
        const name = url.searchParams.get('name');
        if (!name) throw new StoreError(400, 'Give the file name as ?name=.');
        // refused before anything is copied or probed (ADR 0008)
        const size = Number(req.headers['content-length'] ?? NaN);
        if (size === 0) throw new StoreError(400, `${name} is empty.`);
        if (size > MAX_IMPORT_BYTES) throw new StoreError(413, `${name} is larger than ${MAX_IMPORT_BYTES / 2 ** 30} GB.`);
        await store.openEpisode(p[0]);
        let entry: MediaEntry;
        try { entry = await media.importStream(store.episodeDir(p[0]), req, name); }
        catch (error) { throw new StoreError(422, `Could not import ${name}: ${(error as Error).message}`); }
        prepareLater(p[0], [entry]);
        json(201, { entry }); return true;
      }
      if ((p = route('POST', 'episodes/:/short'))) {
        const b = await body(req);
        json(201, await makeShort(store, media, p[0], { id: String(b.id ?? ''), inFrame: Number(b.inFrame), outFrame: Number(b.outFrame), episode: b.episode, framing: b.framing }));
        return true;
      }
      if ((p = route('POST', 'episodes/:/prepare'))) {
        const entries = mediaOf(await body(req));
        await store.openEpisode(p[0]);
        const errors = await media.prepare(store.episodeDir(p[0]), entries);
        json(200, { status: await media.status(store.episodeDir(p[0]), entries), errors }); return true;
      }
      if ((p = route('POST', 'episodes/:/cache-status'))) {
        await store.openEpisode(p[0]);
        const entries = mediaOf(await body(req)), dir = store.episodeDir(p[0]);
        // errors say why a cache is still missing (a missing tool, a failed build), so the editor can show it
        json(200, { status: await media.status(dir, entries), errors: media.errors(dir, entries) }); return true;
      }
      if ((p = route('DELETE', 'episodes/:/cache/lipsync'))) { requireLock(p[0]); await media.clearLipsync(store.episodeDir(p[0])); json(200, { cleared: true }); return true; }
      if ((p = route('PUT', 'episodes/:')) || (p = route('PUT', 'episodes/:/autosave'))) {
        const autosave = parts.length === 3;
        requireLock(p[0]);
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

      // External tools
      if ((p = route('GET', 'tools'))) { json(200, toolStatus()); return true; }
      if ((p = route('POST', 'tools/rhubarb/install'))) {
        // never downloads to a path the user chose: only into vendor/rhubarb
        if (!rhubarbInstallable()) throw new StoreError(409, 'PUFF_RHUBARB points somewhere other than vendor/rhubarb, so the app will not install Rhubarb there. Point PUFF_RHUBARB at rhubarb.exe, or unset it and use Install Rhubarb.');
        await installRhubarbNow();
        json(200, toolStatus()); return true;
      }

      // Render queue (spec §11): the editor queues jobs, the /render page runs them
      if ((p = route('POST', 'episodes/:/render'))) {
        requireLock(p[0]);
        const b = await body(req, 64 * 1024 * 1024);
        const kind = b.kind === 'alpha' ? 'alpha' : b.kind === 'mp4' ? 'mp4' : null;
        if (!kind) throw new StoreError(400, 'kind must be mp4 or alpha.');
        const problems = validateEpisode(b.episode);
        if (problems.length) throw new StoreError(400, `The Episode is invalid: ${problems.slice(0, 3).join('; ')}`);
        const episode = b.episode as Episode;
        const length = episodeLength(episode);
        const r = b.range as { start?: unknown; end?: unknown } | undefined;
        const range = r && Number.isInteger(r.start) && Number.isInteger(r.end) ? { start: r.start as number, end: Math.min(length, r.end as number) } : { start: 0, end: length };
        json(201, { job: await queue.create(p[0], kind, episode, range) }); return true;
      }
      if ((p = route('GET', 'render/jobs'))) { json(200, { jobs: (await queue.list()).map(({ snapshot: _snapshot, ...rest }) => rest) }); return true; }
      // the /render tab that runs a job names itself in X-Render-Runner; only the one holding the job may drive it (#103)
      if ((p = route('POST', 'render/next'))) { json(200, await queue.next(runner())); return true; }
      if ((p = route('GET', 'render/jobs/:'))) { json(200, { job: await queue.get(p[0]) }); return true; }
      if ((p = route('GET', 'render/jobs/:/changed-poses'))) { json(200, { changed: await queue.changedPoses(p[0]) }); return true; }
      if ((p = route('POST', 'render/jobs/:/heartbeat'))) { json(200, await queue.heartbeat(p[0], runner())); return true; }
      if ((p = route('POST', 'render/jobs/:/restart'))) { json(200, { job: await queue.restart(p[0], runner()) }); return true; }
      if ((p = route('POST', 'render/jobs/:/prepare'))) { json(200, { job: await queue.prepare(p[0], runner()) }); return true; }
      if ((p = route('POST', 'render/jobs/:/audio'))) { json(200, { job: await queue.audio(p[0], runner()) }); return true; }
      if ((p = route('POST', 'render/jobs/:/segments/:/start'))) { json(200, await queue.startSegment(p[0], Number(p[1]), runner())); return true; }
      if ((p = route('POST', 'render/jobs/:/segments/:/frames'))) {
        if (req.headers['content-type'] !== 'application/octet-stream') throw new StoreError(400, 'Send raw RGBA frames as application/octet-stream.');
        json(200, await queue.frames(p[0], Number(p[1]), req, runner())); return true;
      }
      if ((p = route('POST', 'render/jobs/:/segments/:/end'))) { json(200, { job: await queue.endSegment(p[0], Number(p[1]), runner()) }); return true; }
      if ((p = route('POST', 'render/jobs/:/finalize'))) { json(200, await queue.finalize(p[0], runner())); return true; }
      if ((p = route('POST', 'render/jobs/:/fail'))) { json(200, { job: await queue.fail(p[0], String((await body(req)).error ?? 'The render page failed.'), runner()) }); return true; }
      // a closing /render tab lets go with navigator.sendBeacon (no headers, so the runner is in the path)
      if ((p = route('POST', 'render/runners/:/release'))) { queue.release(p[0]); json(200, { released: true }); return true; }
      if ((p = route('POST', 'render/jobs/:/cancel'))) { json(200, { job: await queue.cancel(p[0]) }); return true; }
      if ((p = route('POST', 'render/jobs/:/resume'))) { json(200, { job: await queue.resume(p[0]) }); return true; }
      if ((p = route('DELETE', 'render/jobs/:'))) { await queue.discard(p[0]); json(200, { discarded: p[0] }); return true; }

      // Locks
      if ((p = route('POST', 'locks'))) { const b = await body(req); json(200, locks.acquire(lockResource(b.kind, b.id), b.takeOver === true)); return true; }
      if ((p = route('POST', 'locks/:/heartbeat'))) { json(200, { held: locks.heartbeat(p[0]) }); return true; }
      if ((p = route('DELETE', 'locks/:'))) { locks.release(p[0]); json(200, { released: true }); return true; }
      // a closing tab releases with navigator.sendBeacon, which can only POST
      if ((p = route('POST', 'locks/:/release'))) { locks.release(p[0]); json(200, { released: true }); return true; }

      throw new StoreError(404, 'Not found.');
    } catch (error) {
      // a client that went away (a closed tab, a cancelled image load) is not an error worth logging
      if (res.headersSent) { if (!(error instanceof StoreError) && !res.destroyed) console.error(`[workspace] ${req.method} ${url.pathname} failed mid-response:`, error); res.end(); return true; }
      if (error instanceof StoreError) json(error.status, { error: error.message, ...(error.detail ? { detail: error.detail } : {}) });
      // a tool's message names what failed (a missing ffmpeg, its exit status), so it is passed on
      else if (error instanceof ToolError) { console.error(`[workspace] ${req.method} ${url.pathname}: ${error.message}`); json(500, { error: error.message }); }
      // anything else is a bug: the client gets a generic message, the server log the stack
      else { console.error(`[workspace] ${req.method} ${url.pathname} failed:`, error); json(500, { error: 'Workspace operation failed.' }); }
      return true;
    }
  }

  return { root, store, locks, events, media, renders: queue, ready, handle, close: () => { events.close(); void queue.close(); } };
}
export type WorkspaceServer = ReturnType<typeof createWorkspaceServer>;

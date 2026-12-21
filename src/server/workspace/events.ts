// Library hot-reload (spec §1): a debounced "pose-changed" event when a Pose's rig.json or
// built/ changes, sent to every open tab over Server-Sent Events.
import { watch, type FSWatcher } from 'node:fs';
import type { ServerResponse } from 'node:http';

export const POSE_DEBOUNCE_MS = 400;

/** characters/<c>/poses/<p>/(rig.json | built/…) relative to the Library → [c, p], else null. */
export function poseOfChange(relativePath: string): [string, string] | null {
  const parts = relativePath.split(/[\\/]/).filter(Boolean);
  if (parts.length < 4 || parts[1] !== 'poses') return null;
  const rest = parts.slice(3);
  if (rest[0] === 'rig.json' && rest.length === 1) return [parts[0], parts[2]];
  if (rest[0] === 'built' && rest.length > 1 && !rest.some(p => p.startsWith('.'))) return [parts[0], parts[2]];
  return null;
}

export class EventHub {
  private clients = new Set<ServerResponse>();
  private timers = new Map<string, NodeJS.Timeout>();
  private watcher: FSWatcher | null = null;
  private keepAlive: NodeJS.Timeout | null = null;

  /** Streams events to one browser tab. */
  attach(res: ServerResponse) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    this.clients.add(res);
    res.on('close', () => this.clients.delete(res));
    this.keepAlive ??= setInterval(() => { for (const c of this.clients) c.write(': ping\n\n'); }, 15_000);
  }

  send(event: string, data: unknown) {
    const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of this.clients) c.write(message);
  }

  /** Records a Library change; sends one pose-changed per Pose after things settle. */
  libraryChanged(relativePath: string) {
    const pose = poseOfChange(relativePath);
    if (!pose) return;
    const key = pose.join('/');
    clearTimeout(this.timers.get(key));
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      this.send('pose-changed', { characterId: pose[0], poseId: pose[1] });
    }, POSE_DEBOUNCE_MS));
  }

  /**
   * Watches the Library for Pose changes. The watch is on the Workspace root, filtered to
   * `library/characters/`, so deleting and recreating the Library folder (or a Character's) keeps
   * hot-reload working: on Windows a watch on a deleted folder goes silent.
   */
  watchLibrary(workspaceRoot: string) {
    const prefix = ['library', 'characters'];
    try {
      this.watcher = watch(workspaceRoot, { recursive: true }, (_event, file) => {
        if (!file) return;
        const parts = String(file).split(/[\\/]/);
        if (parts[0] === prefix[0] && parts[1] === prefix[1]) this.libraryChanged(parts.slice(2).join('/'));
      });
      this.watcher.on('error', () => { /* the Workspace vanished: hot-reload stops, nothing else breaks */ });
    } catch { this.watcher = null; }
  }

  close() {
    this.watcher?.close();
    for (const t of this.timers.values()) clearTimeout(t);
    if (this.keepAlive) clearInterval(this.keepAlive);
    for (const c of this.clients) c.end();
    this.clients.clear();
  }
}

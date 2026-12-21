import { randomUUID } from 'node:crypto';

/** A lock expires this long after its last heartbeat (spec §1: about 15 s). */
export const LOCK_TTL_MS = 15_000;

interface Held { token: string; resource: string; seen: number }
export type Acquired = { token: string; readOnly: false } | { token: null; readOnly: true };

/**
 * Server-side edit locks for Episodes and Poses. A second tab gets read-only and may take over,
 * which makes the first tab's next heartbeat report the lock as lost.
 */
export class LockTable {
  private byResource = new Map<string, Held>();
  private lost = new Set<string>();
  constructor(private now: () => number = Date.now) {}

  private live(resource: string) {
    const held = this.byResource.get(resource);
    if (held && this.now() - held.seen > LOCK_TTL_MS) { this.byResource.delete(resource); return undefined; }
    return held;
  }

  acquire(resource: string, takeOver = false): Acquired {
    const held = this.live(resource);
    if (held && !takeOver) return { token: null, readOnly: true };
    if (held) this.lost.add(held.token);
    const token = randomUUID();
    this.byResource.set(resource, { token, resource, seen: this.now() });
    return { token, readOnly: false };
  }

  /** Keeps a lock alive. `false` means it expired or another tab took it over. */
  heartbeat(token: string): boolean {
    for (const held of this.byResource.values()) if (held.token === token && this.live(held.resource) === held) { held.seen = this.now(); return true; }
    this.lost.delete(token);
    return false;
  }

  release(token: string) {
    for (const [resource, held] of this.byResource) if (held.token === token) this.byResource.delete(resource);
  }

  /** True when `token` currently holds `resource`. */
  holds(resource: string, token: string | undefined): boolean {
    const held = this.live(resource);
    return !!token && held?.token === token;
  }

  /** Forgets a resource's lock (its file is gone). */
  drop(resource: string) { const held = this.byResource.get(resource); if (held) { this.lost.add(held.token); this.byResource.delete(resource); } }

  isLocked(resource: string) { return this.live(resource) !== undefined; }
}

// A tab's lock on a Workspace resource (spec §1): a Pose in the rig editor, or an Episode. Taken
// on open, kept alive by a heartbeat, renewed when a lapsed one is free again, kept across a
// reload of the same tab, and lost when another tab takes over. Without it the tab is read-only.
import { useEffect, useRef, useState } from 'react';

export const HEARTBEAT_MS = 5000;
interface Acquired { token: string | null; readOnly: boolean }
/** pending: asking the server; held: this tab may write; readonly: another tab holds it (or no server). */
export type LockState = 'pending' | 'held' | 'readonly';

async function acquire(kind: string, id: string, takeOver: boolean): Promise<Acquired> {
  try {
    const r = await fetch('/api/locks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, id, takeOver }) });
    if (!r.ok) return { token: null, readOnly: true };
    return await r.json();
  } catch { return { token: null, readOnly: true }; }
}
async function heartbeat(token: string): Promise<boolean> {
  try { const r = await fetch(`/api/locks/${token}/heartbeat`, { method: 'POST' }); return r.ok && (await r.json()).held === true; }
  catch { return false; }
}

export function useLock(kind: 'pose' | 'episode', id: string | null, onToken?: (token: string | null) => void) {
  const [state, setState] = useState<LockState>('pending');
  const token = useRef<string | null>(null);
  const tokenListener = useRef(onToken); tokenListener.current = onToken;
  const storageKey = `puff-lock:${kind}:${id}`;
  const adopt = (result: Acquired) => {
    token.current = result.token;
    tokenListener.current?.(result.token);
    if (id) { if (result.token) sessionStorage.setItem(storageKey, result.token); else sessionStorage.removeItem(storageKey); }
    setState(result.token && !result.readOnly ? 'held' : 'readonly');
  };
  useEffect(() => {
    if (!id) return;
    let active = true;
    setState('pending');
    const start = async () => {
      // a reloaded tab keeps its own lock (the pagehide release may arrive after the new acquire)
      // before the Episode lock, the rig editor kept its token under puff-pose-lock:<id>
      const legacy = kind === 'pose' ? `puff-pose-lock:${id}` : null;
      const kept = sessionStorage.getItem(storageKey) ?? (legacy ? sessionStorage.getItem(legacy) : null);
      if (legacy) sessionStorage.removeItem(legacy);
      if (kept && await heartbeat(kept)) return { token: kept, readOnly: false };
      return acquire(kind, id, false);
    };
    void start().then(result => { if (active) adopt(result); else if (result.token) void fetch(`/api/locks/${result.token}`, { method: 'DELETE' }); });
    /** Renews the lock; a lapsed one (a throttled background tab) is taken again if nobody else has it. */
    const renew = async () => {
      if (!token.current) return;
      if (await heartbeat(token.current)) return;
      const again = await acquire(kind, id, false);
      if (active) adopt(again);
    };
    const beat = setInterval(() => { void renew(); }, HEARTBEAT_MS);
    const visible = () => { if (document.visibilityState === 'visible') void renew(); };
    document.addEventListener('visibilitychange', visible);
    const release = () => { if (token.current) navigator.sendBeacon?.(`/api/locks/${token.current}/release`); };
    window.addEventListener('pagehide', release);
    return () => {
      active = false; clearInterval(beat);
      document.removeEventListener('visibilitychange', visible); window.removeEventListener('pagehide', release);
      if (token.current) void fetch(`/api/locks/${token.current}`, { method: 'DELETE' });
      sessionStorage.removeItem(storageKey);
      token.current = null; tokenListener.current?.(null);
    };
  }, [kind, id]);
  return {
    state: id ? state : 'held' as LockState,
    /** True unless this tab holds the lock (pending counts: nothing is written before it is held). */
    readOnly: !!id && state !== 'held',
    token: () => token.current,
    async takeOver() { if (id) adopt(await acquire(kind, id, true)); },
  };
}

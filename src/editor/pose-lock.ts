// The Pose lock of a rig editor tab (spec §1): taken on open, kept alive by a heartbeat, and lost
// when another tab takes over. Without it the tab is read-only.
import { useEffect, useRef, useState } from 'react';
import { setPoseLockToken } from './project';

export const HEARTBEAT_MS = 5000;
interface Acquired { token: string | null; readOnly: boolean }
/** pending: asking the server; held: this tab may write; readonly: another tab holds it (or no server). */
export type LockState = 'pending' | 'held' | 'readonly';

async function acquire(id: string, takeOver: boolean): Promise<Acquired> {
  try {
    const r = await fetch('/api/locks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'pose', id, takeOver }) });
    if (!r.ok) return { token: null, readOnly: true };
    return await r.json();
  } catch { return { token: null, readOnly: true }; }
}
async function heartbeat(token: string): Promise<boolean> {
  try { const r = await fetch(`/api/locks/${token}/heartbeat`, { method: 'POST' }); return r.ok && (await r.json()).held === true; }
  catch { return false; }
}
// a reloaded tab keeps its own lock (the pagehide release may arrive after the new acquire)
const storageKey = (id: string) => `puff-pose-lock:${id}`;

export function usePoseLock(pose: { characterId: string; poseId: string } | undefined) {
  const id = pose ? `${pose.characterId}/${pose.poseId}` : null;
  const [state, setState] = useState<LockState>('pending');
  const token = useRef<string | null>(null);
  const adopt = (result: Acquired) => {
    token.current = result.token;
    setPoseLockToken(result.token);
    if (id) { if (result.token) sessionStorage.setItem(storageKey(id), result.token); else sessionStorage.removeItem(storageKey(id)); }
    setState(result.token && !result.readOnly ? 'held' : 'readonly');
  };
  useEffect(() => {
    if (!id) return;
    let active = true;
    const start = async () => {
      const kept = sessionStorage.getItem(storageKey(id));
      if (kept && await heartbeat(kept)) return { token: kept, readOnly: false };
      return acquire(id, false);
    };
    void start().then(result => { if (active) adopt(result); else if (result.token) void fetch(`/api/locks/${result.token}`, { method: 'DELETE' }); });
    /** Renews the lock; a lapsed one (a throttled background tab) is taken again if nobody else has it. */
    const renew = async () => {
      if (!token.current) return;
      if (await heartbeat(token.current)) return;
      const again = await acquire(id, false);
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
      sessionStorage.removeItem(storageKey(id));
      token.current = null; setPoseLockToken(null);
    };
  }, [id]);
  return {
    state: id ? state : 'held' as LockState,
    /** True unless this tab holds the lock (pending counts: nothing is written before it is held). */
    readOnly: !!id && state !== 'held',
    async takeOver() { if (id) adopt(await acquire(id, true)); },
  };
}

// The Episode editor's banner for Speaker caches that can't be made (#76): it lists why (a missing
// tool, a failed build) and, when Rhubarb is missing from vendor/rhubarb, offers to install it.
import { useEffect, useState } from 'react';

type ToolStatus = { rhubarb: { available: boolean; installable: boolean; installing: boolean } };
type Install = { state: 'idle' } | { state: 'downloading'; received: number; total: number } | { state: 'unpacking' } | { state: 'done' } | { state: 'failed'; error: string };

export const isRhubarbMissing = (message: string) => message.startsWith('Rhubarb was not found');

export function MediaErrors({ errors, onDismiss, onInstalled }: { errors: string[]; onDismiss: () => void; onInstalled: () => void }) {
  const [tools, setTools] = useState<ToolStatus | null>(null);
  const [install, setInstall] = useState<Install>({ state: 'idle' });
  const rhubarbMissing = errors.some(isRhubarbMissing);
  useEffect(() => {
    if (!rhubarbMissing) return;
    let active = true;
    void fetch('/api/tools').then(r => r.ok ? r.json() as Promise<ToolStatus> : null).then(t => { if (active) setTools(t); }, () => undefined);
    // progress of an install, also one started from another tab
    const source = new EventSource('/api/events');
    source.addEventListener('rhubarb-install', event => {
      const m = JSON.parse((event as MessageEvent).data) as Install;
      if (m.state === 'downloading' || m.state === 'unpacking') setInstall(m);
    });
    return () => { active = false; source.close(); };
  }, [rhubarbMissing]);

  const start = async () => {
    setInstall({ state: 'downloading', received: 0, total: 0 });
    const r = await fetch('/api/tools/rhubarb/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => null);
    const d = await r?.json().catch(() => ({})) as { error?: string } | undefined;
    if (!r?.ok) { setInstall({ state: 'failed', error: d?.error ?? 'The server could not be reached.' }); return; }
    setInstall({ state: 'done' });
    onInstalled();
  };

  const canInstall = rhubarbMissing && !!tools?.rhubarb.installable && !tools.rhubarb.available;
  const busy = install.state === 'downloading' || install.state === 'unpacking';
  const progress = install.state === 'downloading'
    ? `Downloading Rhubarb…${install.total ? ` ${Math.floor(100 * install.received / install.total)}%` : install.received ? ` ${(install.received / 1e6).toFixed(1)} MB` : ''}`
    : install.state === 'unpacking' ? 'Unpacking Rhubarb…' : null;
  if (!errors.length && install.state !== 'done' && install.state !== 'failed') return null;
  return <div className="banner media-errors" role="alert" data-testid="media-errors">
    <div>
      {errors.length > 0 && <>
        <strong>Some Speaker caches (waveform, loudness, lip sync) can't be made, so their lanes stay empty:</strong>
        <ul>{errors.map(m => <li key={m}>{m}</li>)}</ul>
      </>}
      {progress && <p className="install-status" role="status" data-testid="rhubarb-install-status">{progress}</p>}
      {install.state === 'done' && <p className="install-status" role="status" data-testid="rhubarb-install-status">Rhubarb is installed. Lip sync is being built; the Lip sync lanes fill in as each track finishes.</p>}
      {install.state === 'failed' && <p className="install-status error" data-testid="rhubarb-install-status">{install.error}</p>}
    </div>
    {canInstall && install.state !== 'done' && <button type="button" className="primary" disabled={busy} onClick={() => void start()}>Install Rhubarb</button>}
    <button type="button" onClick={onDismiss}>Dismiss</button>
  </div>;
}

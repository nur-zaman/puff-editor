// Layout presets (spec §8, product decisions): save the Avatars' placements under a name and apply
// them to another Episode of the same frame size, by Avatar order. Presets are Workspace-wide; the
// built-in ones (Side by side) are computed for the Episode and can't be deleted.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Episode } from '../episode/types';
import { applyPreset, matchingPresets, type LayoutPreset } from '../scene/layout';
import { useDismiss } from './dismiss';

export function LayoutMenu({ episode, editable, commit, builtIns }: {
  episode: Episode; editable: boolean; commit: (next: Episode) => void;
  /** the built-in presets for this Episode as drawn now */
  builtIns: () => LayoutPreset[];
}) {
  const [open, setOpen] = useState(false);
  const [presets, setPresets] = useState<LayoutPreset[]>([]);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** a preset whose × was pressed: a second press deletes it */
  const [confirming, setConfirming] = useState<string | null>(null);
  const nameBox = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, root, () => setOpen(false));
  // read each time the menu opens (no second event stream: a tab keeps one, and HTTP/1.1 allows
  // six connections per host across all tabs)
  const load = () => fetch('/api/layouts').then(async r => {
    const d = await r.json().catch(() => ({})) as { presets?: LayoutPreset[]; error?: string };
    if (r.ok && d.presets) setPresets(d.presets);
    else { setPresets([]); setError(d.error ?? `Could not read the Layout presets (${r.status}).`); }
  }, (err: unknown) => setError(`Could not reach the Workspace: ${err instanceof Error ? err.message : String(err)}`));
  useEffect(() => { if (open) { setError(null); setConfirming(null); void load(); } }, [open]);
  const offered = matchingPresets(presets, episode);
  const call = async (path: string, init: RequestInit) => {
    setError(null);
    try {
      const r = await fetch(path, init);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `${r.status}`); return null; }
      void load();
      return d;
    } catch (err) { setError(`Could not reach the Workspace: ${err instanceof Error ? err.message : String(err)}`); return null; }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) { setError('Give the preset a name.'); nameBox.current?.focus(); return; }
    const d = await call('/api/layouts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim(), width: episode.width, height: episode.height, avatars: episode.avatars.map(a => a.layout) }) });
    if (d) setName('');
  };
  return <div className="render-menu layout-menu" ref={root}>
    <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} aria-haspopup="menu">Layout ▾</button>
    {/* focusable, so a click on its text keeps the focus (and the keys) in the menu */}
    {open && <div className="context-menu render-dropdown" role="menu" aria-label="Layout presets" tabIndex={-1}>
      {(open ? builtIns() : []).map(p => <span key={p.id} className="layout-preset">
        <button type="button" role="menuitem" disabled={!editable} onClick={() => { commit(applyPreset(episode, p)); setOpen(false); }}>
          Apply “{p.name}” <span className="muted small">(built in)</span></button>
      </span>)}
      {offered.length === 0 && <p className="muted small layout-empty">No saved presets for {episode.width}×{episode.height} yet.</p>}
      {offered.map(p => <span key={p.id} className="layout-preset">
        <button type="button" role="menuitem" disabled={!editable} onClick={() => { commit(applyPreset(episode, p)); setOpen(false); }}>
          Apply “{p.name}” <span className="muted small">({p.avatars.length} Avatar{p.avatars.length === 1 ? '' : 's'})</span></button>
        {confirming === p.id
          ? <button type="button" className="danger" aria-label={`Confirm: delete preset ${p.name}`} title="Deleting a preset can't be undone"
            onClick={() => { setConfirming(null); void call(`/api/layouts/${encodeURIComponent(p.id)}`, { method: 'DELETE' }); }}>Delete?</button>
          : <button type="button" aria-label={`Delete preset ${p.name}`} title="Delete preset" onClick={() => setConfirming(p.id)}>×</button>}
      </span>)}
      <form className="layout-save" onSubmit={e => void save(e)}>
        <input ref={nameBox} value={name} onChange={e => setName(e.target.value)} placeholder="Preset name" aria-label="Preset name" autoFocus />
        <button type="submit">Save this Layout</button>
      </form>
      {error && <span className="render-error" role="alert">{error}</span>}
    </div>}
  </div>;
}

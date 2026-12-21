// Make short from range (spec §12) in the Episode editor: names the Short and asks the Workspace
// to cut [In, Out) of the current document into a new 1080×1920 Episode.
import { useRef, useState, type FormEvent } from 'react';
import { Link } from '../app/router';
import type { ShortFraming } from '../episode/short';
import type { Episode } from '../episode/types';
import { freeId, slugify } from '../home/format';
import { useDismiss } from './dismiss';
import { timecode } from './view';

export function ShortMenu({ episodeId, episode, marks }: { episodeId: string; episode: Episode; marks: { in: number | null; out: number | null } }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [framing, setFraming] = useState<ShortFraming>('stacked');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ id: string; warnings: string[] } | null>(null);
  const edited = useRef(false);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(open, root, () => setOpen(false));
  const range = marks.in !== null && marks.out !== null && marks.out > marks.in ? { inFrame: marks.in, outFrame: marks.out } : null;
  const start = async () => {
    setError(null);
    if (open) { setOpen(false); return; }
    // a name the user has started typing isn't replaced by the suggestion arriving late
    setName(''); setOpen(true); edited.current = false;
    const taken = await fetch('/api/episodes').then(r => r.json()).then((d: { episodes: { id: string }[] }) => d.episodes.map(e => e.id), () => []);
    if (!edited.current) setName(freeId(`${episodeId}-short`, taken, 'short'));
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!range) return;
    const id = slugify(name);
    if (!id) { setError('Give the Short a name.'); return; }
    setBusy(true); setError(null);
    try {
      const r = await fetch(`/api/episodes/${encodeURIComponent(episodeId)}/short`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...range, framing, episode }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `${r.status}`); return; }
      setMade(d); setOpen(false);
    } catch (err) {
      setError(`Could not reach the Workspace: ${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  };
  return <span className="short-menu" ref={root}>
    <button type="button" onClick={() => void start()} disabled={!range} aria-expanded={open} title={range ? undefined : 'Set In (I) and Out (O) first'}>Make short…</button>
    {open && range && <form className="context-menu short-form" onSubmit={e => void submit(e)} aria-label="Make short" tabIndex={-1}>
      <p className="muted small">A new 1080×1920 Episode from {timecode(range.inFrame)} to {timecode(range.outFrame)}.</p>
      <label>Name <input value={name} onChange={e => { edited.current = true; setName(e.target.value); }} autoFocus aria-label="Short name" /></label>
      {name && slugify(name) !== name && <span className="muted small">Saved as {slugify(name) || '—'}</span>}
      {episode.avatars.length > 1 && <label>Framing <select value={framing} onChange={e => setFraming(e.target.value as ShortFraming)} aria-label="Framing">
        <option value="stacked">Stacked, one Avatar above the other</option>
        <option value="side-by-side">Side by side</option>
      </select></label>}
      {error && <span className="render-error" role="alert">{error}</span>}
      <span className="row"><button type="submit" className="primary" disabled={busy}>{busy ? 'Making…' : 'Make short'}</button><button type="button" onClick={() => setOpen(false)}>Cancel</button></span>
    </form>}
    {made && <span className="render-done" data-testid="short-made">Made <Link href={`/episode/${encodeURIComponent(made.id)}`}>{made.id}</Link> (<a href={`/episode/${encodeURIComponent(made.id)}`} target="_blank" rel="noopener">new tab ↗</a>){made.warnings.length ? `: ${made.warnings.join(' ')}` : ''}</span>}
  </span>;
}

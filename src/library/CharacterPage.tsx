// Character page (spec §1, §6): rename, the Pose list with compatibility warnings, New Pose (a
// folder with source.png and a draft rig for the agent pipeline) and the "align poses" view.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from '../app/router';
import { routePath } from '../app/routes';
import { freeId } from '../home/format';
import { libraryApi, type CharacterDetail } from './api';
import { AlignView } from './AlignView';
import { compatibilityWarnings, type Align } from './compat';
import '../home/home.css';
import './library.css';

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const fileUrl = (c: string, p: string, file: string) => `/files/library/${encodeURIComponent(c)}/poses/${encodeURIComponent(p)}/${file}`;

function NewPoseForm({ character, onCreated }: { character: CharacterDetail; onCreated(id: string): void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open) return <button type="button" className="primary" onClick={() => setOpen(true)}>New Pose</button>;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file || !name.trim()) return;
    setBusy(true); setError(null);
    try {
      const id = freeId(name, character.poses.map(p => p.id), 'pose');
      await libraryApi.newPose(character.id, id, name.trim(), file);
      setOpen(false); setName(''); setFile(null);
      onCreated(id);
    } catch (err) { setError(message(err)); } finally { setBusy(false); }
  };
  return (
    <form className="create-form" onSubmit={submit}>
      <input aria-label="New Pose name" placeholder="Pose name" value={name} onChange={e => setName(e.target.value)} disabled={busy} autoFocus />
      <input aria-label="New Pose image" type="file" accept="image/png" onChange={e => setFile(e.target.files?.[0] ?? null)} disabled={busy} />
      <button type="submit" className="primary" disabled={busy || !file || !name.trim()}>Create</button>
      <button type="button" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
      {error && <p role="alert" className="form-error">{error}</p>}
    </form>
  );
}

export function CharacterPage({ characterId }: { characterId: string }) {
  const [character, setCharacter] = useState<CharacterDetail | null>(null);
  const [workspace, setWorkspace] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [aligning, setAligning] = useState<string | null>(null);
  const [draft, setDraft] = useState<Align | null>(null);
  const cancelRename = useRef(false);

  const load = useCallback(async () => {
    try {
      const c = await libraryApi.character(characterId);
      setCharacter(c); setName(c.name); setError(null);
      return c;
    } catch (e) { setError(message(e)); return null; }
  }, [characterId]);
  useEffect(() => { void load(); void libraryApi.context().then(c => setWorkspace(c.workspacePath), () => undefined); }, [load]);
  useEffect(() => { document.title = `${character?.name ?? characterId} · Puff Editor`; }, [character?.name, characterId]);

  const poses = useMemo(() => character?.poses.map(p => ({ ...p, status: character.poseStatus[p.id] ?? { built: false, draft: false, rigged: false, hasSource: false, sprites: [] } })) ?? [], [character]);
  const warnings = useMemo(() => compatibilityWarnings(poses), [poses]);

  if (error && !character) return <main className="home"><p><Link href="/" className="text-link">← Workspace</Link></p><p role="alert" className="form-error">{error}</p></main>;
  if (!character) return <main className="home"><p className="muted">Loading…</p></main>;

  const rename = async () => {
    if (cancelRename.current) { cancelRename.current = false; setName(character.name); return; }
    if (!name.trim() || name.trim() === character.name) { setName(character.name); return; }
    try { const c = await libraryApi.rename(character.id, name.trim()); setCharacter({ ...character, ...c, poseStatus: character.poseStatus }); setNotice('Renamed.'); }
    catch (e) { setError(message(e)); setName(character.name); }
  };
  const initial = poses[0];
  const selected = poses.find(p => p.id === aligning);
  const startAlign = (id: string) => { setAligning(id); setDraft(poses.find(p => p.id === id)!.align); };
  const saveAlign = async () => {
    if (!selected || !draft) return;
    try { await libraryApi.setAlign(character.id, selected.id, draft); await load(); setNotice(`Saved the alignment of ${selected.name}.`); }
    catch (e) { setError(message(e)); }
  };
  const remove = async (id: string, poseName: string) => {
    if (!confirm(`Move the Pose ${poseName} to the trash?`)) return;
    try { await libraryApi.deletePose(character.id, id); if (aligning === id) setAligning(null); await load(); setNotice(`Moved ${poseName} to the trash.`); }
    catch (e) { setError(message(e)); }
  };
  const folder = (poseId: string) => `${workspace}/library/characters/${character.id}/poses/${poseId}`.replace(/\\/g, '/');

  return (
    <main className="home character-page">
      <p><Link href="/" className="text-link">← Workspace</Link></p>
      <header className="home-header">
        <div className="character-title">
          <input className="name-input" aria-label="Character name" value={name} onChange={e => setName(e.target.value)}
            onBlur={() => { void rename(); }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { cancelRename.current = true; e.currentTarget.blur(); } }} />
          <p className="muted">Id <code>{character.id}</code> · {poses.length === 1 ? '1 Pose' : `${poses.length} Poses`}</p>
        </div>
        <div className="home-actions">
          {notice && <span role="status" className="muted">{notice}</span>}
          <a className="button-link" href={`/api/library/${encodeURIComponent(character.id)}/export`} download={`${character.id}.zip`}
            title="Save this Character as a .zip, to import into Puff Editor on another device">Export</a>
          <NewPoseForm character={character} onCreated={id => { void load(); setNotice(`Created the Pose ${id}. Ask the agent to rig it.`); }} />
        </div>
      </header>
      {error && <p role="alert" className="form-error">{error}</p>}

      <div className="home-columns">
        <section className="home-panel" aria-labelledby="poses-heading">
          <div className="panel-head"><h2 id="poses-heading">Poses</h2></div>
          {poses.length === 0 && <p className="empty">No Poses yet. Add one from a PNG with a transparent background.</p>}
          <ul className="pose-list">
            {poses.map((p, i) => (
              <li key={p.id} className={aligning === p.id ? 'pose selected' : 'pose'} data-testid={`pose-${p.id}`}>
                <span className="thumb">{p.status.hasSource ? <img src={fileUrl(character.id, p.id, 'source.png')} alt="" loading="lazy" /> : <span className="thumb-empty">No image</span>}</span>
                <div className="pose-body">
                  <div className="pose-head">
                    <strong>{p.name}</strong>
                    {i === 0 && <span className="badge">initial</span>}
                    <span className={p.status.built ? 'badge ok' : 'badge warn'}>{p.status.built ? 'built' : p.status.draft ? 'draft rig' : 'not built'}</span>
                  </div>
                  {warnings[p.id].length > 0 && <ul className="warnings">{warnings[p.id].map(w => <li key={w}>{w}</li>)}</ul>}
                  {!p.status.built && p.status.draft && (
                    <details className="agent-hint">
                      <summary>Agent instructions</summary>
                      <p>Ask the agent to rig this Pose in place, following <code>docs/agent-guide.md</code> with this folder as the project:</p>
                      <pre>{folder(p.id)}</pre>
                      <pre>{`npm run validate-rig -- ${folder(p.id)}/rig.draft.json\nnpm run render-poses -- ${folder(p.id)}`}</pre>
                    </details>
                  )}
                  <div className="pose-actions">
                    {p.status.built
                      ? <a className="button-link" href={routePath({ page: 'rig', characterId: character.id, poseId: p.id })} target="_blank" rel="noopener">Open in rig editor ↗</a>
                      : <span className="muted">The rig editor opens it once it is built.</span>}
                    {p.status.hasSource && <button type="button" onClick={() => startAlign(p.id)} aria-pressed={aligning === p.id}>Align</button>}
                    <button type="button" onClick={() => { void remove(p.id, p.name); }}>Delete</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="home-panel" aria-labelledby="align-heading">
          <div className="panel-head">
            <h2 id="align-heading">Align poses</h2>
            {selected && draft && <div className="create-form">
              <button type="button" onClick={() => setDraft(selected.align)} disabled={JSON.stringify(draft) === JSON.stringify(selected.align)}>Reset</button>
              <button type="button" className="primary" onClick={() => { void saveAlign(); }} disabled={JSON.stringify(draft) === JSON.stringify(selected.align)}>Save alignment</button>
            </div>}
          </div>
          {initial && selected && draft && initial.status.hasSource
            ? <AlignView initial={{ id: initial.id, name: initial.name, src: fileUrl(character.id, initial.id, 'source.png'), align: initial.align }}
                selected={{ id: selected.id, name: selected.name, src: fileUrl(character.id, selected.id, 'source.png'), align: selected.align }}
                align={draft} onAlign={setDraft} />
            : <p className="empty">Pick a Pose's Align button to line it up with the initial Pose{initial ? ` (${initial.name})` : ''}.</p>}
        </section>
      </div>
    </main>
  );
}

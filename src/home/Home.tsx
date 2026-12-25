// Workspace home (spec §1): Episodes, the Character Library, create buttons, Empty trash, the
// Workspace path and the render queue strip. Opening the app reopens nothing.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, navigate } from '../app/router';
import { routePath } from '../app/routes';
import { api, type CharacterSummary, type EpisodeSummary, type WorkspaceContext } from './api';
import { ApiError } from './api';
import { formatEdited, formatLength, freeId, groupEpisodes, sizeBadge } from './format';
import './home.css';

type Load<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; value: T };
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

/**
 * Creates with a free id from the name. The lists can miss folders the server skips (unreadable
 * ones), so a taken id (409) moves on to the next suffix.
 */
async function createFree(name: string, taken: string[], fallback: string, create: (id: string) => Promise<{ id: string }>) {
  const tried = [...taken];
  for (let attempt = 0; attempt < 20; attempt++) {
    const id = freeId(name, tried, fallback);
    try { return await create(id); } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
      tried.push(id);
    }
  }
  throw new Error('Could not find a free id for that name.');
}

function useLoad<T>(load: () => Promise<T>): [Load<T>, () => void] {
  const [value, setValue] = useState<Load<T>>({ state: 'loading' });
  const reload = useCallback(() => {
    load().then(v => setValue({ state: 'ready', value: v }), e => setValue({ state: 'error', message: message(e) }));
  }, [load]);
  useEffect(reload, [reload]);
  return [value, reload];
}

/** An inline "name it" form behind a button. */
function CreateForm({ label, placeholder, onCreate }: { label: string; placeholder: string; onCreate(name: string): Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open) return <button type="button" className="primary" onClick={() => { setOpen(true); setError(null); }}>{label}</button>;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true); setError(null);
    try { await onCreate(name.trim()); } catch (err) { setError(message(err)); setBusy(false); }
  };
  return (
    <form className="create-form" onSubmit={submit}>
      <input autoFocus aria-label={`${label} name`} placeholder={placeholder} value={name} onChange={e => setName(e.target.value)}
        onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }} disabled={busy} />
      <button type="submit" className="primary" disabled={busy || !name.trim()}>Create</button>
      <button type="button" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
      {error && <p role="alert" className="form-error">{error}</p>}
    </form>
  );
}

/** Import a Character's .zip, made with Export on its page (ADR 0009). */
function ImportCharacter({ onImported }: { onImported(): void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true); setNotice(null); setError(null);
    try { const { name } = await api.importCharacter(file); setNotice(`Imported ${name}.`); onImported(); }
    catch (e) { setError(message(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <button type="button" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Importing…' : 'Import Character…'}</button>
      <input ref={input} type="file" accept=".zip,application/zip" hidden aria-label="Character .zip"
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; void pick(file); }} />
      {notice && <p role="status" className="muted panel-note">{notice}</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
    </>
  );
}

function EpisodeItem({ episode, nested = false }: { episode: EpisodeSummary; nested?: boolean }) {
  return (
    <li className={nested ? 'episode nested' : 'episode'}>
      <Link href={routePath({ page: 'episode', episodeId: episode.id })} className="episode-link">
        <span className="episode-name">{episode.name}</span>
        <span className={episode.short ? 'badge short' : 'badge'}>{sizeBadge(episode)}</span>
        {episode.readOnly && <span className="badge warn" title="Saved by a newer version of Puff Editor">read-only</span>}
        <span className="episode-length">{episode.readOnly ? '' : formatLength(episode.lengthFrames)}</span>
        <time className="episode-edited" dateTime={episode.updatedAt} title={new Date(episode.updatedAt).toLocaleString()}>{formatEdited(episode.updatedAt)}</time>
      </Link>
    </li>
  );
}

export function Home() {
  const [context] = useLoad<WorkspaceContext>(api.context);
  const [episodes, reloadEpisodes] = useLoad<EpisodeSummary[]>(api.episodes);
  const [characters, reloadCharacters] = useLoad<CharacterSummary[]>(api.characters);
  const [trash, setTrash] = useState<string | null>(null);
  useEffect(() => { document.title = 'Puff Editor'; }, []);

  const newEpisode = async (name: string) => {
    const taken = episodes.state === 'ready' ? episodes.value.map(e => e.id) : [];
    const { id } = await createFree(name, taken, 'episode', api.createEpisode);
    navigate(routePath({ page: 'episode', episodeId: id }));
  };
  const newCharacter = async (name: string) => {
    const taken = characters.state === 'ready' ? characters.value.map(c => c.id) : [];
    const { id } = await createFree(name, taken, 'character', id => api.createCharacter(id, name));
    navigate(routePath({ page: 'character', characterId: id }));
  };
  const emptyTrash = async () => {
    if (!confirm('Permanently delete everything in the trash (deleted Episodes, Characters and Poses)? This cannot be undone.')) return;
    try { await api.emptyTrash(); setTrash('Trash emptied.'); reloadEpisodes(); } catch (e) { setTrash(message(e)); }
  };

  return (
    <main className="home">
      <header className="home-header">
        <div>
          <h1>Puff Editor</h1>
          <p className="workspace-path" title={context.state === 'ready' ? context.value.workspacePath : undefined}>
            Workspace: <code>{context.state === 'ready' ? context.value.displayPath : context.state === 'error' ? 'unavailable' : '…'}</code>
          </p>
        </div>
        <div className="home-actions">
          <Link href="/rig" className="text-link">Rig editor (sample and projects/)</Link>
          <button type="button" onClick={emptyTrash}>Empty trash</button>
          {trash && <span role="status" className="muted">{trash}</span>}
        </div>
      </header>

      {/* the queue and its /render page arrive with #36; until then the strip only reports idle */}
      <div className="render-strip" role="status" aria-label="Render queue">
        <span className="render-dot" aria-hidden="true" />
        <span>Render queue: idle</span>
      </div>

      <div className="home-columns">
        <section className="home-panel" aria-labelledby="episodes-heading">
          <div className="panel-head">
            <h2 id="episodes-heading">Episodes</h2>
            <CreateForm label="New Episode" placeholder="Episode name" onCreate={newEpisode} />
          </div>
          {episodes.state === 'loading' && <p className="muted">Loading…</p>}
          {episodes.state === 'error' && <p role="alert" className="form-error">{episodes.message}</p>}
          {episodes.state === 'ready' && (episodes.value.length === 0
            ? <p className="empty">No Episodes yet. Create one to start editing.</p>
            : <ul className="episode-list">
                {groupEpisodes(episodes.value).map(({ episode, shorts }) => (
                  <li key={episode.id} className="episode-group">
                    <ul><EpisodeItem episode={episode} />{shorts.map(s => <EpisodeItem key={s.id} episode={s} nested />)}</ul>
                  </li>
                ))}
              </ul>)}
        </section>

        <section className="home-panel" aria-labelledby="library-heading">
          <div className="panel-head">
            <h2 id="library-heading">Library</h2>
            <div className="panel-actions">
              <CreateForm label="New Character" placeholder="Character name" onCreate={newCharacter} />
              <ImportCharacter onImported={reloadCharacters} />
            </div>
          </div>
          {characters.state === 'loading' && <p className="muted">Loading…</p>}
          {characters.state === 'error' && <p role="alert" className="form-error">{characters.message}</p>}
          {characters.state === 'ready' && (characters.value.length === 0
            ? <p className="empty">No Characters yet. Create one, then add its Poses.</p>
            : <ul className="character-grid">
                {characters.value.map(c => (
                  <li key={c.id}>
                    <Link href={routePath({ page: 'character', characterId: c.id })} className="character-card">
                      <span className="thumb">{c.thumbnail ? <img src={c.thumbnail} alt="" loading="lazy" /> : <span className="thumb-empty">No Pose</span>}</span>
                      <span className="character-name">{c.name}</span>
                      <span className="muted">{c.poses.length === 1 ? '1 Pose' : `${c.poses.length} Poses`}</span>
                    </Link>
                  </li>
                ))}
              </ul>)}
        </section>
      </div>
    </main>
  );
}

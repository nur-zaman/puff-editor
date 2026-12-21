// Add Avatar (ADR 0008): one dialog picks a Character, its initial Pose, its Speaker track and a
// name; OK commits the Avatar (and the recording imported for it) as one undo step.
import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { unusedAudio } from '../episode/avatars';
import type { Episode, MediaEntry } from '../episode/types';
import type { CharacterSummary } from '../home/api';
import type { Align } from '../library/compat';
import type { ArtInfo } from '../scene/layout';
import { useDismiss } from './dismiss';
import { guessKind } from './import';

type LibraryCharacter = Omit<CharacterSummary, 'poses'> & { poses: { id: string; name: string; align: Align }[]; poseStatus: Record<string, { built: boolean; hasSource: boolean }> };
export type SpeakerPick = { key: string } | { entry: MediaEntry };
export interface AddAvatarChoice { characterId: string; poseId: string; name: string; characterName: string; speaker: SpeakerPick; art: ArtInfo | null }

const e = encodeURIComponent;
const fileName = (m: MediaEntry) => m.file.split('/').pop() ?? m.file;
const builtPoses = (c: LibraryCharacter) => c.poses.filter(p => c.poseStatus[p.id]?.built);

/** The art of a built Pose (image size from its rig.json, anchor and scale from its Library alignment). */
export async function poseArt(characterId: string, pose: { id: string; align: Align }): Promise<ArtInfo | null> {
  try {
    const r = await fetch(`/files/library/${e(characterId)}/poses/${e(pose.id)}/rig.json`, { cache: 'no-store' });
    const rig = r.ok ? await r.json() as { image?: { width: number; height: number } } : null;
    return rig?.image ? { width: rig.image.width, height: rig.image.height, anchor: pose.align.anchor, alignScale: pose.align.scale } : null;
  } catch { return null; }
}

/**
 * Choosing a recording: an imported one no other Avatar uses, or a file imported here. Shared by the
 * Add Avatar dialog and the Inspector's Replace recording.
 */
export function SpeakerField({ episode, value, onChange, importAudio, pending, exclude, label = 'Speaker track' }: {
  episode: Episode; value: SpeakerPick | null; onChange: (v: SpeakerPick | null) => void;
  /** Uploads a recording; resolves to its entry (null: failed, already reported) */
  importAudio: (file: File) => Promise<MediaEntry | null>;
  /** recordings imported here and not in the document yet */
  pending: MediaEntry[]; exclude?: string; label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const unused = unusedAudio(episode).filter(k => k !== exclude);
  const options: [string, string][] = [
    ...unused.map(k => [`key:${k}`, fileName(episode.media[k])] as [string, string]),
    ...pending.filter(m => !Object.values(episode.media).some(x => x.sha256 === m.sha256 && x.file === m.file)).map(m => [`new:${m.sha256}:${m.file}`, `${fileName(m)} (just imported)`] as [string, string]),
  ];
  const current = !value ? '' : 'key' in value ? `key:${value.key}` : `new:${value.entry.sha256}:${value.entry.file}`;
  const pick = (v: string) => {
    if (v.startsWith('key:')) onChange({ key: v.slice(4) });
    else if (v.startsWith('new:')) { const m = pending.find(p => `new:${p.sha256}:${p.file}` === v); onChange(m ? { entry: m } : null); }
    else onChange(null);
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    const entry = await importAudio(file);
    setBusy(false);
    if (entry) {
      const key = Object.keys(episode.media).find(k => episode.media[k].sha256 === entry.sha256 && episode.media[k].file === entry.file);
      onChange(key ? { key } : { entry });
    }
  };
  const drop = (ev: ReactDragEvent) => { ev.preventDefault(); ev.stopPropagation(); void upload(Array.from(ev.dataTransfer.files).find(f => guessKind(f) !== 'image' && guessKind(f) !== 'video')); };
  return <div className="speaker-field" onDragOver={ev => { ev.preventDefault(); ev.stopPropagation(); }} onDrop={drop} data-testid="speaker-field">
    <label className="field"><span>{label}</span>
      <select aria-label={label} value={current} onChange={ev => pick(ev.target.value)}>
        <option value="">{options.length ? 'Choose a recording…' : 'No unused recording: import one'}</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select></label>
    <button type="button" onClick={() => input.current?.click()} disabled={busy}>{busy ? 'Importing…' : 'Import recording…'}</button>
    <input ref={input} type="file" accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg" hidden data-testid="speaker-file"
      onChange={ev => { void upload(ev.target.files?.[0]); ev.target.value = ''; }} />
    <span className="muted small">or drop a recording here</span>
  </div>;
}

export function AddAvatarDialog({ episode, importAudio, onAdd, onClose }: {
  episode: Episode;
  importAudio: (file: File) => Promise<MediaEntry | null>;
  onAdd: (choice: AddAvatarChoice) => void;
  onClose: () => void;
}) {
  const [characters, setCharacters] = useState<LibraryCharacter[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [characterId, setCharacterId] = useState('');
  const [poseId, setPoseId] = useState('');
  const [name, setName] = useState('');
  const [speaker, setSpeaker] = useState<SpeakerPick | null>(null);
  const [pending, setPending] = useState<MediaEntry[]>([]);
  const [adding, setAdding] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(true, root, onClose);
  useEffect(() => {
    let active = true;
    fetch('/api/library').then(async r => {
      const d = await r.json().catch(() => ({})) as { characters?: LibraryCharacter[]; error?: string };
      if (!active) return;
      if (!r.ok || !d.characters) { setError(d.error ?? `Could not read the Library (${r.status}).`); return; }
      setCharacters(d.characters);
      const first = d.characters.find(c => builtPoses(c).length);
      if (first) { setCharacterId(first.id); setPoseId(builtPoses(first)[0].id); setName(first.name); }
    }, (err: unknown) => { if (active) setError(`Could not reach the Workspace: ${err instanceof Error ? err.message : String(err)}`); });
    return () => { active = false; };
  }, []);
  // the first unused recording is offered first
  useEffect(() => { if (!speaker) { const k = unusedAudio(episode)[0]; if (k) setSpeaker({ key: k }); } }, [episode, speaker]);
  const character = characters?.find(c => c.id === characterId);
  const chooseCharacter = (c: LibraryCharacter) => {
    // a name still the old Character's follows the new one
    if (!name.trim() || name === character?.name) setName(c.name);
    setCharacterId(c.id); setPoseId(builtPoses(c)[0]?.id ?? '');
  };
  const importHere = async (file: File) => {
    const entry = await importAudio(file);
    if (entry) setPending(p => [...p, entry]);
    return entry;
  };
  const ok = !!character && !!poseId && !!speaker && !adding;
  const submit = async () => {
    if (!ok || !character) return;
    const pose = character.poses.find(p => p.id === poseId)!;
    setAdding(true);
    const art = await poseArt(character.id, pose);
    setAdding(false);
    onAdd({ characterId: character.id, poseId, name: name.trim(), characterName: character.name, speaker: speaker!, art });
  };
  return <div className="dialog-backdrop">
    <div className="dialog add-avatar" role="dialog" aria-modal="true" aria-labelledby="add-avatar-title" ref={root} data-testid="add-avatar-dialog"
      onDragOver={(ev: ReactDragEvent) => ev.preventDefault()} onDrop={(ev: ReactDragEvent) => ev.preventDefault()}>
      <h2 id="add-avatar-title">Add Avatar</h2>
      {error && <p className="render-error" role="alert">{error}</p>}
      {!characters && !error && <p className="muted">Reading the Library…</p>}
      {characters && !characters.length && <p className="muted">The Library has no Characters yet. <a href="/" target="_blank" rel="noreferrer">Add one on the home page ↗</a></p>}
      {characters && characters.length > 0 && <>
        <h3>Character</h3>
        <ul className="pick-list" role="radiogroup" aria-label="Character">
          {characters.map(c => {
            const usable = builtPoses(c).length > 0;
            return <li key={c.id}>
              <label className={`pick${c.id === characterId ? ' on' : ''}${usable ? '' : ' disabled'}`}>
                <input type="radio" name="character" value={c.id} checked={c.id === characterId} disabled={!usable} onChange={() => chooseCharacter(c)} />
                {c.thumbnail ? <img src={c.thumbnail} alt="" /> : <span className="no-thumb" />}
                <span>{c.name}</span>
                {!usable && <span className="muted small">Build a Pose in the Library first. <a href={`/library/${e(c.id)}`} target="_blank" rel="noreferrer">Open ↗</a></span>}
              </label>
            </li>;
          })}
        </ul>
        {character && <>
          <h3>Initial Pose</h3>
          <ul className="pick-list" role="radiogroup" aria-label="Initial Pose">
            {builtPoses(character).map(p => <li key={p.id}>
              <label className={`pick${p.id === poseId ? ' on' : ''}`}>
                <input type="radio" name="pose" value={p.id} checked={p.id === poseId} onChange={() => setPoseId(p.id)} />
                {character.poseStatus[p.id]?.hasSource ? <img src={`/files/library/${e(character.id)}/poses/${e(p.id)}/source.png`} alt="" /> : <span className="no-thumb" />}
                <span>{p.name}</span>
              </label>
            </li>)}
          </ul>
        </>}
        <SpeakerField episode={episode} value={speaker} onChange={setSpeaker} importAudio={importHere} pending={pending} />
        <label className="field"><span>Name</span><input aria-label="Name" value={name} placeholder={character?.name} onChange={ev => setName(ev.target.value)} /></label>
      </>}
      <div className="dialog-buttons">
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="button" className="primary" disabled={!ok} onClick={() => void submit()}
          title={speaker ? undefined : 'Choose or import a recording for the Speaker track'}>{adding ? 'Adding…' : 'Add Avatar'}</button>
      </div>
    </div>
  </div>;
}

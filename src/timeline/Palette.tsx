// The palette (spec §8): items to drag onto their lanes. A drop carries what it is, so a lane can
// refuse the wrong kind with a hint.
import { useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { EXPRESSIONS } from '../engine/motion.js';
import { MOTIONS } from '../engine/motions.js';
import type { Episode } from '../episode/types';
import type { EpisodeData } from './data';
import { dragHasFiles } from './import';
import type { GroupKind } from './lanes';

/** A file being imported: its upload progress, then nothing (it appears in the media lists). */
export interface Upload { id: string; name: string; progress: number }

export const MOTION_KINDS = Object.keys(MOTIONS);
/** Expressions offered in the palette: the face presets, not the emotion-talk variants. */
export const EXPRESSION_NAMES = Object.keys(EXPRESSIONS).filter(k => k !== 'normal' && !k.endsWith('Talk'));
export const DRAG_TYPE = 'application/x-puff-item';

export type PaletteItem =
  | { kind: 'motion'; value: string }
  | { kind: 'expression'; value: string }
  | { kind: 'pose'; value: string; avatarId: string }
  | { kind: 'mute' }
  | { kind: 'media'; value: string };

/** The lanes an item may be dropped on. */
export const LANES_FOR: Record<PaletteItem['kind'], GroupKind[]> = {
  motion: ['motions'], expression: ['expressions'], pose: ['pose'], mute: ['mute'], media: ['overlays', 'background'],
};
export const ITEM_LABEL: Record<PaletteItem['kind'], string> = { motion: 'Motions', expression: 'Expressions', pose: 'Poses', mute: 'Mute-mouth', media: 'Images and video' };

export function readDrop(e: ReactDragEvent): PaletteItem | null {
  try { return JSON.parse(e.dataTransfer.getData(DRAG_TYPE)) as PaletteItem; } catch { return null; }
}

export function Palette({ episode, data, names, editable, onAdd, onImport, onRemoveMedia, uploads }: {
  episode: Episode; data: EpisodeData; names: Record<string, string>; editable: boolean;
  /** Enter or Space on an entry: add it at the playhead (an image or video as an Overlay or a Background) */
  onAdd: (item: PaletteItem, as: 'overlay' | 'background') => void;
  /** Files chosen with Import… or dropped on the palette */
  onImport: (files: File[]) => void;
  onRemoveMedia: (key: string) => void;
  uploads: Upload[];
}) {
  const media = Object.entries(episode.media).filter(([, m]) => m.kind !== 'audio');
  const audio = Object.entries(episode.media).filter(([, m]) => m.kind === 'audio');
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const used = (key: string) => episode.avatars.some(a => a.speaker.media === key) || episode.background.some(c => c.media === key) || episode.overlays.some(l => l.some(c => c.media === key));
  const file = (key: string) => episode.media[key].file.split('/').pop() ?? key;
  const removeButton = (key: string) => editable && !used(key)
    ? <button type="button" className="media-remove" aria-label={`Remove ${file(key)} from the Episode`} title="Remove from the Episode (the file stays in media/; Ctrl+Z brings it back)" onClick={() => onRemoveMedia(key)}>×</button> : null;
  const chip = (label: string, item: PaletteItem, key = label, as: 'overlay' | 'background' = 'overlay') => <li key={key} className="chip" draggable={editable} data-testid="palette-item"
    tabIndex={editable ? 0 : undefined} role={editable ? 'button' : undefined}
    aria-label={editable ? `Add ${label}${item.kind === 'media' ? ` as ${as === 'overlay' ? 'an Overlay' : 'a Background'}` : ''} at the playhead` : undefined}
    onKeyDown={(e: ReactKeyboardEvent) => {
      if (!editable || (e.key !== 'Enter' && e.key !== ' ') || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault(); e.stopPropagation();
      onAdd(item, as);
    }}
    onDragStart={e => { e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item)); e.dataTransfer.effectAllowed = 'copy'; }}>{label}</li>;
  return <aside className={`palette${over ? ' file-over' : ''}`} aria-label="Palette"
    onDragOver={e => { if (editable && dragHasFiles(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true); } }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
    onDrop={e => { setOver(false); if (!editable || !e.dataTransfer.files.length) return; e.preventDefault(); onImport(Array.from(e.dataTransfer.files)); }}>
    <section className="media-import" data-testid="media-import">
      <h2>Media</h2>
      <button type="button" disabled={!editable} onClick={() => input.current?.click()} title={editable ? 'Import recordings, images or video into this Episode' : 'This tab is read-only.'}>Import…</button>
      <input ref={input} type="file" multiple hidden data-testid="import-file" accept="audio/*,video/*,image/*"
        onChange={e => { const files = Array.from(e.target.files ?? []); e.target.value = ''; if (files.length) onImport(files); }} />
      {editable && <span className="muted small"> or drop files here</span>}
      {uploads.length > 0 && <ul className="uploads" data-testid="uploads">{uploads.map(u => <li key={u.id}>
        <span>{u.name}</span> <progress max={1} value={u.progress} aria-label={`Importing ${u.name}`} /> <span className="muted small">{Math.round(u.progress * 100)}%</span></li>)}</ul>}
      <h3>Recordings</h3>
      <ul className="media-list" data-testid="audio-list">{audio.length ? audio.map(([key]) => {
        const who = episode.avatars.find(a => a.speaker.media === key);
        return <li key={key}><span>{file(key)}</span> <span className="muted small">{who ? `· ${names[who.id]}` : '· unused'}</span>{removeButton(key)}</li>;
      }) : <li className="muted small">None yet: import one, then Add Avatar.</li>}</ul>
      {media.length > 0 && <><h3>Images and video</h3>
        <ul className="media-list" data-testid="visual-list">{media.map(([key, m]) => <li key={key}><span>{file(key)}</span> <span className="muted small">· {m.kind}</span>{removeButton(key)}</li>)}</ul></>}
    </section>
    {editable && <p className="muted small">Drag onto a lane, or press Enter to add at the playhead.</p>}
    <h2>Motions</h2><ul>{MOTION_KINDS.map(m => chip(m, { kind: 'motion', value: m }))}</ul>
    <h2>Expressions</h2><ul>{EXPRESSION_NAMES.map(x => chip(x, { kind: 'expression', value: x }))}</ul>
    {episode.avatars.map(a => <div key={a.id}>
      <h2>Poses · {names[a.id]}</h2>
      <ul>{(data.characters[a.characterId]?.poses ?? []).map(p => chip(p.name, { kind: 'pose', value: p.id, avatarId: a.id }, p.id))}</ul>
    </div>)}
    <h2>Mute-mouth</h2><ul>{chip('mute', { kind: 'mute' })}</ul>
    <h2>Overlays</h2><ul>{media.length ? media.map(([id, m]) => chip(m.file.split('/').pop() ?? id, { kind: 'media', value: id }, id)) : <li className="muted">No images or video imported.</li>}</ul>
    <h2>Backgrounds</h2><ul>{media.length ? media.map(([id, m]) => chip(m.file.split('/').pop() ?? id, { kind: 'media', value: id }, id, 'background')) : <li className="muted">—</li>}</ul>
  </aside>;
}

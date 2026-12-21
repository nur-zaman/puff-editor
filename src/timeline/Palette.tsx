// The palette (spec §8): items to drag onto their lanes. A drop carries what it is, so a lane can
// refuse the wrong kind with a hint.
import type { DragEvent as ReactDragEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { EXPRESSIONS } from '../engine/motion.js';
import { MOTIONS } from '../engine/motions.js';
import type { Episode } from '../episode/types';
import type { EpisodeData } from './data';
import type { GroupKind } from './lanes';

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

export function Palette({ episode, data, names, editable, onAdd }: {
  episode: Episode; data: EpisodeData; names: Record<string, string>; editable: boolean;
  /** Enter or Space on an entry: add it at the playhead (an image or video as an Overlay or a Background) */
  onAdd: (item: PaletteItem, as: 'overlay' | 'background') => void;
}) {
  const media = Object.entries(episode.media).filter(([, m]) => m.kind !== 'audio');
  const chip = (label: string, item: PaletteItem, key = label, as: 'overlay' | 'background' = 'overlay') => <li key={key} className="chip" draggable={editable} data-testid="palette-item"
    tabIndex={editable ? 0 : undefined} role={editable ? 'button' : undefined}
    aria-label={editable ? `Add ${label}${item.kind === 'media' ? ` as ${as === 'overlay' ? 'an Overlay' : 'a Background'}` : ''} at the playhead` : undefined}
    onKeyDown={(e: ReactKeyboardEvent) => {
      if (!editable || (e.key !== 'Enter' && e.key !== ' ') || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault(); e.stopPropagation();
      onAdd(item, as);
    }}
    onDragStart={e => { e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item)); e.dataTransfer.effectAllowed = 'copy'; }}>{label}</li>;
  return <aside className="palette" aria-label="Palette">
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

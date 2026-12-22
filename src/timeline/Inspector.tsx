// The inspector (spec §8, §4, §5, §10): the selected item's properties, the target Avatar's
// settings, and the Episode's Talking gate. Every change is one undo step; the gate sliders update
// the lip sync curve and Talking bands live while dragging and commit on release.
import { MAX_SCALE, MIN_SCALE } from '../scene/layout';
import { useEffect, useState, type ReactNode } from 'react';
import { autoLevelGain, applyAutoLevel } from '../audio/level';
import { renameAvatar } from '../episode/avatars';
import { updateAvatar } from '../episode/edits';
import type { Avatar, Box, Episode, Gate, MediaEntry, OverlayClip } from '../episode/types';
import { SpeakerField, type SpeakerPick } from './AddAvatarDialog';
import type { Derived, EpisodeData } from './data';
import { itemSpan, updateItem, type ItemRef } from './edit';
import { EXPRESSION_NAMES, MOTION_KINDS } from './Palette';
import { timecode } from './view';

export interface InspectorProps {
  episode: Episode; data: EpisodeData; derived: Derived; names: Record<string, string>;
  selection: ItemRef | null; targetId: string | null; editable: boolean;
  commit: (next: Episode) => void; preview: (next: Episode | null) => void; hint: (text: string) => void;
  onDelete: (ref: ItemRef) => void;
  /** Remove Avatar: one undo step, no confirmation (Ctrl+Z restores it) */
  onRemoveAvatar?: (avatarId: string) => void;
  onReplaceRecording?: (avatarId: string, pick: SpeakerPick) => void;
  importAudio?: (file: File) => Promise<MediaEntry | null>;
}

/** Text that commits on Enter or blur (one undo step). */
function TextField({ label, value, placeholder, onCommit, disabled }: { label: string; value: string; placeholder?: string; onCommit: (v: string) => void; disabled?: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  const commit = () => { if (text.trim() !== value) onCommit(text); else setText(value); };
  return <label className="field"><span>{label}</span>
    <input aria-label={label} value={text} placeholder={placeholder} disabled={disabled} onChange={e => setText(e.target.value)} onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') commit(); else if (e.key === 'Escape') setText(value); }} /></label>;
}

/** Replace recording…: pick or import another recording for the Avatar's Speaker track. */
function ReplaceRecording({ episode, avatar, editable, onReplace, importAudio }: { episode: Episode; avatar: Avatar; editable: boolean; onReplace: (pick: SpeakerPick) => void; importAudio: (file: File) => Promise<MediaEntry | null> }) {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<SpeakerPick | null>(null);
  const [pending, setPending] = useState<MediaEntry[]>([]);
  useEffect(() => { setOpen(false); setPick(null); setPending([]); }, [avatar.id]);
  if (!open) return <button type="button" disabled={!editable} onClick={() => setOpen(true)}>Replace recording…</button>;
  return <div className="replace-recording" data-testid="replace-recording">
    <SpeakerField episode={episode} value={pick} onChange={setPick} label="New recording" pending={pending} exclude={avatar.speaker.media}
      importAudio={async f => { const m = await importAudio(f); if (m) setPending(p => [...p, m]); return m; }} />
    <button type="button" className="primary" disabled={!pick} onClick={() => { if (pick) { onReplace(pick); setOpen(false); setPick(null); } }}>Replace</button>
    <button type="button" onClick={() => setOpen(false)}>Cancel</button>
  </div>;
}

/** A number that commits on Enter or blur (one undo step), not on every keystroke. */
function NumberField({ label, ariaLabel, value, onCommit, step = 1, min, max, disabled, suffix, digits }: {
  label: string; ariaLabel?: string; value: number; onCommit: (v: number) => void; step?: number; min?: number; max?: number; disabled?: boolean; suffix?: ReactNode;
  /** shown rounded to this many decimals (an unedited field commits nothing) */ digits?: number;
}) {
  const shown = digits === undefined ? String(value) : String(+value.toFixed(digits));
  const [text, setText] = useState(shown);
  useEffect(() => { setText(shown); }, [shown]);
  const commit = () => {
    const v = Number(text);
    if (text.trim() === '' || !Number.isFinite(v)) { setText(shown); return; }
    const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
    if (clamped !== value && text !== shown) onCommit(clamped); else setText(shown);
  };
  return <label className="field"><span>{label}</span>
    <input type="number" aria-label={ariaLabel ?? label} value={text} step={step} min={min} max={max} disabled={disabled}
      onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setText(shown); }} />
    {suffix}</label>;
}
function SelectField({ label, value, options, onChange, disabled }: { label: string; value: string; options: [string, string][]; onChange: (v: string) => void; disabled?: boolean }) {
  return <label className="field"><span>{label}</span>
    <select aria-label={label} value={value} disabled={disabled} onChange={e => onChange(e.target.value)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>;
}
function Toggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <label className="toggle"><input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} /> {label}</label>;
}

export function Inspector(props: InspectorProps) {
  const { episode, selection, targetId, names } = props;
  const avatarId = selection && 'avatarId' in selection ? selection.avatarId : targetId;
  const avatar = episode.avatars.find(a => a.id === avatarId);
  return <aside className="inspector" aria-label="Inspector">
    <h2>Inspector</h2>
    {selection ? <ItemFields {...props} selection={selection} /> : <p className="muted">Nothing selected.</p>}
    <p className="muted small">Target Avatar for new items: <b>{targetId ? names[targetId] : 'none'}</b> <kbd>[</kbd> <kbd>]</kbd></p>
    {avatar && <AvatarFields {...props} avatar={avatar} />}
    <GateFields {...props} />
  </aside>;
}

function ItemFields({ episode, data, names, selection, editable, commit, onDelete }: InspectorProps & { selection: ItemRef }) {
  const span = itemSpan(episode, selection);
  if (!span) return <p className="muted">Nothing selected.</p>;
  const set = (patch: Record<string, unknown>) => commit(updateItem(episode, selection, patch));
  const frames = (label: string, key: string, v: number) => <NumberField key={key} label={label} value={v} min={0} disabled={!editable} onCommit={n => set({ [key]: Math.round(n) })} suffix={<span className="muted small">{timecode(v)}</span>} />;
  const rows: ReactNode[] = [];
  let title = '';
  if (selection.kind === 'overlay' || selection.kind === 'background') {
    const clip = (selection.kind === 'overlay' ? episode.overlays[selection.lane] : episode.background).find(c => c.id === selection.id)!;
    title = selection.kind === 'overlay' ? `Overlay · lane ${selection.lane + 1}` : 'Background clip';
    const media = Object.entries(episode.media).filter(([, m]) => m.kind !== 'audio').map(([id, m]) => [id, m.file.split('/').pop() ?? id] as [string, string]);
    rows.push(<SelectField key="m" label="Media" value={clip.media} options={media} disabled={!editable} onChange={v => set({ media: v })} />,
      frames('Start', 'start', clip.start), frames('End', 'end', clip.end),
      <NumberField key="si" label="Source in" value={clip.sourceIn} min={0} disabled={!editable} onCommit={n => set({ sourceIn: Math.round(n) })} />,
      <Toggle key="l" label="Loop" checked={clip.loop} disabled={!editable} onChange={v => set({ loop: v })} />);
    if ('placement' in clip) rows.push(<SelectField key="p" label="Placement" value={String(clip.placement)} disabled={!editable}
      options={[['above', 'above the Avatars'], ['behind', 'behind the Avatars'], ['cutaway', 'cutaway (full frame)']]} onChange={v => set({ placement: v })} />);
    const box = 'placement' in clip && clip.placement !== 'cutaway' ? (clip as OverlayClip).box : undefined;
    if (box) rows.push(<BoxFields key="box" box={box} media={episode.media[clip.media]} editable={editable} onChange={b => set({ box: b })} />);
  } else {
    const a = episode.avatars.find(x => x.id === selection.avatarId)!;
    if (selection.kind === 'motion') {
      const m = a.motions.find(x => x.id === selection.id)!;
      title = 'Motion';
      rows.push(<SelectField key="k" label="Motion" value={m.motion} options={MOTION_KINDS.map(k => [k, k])} disabled={!editable} onChange={v => set({ motion: v })} />, frames('At', 'at', m.at));
    } else if (selection.kind === 'expression') {
      const x = a.expressions.find(y => y.id === selection.id)!;
      title = 'Expression range';
      rows.push(<SelectField key="e" label="Expression" value={x.expr} options={EXPRESSION_NAMES.map(k => [k, k])} disabled={!editable} onChange={v => set({ expr: v })} />,
        frames('Start', 'start', x.start), frames('End', 'end', x.end),
        <NumberField key="fi" label="Fade in" value={x.fadeInFrames} min={0} disabled={!editable} onCommit={n => set({ fadeInFrames: Math.round(n) })} suffix={<span className="muted small">f</span>} />,
        <NumberField key="fo" label="Fade out" value={x.fadeOutFrames} min={0} disabled={!editable} onCommit={n => set({ fadeOutFrames: Math.round(n) })} suffix={<span className="muted small">f</span>} />,
        <NumberField key="i" label="Intensity" value={x.intensity} min={0} max={1} step={0.05} disabled={!editable} onCommit={n => set({ intensity: n })} />);
    } else if (selection.kind === 'pose') {
      const s = a.poseSwitches.find(y => y.id === selection.id)!;
      title = 'Pose switch';
      const poses = data.characters[a.characterId]?.poses ?? [];
      const next = Math.min(Infinity, ...a.poseSwitches.filter(o => o.at > s.at).map(o => o.at));
      const shown = Math.min(s.fadeFrames, next - s.at);
      rows.push(<SelectField key="p" label="Pose" value={s.poseId} options={[...poses.map(p => [p.id, p.name] as [string, string]), ...(poses.some(p => p.id === s.poseId) ? [] : [[s.poseId, `${s.poseId} (missing)`] as [string, string]])]} disabled={!editable} onChange={v => set({ poseId: v })} />,
        frames('At', 'at', s.at),
        <SelectField key="t" label="Transition" value={s.transition} options={[['cut', 'cut'], ['crossfade', 'crossfade']]} disabled={!editable} onChange={v => set({ transition: v })} />);
      if (s.transition === 'crossfade') rows.push(<NumberField key="f" label="Fade" value={s.fadeFrames} min={1} disabled={!editable} onCommit={n => set({ fadeFrames: Math.round(n) })}
        suffix={<span className="muted small">f{shown < s.fadeFrames ? ` (${shown} f shown: the next switch comes first)` : ''}</span>} />);
    } else {
      const r = a.muteMouth.find(y => y.id === selection.id)!;
      title = 'Mute-mouth range';
      rows.push(frames('Start', 'start', r.start), frames('End', 'end', r.end));
    }
    rows.unshift(<p key="who" className="muted small">{names[a.id]}</p>);
  }
  return <section className="item-fields" data-testid="inspector-fields">
    <h3>{title}</h3>
    {rows}
    {editable && <button type="button" className="danger" onClick={() => onDelete(selection)}>Delete</button>}
  </section>;
}

/** An Overlay's box in output px (spec §2), like the Avatar's Layout fields; also dragged in the preview. */
function BoxFields({ box, media, editable, onChange }: { box: Box; media?: { width?: number; height?: number }; editable: boolean; onChange: (b: Box) => void }) {
  const field = (key: keyof Box, label: string, min?: number) => <NumberField label={label} ariaLabel={`Box ${label}`} value={box[key]} min={min} disabled={!editable}
    onCommit={n => onChange({ ...box, [key]: Math.max(min ?? -Infinity, Math.round(n)) })} />;
  const aspect = media?.width && media.height ? media.width / media.height : null;
  // keeps the width and the box's centre; the height follows the media's aspect ratio
  const fit = () => { if (!aspect) return; const h = Math.max(1, Math.round(box.w / aspect)); onChange({ ...box, y: Math.round(box.y + (box.h - h) / 2), h }); };
  const fitted = !aspect || Math.max(1, Math.round(box.w / aspect)) === box.h;
  return <>
    <h4 className="layout-fields-title">Box <span className="muted small">(px; drag in the preview)</span></h4>
    <div className="layout-fields" data-testid="box-fields">
      {field('x', 'X')}{field('y', 'Y')}{field('w', 'W', 1)}{field('h', 'H', 1)}
      <button type="button" disabled={!editable || fitted} onClick={fit}
        title={aspect ? 'Set the height from the width, keeping the centre' : 'The media’s size is not known'}>Fit to media aspect</button>
    </div>
  </>;
}

function AvatarFields({ episode, data, derived, names, editable, commit, hint, avatar, onRemoveAvatar, onReplaceRecording, importAudio }: InspectorProps & { avatar: Avatar }) {
  const change = (f: (a: Avatar) => Avatar) => commit(updateAvatar(episode, avatar.id, f));
  const index = episode.avatars.indexOf(avatar);
  const relevel = () => {
    const sha = episode.media[avatar.speaker.media]?.sha256;
    const levels = sha ? data.caches[sha]?.loudness?.db : null;
    const gain = levels ? autoLevelGain(levels, derived.talking[index] ?? []) : null;
    if (gain === null) { hint(`Nothing Talking to measure for ${names[avatar.id]} yet.`); return; }
    commit(applyAutoLevel(episode, { [avatar.id]: gain }, [avatar.id]));
  };
  return <section className="avatar-fields" data-testid="avatar-fields">
    <h3>Avatar · {names[avatar.id]}</h3>
    <TextField label="Name" value={avatar.name ?? ''} placeholder={data.characters[avatar.characterId]?.name ?? avatar.characterId} disabled={!editable}
      onCommit={v => commit(renameAvatar(episode, avatar.id, v))} />
    <p className="muted small" data-testid="speaker-file-name">Speaker track: {episode.media[avatar.speaker.media]?.file.split('/').pop() ?? avatar.speaker.media}</p>
    {onReplaceRecording && importAudio && <ReplaceRecording episode={episode} avatar={avatar} editable={editable} importAudio={importAudio} onReplace={pick => onReplaceRecording(avatar.id, pick)} />}
    <Toggle label="Idle motions" checked={avatar.idleMotions} disabled={!editable} onChange={v => change(a => ({ ...a, idleMotions: v }))} />
    <Toggle label="Listening reactions" checked={avatar.listeningReactions} disabled={!editable} onChange={v => change(a => ({ ...a, listeningReactions: v }))} />
    <p className="muted small" data-testid="behaviour-hint">Idle motions play while this Avatar isn't talking, only attentive ones (sway, peek, listen) while it listens; listening nods while another Avatar talks, and they come first. The Motions lane shows them as faint dashed marks.</p>
    <NumberField label="Seed" value={avatar.seed} min={0} disabled={!editable} onCommit={n => change(a => ({ ...a, seed: Math.round(n) }))}
      suffix={<button type="button" disabled={!editable} onClick={() => change(a => ({ ...a, seed: Math.floor(Math.random() * 1_000_000) }))}>Reroll</button>} />
    <NumberField label="Volume" value={avatar.speaker.volumeDb} step={0.5} min={-60} max={24} disabled={!editable}
      onCommit={n => change(a => ({ ...a, speaker: { ...a.speaker, volumeDb: n, volumeSetByHand: true } }))}
      suffix={<span className="muted small">dB{avatar.speaker.volumeSetByHand ? ' (set by hand)' : ''}</span>} />
    <button type="button" disabled={!editable} onClick={relevel}>Re-level</button>
    <h4 className="layout-fields-title">Layout <span className="muted small">(drag in the preview)</span></h4>
    <div className="layout-fields" data-testid="layout-fields">
      <NumberField label="X" value={avatar.layout.x} disabled={!editable} onCommit={n => change(a => ({ ...a, layout: { ...a.layout, x: Math.round(n) } }))} />
      <NumberField label="Y" value={avatar.layout.y} disabled={!editable} onCommit={n => change(a => ({ ...a, layout: { ...a.layout, y: Math.round(n) } }))} />
      <NumberField label="Scale" value={avatar.layout.scale} digits={3} step={0.01} min={MIN_SCALE} max={MAX_SCALE} disabled={!editable}
        onCommit={n => change(a => ({ ...a, layout: { ...a.layout, scale: Math.round(n * 1000) / 1000 } }))} />
      <Toggle label="Flip" checked={avatar.layout.flip} disabled={!editable} onChange={v => change(a => ({ ...a, layout: { ...a.layout, flip: v } }))} />
    </div>
    <p className="small"><a href={`/rig/${encodeURIComponent(avatar.characterId)}/${encodeURIComponent(avatar.initialPoseId)}`} target="_blank" rel="noreferrer">Edit Pose ↗</a></p>
    {onRemoveAvatar && editable && <button type="button" className="danger" onClick={() => onRemoveAvatar(avatar.id)} title="Removes the Avatar with its markers and ranges (Ctrl+Z restores it)">Remove Avatar</button>}
  </section>;
}

/** The Talking gate (spec §4): bleed margin up front, the rest under Advanced. Live while dragging. */
function GateFields({ episode, editable, commit, preview }: InspectorProps) {
  const [draft, setDraft] = useState<Gate | null>(null);
  const gate = draft ?? episode.gate;
  const move = (key: keyof Gate, v: number) => { const next = { ...gate, [key]: v }; setDraft(next); preview({ ...episode, gate: next }); };
  const release = () => { if (draft) { const next = draft; setDraft(null); commit({ ...episode, gate: next }); } };
  const slider = (key: keyof Gate, label: string, min: number, max: number, step: number, unit: string) => <label className="field slider"><span>{label}</span>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={gate[key]} disabled={!editable}
      onChange={e => move(key, Number(e.target.value))} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onKeyUp={release} onBlur={release} />
    <output>{gate[key]} {unit}</output></label>;
  return <section className="gate-fields" data-testid="gate-fields">
    <h3>Talking gate</h3>
    {slider('bleedMarginDb', 'Bleed margin', 0, 30, 0.5, 'dB')}
    <details><summary>Advanced</summary>
      {slider('floorOffsetDb', 'Above noise floor', 0, 30, 0.5, 'dB')}
      {slider('startFrames', 'Start after', 1, 15, 1, 'f')}
      {slider('holdFrames', 'Hold for', 0, 60, 1, 'f')}
    </details>
  </section>;
}

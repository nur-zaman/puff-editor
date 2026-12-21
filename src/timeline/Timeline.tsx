// The zoomed timeline (spec §8): a ruler, then lanes grouped by item kind with one sub-row per
// Avatar. Editable lanes are DOM, windowed to the visible frames; voice and lip sync are canvas.
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import type { Avatar, Clip, Episode } from '../episode/types';
import type { Derived, EpisodeData } from './data';
import { avatarColor, poseColor } from './draw';
import { LipsyncLane, WaveLane } from './canvas';
import { GROUPS, laneRows, poseLane, type GroupKind, type LaneRow } from './lanes';
import { frameToX, rulerTicks, visibleFrames, type View } from './view';

export const HEADER_WIDTH = 168;
export type Selection = { kind: 'motion' | 'expression' | 'pose' | 'mute'; avatarId: string; id: string } | { kind: 'overlay' | 'background'; lane: number; id: string } | null;

interface Props {
  data: EpisodeData; derived: Derived; view: View; playhead: number; collapsed: ReadonlySet<GroupKind>; names: Record<string, string>;
  selection: Selection; onSelect: (s: Selection) => void; onToggle: (g: GroupKind) => void; onSeek: (frame: number) => void;
  onWheel: (e: WheelEvent, x: number) => void;
}

export function Timeline({ data, derived, view, playhead, collapsed, names, selection, onSelect, onToggle, onSeek, onWheel }: Props) {
  const { episode } = data;
  const rows = laneRows(episode, collapsed, a => names[a.id] ?? a.id);
  const lanesRef = useRef<HTMLDivElement>(null);
  // wheel needs preventDefault (sideways scroll, Ctrl+wheel zoom), so it is a native listener
  const wheel = useRef(onWheel); wheel.current = onWheel;
  useEffect(() => {
    const el = lanesRef.current;
    if (!el) return;
    const listener = (e: WheelEvent) => { const box = el.getBoundingClientRect(); wheel.current(e, e.clientX - box.left - HEADER_WIDTH); };
    el.addEventListener('wheel', listener, { passive: false });
    return () => el.removeEventListener('wheel', listener);
  }, []);
  const scrub = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    onSeek(Math.round(view.start + (e.clientX - box.left) / view.pxPerFrame));
  };
  const firstOfGroup = new Set<string>();
  for (const g of GROUPS) { const first = rows.find(r => r.group === g.kind); if (first) firstOfGroup.add(first.key); }
  const playX = frameToX(view, playhead);
  return <div className="timeline" ref={lanesRef} data-testid="timeline">
    <div className="ruler-row">
      <div className="lane-head ruler-head" style={{ width: HEADER_WIDTH }} />
      <div className="ruler" style={{ width: view.width }} data-testid="ruler"
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); scrub(e); }}
        onPointerMove={e => { if (e.buttons & 1) scrub(e); }}>
        {rulerTicks(view).map(t => <span key={t.frame} className="tick" style={{ left: frameToX(view, t.frame) }}>{t.label}</span>)}
      </div>
    </div>
    <div className="lanes">
      {rows.map(row => <div key={row.key} className={`lane-row group-${row.group}${firstOfGroup.has(row.key) ? ' first' : ''}${row.summary ? ' summary' : ''}`} style={{ height: row.height }} data-lane={row.key}>
        <div className="lane-head" style={{ width: HEADER_WIDTH }}>
          {firstOfGroup.has(row.key) && <button type="button" className="group-toggle" aria-expanded={!row.summary} onClick={() => onToggle(row.group)}
            aria-label={`${row.summary ? 'Expand' : 'Collapse'} ${GROUPS.find(g => g.kind === row.group)!.label}`}>
            <span aria-hidden>{row.summary ? '▸' : '▾'}</span> {GROUPS.find(g => g.kind === row.group)!.label}
          </button>}
          {!row.summary && row.label && <span className="sub-label" style={row.avatarId ? { color: avatarColor(episode.avatars.findIndex(a => a.id === row.avatarId)) } : undefined}>{row.label}</span>}
        </div>
        <div className="lane" style={{ width: view.width }}>
          <LaneContent row={row} data={data} derived={derived} view={view} selection={selection} onSelect={onSelect} />
        </div>
      </div>)}
      <div className="playhead" style={{ left: HEADER_WIDTH + playX, display: playX < 0 || playX > view.width ? 'none' : undefined }} data-testid="playhead" />
    </div>
  </div>;
}

const within = (view: View, start: number, end: number) => { const { from, to } = visibleFrames(view); return end >= from && start <= to; };
function Range({ view, start, end, className, style, label, selected, onClick, testId }: {
  view: View; start: number; end: number; className: string; style?: CSSProperties; label: ReactNode; selected?: boolean; onClick?: () => void; testId?: string;
}) {
  const x0 = frameToX(view, start), x1 = frameToX(view, end);
  return <div className={`item ${className}${selected ? ' selected' : ''}`} data-testid={testId} title={typeof label === 'string' ? label : undefined}
    style={{ left: x0, width: Math.max(2, x1 - x0), ...style }} onClick={onClick}><span className="item-label">{label}</span></div>;
}

function LaneContent({ row, data, derived, view, selection, onSelect }: { row: LaneRow; data: EpisodeData; derived: Derived; view: View; selection: Selection; onSelect: (s: Selection) => void }) {
  const { episode } = data;
  const index = episode.avatars.findIndex(a => a.id === row.avatarId);
  const avatar: Avatar | undefined = episode.avatars[index];
  const color = avatarColor(index < 0 ? 0 : index);
  const isSel = (kind: string, id: string) => !!selection && selection.kind === kind && selection.id === id;
  if (row.summary) return <Summary group={row.group} episode={episode} view={view} />;
  // per-Avatar lanes of an Episode with no Avatars yet are empty
  if (!avatar && GROUPS.find(g => g.kind === row.group)?.perAvatar) return null;
  switch (row.group) {
    case 'voice': {
      const sha = episode.media[avatar!.speaker.media]?.sha256;
      return <WaveLane peaks={sha ? data.caches[sha]?.peaks ?? null : null} view={view} height={row.height} color={color} />;
    }
    case 'lipsync': return <LipsyncLane open={derived.mouths[index]?.open ?? null} mute={avatar!.muteMouth} view={view} height={row.height} color={color} />;
    case 'motions': return <>{avatar!.motions.filter(m => within(view, m.at, m.at)).map(m =>
      <div key={m.id} className={`marker motion${isSel('motion', m.id) ? ' selected' : ''}`} style={{ left: frameToX(view, m.at), color }} data-testid="motion"
        onClick={() => onSelect({ kind: 'motion', avatarId: avatar!.id, id: m.id })}><span className="diamond" aria-hidden>◆</span>{m.motion}</div>)}</>;
    case 'expressions': return <>{avatar!.expressions.filter(x => within(view, x.start, x.end)).map(x => {
      // fades drawn as ramps at both ends of the range
      const w = Math.max(2, (x.end - x.start) * view.pxPerFrame);
      const fi = Math.min(w / 2, x.fadeInFrames * view.pxPerFrame), fo = Math.min(w / 2, x.fadeOutFrames * view.pxPerFrame);
      const clip = `polygon(0 100%, ${fi}px 0, ${w - fo}px 0, 100% 100%)`;
      return <Range key={x.id} view={view} start={x.start} end={x.end} className="expression" testId="expression" label={x.expr}
        style={{ background: color, clipPath: clip, paddingLeft: fi }} selected={isSel('expression', x.id)} onClick={() => onSelect({ kind: 'expression', avatarId: avatar!.id, id: x.id })} />;
    })}</>;
    case 'pose': {
      const character = data.characters[avatar!.characterId];
      const poses = character?.poses ?? [];
      const order = (id: string) => poses.findIndex(p => p.id === id);
      const name = (id: string) => poses.find(p => p.id === id)?.name ?? id;
      const usable = (id: string) => !!character?.poseStatus[id]?.built;
      const { segments, markers } = poseLane(avatar!, derived.length, name, usable, poses.map(p => p.id));
      return <>
        {segments.filter(s => within(view, s.start, s.end)).map(s => <Range key={`${s.start}-${s.poseId}`} view={view} start={s.start} end={s.end} testId="pose-segment"
          className={s.fadeTo ? 'pose-fade' : 'pose-held'} label={s.fadeTo || s.start > 0 ? '' : name(s.poseId)}
          style={{ background: s.fadeTo ? `linear-gradient(to right, ${poseColor(order(s.poseId))}, ${poseColor(order(s.fadeTo))})` : poseColor(order(s.poseId)) }} />)}
        {markers.filter(m => within(view, m.at, m.at)).map(m => <div key={m.id} className={`marker pose-switch${m.error ? ' error' : ''}${isSel('pose', m.id) ? ' selected' : ''}`} data-testid="pose-switch"
          title={m.error} style={{ left: frameToX(view, m.at) }} onClick={() => onSelect({ kind: 'pose', avatarId: avatar!.id, id: m.id })}>{m.label}</div>)}
      </>;
    }
    case 'mute': return <>{avatar!.muteMouth.filter(r => within(view, r.start, r.end)).map(r => <Range key={r.id} view={view} start={r.start} end={r.end} className="mute" testId="mute"
      label="mute" selected={isSel('mute', r.id)} onClick={() => onSelect({ kind: 'mute', avatarId: avatar!.id, id: r.id })} />)}</>;
    case 'overlays': return <>{(episode.overlays[row.lane ?? 0] ?? []).filter(c => within(view, c.start, c.end)).map(c => <Range key={c.id} view={view} start={c.start} end={c.end}
      className={`clip overlay ${c.placement}`} testId="overlay" label={clipLabel(episode, c, c.placement)} selected={isSel('overlay', c.id)} onClick={() => onSelect({ kind: 'overlay', lane: row.lane ?? 0, id: c.id })} />)}</>;
    case 'background': return <>{episode.background.filter(c => within(view, c.start, c.end)).map(c => <Range key={c.id} view={view} start={c.start} end={c.end}
      className="clip background" testId="background" label={clipLabel(episode, c)} selected={isSel('background', c.id)} onClick={() => onSelect({ kind: 'background', lane: 0, id: c.id })} />)}</>;
  }
  return null;
}

const fileName = (path: string) => path.split('/').pop() ?? path;
function clipLabel(episode: Episode, c: Clip, placement?: string) {
  const file = episode.media[c.media]?.file;
  return `${file ? fileName(file) : c.media}${placement && placement !== 'above' ? ` · ${placement}` : ''}`;
}

/** A collapsed group: every Avatar's items in one row, as thin marks. */
function Summary({ group, episode, view }: { group: GroupKind; episode: Episode; view: View }) {
  const marks: { start: number; end: number; color: string }[] = [];
  episode.avatars.forEach((a, i) => {
    const color = avatarColor(i);
    if (group === 'motions') for (const m of a.motions) marks.push({ start: m.at, end: m.at, color });
    if (group === 'expressions') for (const x of a.expressions) marks.push({ start: x.start, end: x.end, color });
    if (group === 'pose') for (const s of a.poseSwitches) marks.push({ start: s.at, end: s.at, color });
    if (group === 'mute') for (const r of a.muteMouth) marks.push({ start: r.start, end: r.end, color });
  });
  if (group === 'overlays') for (const lane of episode.overlays) for (const c of lane) marks.push({ start: c.start, end: c.end, color: '#8a8aa0' });
  if (group === 'background') for (const c of episode.background) marks.push({ start: c.start, end: c.end, color: '#8a8aa0' });
  return <>{marks.filter(m => within(view, m.start, m.end)).map((m, i) => {
    const x0 = frameToX(view, m.start), x1 = frameToX(view, m.end);
    return <div key={i} className="summary-mark" style={{ left: x0, width: Math.max(2, x1 - x0), background: m.color }} />;
  })}</>;
}

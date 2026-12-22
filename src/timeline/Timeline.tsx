// The zoomed timeline (spec §8): a ruler, then lanes grouped by item kind with one sub-row per
// Avatar. Editable lanes are DOM, windowed to the visible frames; voice and lip sync are canvas.
import { useEffect, useMemo, useRef, type CSSProperties, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { PlannedMotion } from '../behavior/plan';
import type { Avatar, Clip, Episode } from '../episode/types';
import { automaticMotions } from '../scene/inputs';
import type { ItemRef } from './edit';
import type { Derived, EpisodeData } from './data';
import { avatarColor, poseColor } from './draw';
import { LipsyncLane, WaveLane } from './canvas';
import { GROUPS, laneRows, poseLane, type GroupKind, type LaneRow } from './lanes';
import { frameToX, markerLayout, rulerTicks, timecode, visibleFrames, type View } from './view';

export const HEADER_WIDTH = 168;
export type Selection = ItemRef | null;
export type GestureMode = 'move' | 'start' | 'end';

/** What the page does with pointer, menu and drop events on lanes and items (spec §8 Interactions). */
export interface Interact {
  editable: boolean;
  select(ref: Selection): void;
  itemDown(e: ReactPointerEvent, ref: ItemRef, mode: GestureMode): void;
  itemMenu(e: ReactMouseEvent, ref: ItemRef): void;
  laneDouble(row: LaneRow, frame: number): void;
  laneMenu(e: ReactMouseEvent, row: LaneRow, frame: number): void;
  laneDrop(e: ReactDragEvent, row: LaneRow, frame: number): void;
}

interface Props {
  data: EpisodeData; episode: Episode; derived: Derived; view: View; playhead: number; marks: { in: number | null; out: number | null };
  collapsed: ReadonlySet<GroupKind>; names: Record<string, string>;
  selection: Selection; interact: Interact; onToggle: (g: GroupKind) => void; onSeek: (frame: number) => void;
  onWheel: (e: WheelEvent, x: number) => void;
}

const frameAt = (e: { clientX: number; currentTarget: Element }, view: View) => view.start + (e.clientX - e.currentTarget.getBoundingClientRect().left) / view.pxPerFrame;
const onItem = (target: EventTarget) => !!(target as Element).closest?.('[data-item]');

export function Timeline({ data, episode, derived, view, playhead, marks, collapsed, names, selection, interact, onToggle, onSeek, onWheel }: Props) {
  const rows = laneRows(episode, collapsed, a => names[a.id] ?? a.id);
  // the behavior plan's automatic Motions, drawn faintly and read-only on the Motions lanes (#66)
  const autos = useMemo(() => automaticMotions(episode, data.caches, derived), [episode, data.caches, derived]);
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
        {marks.in !== null && marks.out !== null && marks.out > marks.in && <div className="io-range" style={{ left: frameToX(view, marks.in), width: (marks.out - marks.in) * view.pxPerFrame }} data-testid="io-range" />}
        {marks.in !== null && <span className="io-mark in" style={{ left: frameToX(view, marks.in) }} title="In">I</span>}
        {marks.out !== null && <span className="io-mark out" style={{ left: frameToX(view, marks.out) }} title="Out">O</span>}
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
        <div className="lane" style={{ width: view.width }}
          onPointerDown={e => { if (e.button === 0 && !onItem(e.target)) interact.select(null); }}
          onDoubleClick={e => { if (!row.summary && !onItem(e.target)) interact.laneDouble(row, frameAt(e, view)); }}
          onContextMenu={e => { if (onItem(e.target)) return; e.preventDefault(); if (!row.summary) interact.laneMenu(e, row, frameAt(e, view)); }}
          onDragOver={e => { if (interact.editable && !row.summary) e.preventDefault(); }}
          onDrop={e => { e.preventDefault(); if (!row.summary) interact.laneDrop(e, row, frameAt(e, view)); }}>
          <LaneContent row={row} data={data} episode={episode} derived={derived} autos={autos} view={view} selection={selection} interact={interact} />
        </div>
      </div>)}
      <div className="playhead" style={{ left: HEADER_WIDTH + playX, display: playX < 0 || playX > view.width ? 'none' : undefined }} data-testid="playhead" />
    </div>
  </div>;
}

const KIND_NAME: Record<ItemRef['kind'], string> = { motion: 'Motion', expression: 'Expression', pose: 'Pose switch', mute: 'Mute-mouth', overlay: 'Overlay', background: 'Background' };
/** Keyboard access (#77): Tab reaches each item, and focusing one selects it (Delete, S and the Inspector then apply). */
const focusable = (item: ItemRef, interact: Interact, label: string, at: number) => ({
  tabIndex: 0, role: 'button', 'aria-label': `${KIND_NAME[item.kind]} ${label} at ${timecode(at)}`,
  onFocus: (e: React.FocusEvent) => { if (e.target === e.currentTarget) interact.select(item); },
});
const within = (view: View, start: number, end: number) => { const { from, to } = visibleFrames(view); return end >= from && start <= to; };
/** A range item: drag the body to move it, its edges to resize it; right-click for its menu. */
function Range({ view, start, end, className, style, shape, label, selected, testId, item, interact, tab }: {
  view: View; start: number; end: number; className: string; style?: CSSProperties; label: ReactNode; selected?: boolean; testId?: string;
  /** A drawn shape behind the label (Expression fades): clipped itself, so the item's edges stay grabbable. */
  shape?: CSSProperties;
  item?: ItemRef; interact?: Interact;
  /** Keyboard access for a range that isn't an item (a Pose segment, #108): its name, and what Tab onto it selects. */
  tab?: { label: string; select: () => void };
}) {
  const x0 = frameToX(view, start), x1 = frameToX(view, end);
  const live = item && interact;
  return <div className={`item ${className}${selected ? ' selected' : ''}`} data-testid={testId} data-item={live ? item.id : undefined} title={typeof label === 'string' && label ? label : tab?.label}
    {...(live ? focusable(item, interact, typeof label === 'string' ? label : '', start) : {})}
    {...(tab ? { tabIndex: 0, role: 'button', 'aria-label': tab.label,
      // only a keyboard focus selects: a click on the segment stays a click on the lane
      onFocus: (e: React.FocusEvent<HTMLElement>) => { if (e.target === e.currentTarget && e.currentTarget.matches(':focus-visible')) tab.select(); } } : {})}
    style={{ left: x0, width: Math.max(2, x1 - x0), ...style }}
    onPointerDown={live ? e => { if (e.button === 0) interact.itemDown(e, item, 'move'); } : undefined}
    onContextMenu={live ? e => { e.preventDefault(); interact.itemMenu(e, item); } : undefined}>
    {shape && <span className="shape" style={shape} />}
    {live && interact.editable && <>
      <span className="edge start" data-edge="start" onPointerDown={e => { if (e.button === 0) { e.stopPropagation(); interact.itemDown(e, item, 'start'); } }} />
      <span className="edge end" data-edge="end" onPointerDown={e => { if (e.button === 0) { e.stopPropagation(); interact.itemDown(e, item, 'end'); } }} />
    </>}
    <span className="item-label">{label}</span>
  </div>;
}
/** A marker item (Motion, Pose switch): drag to move; right-click for its menu. */
function markerHandlers(item: ItemRef, interact: Interact, label: string, at: number) {
  return {
    ...focusable(item, interact, label, at),
    'data-item': item.id,
    onPointerDown: (e: ReactPointerEvent) => { if (e.button === 0) interact.itemDown(e, item, 'move'); },
    onContextMenu: (e: ReactMouseEvent) => { e.preventDefault(); interact.itemMenu(e, item); },
  };
}

function LaneContent({ row, data, episode, derived, autos, view, selection, interact }: { row: LaneRow; data: EpisodeData; episode: Episode; derived: Derived; autos: readonly PlannedMotion[][]; view: View; selection: Selection; interact: Interact }) {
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
      const peaks = sha ? data.caches[sha]?.peaks ?? null : null;
      // a recording imported a moment ago: its caches are still being made (ADR 0008)
      return <>{!peaks && <span className="lane-note" data-testid="preparing">Preparing waveform…</span>}
        <WaveLane peaks={peaks} view={view} height={row.height} color={color} /></>;
    }
    case 'lipsync': {
      const sha = episode.media[avatar!.speaker.media]?.sha256;
      const ready = !!(sha && data.caches[sha]?.lipsync);
      return <>{!ready && <span className="lane-note" data-testid="preparing">Preparing lip sync…</span>}
        <LipsyncLane open={derived.mouths[index]?.open ?? null} mute={avatar!.muteMouth} view={view} height={row.height} color={color} /></>;
    }
    case 'motions': {
      const shown = avatar!.motions.filter(m => within(view, m.at, m.at)), layout = markerLayout(shown.map(m => m.at), view.pxPerFrame);
      // automatic Motions: not items (no data-item), so a click, double-click or right-click on
      // one acts on the lane as on empty space
      const auto = (autos[index] ?? []).filter(m => within(view, m.start, m.start + m.frames));
      return <>{auto.map(m => {
        const kind = m.headOnly ? 'listening nod' : 'idle motion', w = Math.max(2, m.frames * view.pxPerFrame);
        return <div key={`auto-${m.start}`} className="auto-motion" style={{ left: frameToX(view, m.start), width: w, color }} data-testid="auto-motion"
          data-motion={m.id} data-start={m.start} title={`Automatic ${kind}: ${m.id} (from the seed and the Avatar's behaviour settings; not editable)`}>{m.id}</div>;
      })}{shown.map((m, i) =>
      <div key={m.id} className={`marker motion${isSel('motion', m.id) ? ' selected' : ''}`} style={{ left: frameToX(view, m.at) + layout[i].shift, color, maxWidth: layout[i].width }} data-testid="motion" title={m.motion}
        {...markerHandlers({ kind: 'motion', avatarId: avatar!.id, id: m.id }, interact, m.motion, m.at)}><span className="diamond" aria-hidden>◆</span>{m.motion}</div>)}</>;
    }
    case 'expressions': return <>{avatar!.expressions.filter(x => within(view, x.start, x.end)).map(x => {
      // fades drawn as ramps at both ends of the range
      const w = Math.max(2, (x.end - x.start) * view.pxPerFrame);
      const fi = Math.min(w / 2, x.fadeInFrames * view.pxPerFrame), fo = Math.min(w / 2, x.fadeOutFrames * view.pxPerFrame);
      const clip = `polygon(0 100%, ${fi}px 0, ${w - fo}px 0, 100% 100%)`;
      return <Range key={x.id} view={view} start={x.start} end={x.end} className="expression" testId="expression" label={x.expr}
        style={{ paddingLeft: fi }} shape={{ background: color, clipPath: clip }} selected={isSel('expression', x.id)} item={{ kind: 'expression', avatarId: avatar!.id, id: x.id }} interact={interact} />;
    })}</>;
    case 'pose': {
      const character = data.characters[avatar!.characterId];
      const poses = character?.poses ?? [];
      const order = (id: string) => poses.findIndex(p => p.id === id);
      const name = (id: string) => poses.find(p => p.id === id)?.name ?? id;
      const usable = (id: string) => !!character?.poseStatus[id]?.built;
      const { segments, markers } = poseLane(avatar!, derived.length, name, usable, poses.map(p => p.id));
      const shownMarkers = markers.filter(m => within(view, m.at, m.at)), layout = markerLayout(shownMarkers.map(m => m.at), view.pxPerFrame);
      return <>
        {segments.filter(s => within(view, s.start, s.end)).map(s => <Range key={`${s.start}-${s.poseId}`} view={view} start={s.start} end={s.end} testId="pose-segment"
          className={s.fadeTo ? 'pose-fade' : 'pose-held'} label={s.fadeTo || s.start > 0 ? '' : name(s.poseId)}
          style={{ background: s.fadeTo ? `linear-gradient(to right, ${poseColor(order(s.poseId))}, ${poseColor(order(s.fadeTo))})` : poseColor(order(s.poseId)) }}          tab={{ label: `${s.fadeTo ? `Pose crossfade ${name(s.poseId)} to ${name(s.fadeTo)}` : `Pose ${name(s.poseId)}`} from ${timecode(s.start)} to ${timecode(s.end)}`,
            // Tab onto a segment selects the switch that starts it, so Delete and the Inspector act on it; the initial Pose has none
            select: () => interact.select(s.switchId ? { kind: 'pose', avatarId: avatar!.id, id: s.switchId } : null) }} />)}
        {shownMarkers.map((m, i) => <div key={m.id} className={`marker pose-switch${m.error ? ' error' : ''}${isSel('pose', m.id) ? ' selected' : ''}`} data-testid="pose-switch"
          title={m.error ?? m.label} style={{ left: frameToX(view, m.at) + layout[i].shift, maxWidth: layout[i].width }} {...markerHandlers({ kind: 'pose', avatarId: avatar!.id, id: m.id }, interact, m.label, m.at)}>{m.label}</div>)}
      </>;
    }
    case 'mute': return <>{avatar!.muteMouth.filter(r => within(view, r.start, r.end)).map(r => <Range key={r.id} view={view} start={r.start} end={r.end} className="mute" testId="mute"
      label="mute" selected={isSel('mute', r.id)} item={{ kind: 'mute', avatarId: avatar!.id, id: r.id }} interact={interact} />)}</>;
    case 'overlays': return <>{(episode.overlays[row.lane ?? 0] ?? []).filter(c => within(view, c.start, c.end)).map(c => <Range key={c.id} view={view} start={c.start} end={c.end}
      className={`clip overlay ${c.placement}`} testId="overlay" label={clipLabel(episode, c, c.placement)} selected={isSel('overlay', c.id)} item={{ kind: 'overlay', lane: row.lane ?? 0, id: c.id }} interact={interact} />)}</>;
    case 'background': return <>{episode.background.filter(c => within(view, c.start, c.end)).map(c => <Range key={c.id} view={view} start={c.start} end={c.end}
      className="clip background" testId="background" label={clipLabel(episode, c)} selected={isSel('background', c.id)} item={{ kind: 'background', id: c.id }} interact={interact} />)}</>;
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

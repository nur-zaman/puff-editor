// Layout editing in the preview (spec §8): drag an Avatar to move it, its corner to scale it, ⇋ to
// flip it; drag an Overlay box to move it and its corner to resize it. While dragging only the
// drawing changes; releasing commits one undo step. The selected Overlay's box takes the pointer
// before any Avatar, even one drawn behind the Avatars (#106).
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { updateAvatar } from '../episode/edits';
import type { Box, Episode, OverlayClip } from '../episode/types';
import type { Preview } from '../preview/preview';
import { cornerFactor, moveBox, moveLayout, resizeBox, scaleLayout } from '../scene/layout';

interface Grip { kind: 'move' | 'scale' | 'box' | 'resize'; avatarId?: string; clipId?: string; w0?: number; h0?: number }
interface Drag extends Grip { x0: number; y0: number; k: number; base: Episode; draft: Episode | null; live: boolean }
const DRAG_START_PX = 4;
/** Whether a drag changed any Layout or box (a drag back to the start commits nothing). */
const changed = (a: Episode, b: Episode) =>
  a.avatars.some((x, i) => JSON.stringify(x.layout) !== JSON.stringify(b.avatars[i]?.layout)) ||
  JSON.stringify(a.overlays.map(l => l.map(c => c.box))) !== JSON.stringify(b.overlays.map(l => l.map(c => c.box)));

const pct = (r: Box, e: Episode) => ({ left: `${100 * r.x / e.width}%`, top: `${100 * r.y / e.height}%`, width: `${100 * r.w / e.width}%`, height: `${100 * r.h / e.height}%` });

function updateBox(e: Episode, clipId: string, change: (b: Box) => Box): Episode {
  return { ...e, overlays: e.overlays.map(lane => lane.map(c => c.id === clipId && c.box ? { ...c, box: change(c.box) } : c)) };
}

export function StageOverlay({ episode, player, frame, editable, target, onTarget, commit, names = {}, selectedClip = null }: {
  episode: Episode; player: Preview | null; frame: number; editable: boolean; target: number;
  onTarget: (index: number) => void; commit: (next: Episode) => void;
  /** The selected Overlay clip's id: its box is drawn above the Avatars' handles, whatever its placement */
  selectedClip?: string | null;
  /** Avatar display names by id, for the handles' accessible names */
  names?: Record<string, string>;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<Episode | null>(null);
  // re-measure after each paused draw (Poses load, the frame changes)
  const [, setDrawn] = useState(0);
  useEffect(() => player?.onDrawn(() => setDrawn(n => n + 1)), [player]);
  // a drag cut short (playback starts, the lock is taken over, the overlay unmounts) draws the
  // committed Episode again, not the abandoned draft
  useEffect(() => {
    if (editable) return;
    if (drag.current) { drag.current = null; setDraft(null); player?.setDrawOverride(null); }
  }, [editable, player]);
  useEffect(() => () => { if (drag.current) { drag.current = null; player?.setDrawOverride(null); } }, [player]);
  const shown = draft ?? episode;
  if (!player || !editable) return null;
  // the preview draws the draft while dragging, and measures with it too
  const rects = player.avatarRects();
  // boxed Overlays on the drawn frame, like the Avatar rects (a cutaway fills the frame and has no box)
  const at = player.drawnFrame >= 0 ? player.drawnFrame : frame;
  const boxes = shown.overlays.flat().filter((c): c is OverlayClip & { box: Box } => !!c.box && c.placement !== 'cutaway' && c.start <= at && at < c.end);

  const begin = (event: ReactPointerEvent, d: Grip) => {
    if (event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    const k = layer.current!.getBoundingClientRect().width / episode.width;
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    drag.current = { ...d, x0: event.clientX, y0: event.clientY, k, base: episode, draft: null, live: false };
  };
  const move = (event: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    // a click (with a pixel or two of jitter) only selects
    if (!d.live && Math.hypot(event.clientX - d.x0, event.clientY - d.y0) < DRAG_START_PX) return;
    d.live = true;
    const dx = (event.clientX - d.x0) / d.k, dy = (event.clientY - d.y0) / d.k;
    let next: Episode;
    if (d.kind === 'move') next = updateAvatar(d.base, d.avatarId!, a => ({ ...a, layout: moveLayout(a.layout, dx, dy) }));
    else if (d.kind === 'scale') next = updateAvatar(d.base, d.avatarId!, a => ({ ...a, layout: scaleLayout(a.layout, Math.max(0.01, cornerFactor(d.w0 ?? 1, d.h0 ?? 1, dx, dy))) }));
    else if (d.kind === 'box') next = updateBox(d.base, d.clipId!, b => moveBox(b, dx, dy));
    else next = updateBox(d.base, d.clipId!, b => resizeBox(b, dx, dy));
    d.draft = next;
    setDraft(next);
    player.setDrawOverride(next);
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    setDraft(null);
    // the override stays until the committed Episode reaches the preview (no flash of the old Layout)
    if (d.draft && changed(d.base, d.draft)) commit(d.draft); else player.setDrawOverride(null);
  };
  const handlers = { onPointerMove: move, onPointerUp: end, onPointerCancel: end, onLostPointerCapture: end };

  return <div className="stage-overlay" ref={layer} data-testid="stage-overlay">
    {rects.map(({ id, rect }) => {
      const index = shown.avatars.findIndex(a => a.id === id), a = shown.avatars[index];
      const r = rect;
      return <div key={id} className={`layout-avatar${index === target ? ' selected' : ''}`} style={pct(r, shown)} data-testid="layout-avatar" data-avatar={id}
        onPointerDown={e => { onTarget(index); begin(e, { kind: 'move', avatarId: id }); }} {...handlers}>
        {index === target && <>
          <button type="button" className="layout-flip" aria-label={`Flip ${names[id] ?? id}`} title="Flip"
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); commit(updateAvatar(episode, id, x => ({ ...x, layout: { ...x.layout, flip: !x.layout.flip } }))); }}>⇋</button>
          <span className="layout-handle" data-testid="layout-scale" aria-label={`Scale ${names[id] ?? id}`}
            onPointerDown={e => begin(e, { kind: 'scale', avatarId: id, w0: r.w, h0: r.h })} {...handlers} />
          <span className="layout-readout">{Math.round(a.layout.x)}, {Math.round(a.layout.y)} · ×{a.layout.scale.toFixed(2)}{a.layout.flip ? ' · flipped' : ''}</span>
        </>}
      </div>;
    })}
    {boxes.map(c => <div key={c.id} className={`layout-box${c.placement === 'behind' ? ' behind' : ''}${c.id === selectedClip ? ' selected' : ''}`} style={pct(c.box, shown)} data-testid="layout-box" data-clip={c.id}
      onPointerDown={e => begin(e, { kind: 'box', clipId: c.id })} {...handlers}>
      <span className="layout-handle" data-testid="layout-resize" aria-label="Resize overlay"
        onPointerDown={e => begin(e, { kind: 'resize', clipId: c.id })} {...handlers} />
    </div>)}
  </div>;
}

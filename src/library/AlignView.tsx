// "Align poses" onion skin (spec §6): the selected Pose over the initial Pose, both placed by
// their alignment at the same layout point. Dragging moves the selected Pose (its anchor), and
// the scale field scales it; the canvas redraws live.
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { dragAnchor, type Align } from './compat';

export interface AlignPose { id: string; name: string; src: string; align: Align }
const W = 640, H = 640;

function useImage(src: string | undefined) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!src) { setImage(null); return; }
    const i = new Image();
    i.onload = () => setImage(i);
    i.src = src;
    return () => { i.onload = null; };
  }, [src]);
  return image;
}

export function AlignView({ initial, selected, align, onAlign }: { initial: AlignPose; selected: AlignPose; align: Align; onAlign(a: Align): void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const base = useImage(initial.src), top = useImage(selected.id === initial.id ? undefined : selected.src);
  const [onion, setOnion] = useState(0.5);
  // the scale field keeps what is typed ("0", "0.") and commits only a value above 0
  const [scaleText, setScaleText] = useState(String(+align.scale.toFixed(4)));
  useEffect(() => { if (Number(scaleText) !== align.scale) setScaleText(String(+align.scale.toFixed(4))); }, [align.scale]);
  const drag = useRef<{ x: number; y: number; align: Align } | null>(null);
  const isInitial = selected.id === initial.id;
  // the layout point L and a view scale that fits the initial Pose
  const L: [number, number] = [W / 2, H * 0.92];
  const view = base ? Math.min((W * 0.8) / base.naturalWidth, (H * 0.85) / base.naturalHeight) / initial.align.scale : 1;

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, W, H);
    const place = (img: HTMLImageElement, a: Align, alpha: number) => {
      const k = a.scale * view;
      ctx.globalAlpha = alpha;
      ctx.drawImage(img, L[0] - a.anchor[0] * k, L[1] - a.anchor[1] * k, img.naturalWidth * k, img.naturalHeight * k);
    };
    if (base) place(base, isInitial ? align : initial.align, isInitial ? 1 : onion);
    if (top && !isInitial) place(top, align, 1 - onion * 0.5);
    ctx.globalAlpha = 1;
    // the shared anchor
    ctx.strokeStyle = '#e11d48'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(L[0] - 14, L[1]); ctx.lineTo(L[0] + 14, L[1]); ctx.moveTo(L[0], L[1] - 14); ctx.lineTo(L[0], L[1] + 14); ctx.stroke();
    ctx.beginPath(); ctx.arc(L[0], L[1], 5, 0, Math.PI * 2); ctx.stroke();
  }, [base, top, align, onion, view, isInitial, initial.align]);

  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) };
  };
  return (
    <div className="align-view">
      <canvas ref={canvas} width={W} height={H} data-testid="align-canvas" aria-label={`Align ${selected.name} to ${initial.name}`}
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { ...point(e), align }; }}
        onPointerMove={e => { const d = drag.current; if (!d) return; const p = point(e); onAlign(dragAnchor(d.align, p.x - d.x, p.y - d.y, view)); }}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} />
      <div className="align-controls">
        <label>Scale <input type="number" step="0.01" min="0.05" value={scaleText} aria-label="Pose scale"
          onChange={e => { setScaleText(e.target.value); const s = Number(e.target.value); if (Number.isFinite(s) && s > 0) onAlign({ ...align, scale: s }); }}
          onBlur={() => setScaleText(String(+align.scale.toFixed(4)))} /></label>
        <label>Anchor <output data-testid="align-anchor">{align.anchor.map(v => Math.round(v)).join(', ')}</output></label>
        {!isInitial && <label>Onion skin <input type="range" min="0" max="1" step="0.05" value={onion} aria-label="Onion skin" onChange={e => setOnion(Number(e.target.value))} /></label>}
        <p className="muted">{isInitial ? 'Drag to place the anchor on the initial Pose (usually between the feet or at the bottom centre).' : `Drag ${selected.name} until it lines up with ${initial.name}.`}</p>
      </div>
    </div>
  );
}

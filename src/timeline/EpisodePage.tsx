// The Episode editor page (spec §8, layout variant C): palette on the left, preview with the
// transport under it, the overview strip, the zoomed timeline, and the inspector on the right.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from '../app/router';
import { EXPRESSIONS } from '../engine/motion.js';
import { MOTIONS } from '../engine/motions.js';
import type { Episode } from '../episode/types';
import { Overview, type OverviewTrack } from './canvas';
import { resolvePoses } from '../avatar/poses';
import { avatarNames, derive, loadCharacter, loadEpisodeData, loadSpeakerCache, type EpisodeData } from './data';
import { avatarColor } from './draw';
import { editPoints, itemTicks, stepEditPoint, type GroupKind } from './lanes';
import { HEADER_WIDTH, Timeline, type Selection } from './Timeline';
import { clampView, fitView, timecode, zoomAround, xToFrame, type View } from './view';
import './timeline.css';

const ZOOM_STEP = 1.5;
export const MOTION_KINDS = Object.keys(MOTIONS);
/** Expressions offered in the palette: the face presets, not the emotion-talk variants. */
export const EXPRESSION_NAMES = Object.keys(EXPRESSIONS).filter(k => k !== 'normal' && !k.endsWith('Talk'));

export function EpisodePage({ episodeId }: { episodeId: string }) {
  const [data, setData] = useState<EpisodeData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setData(null); setError(null);
    loadEpisodeData(episodeId).then(d => { if (active) setData(d); }, e => { if (active) setError(String(e instanceof Error ? e.message : e)); });
    return () => { active = false; };
  }, [episodeId]);
  // caches that finish preparing while the page is open are loaded then, and a Pose built or
  // rebuilt in the rig editor reloads its Character (switch errors, Pose names)
  const loaded = !!data && !data.readOnly && !data.errors.length;
  useEffect(() => {
    if (!loaded) return;
    const source = new EventSource('/api/events');
    source.addEventListener('media-progress', event => {
      const m = JSON.parse((event as MessageEvent).data) as { episodeId: string; sha256: string; value: number };
      if (m.episodeId !== episodeId || m.value < 1) return;
      void loadSpeakerCache(episodeId, m.sha256).then(cache => setData(d => d && d.caches[m.sha256] ? { ...d, caches: { ...d.caches, [m.sha256]: cache } } : d));
    });
    source.addEventListener('pose-changed', event => {
      const { characterId } = JSON.parse((event as MessageEvent).data) as { characterId: string };
      void loadCharacter(characterId).then(c => setData(d => d && characterId in d.characters ? { ...d, characters: { ...d.characters, [characterId]: c } } : d));
    });
    return () => source.close();
  }, [episodeId, loaded]);
  if (error) return <main className="episode-page error-state"><p><Link href="/">← Home</Link></p><h1>{episodeId}</h1><p role="alert">Could not open this Episode: {error}</p></main>;
  if (!data) return <main className="episode-page loading-state"><p className="muted">Opening {episodeId}…</p></main>;
  if (data.readOnly || data.errors.length) return <main className="episode-page error-state" data-testid="episode-unreadable">
    <p><Link href="/">← Home</Link></p><h1>{episodeId}</h1>
    {data.readOnly
      ? <p role="alert">This Episode was saved by a newer version of the app, so this version cannot show or change it.</p>
      : <><p role="alert">This episode.json has problems, so the editor cannot open it:</p><ul>{data.errors.slice(0, 20).map((e, i) => <li key={i}><code>{e}</code></li>)}</ul></>}
  </main>;
  return <Editor data={data} />;
}

function Editor({ data }: { data: EpisodeData }) {
  const { episode } = data;
  const derived = useMemo(() => derive(episode, data.caches), [episode, data.caches]);
  const names = useMemo(() => avatarNames(episode, data.characters), [episode, data.characters]);
  const length = Math.max(1, derived.length);
  const [width, setWidth] = useState(800);
  const [view, setViewRaw] = useState<View>(() => fitView(length, 800));
  const [fitted, setFitted] = useState(true);
  const [playhead, setPlayhead] = useState(0);
  const [collapsed, setCollapsed] = useState<Set<GroupKind>>(new Set());
  const [selection, setSelection] = useState<Selection>(null);
  const [target, setTarget] = useState(0);
  const setView = useCallback((v: View) => { setFitted(false); setViewRaw(clampView(v, length)); }, [length]);

  // the lane area follows the window; a fitted view stays fitted
  const [main, setMain] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!main) return;
    const observer = new ResizeObserver(() => setWidth(Math.max(200, main.clientWidth - HEADER_WIDTH - 2)));
    observer.observe(main);
    return () => observer.disconnect();
  }, [main]);
  useEffect(() => { setViewRaw(v => fitted ? fitView(length, width) : clampView({ ...v, width }, length)); }, [width, length, fitted]);

  const seek = useCallback((f: number) => setPlayhead(Math.max(0, Math.min(length, Math.round(f)))), [length]);
  // ↑/↓ stop where the lanes show an edit: resolved Pose switches with their clamped fades
  const points = useMemo(() => editPoints(episode, length, a => {
    const character = data.characters[a.characterId];
    return resolvePoses(a.initialPoseId, a.poseSwitches, id => !!character?.poseStatus[id]?.built, character?.poses.map(p => p.id) ?? []).switches;
  }), [episode, length, data.characters]);
  // the view follows the playhead when it leaves the screen
  useEffect(() => {
    setViewRaw(v => {
      const span = v.width / v.pxPerFrame;
      if (playhead >= v.start && playhead <= v.start + span) return v;
      return clampView({ ...v, start: playhead - span * 0.1 }, length);
    });
  }, [playhead, length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // browser and system shortcuts (Ctrl+=, Alt+←, …) and form fields keep their keys
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable)) return;
      // Tab moves focus between controls; on the page itself it cycles the target Avatar
      if (e.key === 'Tab' && t && t !== document.body && t.closest('a, button, [tabindex]')) return;
      const step = e.shiftKey ? 30 : 1;
      let handled = true;
      switch (e.key) {
        case 'ArrowLeft': seek(playhead - step); break;
        case 'ArrowRight': seek(playhead + step); break;
        case 'ArrowUp': seek(stepEditPoint(points, playhead, -1)); break;
        case 'ArrowDown': seek(stepEditPoint(points, playhead, 1)); break;
        case 'Home': seek(0); break;
        case 'End': seek(length); break;
        case '=': case '+': setView(zoomAround(view, ZOOM_STEP, playhead, length)); break;
        case '-': case '_': setView(zoomAround(view, 1 / ZOOM_STEP, playhead, length)); break;
        case '\\': setFitted(true); setViewRaw(fitView(length, width)); break;
        case 'Tab': if (episode.avatars.length) setTarget(i => (i + (e.shiftKey ? episode.avatars.length - 1 : 1)) % episode.avatars.length); break;
        case 'Escape': setSelection(null); break;
        default: handled = false;
      }
      if (handled) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [playhead, points, view, length, width, episode.avatars.length, seek, setView]);

  const onWheel = useCallback((e: WheelEvent, x: number) => {
    e.preventDefault();
    if (e.ctrlKey) { setView(zoomAround(view, e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, xToFrame(view, x), length)); return; }
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    setView({ ...view, start: view.start + delta / view.pxPerFrame });
  }, [view, length, setView]);

  const tracks: OverviewTrack[] = useMemo(() => episode.avatars.map((a, i) => ({ color: avatarColor(i), talking: derived.talking[i] ?? new Uint8Array(), ticks: itemTicks(a) })), [episode, derived]);
  const toggle = (g: GroupKind) => setCollapsed(c => { const n = new Set(c); if (n.has(g)) n.delete(g); else n.add(g); return n; });
  const targetAvatar = episode.avatars[target];

  return <div className="episode-page">
    <header className="episode-bar">
      <Link href="/">← Home</Link>
      <h1>{data.id}</h1>
      <span className="muted">{episode.width}×{episode.height} · {timecode(length)}</span>
      {data.readOnly && <span className="badge warn">Read-only: written by a newer app</span>}
    </header>
    <Palette episode={episode} data={data} names={names} />
    <section className="preview-area" aria-label="Preview">
      <div className="stage" style={{ aspectRatio: `${episode.width} / ${episode.height}` }} data-testid="stage">
        <span className="stage-time">{timecode(playhead)}</span>
      </div>
    </section>
    <div className="transport" role="toolbar" aria-label="Transport">
      <button type="button" disabled title="Playback arrives with the preview">▶︎/❚❚</button>
      <output className="timecode" data-testid="timecode">{timecode(playhead)}</output>
      <span className="muted">/ {timecode(length)}</span>
      <span className="target">target: <b style={{ color: avatarColor(target) }}>{targetAvatar ? names[targetAvatar.id] : 'none'}</b></span>
      <span className="spacer" />
      <button type="button" aria-label="Zoom out" onClick={() => setView(zoomAround(view, 1 / ZOOM_STEP, playhead, length))}>−</button>
      <button type="button" aria-label="Fit Episode" onClick={() => { setFitted(true); setViewRaw(fitView(length, width)); }}>fit</button>
      <button type="button" aria-label="Zoom in" onClick={() => setView(zoomAround(view, ZOOM_STEP, playhead, length))}>+</button>
    </div>
    <main className="timeline-area" ref={setMain}>
      <div style={{ marginLeft: HEADER_WIDTH }}>
        <Overview tracks={tracks} length={length} width={width} view={view} playhead={playhead} onScroll={start => setView({ ...view, start })} onSeek={seek} />
      </div>
      <Timeline data={data} derived={derived} view={view} playhead={playhead} collapsed={collapsed} names={names}
        selection={selection} onSelect={setSelection} onToggle={toggle} onSeek={seek} onWheel={onWheel} />
    </main>
    <Inspector episode={episode} names={names} selection={selection} target={targetAvatar ? names[targetAvatar.id] : null} />
  </div>;
}

function Palette({ episode, data, names }: { episode: Episode; data: EpisodeData; names: Record<string, string> }) {
  const media = Object.entries(episode.media).filter(([, m]) => m.kind !== 'audio');
  const chip = (label: string, key = label) => <li key={key} className="chip">{label}</li>;
  return <aside className="palette" aria-label="Palette">
    <h2>Motions</h2><ul>{MOTION_KINDS.map(m => chip(m))}</ul>
    <h2>Expressions</h2><ul>{EXPRESSION_NAMES.map(x => chip(x))}</ul>
    {episode.avatars.map(a => <div key={a.id}>
      <h2>Poses · {names[a.id]}</h2>
      <ul>{(data.characters[a.characterId]?.poses ?? []).map(p => chip(p.name, p.id))}</ul>
    </div>)}
    <h2>Mute-mouth</h2><ul>{chip('mute')}</ul>
    <h2>Overlays</h2><ul>{media.length ? media.map(([id, m]) => chip(m.file.split('/').pop() ?? id, id)) : <li className="muted">No images or video imported.</li>}</ul>
    <h2>Backgrounds</h2><ul>{media.length ? media.map(([id, m]) => chip(m.file.split('/').pop() ?? id, id)) : <li className="muted">—</li>}</ul>
  </aside>;
}

function Inspector({ episode, names, selection, target }: { episode: Episode; names: Record<string, string>; selection: Selection; target: string | null }) {
  const rows = describe(episode, names, selection);
  return <aside className="inspector" aria-label="Inspector">
    <h2>Inspector</h2>
    {rows ? <dl data-testid="inspector-fields">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl> : <p className="muted">Nothing selected.</p>}
    <p className="muted small">Target Avatar for new items: <b>{target ?? 'none'}</b> <kbd>Tab</kbd></p>
  </aside>;
}

function describe(episode: Episode, names: Record<string, string>, s: Selection): [string, string][] | null {
  if (!s) return null;
  const fmt = (f: number) => `${f} (${timecode(f)})`;
  if (s.kind === 'overlay' || s.kind === 'background') {
    const clip = s.kind === 'background' ? episode.background.find(c => c.id === s.id) : episode.overlays[s.lane]?.find(c => c.id === s.id);
    if (!clip) return null;
    return [['Kind', s.kind === 'background' ? 'Background clip' : `Overlay · lane ${s.lane + 1}`], ['Media', episode.media[clip.media]?.file ?? clip.media],
      ['Start', fmt(clip.start)], ['End', fmt(clip.end)], ['Source in', String(clip.sourceIn)], ['Loop', clip.loop ? 'yes' : 'no'],
      ...('placement' in clip ? [['Placement', String(clip.placement)] as [string, string]] : [])];
  }
  if (!('avatarId' in s)) return null;
  const avatarId = s.avatarId;
  const a = episode.avatars.find(x => x.id === avatarId);
  if (!a) return null;
  const who: [string, string] = ['Avatar', names[a.id] ?? a.id];
  if (s.kind === 'motion') { const m = a.motions.find(x => x.id === s.id); return m ? [['Kind', 'Motion'], who, ['Motion', m.motion], ['At', fmt(m.at)]] : null; }
  if (s.kind === 'expression') { const x = a.expressions.find(y => y.id === s.id); return x ? [['Kind', 'Expression range'], who, ['Expression', x.expr], ['Start', fmt(x.start)], ['End', fmt(x.end)], ['Fade in', `${x.fadeInFrames} f`], ['Fade out', `${x.fadeOutFrames} f`], ['Intensity', String(x.intensity)]] : null; }
  if (s.kind === 'pose') { const p = a.poseSwitches.find(y => y.id === s.id); return p ? [['Kind', 'Pose switch'], who, ['Pose', p.poseId], ['At', fmt(p.at)], ['Transition', p.transition === 'cut' ? 'cut' : `crossfade, ${p.fadeFrames} f`]] : null; }
  const r = a.muteMouth.find(y => y.id === s.id);
  return r ? [['Kind', 'Mute-mouth range'], who, ['Start', fmt(r.start)], ['End', fmt(r.end)]] : null;
}

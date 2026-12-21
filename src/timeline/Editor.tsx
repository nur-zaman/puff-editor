// The Episode editor (spec §8): editing on the timeline, the shortcuts, undo, save and autosave.
// The document is immutable; a gesture shows a preview and commits one undo step on release.
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useLock } from '../app/lock';
import { Link } from '../app/router';
import { resolvePoses } from '../avatar/poses';
import { autoLevelGain, applyAutoLevel } from '../audio/level';
import { addAvatar, addMedia, removeAvatar, removeMedia, replaceSpeaker } from '../episode/avatars';
import { EpisodeHistory } from '../episode/history';
import type { Episode, MediaEntry } from '../episode/types';
import { FPS } from '../episode/types';
import { usePreview } from '../preview/usePreview';
import { RenderMenu } from './RenderMenu';
import { clipboardAction, controlKeepsKey, keyPlace } from './keys';
import { saveStatus } from './save-status';
import { ShortMenu } from './ShortMenu';
import { StageOverlay } from './StageOverlay';
import { LayoutMenu } from './LayoutMenu';
import { builtInPresets, placeNewAvatar } from '../scene/layout';
import { AddAvatarDialog, type AddAvatarChoice, type SpeakerPick } from './AddAvatarDialog';
import { guessKind, importFile } from './import';
import { Overview, type OverviewTrack } from './canvas';
import { avatarNames, derive, loadAutosave, type EpisodeData } from './data';
import { avatarColor } from './draw';
import {
  addClip, addExpression, addMotion, addMute, addPoseSwitch, commitNormalize, copyItem, deleteItem, DEFAULT_RANGE_FRAMES, duplicateItem, isRange, itemSpan,
  moveItem, nextPoseAt, pasteItem, resizeItem, snap, snapTargets, splitItem, updateItem, type Added, type Copied, type ItemRef, type PasteWhere,
} from './edit';
import { Inspector } from './Inspector';
import { editPoints, GROUPS, itemTicks, stepEditPoint, type GroupKind, type LaneRow } from './lanes';
import { ITEM_LABEL, LANES_FOR, MOTION_KINDS, Palette, readDrop, type PaletteItem, type Upload } from './Palette';
import { HEADER_WIDTH, Timeline, type GestureMode, type Interact, type Selection } from './Timeline';
import { clampView, fitView, timecode, TIMECODE_HELP, xToFrame, zoomAround, type View } from './view';

const ZOOM_STEP = 1.5;
const AUTOSAVE_MS = 2000;
const SHUTTLE = [1, 2, 4, 8];
type AddKind = 'motion' | 'expression' | 'pose' | 'mute' | 'overlay' | 'background';
/** A context menu entry; `danger` entries (removing an Avatar) come last, after a separator (#108). */
interface MenuItem { label: string; disabled?: boolean; danger?: boolean; run: () => void }

interface Gesture { ref: ItemRef; mode: GestureMode; x0: number; base: Episode; span: { start: number; end: number }; moved: boolean; result: Episode | null }

export function Editor({ data, onDocument }: {
  data: EpisodeData;
  /** Each document the editor shows, so the page loads the Characters and caches it needs (ADR 0008) */
  onDocument?: (doc: Episode) => void;
}) {
  const id = data.id;
  // ---- document, undo, save ----
  const history = useRef<EpisodeHistory | null>(null);
  if (!history.current) history.current = new EpisodeHistory(data.episode);
  const [doc, setDoc] = useState<Episode>(history.current.present);
  const [preview, setPreview] = useState<Episode | null>(null);
  const [saved, setSaved] = useState<Episode>(history.current.present);
  const [saveState, setSaveState] = useState<{ kind: 'idle' | 'saving' | 'error'; text?: string }>({ kind: 'idle' });
  const [autosavedAt, setAutosavedAt] = useState<string | null>(null);
  const [autosaveError, setAutosaveError] = useState<string | null>(null);
  const [offerAutosave, setOfferAutosave] = useState(data.autosaveNewer);
  const episode = preview ?? doc;
  const dirty = doc !== saved;
  const lock = useLock('episode', id);
  const lockRef = useRef(lock);
  lockRef.current = lock;
  const editable = lock.state === 'held';
  /** A drag in progress (cancelled by undo, redo and any other commit). */
  const gesture = useRef<Gesture | null>(null);
  const [hintText, setHint] = useState<string | null>(null);
  useEffect(() => { if (!hintText) return; const t = setTimeout(() => setHint(null), 3500); return () => clearTimeout(t); }, [hintText]);

  const commit = useCallback((next: Episode) => {
    setPreview(null);
    gesture.current = null;
    if (!editable) return;
    setDoc(history.current!.commit(commitNormalize(next)));
  }, [editable]);
  const undo = () => { if (!editable) return; gesture.current = null; setPreview(null); setDoc(history.current!.undo()); };
  const redo = () => { if (!editable) return; gesture.current = null; setPreview(null); setDoc(history.current!.redo()); };
  useEffect(() => { onDocument?.(doc); }, [doc, onDocument]);
  const put = useCallback(async (path: string, ep: Episode) => {
    const r = await fetch(`/api/episodes/${encodeURIComponent(id)}${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Lock-Token': lockRef.current.token() ?? '' }, body: JSON.stringify({ episode: ep }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `${r.status} ${r.statusText}`);
  }, [id]);
  // an autosave in flight and a save in progress: a save waits for the autosave, and no autosave
  // starts during a save, so the save's removal of the autosave file is always the last word
  const autosaving = useRef<Promise<unknown>>(Promise.resolve());
  const saving = useRef(false);
  const save = useCallback(async () => {
    if (!editable || saving.current) return;
    const snapshot = doc;
    saving.current = true;
    setSaveState({ kind: 'saving' });
    try { await autosaving.current; await put('', snapshot); setSaved(snapshot); setSaveState({ kind: 'idle' }); setAutosavedAt(null); setAutosaveError(null); setOfferAutosave(false); }
    catch (e) { setSaveState({ kind: 'error', text: e instanceof Error ? e.message : String(e) }); }
    finally { saving.current = false; }
  }, [editable, doc, put]);
  // autosave a little after the last change (spec §2); a save drops the autosave file
  useEffect(() => {
    if (!dirty || !editable) return;
    const t = setTimeout(() => {
      if (saving.current) return;
      // a failure shows in the header until an autosave or a save succeeds (#62)
      autosaving.current = put('/autosave', doc).then(
        () => { setAutosavedAt(new Date().toLocaleTimeString()); setAutosaveError(null); },
        (e: unknown) => setAutosaveError(e instanceof Error ? e.message : String(e)));
    }, AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [doc, dirty, editable, put]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const restoreAutosave = async () => {
    try { commit(await loadAutosave(id)); setOfferAutosave(false); } catch (e) { setHint(`Could not restore the autosave: ${e instanceof Error ? e.message : e}`); }
  };

  // ---- derived data, view ----
  const derived = useMemo(() => derive(episode, data.caches), [episode, data.caches]);
  const names = useMemo(() => avatarNames(episode, data.characters), [episode, data.characters]);
  const length = Math.max(1, derived.length);
  const [width, setWidth] = useState(800);
  const [view, setViewRaw] = useState<View>(() => fitView(length, 800));
  const [fitted, setFitted] = useState(true);
  const [playhead, setPlayhead] = useState(0);
  const [marks, setMarks] = useState<{ in: number | null; out: number | null }>({ in: null, out: null });
  const [loop, setLoop] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<GroupKind>>(new Set());
  const [selection, setSelection] = useState<Selection>(null);
  const [target, setTarget] = useState(0);
  const [motionKind, setMotionKind] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // a menu opened near the bottom or right edge moves up or left to stay in the window, so its last
  // entry (Remove <Avatar>) isn't cut off (#108)
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    const box = el.getBoundingClientRect();
    const x = Math.max(4, Math.min(menu.x, window.innerWidth - box.width - 4)), y = Math.max(4, Math.min(menu.y, window.innerHeight - box.height - 4));
    if (x !== menu.x || y !== menu.y) setMenu({ ...menu, x, y });
  }, [menu]);
  // whether the playhead moved since the selection was made: then digits only pick the next Motion
  // kind (#74); declared in this order so a selection made with a move (M at the playhead) counts as after it
  const movedSinceSelect = useRef(false);
  useEffect(() => { movedSinceSelect.current = true; }, [playhead]);
  useEffect(() => { movedSinceSelect.current = false; }, [selection]);
  const setView = useCallback((v: View) => { setFitted(false); setViewRaw(clampView(v, length)); }, [length]);
  const [main, setMain] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!main) return;
    const observer = new ResizeObserver(() => setWidth(Math.max(200, main.clientWidth - HEADER_WIDTH - 2)));
    observer.observe(main);
    return () => observer.disconnect();
  }, [main]);
  useEffect(() => { setViewRaw(v => fitted ? fitView(length, width) : clampView({ ...v, width }, length)); }, [width, length, fitted]);
  // ---- preview and its audio clock (spec §9) ----
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const { preview: player, audio, status: previewStatus } = usePreview(canvas, data, episode);
  // a Layout drag draws its draft until the committed Episode reaches the preview (after setSource)
  useEffect(() => { player?.setDrawOverride(null); }, [player, episode]);
  /** The playing rate, for seeks made during playback. */
  const playing = useRef(0);
  /** Moves the playhead; during playback the clock (and the audio) carry on from there. */
  const seek = useCallback((f: number) => {
    const to = Math.max(0, Math.min(length, Math.round(f)));
    if (playing.current && audio) audio.start(to, playing.current);
    setPlayhead(to);
  }, [length, audio]);
  useEffect(() => {
    setViewRaw(v => {
      const span = v.width / v.pxPerFrame;
      if (playhead >= v.start && playhead <= v.start + span) return v;
      return clampView({ ...v, start: playhead - span * 0.1 }, length);
    });
  }, [playhead, length]);
  const usableIn = useCallback((characterId: string) => (poseId: string) => !!data.characters[characterId]?.poseStatus[poseId]?.built, [data.characters]);
  const points = useMemo(() => editPoints(episode, length, a => {
    const character = data.characters[a.characterId];
    return resolvePoses(a.initialPoseId, a.poseSwitches, usableIn(a.characterId), character?.poses.map(p => p.id) ?? []).switches;
  }), [episode, length, data.characters, usableIn]);

  // ---- transport: the AudioContext is the master clock; the rAF loop steps every tick up to it ----
  const [rate, setRate] = useState(0);
  useEffect(() => {
    playing.current = rate;
    if (!rate || !audio) return;
    audio.start(playhead, rate);
    let raf = 0;
    const tick = () => {
      let next = audio.frame();
      const lo = loop && marks.in !== null && marks.out !== null && marks.out > marks.in ? marks.in : 0;
      const hi = loop && marks.in !== null && marks.out !== null && marks.out > marks.in ? marks.out : length;
      if (next >= hi || next < lo) {
        if (loop) { next = rate > 0 ? lo : hi - 1; audio.start(next, rate); }
        else { setRate(0); next = Math.max(0, Math.min(length, next)); }
      }
      const f = Math.max(0, Math.min(length, Math.floor(next)));
      player?.advance(f, rate);
      // for checks: the clock's source and the audio chunks scheduled since the start
      if (canvas) { canvas.dataset.audio = audio.ctx.state; canvas.dataset.scheduled = String(audio.scheduled); }
      setPlayhead(f);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    // after playback the paused frame is shown without a grain (shownAt restarts)
    return () => { cancelAnimationFrame(raf); audio.stop(); player?.stopped(); shownAt.current = -1; };
    // the clock restarts only when the rate, loop or marks change, not on its own playhead updates
  }, [rate, loop, marks.in, marks.out, length, audio, player, canvas]);
  // paused: the exact frame (restore a checkpoint, step forward), and a grain of audio on a move
  const shownAt = useRef(-1);
  useEffect(() => {
    if (rate || !player) return;
    void player.showWhenReady(playhead);
    if (shownAt.current >= 0 && shownAt.current !== playhead) void audio?.grain(playhead);
    shownAt.current = playhead;
  }, [player, audio, playhead, rate]);
  const shuttle = (dir: 1 | -1) => setRate(r => {
    if (Math.sign(r) !== dir) return dir;
    const i = SHUTTLE.indexOf(Math.abs(r));
    return dir * SHUTTLE[Math.min(SHUTTLE.length - 1, i + 1)];
  });

  // ---- adding ----
  const targetAvatar = episode.avatars[target] ?? null;
  const nextTarget = (dir: 1 | -1) => { const n = doc.avatars.length; if (n) setTarget(i => (i + dir + n) % n); };
  const visualMedia = Object.entries(doc.media).filter(([, m]) => m.kind !== 'audio').map(([k]) => k);
  const ioRange = (from: number): [number, number] => marks.in !== null && marks.out !== null && marks.out > marks.in ? [marks.in, marks.out] : [from, from + DEFAULT_RANGE_FRAMES];
  const apply = (added: Added) => {
    if (added.error) { setHint(added.error); return; }
    if (added.ref) { commit(added.episode); setSelection(added.ref); }
  };
  const add = (kind: AddKind, where: { avatarId?: string | null; lane?: number }, frame: number, value?: string, range?: [number, number]) => {
    if (!editable) { setHint('This tab is read-only.'); return; }
    const avatarId = where.avatarId ?? targetAvatar?.id ?? null;
    const avatar = doc.avatars.find(a => a.id === avatarId);
    if (kind === 'overlay' || kind === 'background') {
      const media = value ?? visualMedia[0];
      if (!media) { setHint('Import an image or video first.'); return; }
      apply(addClip(doc, kind === 'overlay' ? { kind: 'overlay', lane: where.lane ?? 0 } : { kind: 'background' }, media, frame));
      return;
    }
    if (!avatar) { setHint('Add an Avatar first.'); return; }
    const [start, end] = range ?? [frame, frame + DEFAULT_RANGE_FRAMES];
    if (kind === 'motion') apply(addMotion(doc, avatar.id, frame, value ?? MOTION_KINDS[motionKind]));
    else if (kind === 'expression') apply(addExpression(doc, avatar.id, start, end, value ?? 'smile'));
    else if (kind === 'mute') apply(addMute(doc, avatar.id, start, end));
    else {
      const character = data.characters[avatar.characterId];
      const poseId = value ?? nextPoseAt(avatar, frame, character?.poses.map(p => p.id) ?? [], usableIn(avatar.characterId));
      if (!poseId) { setHint(`${names[avatar.id]}'s Character has no other built Pose.`); return; }
      apply(addPoseSwitch(doc, avatar.id, frame, poseId));
    }
  };
  const ADD_FOR: Record<GroupKind, AddKind | null> = { voice: null, lipsync: null, motions: 'motion', expressions: 'expression', pose: 'pose', mute: 'mute', overlays: 'overlay', background: 'background' };

  // ---- Media import and Avatars (ADR 0008) ----
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  /** Uploads one file (progress in the palette); null when it failed, with the reason as a hint. */
  const upload = useCallback(async (file: File): Promise<MediaEntry | null> => {
    const uid = `${Date.now()}-${Math.random()}`;
    setUploads(u => [...u, { id: uid, name: file.name, progress: 0 }]);
    try { return await importFile(id, file, lockRef.current.token(), p => setUploads(u => u.map(x => x.id === uid ? { ...x, progress: p } : x))); }
    catch (e) { setHint(e instanceof Error ? e.message : String(e)); return null; }
    finally { setUploads(u => u.filter(x => x.id !== uid)); }
  }, [id]);
  /** The document as it is now, for commits made after an upload finishes. */
  const present = () => history.current!.present;
  /** Import… or a drop on the palette: each file becomes a media entry, one undo step per file. */
  const importFiles = async (files: File[]) => {
    if (!editable) { setHint('This tab is read-only.'); return; }
    for (const file of files) {
      const entry = await upload(file);
      if (!entry) continue;
      const { episode: next } = addMedia(present(), entry);
      if (next === present()) { setHint(`${file.name} is already imported.`); continue; }
      commit(next);
      setHint(entry.kind === 'audio' ? `Imported ${file.name}: choose it as a Speaker track in Add Avatar.` : `Imported ${file.name}: drag it onto a Background or Overlay lane.`);
    }
  };
  /** A file dropped on a lane: an image or video is imported and placed where it lands, as one step. */
  const dropFiles = async (files: File[], row: LaneRow, frame: number) => {
    if (!editable) { setHint('This tab is read-only.'); return; }
    if (row.group === 'voice' || row.group === 'lipsync') { setHint('A recording becomes an Avatar\'s Speaker track: use Add Avatar.'); return; }
    if (row.group !== 'background' && row.group !== 'overlays') { setHint('Drop images or video on the Background or Overlay lanes, or on the palette to import them.'); return; }
    const file = files[0];
    if (guessKind(file) === 'audio') { setHint('A recording becomes an Avatar\'s Speaker track: import it from the palette, then use Add Avatar.'); return; }
    const entry = await upload(file);
    if (!entry) return;
    const { episode: withMedia, key } = addMedia(present(), entry);
    if (entry.kind === 'audio') {
      commit(withMedia);
      setHint(`${file.name} is a recording: it was imported, and Add Avatar can use it as a Speaker track.`);
      return;
    }
    apply(addClip(withMedia, row.group === 'overlays' ? { kind: 'overlay', lane: row.lane ?? 0 } : { kind: 'background' }, key, frame));
  };
  /** Gains to set when a new Speaker track's loudness arrives: Avatar id → the step to fold it into. */
  const pendingLevel = useRef(new Map<string, Episode>());
  const addAvatarFrom = (c: AddAvatarChoice) => {
    if (!editable) { setHint('This tab is read-only.'); return; }
    const base = present();
    const rects = player?.avatarRects() ?? [];
    const { layout, respaced } = placeNewAvatar(base.avatars.map(a => ({ layout: a.layout, rect: rects.find(r => r.id === a.id)?.rect ?? null })), c.art, base.width, base.height);
    // too little room at the matched scale: the others are re-spaced, in the same undo step
    const spaced = respaced ? { ...base, avatars: base.avatars.map((a, i) => ({ ...a, layout: respaced[i] })) } : base;
    const result = addAvatar(spaced, { characterId: c.characterId, poseId: c.poseId, speaker: c.speaker, layout, name: c.name && c.name !== c.characterName ? c.name : undefined });
    if (result.error !== undefined) { setHint(result.error); return; }
    commit(result.episode);
    const added = present();
    pendingLevel.current.set(result.id, added);
    setTarget(added.avatars.findIndex(a => a.id === result.id));
    setSelection(null);
    setAddOpen(false);
  };
  const removeAvatarById = (avatarId: string) => {
    if (!editable) return;
    const base = present(), name = names[avatarId] ?? avatarId;
    const next = removeAvatar(base, avatarId);
    if (next === base) return;
    commit(next);
    setSelection(null);
    setTarget(t => Math.max(0, Math.min(t, next.avatars.length - 1)));
    setHint(`Removed ${name}. Ctrl+Z to undo.`);
  };
  const replaceRecording = (avatarId: string, pick: SpeakerPick) => {
    if (!editable) return;
    const base = present();
    const result = replaceSpeaker(base, avatarId, pick);
    if (result.error !== undefined) { setHint(result.error); return; }
    if (result.episode === base) return;
    commit(result.episode);
    const now = present();
    if (!now.avatars.find(a => a.id === avatarId)?.speaker.volumeSetByHand) pendingLevel.current.set(avatarId, now);
    if (result.lengthChanged) setHint(`The new recording is a different length: check ${names[avatarId] ?? 'the Avatar'}'s Mute-mouth ranges and markers.`);
  };
  const removeMediaKey = (key: string) => {
    if (!editable) return;
    const result = removeMedia(present(), key, names);
    if (result.error !== undefined) { setHint(result.error); return; }
    commit(result.episode);
  };
  // auto-level (spec §10) once a new Speaker track's loudness is there: folded into the add's undo
  // step while that is still the latest, else a step of its own; a gain set by hand is left alone
  useEffect(() => {
    if (preview || !editable || !pendingLevel.current.size) return;
    for (const [avatarId, since] of [...pendingLevel.current]) {
      const now = history.current!.present;
      if (now !== doc) return;
      const i = now.avatars.findIndex(a => a.id === avatarId);
      if (i < 0) continue;
      const sha = now.media[now.avatars[i].speaker.media]?.sha256;
      const levels = sha ? data.caches[sha]?.loudness?.db : null;
      if (!levels) continue;
      pendingLevel.current.delete(avatarId);
      const gain = autoLevelGain(levels, derived.talking[i] ?? []);
      const next = applyAutoLevel(now, { [avatarId]: gain });
      if (next !== now) setDoc(history.current!.amend(next, since));
    }
  }, [doc, data.caches, derived, preview, editable]);

  // ---- gestures: drag to move, edges to resize; one undo step on release ----
  const live = useRef({ view, playhead, marks, doc });
  live.current = { view, playhead, marks, doc };
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const g = gesture.current;
      if (!g) return;
      const { view: v, playhead: ph, marks: mk } = live.current;
      if (!g.moved && Math.abs(e.clientX - g.x0) < 3) return;
      g.moved = true;
      const dx = (e.clientX - g.x0) / v.pxPerFrame;
      const targets = e.altKey ? [] : snapTargets(g.base, g.ref, [ph, mk.in, mk.out]);
      const at = (f: number) => e.altKey ? Math.round(f) : snap(f, targets, v.pxPerFrame);
      let next: Episode;
      if (g.mode === 'move') {
        let start = at(g.span.start + dx);
        // a range also snaps by its end when its start found nothing
        if (isRange(g.ref.kind) && !e.altKey && start === Math.round(g.span.start + dx)) {
          const end = at(g.span.end + dx);
          if (end !== Math.round(g.span.end + dx)) start = end - (g.span.end - g.span.start);
        }
        next = moveItem(g.base, g.ref, start - g.span.start);
      } else next = resizeItem(g.base, g.ref, g.mode, at(g.span[g.mode] + dx));
      g.result = next;
      setPreview(next);
    };
    const up = () => {
      const g = gesture.current;
      if (!g) return;
      gesture.current = null;
      if (g.moved && g.result) commit(g.result); else setPreview(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
  }, [commit]);

  const interact: Interact = {
    editable,
    select: setSelection,
    itemDown(e: ReactPointerEvent, ref: ItemRef, mode: GestureMode) {
      setSelection(ref);
      setMenu(null);
      if (!editable) return;
      const span = itemSpan(doc, ref);
      if (!span) return;
      e.preventDefault();
      gesture.current = { ref, mode, x0: e.clientX, base: doc, span, moved: false, result: null };
    },
    itemMenu(e: ReactMouseEvent, ref: ItemRef) {
      setSelection(ref);
      const span = itemSpan(doc, ref);
      const canSplit = !!span && isRange(ref.kind) && playhead > span.start && playhead < span.end;
      setMenu({ x: e.clientX, y: e.clientY, items: [
        { label: 'Copy', run: () => { copy(ref); } },
        { label: 'Cut', disabled: !editable, run: () => cut(ref) },
        { label: 'Duplicate', disabled: !editable, run: () => duplicate(ref) },
        { label: 'Delete', disabled: !editable, run: () => remove(ref) },
        { label: 'Split at playhead', disabled: !editable || !canSplit, run: () => split(ref) },
      ] });
    },
    laneDouble(row: LaneRow, frame: number) {
      const kind = ADD_FOR[row.group];
      if (kind) add(kind, { avatarId: row.avatarId, lane: row.lane }, frame);
    },
    laneMenu(e: ReactMouseEvent, row: LaneRow, frame: number) {
      const where = { avatarId: row.avatarId, lane: row.lane };
      const noAvatar = !row.avatarId && !targetAvatar;
      const owner = row.avatarId;
      setMenu({ x: e.clientX, y: e.clientY, items: [
        { label: 'Paste here', disabled: !editable || !clipboard, run: () => paste(frame, { avatarId: row.avatarId, lane: row.group === 'overlays' ? row.lane : undefined }) },
        { label: 'Motion', disabled: !editable || noAvatar, run: () => add('motion', where, frame) },
        { label: 'Expression range', disabled: !editable || noAvatar, run: () => add('expression', where, frame) },
        { label: 'Pose switch to the next Pose', disabled: !editable || noAvatar, run: () => add('pose', where, frame) },
        { label: 'Mute-mouth range', disabled: !editable || noAvatar, run: () => add('mute', where, frame) },
        { label: 'Overlay', disabled: !editable || !visualMedia.length, run: () => add('overlay', where, frame) },
        { label: 'Background', disabled: !editable || !visualMedia.length, run: () => add('background', where, frame) },
        // the destructive entry last, set apart, so one slip doesn't remove the Avatar (#108)
        ...(owner ? [{ label: `Remove ${names[owner] ?? 'Avatar'}`, disabled: !editable, danger: true, run: () => removeAvatarById(owner) }] : []),
      ] });
    },
    laneDrop(e: ReactDragEvent, row: LaneRow, frame: number) {
      const item = readDrop(e);
      if (!item && e.dataTransfer.files.length) { void dropFiles(Array.from(e.dataTransfer.files), row, frame); return; }
      if (!item) return;
      dropItem(item, row, frame);
    },
  };
  function dropItem(item: PaletteItem, row: LaneRow, frame: number) {
    if (!LANES_FOR[item.kind].includes(row.group)) {
      const lanes = LANES_FOR[item.kind].map(g => GROUPS.find(x => x.kind === g)!.label).join(' or ');
      setHint(`${ITEM_LABEL[item.kind]} go on the ${lanes} lane${LANES_FOR[item.kind].length > 1 ? 's' : ''}.`);
      return;
    }
    if (item.kind === 'pose' && row.avatarId !== item.avatarId) { setHint(`That Pose belongs to ${names[item.avatarId]}: drop it on their Pose lane.`); return; }
    const where = { avatarId: row.avatarId, lane: row.lane };
    if (item.kind === 'media') add(row.group === 'background' ? 'background' : 'overlay', where, frame, item.value);
    else if (item.kind === 'mute') add('mute', where, frame);
    else add(item.kind, where, frame, item.value);
  }
  /** Enter on a palette entry: adds it at the playhead, for the target Avatar (a Pose: its own Avatar). */
  function addFromPalette(item: PaletteItem, as: 'overlay' | 'background') {
    if (item.kind === 'media') add(as, {}, playhead, item.value);
    else if (item.kind === 'pose') add('pose', { avatarId: item.avatarId }, playhead, item.value);
    else if (item.kind === 'motion') add('motion', {}, playhead, item.value);
    else add(item.kind, {}, playhead, item.kind === 'expression' ? item.value : undefined, ioRange(playhead));
  }
  const remove = (ref: ItemRef) => { if (!editable) return; commit(deleteItem(doc, ref)); setSelection(null); };
  const split = (ref: ItemRef) => {
    if (!editable) return;
    const { episode: next, created } = splitItem(doc, ref, playhead);
    if (!created) { setHint('The playhead is not inside that range.'); return; }
    commit(next);
  };
  // ---- copy, cut, paste, duplicate (#69): the clipboard lives in the editor; each edit is one undo step ----
  const [clipboard, setClipboard] = useState<Copied | null>(null);
  const copy = (ref: ItemRef) => { const c = copyItem(doc, ref); if (c) setClipboard(c); return c; };
  const cut = (ref: ItemRef) => { if (!editable) { setHint('This tab is read-only.'); return; } if (copy(ref)) remove(ref); };
  /** Pastes at `frame`: per-Avatar items on the given Avatar (else the target Avatar), Overlays on their lane. */
  const paste = (frame: number, where: PasteWhere = {}) => {
    if (!editable) { setHint('This tab is read-only.'); return; }
    if (!clipboard) { setHint('Copy an item first (Ctrl+C).'); return; }
    const avatarId = where.avatarId ?? targetAvatar?.id ?? null;
    apply(pasteItem(doc, clipboard, frame, { avatarId, lane: where.lane }));
  };
  const duplicate = (ref: ItemRef) => {
    if (!editable) { setHint('This tab is read-only.'); return; }
    apply(duplicateItem(doc, ref));
  };

  // ---- shortcuts (spec §8) ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const place = keyPlace(t);
      const typing = place === 'typing';
      const k = e.key.toLowerCase();
      const action = clipboardAction(e, place);
      // with no item to act on, Ctrl+C, X, V and D stay the browser's (copying page text, say)
      if (action && (action === 'paste' ? clipboard : selection)) {
        e.preventDefault();
        if (action === 'copy') copy(selection!);
        else if (action === 'cut') cut(selection!);
        else if (action === 'duplicate') duplicate(selection!);
        else paste(playhead);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.altKey || typing) return;
        if (k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
        else if (k === 'y') { e.preventDefault(); redo(); }
        else if (k === 's') { e.preventDefault(); void save(); }
        else if (k === 'l') { e.preventDefault(); setLoop(l => !l); }
        return;   // other Ctrl/Meta combinations are the browser's
      }
      if (e.altKey || typing) return;
      // a header menu or popup form keeps its keys: a name typed there never runs a shortcut (#64);
      // Escape still closes the timeline's context menu
      if (place === 'popup' && !(e.key === 'Escape' && menu)) return;
      // a focused checkbox, slider or select keeps the keys it uses (Space toggles, arrows step) (#105)
      if (place === 'control' && t && controlKeepsKey(t as HTMLInputElement, e.key)) return;
      const step = e.shiftKey ? FPS : 1;
      const range = ioRange(playhead);
      let handled = true;
      switch (e.key) {
        case ' ': if (t?.tagName === 'BUTTON') { handled = false; break; } setRate(r => r ? 0 : 1); break;
        case 'j': case 'J': shuttle(-1); break;
        case 'k': case 'K': setRate(0); break;
        case 'l': case 'L': shuttle(1); break;
        case 'ArrowLeft': seek(playhead - step); break;
        case 'ArrowRight': seek(playhead + step); break;
        case 'ArrowUp': seek(stepEditPoint(points, playhead, -1)); break;
        case 'ArrowDown': seek(stepEditPoint(points, playhead, 1)); break;
        case 'Home': seek(0); break;
        case 'End': seek(length); break;
        case 'i': case 'I': setMarks(m => ({ ...m, in: playhead })); break;
        case 'o': case 'O': setMarks(m => ({ ...m, out: playhead })); break;
        case 'Escape': if (menu) setMenu(null); else if (marks.in !== null || marks.out !== null) setMarks({ in: null, out: null }); else setSelection(null); break;
        // Tab moves the focus as usual (#77); [ and ] switch the target Avatar
        case ']': nextTarget(1); break;
        case '[': nextTarget(-1); break;
        case 'm': case 'M': add('motion', {}, playhead); break;
        case 'e': case 'E': add('expression', {}, playhead, undefined, range); break;
        case 'u': case 'U': add('mute', {}, playhead, undefined, range); break;
        case 'p': case 'P': add('pose', {}, playhead); break;
        case 's': case 'S': if (selection) split(selection); break;
        case 'Delete': case 'Backspace': if (selection) remove(selection); break;
        case '=': case '+': setView(zoomAround(view, ZOOM_STEP, playhead, length)); break;
        case '-': case '_': setView(zoomAround(view, 1 / ZOOM_STEP, playhead, length)); break;
        case '\\': setFitted(true); setViewRaw(fitView(length, width)); break;
        default:
          if (/^[1-9]$/.test(e.key) && Number(e.key) <= MOTION_KINDS.length) {
            const kind = Number(e.key) - 1;
            setMotionKind(kind);
            // retypes the selected Motion, unless the playhead moved away since it was selected (#74)
            const m = selection?.kind === 'motion' ? doc.avatars.find(a => a.id === selection.avatarId)?.motions.find(x => x.id === selection.id) : undefined;
            if (m && editable && (!movedSinceSelect.current || m.at === playhead)) commit(updateItem(doc, selection!, { motion: MOTION_KINDS[kind] }));
          } else handled = false;
      }
      if (handled) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const onWheel = useCallback((e: WheelEvent, x: number) => {
    e.preventDefault();
    if (e.ctrlKey) { setView(zoomAround(view, e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, xToFrame(view, x), length)); return; }
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    setView({ ...view, start: view.start + delta / view.pxPerFrame });
  }, [view, length, setView]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => { if (!(e.target as Element).closest?.('.context-menu')) setMenu(null); };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [menu]);

  const tracks: OverviewTrack[] = useMemo(() => episode.avatars.map((a, i) => ({ color: avatarColor(i), talking: derived.talking[i] ?? new Uint8Array(), ticks: itemTicks(a) })), [episode, derived]);
  const toggle = (g: GroupKind) => setCollapsed(c => { const n = new Set(c); if (n.has(g)) n.delete(g); else n.add(g); return n; });
  const status = saveStatus({ save: saveState, dirty, autosavedAt, autosaveError });

  return <div className="episode-page">
    <header className="episode-bar">
      <Link href="/">← Home</Link>
      <h1>{id}</h1>
      <span className="muted" title={`Frame size · length in ${TIMECODE_HELP}`}>{episode.width}×{episode.height} · {timecode(length)}</span>
      <span className="spacer" />
      <button type="button" onClick={() => setAddOpen(true)} disabled={!editable} data-testid="add-avatar"
        title={editable ? 'Add an Avatar: a Character, its Pose and its recording' : 'This tab is read-only.'}>Add Avatar…</button>
      <LayoutMenu episode={episode} editable={editable} commit={commit} builtIns={() => builtInPresets(episode, player?.avatarRects() ?? [])} />
      <RenderMenu episodeId={id} episode={doc} marks={marks} editable={editable} token={() => lockRef.current.token()} />
      <span className={`save-status${status.error ? ' error' : ''}`} data-testid="save-status" role={status.error ? 'alert' : undefined} title={status.error ? status.text : undefined}>{status.text}</span>
      <button type="button" onClick={undo} disabled={!editable || !history.current.canUndo} aria-label="Undo" title="Undo (Ctrl+Z)">↶</button>
      <button type="button" onClick={redo} disabled={!editable || !history.current.canRedo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">↷</button>
      <button type="button" className="primary" onClick={() => void save()} disabled={!editable || !dirty}>Save</button>
    </header>
    {lock.state === 'readonly' && <div className="banner" role="alert" data-testid="episode-lock">
      This tab is read-only: the Episode is open in another tab, or its lock could not be taken.
      <button type="button" onClick={() => void lock.takeOver()}>Open in this tab; take over</button>
    </div>}
    {offerAutosave && editable && <div className="banner" data-testid="autosave-offer">
      An autosave newer than the saved Episode exists.
      <button type="button" onClick={() => void restoreAutosave()}>Restore it</button>
      <button type="button" onClick={() => setOfferAutosave(false)}>Keep the saved Episode</button>
    </div>}
    <Palette episode={episode} data={data} names={names} editable={editable} onAdd={addFromPalette}
      onImport={files => void importFiles(files)} onRemoveMedia={removeMediaKey} uploads={uploads} />
    <section className="preview-area" aria-label="Preview">
      <div className="stage" style={{ aspectRatio: `${episode.width} / ${episode.height}` }} data-testid="stage">
        <canvas ref={setCanvas} className="preview-canvas" data-testid="preview-canvas" />
        {rate === 0 && <StageOverlay episode={episode} player={player} frame={playhead} editable={editable} target={target} onTarget={setTarget} commit={commit} names={names}
          selectedClip={selection?.kind === 'overlay' ? selection.id : null} />}
        <span className="stage-time">{timecode(playhead)}</span>
        {previewStatus.simulating && <span className="stage-hint" data-testid="simulating">Simulating…</span>}
        {previewStatus.dropping && <span className="stage-hint warn" data-testid="dropping">dropping frames</span>}
        {previewStatus.error && <p className="stage-error" role="alert">{previewStatus.error}</p>}
      </div>
    </section>
    <div className="transport" role="toolbar" aria-label="Transport">
      <button type="button" aria-label={rate ? 'Pause' : 'Play'} onClick={() => setRate(r => r ? 0 : 1)}>{rate ? '❚❚' : '▶︎'}</button>
      <output className="timecode" data-testid="timecode" title={TIMECODE_HELP}>{timecode(playhead)}</output>
      <span className="muted">/ {timecode(length)}</span>
      {rate !== 0 && rate !== 1 && <span className="badge" data-testid="rate">{rate > 0 ? '' : '◀ '}{Math.abs(rate)}×</span>}
      <button type="button" aria-pressed={loop} aria-label="Loop" title="Loop (Ctrl+L)" className={loop ? 'on' : ''} onClick={() => setLoop(l => !l)}>⟲</button>
      {(marks.in !== null || marks.out !== null) && <span className="muted small" data-testid="marks">in {marks.in === null ? '—' : timecode(marks.in)} · out {marks.out === null ? '—' : timecode(marks.out)}</span>}
      <ShortMenu episodeId={id} episode={doc} marks={marks} />
      <button type="button" className="target" onClick={() => nextTarget(1)} disabled={doc.avatars.length < 2} title="Next target Avatar for new items (] next, [ previous)">
        target: <b style={{ color: avatarColor(target) }}>{targetAvatar ? names[targetAvatar.id] : 'none'}</b></button>
      <span className="muted small" title={`1–${Math.min(9, MOTION_KINDS.length)} pick the next Motion: ${MOTION_KINDS.slice(0, 9).map((k, i) => `${i + 1} ${k}`).join(', ')}. They also retype a selected Motion, unless the playhead moved since it was selected.`}>next Motion: <b>{MOTION_KINDS[motionKind]}</b></span>
      <span className="zoom">
        <button type="button" aria-label="Zoom out" onClick={() => setView(zoomAround(view, 1 / ZOOM_STEP, playhead, length))}>−</button>
        <button type="button" aria-label="Fit Episode" onClick={() => { setFitted(true); setViewRaw(fitView(length, width)); }}>fit</button>
        <button type="button" aria-label="Zoom in" onClick={() => setView(zoomAround(view, ZOOM_STEP, playhead, length))}>+</button>
      </span>
    </div>
    <main className="timeline-area" ref={setMain}>
      <div style={{ marginLeft: HEADER_WIDTH }}>
        <Overview tracks={tracks} length={length} width={width} view={view} playhead={playhead} onScroll={start => setView({ ...view, start })} onSeek={seek} />
      </div>
      <Timeline data={data} episode={episode} derived={derived} view={view} playhead={playhead} marks={marks} collapsed={collapsed} names={names}
        selection={selection} interact={interact} onToggle={toggle} onSeek={seek} onWheel={onWheel} />
      {doc.avatars.length === 0 && <div className="empty-cta" data-testid="empty-cta">
        <p>Add an Avatar to start: a Character, a Pose and its recording.</p>
        <button type="button" className="primary" disabled={!editable} onClick={() => setAddOpen(true)}>Add Avatar…</button>
      </div>}
    </main>
    <Inspector episode={episode} data={data} derived={derived} names={names} selection={selection} targetId={targetAvatar?.id ?? null} editable={editable}
      commit={commit} preview={setPreview} hint={setHint} onDelete={remove}
      onRemoveAvatar={removeAvatarById} onReplaceRecording={replaceRecording} importAudio={upload} />
    {addOpen && <AddAvatarDialog episode={doc} importAudio={upload} onAdd={addAvatarFrom} onClose={() => setAddOpen(false)} />}
    {menu && <div className="context-menu" role="menu" ref={menuRef} style={{ left: menu.x, top: menu.y }} data-testid="context-menu">
      {menu.items.map((item, i) => <Fragment key={item.label}>
        {item.danger && i > 0 && !menu.items[i - 1].danger && <div className="menu-separator" role="separator" />}
        <button type="button" role="menuitem" className={item.danger ? 'danger' : undefined} disabled={item.disabled} onClick={() => { setMenu(null); item.run(); }}>{item.label}</button>
      </Fragment>)}
    </div>}
    {hintText && <div className="hint" role="status" data-testid="hint">{hintText}</div>}
  </div>;
}

// The preview's React side: the Preview and its audio for one Episode page, the built Poses'
// rigs (reloaded when a Pose is rebuilt), and the panel's pixel size.
import { useEffect, useRef, useState } from 'react';
import type { Episode } from '../episode/types';
import { forgetPoseJson } from '../engine/poseInstance.js';
import { parseRig } from '../rig/validate';
import type { PoseSource } from '../scene/sim';
import type { EpisodeData } from '../timeline/data';
import { PreviewAudio } from './audio';
import { Preview, type Align, type PreviewStatus } from './preview';

const e = encodeURIComponent;
const poseUrl = (c: string, p: string) => `/files/library/${e(c)}/poses/${e(p)}/`;

export function usePreview(canvas: HTMLCanvasElement | null, data: EpisodeData, episode: Episode) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [audio, setAudio] = useState<PreviewAudio | null>(null);
  const [status, setStatus] = useState<PreviewStatus>({ simulating: false, dropping: false, error: null });
  useEffect(() => {
    if (!canvas) return;
    let p: Preview;
    try { p = new Preview(canvas, setStatus); } catch (err) { setStatus(s => ({ ...s, error: `The preview needs WebGL2: ${err instanceof Error ? err.message : err}` })); return; }
    const a = new PreviewAudio();
    setPreview(p); setAudio(a);
    return () => { p.destroy(); a.close(); setPreview(null); setAudio(null); };
  }, [canvas]);

  // the rig of every built Pose of the Episode's Characters, refetched when a Pose is rebuilt
  const [poses, setPoses] = useState<{ rigs: Record<string, PoseSource>; versions: Record<string, number> } | null>(null);
  const versionsSeen = useRef<Record<string, number>>({});
  useEffect(() => {
    let active = true;
    const versions = data.poseVersions ?? {};
    void (async () => {
      const rigs: Record<string, PoseSource> = {};
      await Promise.all(Object.values(data.characters).flatMap(c => !c ? [] : c.poses.filter(p => c.poseStatus[p.id]?.built).map(async p => {
        const key = `${c.id}/${p.id}`;
        try {
          const r = await fetch(`${poseUrl(c.id, p.id)}rig.json`, { cache: 'no-store' });
          if (r.ok) rigs[key] = { rig: parseRig(await r.json()), sprites: (c.poseStatus[p.id]?.sprites.length ?? 0) > 0 };
        } catch { /* an unreadable Pose is left out, like an unbuilt one */ }
      })));
      if (active) setPoses({ rigs, versions });
    })();
    return () => { active = false; };
  }, [data.characters, data.poseVersions]);

  useEffect(() => {
    if (!preview || !poses) return;
    const reloads = new Set(Object.keys(poses.versions).filter(k => poses.versions[k] !== versionsSeen.current[k]));
    versionsSeen.current = poses.versions;
    for (const key of reloads) { const [c, p] = key.split('/'); forgetPoseJson(`${poseUrl(c, p)}built/`); }
    const align: Record<string, Align> = {};
    const characterPoses: Record<string, string[]> = {};
    for (const c of Object.values(data.characters)) {
      if (!c) continue;
      characterPoses[c.id] = c.poses.map(p => p.id);
      for (const p of c.poses) align[`${c.id}/${p.id}`] = p.align;
    }
    preview.setSource({
      episodeId: data.id, episode, caches: data.caches, poses: poses.rigs, characterPoses, align,
      asset: (c, p) => (name, build) => `${poseUrl(c, p)}built/${name}${build === undefined ? '' : `?b=${build}`}`,
    }, reloads);
  }, [preview, poses, episode, data.caches, data.characters, data.id]);

  useEffect(() => { audio?.setTracks(data.id, episode); }, [audio, episode, data.id]);

  // the panel's pixel size (DPR-aware)
  useEffect(() => {
    if (!canvas || !preview) return;
    const fit = () => {
      const dpr = window.devicePixelRatio || 1;
      preview.resize(canvas.clientWidth * dpr, canvas.clientHeight * dpr);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [canvas, preview]);

  return { preview, audio, status };
}

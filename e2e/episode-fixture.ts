// Seeds an Episode with two Avatars, synthetic speaker caches and every kind of item, for the
// Episode editor specs (run against the isolated Workspace).
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isolatedWorkspace } from '../playwright.config';
import { createEpisode } from '../src/episode/create';
import type { Avatar, Episode } from '../src/episode/types';
import { cacheFile } from '../src/media/cache-files';

export const W = isolatedWorkspace;
export const sample = path.resolve('samples/miko-qipao');
export const json = (file: string, value: unknown) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)); };
export const LENGTH = 1800;
// who talks when (frames)
const TALK = { aaaa: [[0, 300], [600, 900], [1200, 1500]], bbbb: [[300, 600], [900, 1200], [1500, 1700]] } as const;
const talks = (sha: keyof typeof TALK, f: number) => TALK[sha].some(([a, b]) => f >= a && f < b);

function writeCaches(dir: string, sha: keyof typeof TALK, frames: number, loudDb: number) {
  json(path.join(dir, cacheFile(sha, 'loudness')), { fps: 30, db: Array.from({ length: frames }, (_, f) => talks(sha, f) ? loudDb : -75) });
  const levels = [100, 20, 4, 1].map(perSecond => {
    const n = Math.ceil(frames / 30 * perSecond), minMax: number[] = [];
    for (let b = 0; b < n; b++) {
      const f = Math.floor(b / perSecond * 30);
      const q = Math.round(127 * (talks(sha, f) ? 0.3 + 0.6 * Math.abs(Math.sin(b * 0.37)) : 0.03));
      minMax.push(-q, q);
    }
    return { perSecond, minMax };
  });
  json(path.join(dir, cacheFile(sha, 'peaks')), { levels });
  const mouthCues: { start: number; end: number; value: string }[] = [];
  const shapes = ['B', 'C', 'D', 'E', 'F', 'C'];
  for (let t = 0; t < frames / 30; t += 0.1) mouthCues.push({ start: +t.toFixed(2), end: +(t + 0.1).toFixed(2), value: talks(sha, Math.floor(t * 30)) ? shapes[Math.round(t * 10) % shapes.length] : 'X' });
  json(path.join(dir, cacheFile(sha, 'lipsync')), { rhubarb: '1.14.0', duration: frames / 30, mouthCues });
}

export const avatar = (id: string, characterId: string, media: string, o: Partial<Avatar>): Avatar => ({ id, characterId, initialPoseId: 'standing', seed: 1, idleMotions: true, listeningReactions: true,
  speaker: { media, volumeDb: 0 }, layout: { x: 640, y: 1080, scale: 1, flip: false }, motions: [], expressions: [], poseSwitches: [], muteMouth: [], ...o });

export function seedEpisode(episodeId = 'tl-demo', loudDb = -20): Episode {
  for (const [id, name] of [['tl-nur', 'Nur'], ['tl-sam', 'Sam']]) {
    const C = path.join(W, 'library/characters', id);
    rmSync(C, { recursive: true, force: true });
    for (const pose of ['standing', 'leaning']) for (const f of ['rig.json', 'built']) cpSync(path.join(sample, f), path.join(C, 'poses', pose, f), { recursive: true });
    json(path.join(C, 'character.json'), { name, poses: [{ id: 'standing', name: 'Standing', align: { anchor: [0, 0], scale: 1 } }, { id: 'leaning', name: 'Leaning', align: { anchor: [0, 0], scale: 1 } }] });
  }
  const dir = path.join(W, 'episodes', episodeId);
  rmSync(dir, { recursive: true, force: true });
  const ep = createEpisode('landscape');
  ep.media = {
    a1: { file: 'media/nur.wav', kind: 'audio', sha256: 'aaaa', durationFrames: LENGTH },
    a2: { file: 'media/sam.wav', kind: 'audio', sha256: 'bbbb', durationFrames: 1700 },
    i1: { file: 'media/logo.png', kind: 'image', sha256: 'cccc', durationFrames: 0, width: 400, height: 200 },
    i2: { file: 'media/studio.png', kind: 'image', sha256: 'dddd', durationFrames: 0, width: 1920, height: 1080 },
  };
  ep.avatars = [
    avatar('host', 'tl-nur', 'a1', {
      motions: [{ id: 'm1', at: 90, motion: 'nod' }, { id: 'm2', at: 700, motion: 'greet' }],
      expressions: [{ id: 'x1', start: 200, end: 500, expr: 'smile', fadeInFrames: 30, fadeOutFrames: 30, intensity: 1 }],
      poseSwitches: [{ id: 's1', at: 600, poseId: 'leaning', transition: 'cut', fadeFrames: 0 }, { id: 's2', at: 1200, poseId: 'standing', transition: 'crossfade', fadeFrames: 15 }],
      muteMouth: [{ id: 'r1', start: 650, end: 800 }],
    }),
    avatar('guest', 'tl-sam', 'a2', {
      motions: [{ id: 'm3', at: 400, motion: 'tilt' }],
      expressions: [{ id: 'x2', start: 1000, end: 1300, expr: 'surprise', fadeInFrames: 30, fadeOutFrames: 30, intensity: 1 }],
      poseSwitches: [{ id: 's3', at: 900, poseId: 'ghost', transition: 'cut', fadeFrames: 0 }],
    }),
  ];
  ep.overlays = [[{ id: 'o1', media: 'i1', start: 100, end: 400, sourceIn: 0, loop: false, placement: 'above', box: { x: 40, y: 40, w: 400, h: 200 } }],
    [{ id: 'o2', media: 'i1', start: 500, end: 800, sourceIn: 0, loop: false, placement: 'cutaway' }]];
  ep.background = [{ id: 'b1', media: 'i2', start: 0, end: LENGTH, sourceIn: 0, loop: false }];
  json(path.join(dir, 'episode.json'), ep);
  writeCaches(dir, 'aaaa', LENGTH, loudDb);
  writeCaches(dir, 'bbbb', 1700, loudDb);
  return ep;
}


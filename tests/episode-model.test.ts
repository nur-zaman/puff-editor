import { mkdtempSync, readFileSync, writeFileSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { createEpisode } from '../src/episode/create';
import { episodeLength, fitExpression, normalizeMuteMouth, secondsToFrames } from '../src/episode/edits';
import { EpisodeHistory } from '../src/episode/history';
import { episodeIds, newId } from '../src/episode/ids';
import { migrateEpisode } from '../src/episode/migrate';
import type { Avatar, Episode, ExpressionRange } from '../src/episode/types';
import { validateEpisode } from '../src/episode/validate';
import { readEpisodeFolder, saveEpisodeFolder } from '../src/server/episode-files';

function avatar(id: string, media: string): Avatar {
  return {
    id, characterId: 'nur', initialPoseId: 'standing', seed: 12345, idleMotions: true, listeningReactions: true,
    speaker: { media, volumeDb: 0 }, layout: { x: 0, y: 0, scale: 1, flip: false },
    motions: [{ id: `${id}m`, at: -5, motion: 'nod' }],
    expressions: [{ id: `${id}e`, start: 90, end: 300, expr: 'smile', fadeInFrames: 8, fadeOutFrames: 8, intensity: 1 }],
    poseSwitches: [{ id: `${id}p`, at: 1800, poseId: 'sitting', transition: 'crossfade', fadeFrames: 15 }],
    muteMouth: [{ id: `${id}u`, start: 10, end: 20 }],
  };
}
function sample(): Episode {
  const e = createEpisode();
  return {
    ...e,
    media: {
      m1: { file: 'media/nur.wav', kind: 'audio', sha256: 'a', durationFrames: 54000 },
      m2: { file: 'media/friend.wav', kind: 'audio', sha256: 'b', durationFrames: 53990 },
      m3: { file: 'media/intro.mov', kind: 'video', sha256: 'c', durationFrames: 300, width: 1920, height: 1080 },
    },
    avatars: [avatar('a1', 'm1'), avatar('a2', 'm2')],
    background: [{ id: 'b1', media: 'm3', start: 0, end: 900, sourceIn: 0, loop: true }],
    overlays: [[{ id: 'o1', media: 'm3', start: 30, end: 60, sourceIn: 0, loop: false, placement: 'above', box: { x: 10, y: 10, w: 400, h: 225 } }], []],
  };
}

describe('schema v1', () => {
  test('a full example validates; a new Episode validates', () => {
    expect(validateEpisode(sample())).toEqual([]);
    expect(validateEpisode(createEpisode('short'))).toEqual([]);
    expect(createEpisode('short')).toMatchObject({ width: 1080, height: 1920 });
  });
  test('errors name the path', () => {
    const bad = structuredClone(sample());
    bad.avatars[0].speaker.media = 'm3';
    bad.avatars[1].muteMouth = [{ id: 'x', start: 0, end: 10 }, { id: 'y', start: 10, end: 20 }];
    bad.avatars[1].expressions.push({ id: 'z', start: 100, end: 120, expr: 'shy', fadeInFrames: 0, fadeOutFrames: 0, intensity: 2 });
    bad.overlays[0][0].box = undefined;
    const errors = validateEpisode(bad).join('\n');
    expect(errors).toContain('avatars[0].speaker.media');
    expect(errors).toContain('avatars[1].muteMouth');
    expect(errors).toContain('avatars[1].expressions');
    expect(errors).toContain('intensity');
    expect(errors).toContain('overlays[0][0].box');
  });
  test('length is the longest Speaker track; seconds round up to frames', () => {
    expect(episodeLength(sample())).toBe(54000);
    expect(episodeLength(createEpisode())).toBe(0);
    expect(secondsToFrames(1800)).toBe(54000);
    expect(secondsToFrames(1.01)).toBe(31);
    expect(secondsToFrames(0.1 * 3)).toBe(9);
  });
  test('ids are short, random and unique within the file', () => {
    const taken = episodeIds(sample());
    expect(taken.has('a1u')).toBe(true);
    let n = 0;
    const id = newId(taken, () => [0, 0, 0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5][n++]);
    expect(id).toBe('0'.repeat(8));
    expect(newId(['00000000'], (() => { let k = 0; return () => (k++ < 8 ? 0 : 0.99); })())).toBe('z'.repeat(8));
  });
});

describe('migrations', () => {
  test('chained migrate_N→N+1 run in order', () => {
    const migrations = { 1: (d: Record<string, unknown>) => ({ ...d, a: 1 }), 2: (d: Record<string, unknown>) => ({ ...d, b: (d.a as number) + 1 }) };
    const out = migrateEpisode({ schemaVersion: 1 }, 3, migrations);
    expect(out).toEqual({ doc: { schemaVersion: 3, a: 1, b: 2 }, fromVersion: 1, readOnly: false });
  });
  test('a newer schemaVersion opens read-only and untouched', () => {
    const raw = { schemaVersion: 9, x: 1 };
    expect(migrateEpisode(raw)).toEqual({ doc: raw, fromVersion: 9, readOnly: true });
  });
  test('a missing migration is an error', () => {
    expect(() => migrateEpisode({ schemaVersion: 1 }, 2, {})).toThrow(/No migration/);
  });
});

describe('commit rules', () => {
  test('Mute-mouth ranges stay sorted, and overlapping or touching ones merge', () => {
    expect(normalizeMuteMouth([
      { id: 'c', start: 50, end: 60 }, { id: 'a', start: 0, end: 10 }, { id: 'b', start: 10, end: 20 },
      { id: 'd', start: 55, end: 70 }, { id: 'e', start: 80, end: 80 },
    ])).toEqual([{ id: 'a', start: 0, end: 20 }, { id: 'c', start: 50, end: 70 }]);
  });
  test('Expression ranges never overlap: a range is clamped to its free gap', () => {
    const r = (id: string, start: number, end: number): ExpressionRange => ({ id, start, end, expr: 'smile', fadeInFrames: 8, fadeOutFrames: 8, intensity: 1 });
    const others = [r('a', 0, 100), r('b', 200, 300)];
    expect(fitExpression(others, r('n', 120, 260))).toMatchObject({ start: 120, end: 200 });
    expect(fitExpression(others, r('n', 50, 150))).toBeNull();
    expect(fitExpression(others, r('a', 50, 150))).toMatchObject({ start: 50, end: 150 });   // moving itself
    expect(fitExpression(others, r('n', 100, 150))).toMatchObject({ start: 100, end: 150 }); // touching is fine
  });
});

describe('undo history', () => {
  test('one snapshot per commit; undo, redo; a new commit clears redo; documents are frozen', () => {
    const h = new EpisodeHistory(sample());
    const first = h.present;
    expect(Object.isFrozen(first.avatars[0].layout)).toBe(true);
    const second = h.commit({ ...first, behaviorOffsetFrames: 5 });
    expect(h.canUndo).toBe(true);
    expect(h.undo()).toBe(first);
    expect(h.redo()).toBe(second);
    h.undo();
    h.commit({ ...first, behaviorOffsetFrames: 9 });
    expect(h.canRedo).toBe(false);
    expect(h.commit(h.present)).toBe(h.present);
    expect(() => { (h.present as { fps: number }).fps = 1; }).toThrow();
  });
});

describe('episode files', () => {
  const folder = () => mkdtempSync(join(tmpdir(), 'puff-ep-'));
  test('save writes atomically, drops the autosave, and reads back', async () => {
    const dir = folder();
    await saveEpisodeFolder(dir, sample(), { kind: 'autosave' });
    expect(existsSync(join(dir, 'episode.autosave.json'))).toBe(true);
    await saveEpisodeFolder(dir, sample());
    expect(existsSync(join(dir, 'episode.autosave.json'))).toBe(false);
    const opened = await readEpisodeFolder(dir);
    expect(opened).toMatchObject({ readOnly: false, fromVersion: 1, autosaveNewer: false, errors: [] });
    expect(opened.episode).toEqual(sample());
  });
  test('an autosave newer than the file is reported', async () => {
    const dir = folder();
    await saveEpisodeFolder(dir, sample());
    utimesSync(join(dir, 'episode.json'), 1000, 1000);
    await saveEpisodeFolder(dir, { ...sample(), behaviorOffsetFrames: 3 }, { kind: 'autosave' });
    expect((await readEpisodeFolder(dir)).autosaveNewer).toBe(true);
  });
  test('an invalid Episode is never written', async () => {
    const dir = folder();
    await expect(saveEpisodeFolder(dir, { ...sample(), fps: 25 })).rejects.toThrow(/fps/);
    expect(existsSync(join(dir, 'episode.json'))).toBe(false);
  });
  test('a newer file opens read-only and refuses saves', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'episode.json'), JSON.stringify({ ...sample(), schemaVersion: 2 }));
    expect((await readEpisodeFolder(dir)).readOnly).toBe(true);
    await expect(saveEpisodeFolder(dir, sample())).rejects.toThrow(/read-only/);
    expect(JSON.parse(readFileSync(join(dir, 'episode.json'), 'utf8')).schemaVersion).toBe(2);
  });
  // schemaVersion 0 stands in for an older file: it exercises the onDisk < current branch of save
  test('the first upgraded save keeps a .bak of the old file', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'episode.json'), JSON.stringify({ ...sample(), schemaVersion: 0 }));
    await saveEpisodeFolder(dir, sample());
    expect(JSON.parse(readFileSync(join(dir, 'episode.json.bak'), 'utf8')).schemaVersion).toBe(0);
    await saveEpisodeFolder(dir, sample());
    expect(JSON.parse(readFileSync(join(dir, 'episode.json.bak'), 'utf8')).schemaVersion).toBe(0);
  });
});

describe('review follow-ups', () => {
  test('malformed range entries give errors, not crashes; duplicate ids are reported', () => {
    const bad = structuredClone(sample()) as unknown as { avatars: { muteMouth: unknown[]; expressions: unknown[] }[]; background: { id: string }[] };
    bad.avatars[0].muteMouth = [null, { id: 'q', start: 1, end: 2 }];
    bad.avatars[0].expressions.push(null);
    bad.background[0].id = 'a1';
    const errors = validateEpisode(bad).join('\n');
    expect(errors).toContain('muteMouth[0]');
    // the message names what already uses the id (#73)
    expect(errors).toContain('background[0].id: "a1" is already used by avatars[0]');
  });
  test('an id clashing with a media key or another item names both (#73)', () => {
    const bad = structuredClone(sample()) as unknown as { media: Record<string, unknown>; avatars: { id: string; motions: { id: string }[] }[] };
    const [key] = Object.keys(bad.media);
    bad.avatars[0].id = key;
    const errors = validateEpisode(bad);
    expect(errors).toContain(`avatars[0].id: "${key}" is already used by media "${key}"`);
    expect(errors.join('\n')).not.toMatch(/duplicate id/);
  });
  test('a corrupt episode.json is replaced by a valid save', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puff-ep-'));
    writeFileSync(join(dir, 'episode.json'), '{"schemaVer');
    await saveEpisodeFolder(dir, sample());
    expect(JSON.parse(readFileSync(join(dir, 'episode.json'), 'utf8'))).toEqual(sample());
  });
  test('an autosave identical to the saved file is not kept', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puff-ep-'));
    await saveEpisodeFolder(dir, sample());
    await saveEpisodeFolder(dir, sample(), { kind: 'autosave' });
    expect(existsSync(join(dir, 'episode.autosave.json'))).toBe(false);
  });
});

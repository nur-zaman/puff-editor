// Adding Avatars and importing Media (ADR 0008): the pure document changes, placement, the undo
// fold for auto-level, and which resources the Episode page still has to load.
import { describe, expect, it } from 'vitest';
import { applyAutoLevel } from '../src/audio/level';
import { addAvatar, addMedia, mediaUsers, removeAvatar, removeMedia, renameAvatar, replaceSpeaker, unusedAudio } from '../src/episode/avatars';
import { createEpisode } from '../src/episode/create';
import { EpisodeHistory } from '../src/episode/history';
import { episodeIds } from '../src/episode/ids';
import type { Episode, MediaEntry } from '../src/episode/types';
import { validateEpisode } from '../src/episode/validate';
import { avatarRect, placeNewAvatar } from '../src/scene/layout';
import { avatarNames, missingResources } from '../src/timeline/data';

const wav = (name: string, sha: string, frames = 900): MediaEntry => ({ file: `media/${name}`, kind: 'audio', sha256: sha, durationFrames: frames });
const png: MediaEntry = { file: 'media/logo.png', kind: 'image', sha256: 'img', durationFrames: 0, width: 400, height: 200 };
const layout = { x: 960, y: 1080, scale: 1, flip: false };
/** A deterministic random: the same sequence every time, so a clash would repeat. */
const seq = (...values: number[]) => { let i = 0; return () => values[i++ % values.length]; };

function withTwo(): Episode {
  let ep = createEpisode();
  const a = addAvatar(ep, { characterId: 'nur', poseId: 'standing', speaker: { entry: wav('nur.wav', 'aaaa') }, layout });
  if (a.error !== undefined) throw new Error(a.error);
  ep = a.episode;
  const b = addAvatar(ep, { characterId: 'sam', poseId: 'standing', speaker: { entry: wav('sam.wav', 'bbbb', 1200) }, layout: { ...layout, x: 400 }, name: 'Guest' });
  if (b.error !== undefined) throw new Error(b.error);
  return b.episode;
}

describe('ids', () => {
  it('never collide with media keys or other ids, even when the random repeats (the #73 case)', () => {
    let ep = createEpisode();
    const random = seq(0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9);
    ep = addMedia(ep, wav('host.wav', 'h'), random).episode;
    const r = addAvatar(ep, { characterId: 'c', poseId: 'p', speaker: { entry: wav('guest.wav', 'g') }, layout }, random);
    expect(r.error).toBeUndefined();
    const ids = [...Object.keys(r.episode.media), ...r.episode.avatars.map(a => a.id)];
    expect(new Set(ids).size).toBe(ids.length);
    expect(validateEpisode(r.episode)).toEqual([]);
    expect(episodeIds(r.episode).size).toBe(3);
  });
});

describe('addMedia and removeMedia', () => {
  it('records an import under a new key; the same file again keeps its key', () => {
    const first = addMedia(createEpisode(), png);
    expect(first.episode.media[first.key]).toEqual(png);
    const again = addMedia(first.episode, { ...png });
    expect(again.key).toBe(first.key);
    expect(again.episode).toBe(first.episode);
  });
  it('removes unused media (the file stays on disk) and refuses media in use, naming the user', () => {
    const ep = withTwo();
    const key = ep.avatars[0].speaker.media;
    const refused = removeMedia(ep, key, { [ep.avatars[0].id]: 'Nur' });
    expect(refused.error).toBe("nur.wav is in use: Nur's Speaker track.");
    expect(refused.episode).toBe(ep);
    const { episode: withImage, key: img } = addMedia(ep, png);
    const removed = removeMedia(withImage, img);
    expect(removed.error).toBeUndefined();
    expect(removed.episode.media[img]).toBeUndefined();
    const withClip = { ...withImage, background: [{ id: 'bg1', media: img, start: 0, end: 30, sourceIn: 0, loop: true }] };
    expect(mediaUsers(withClip, img)).toEqual(['1 Background clip']);
    expect(removeMedia(withClip, img).error).toMatch(/in use: 1 Background clip/);
  });
});

describe('addAvatar', () => {
  it('adds the Avatar and its imported recording as one document change, last (drawn on top)', () => {
    const ep = createEpisode();
    const r = addAvatar(ep, { characterId: 'nur', poseId: 'standing', speaker: { entry: wav('nur.wav', 'aaaa') }, layout, name: 'Host' });
    expect(r.error).toBeUndefined();
    const a = r.episode.avatars[0];
    expect(a).toMatchObject({ id: r.id, characterId: 'nur', initialPoseId: 'standing', name: 'Host', idleMotions: true, listeningReactions: true,
      speaker: { volumeDb: 0 }, layout, motions: [], expressions: [], poseSwitches: [], muteMouth: [] });
    expect(r.episode.media[a.speaker.media]).toEqual(wav('nur.wav', 'aaaa'));
    expect(Number.isInteger(a.seed)).toBe(true);
    expect(validateEpisode(r.episode)).toEqual([]);
    // one step: undo brings back the Episode with neither the Avatar nor its media
    const history = new EpisodeHistory(ep);
    history.commit(r.episode);
    expect(history.undo()).toEqual(ep);
  });
  it('uses media already imported, and refuses a recording another Avatar speaks with', () => {
    const ep = withTwo();
    expect(ep.avatars.map(a => a.name)).toEqual([undefined, 'Guest']);
    const taken = addAvatar(ep, { characterId: 'x', poseId: 'p', speaker: { key: ep.avatars[0].speaker.media }, layout });
    expect(taken.error).toMatch(/already .*Speaker track: each Avatar needs its own recording/);
    const { episode: more, key } = addMedia(ep, wav('third.wav', 'cccc'));
    expect(unusedAudio(more)).toEqual([key]);
    const ok = addAvatar(more, { characterId: 'x', poseId: 'p', speaker: { key }, layout });
    expect(ok.error).toBeUndefined();
    expect(unusedAudio(ok.episode)).toEqual([]);
    expect(addAvatar(more, { characterId: 'x', poseId: 'p', speaker: { entry: png }, layout }).error).toMatch(/not a recording/);
  });
});

describe('removeAvatar and replaceSpeaker', () => {
  it('removing an Avatar keeps its media; undo brings its markers back', () => {
    const base = withTwo();
    const ep: Episode = { ...base, avatars: base.avatars.map((a, i) => i === 0 ? { ...a, motions: [{ id: 'm1', at: 10, motion: 'nod' }], muteMouth: [{ id: 'r1', start: 5, end: 20 }] } : a) };
    const gone = removeAvatar(ep, ep.avatars[0].id);
    expect(gone.avatars.map(a => a.id)).toEqual([ep.avatars[1].id]);
    expect(gone.media).toBe(ep.media);
    expect(unusedAudio(gone)).toEqual([ep.avatars[0].speaker.media]);
    expect(removeAvatar(ep, 'nobody')).toBe(ep);
    const history = new EpisodeHistory(ep);
    history.commit(gone);
    expect(history.undo().avatars[0].motions).toEqual([{ id: 'm1', at: 10, motion: 'nod' }]);
  });
  it('replacing keeps Mute-mouth ranges and markers, resets an automatic gain and reports a changed length', () => {
    const base = withTwo();
    const host = base.avatars[0];
    const ep: Episode = { ...base, avatars: base.avatars.map((a, i) => i === 0 ? { ...a, muteMouth: [{ id: 'r1', start: 5, end: 20 }], motions: [{ id: 'm1', at: 10, motion: 'nod' }], speaker: { ...a.speaker, volumeDb: 3.5, noiseFloorDb: -60 } } : a) };
    const r = replaceSpeaker(ep, host.id, { entry: wav('retake.wav', 'dddd', 1000) });
    expect(r.error).toBeUndefined();
    expect(r.lengthChanged).toBe(true);
    const a = r.episode.avatars[0];
    expect(r.episode.media[a.speaker.media].file).toBe('media/retake.wav');
    expect(a.muteMouth).toEqual([{ id: 'r1', start: 5, end: 20 }]);
    expect(a.motions).toEqual([{ id: 'm1', at: 10, motion: 'nod' }]);
    expect(a.speaker).toEqual({ media: a.speaker.media, volumeDb: 0 });
    // the old recording stays imported
    expect(r.episode.media[host.speaker.media]).toBeDefined();
    // the same length: no warning; a gain set by hand is kept
    const byHand: Episode = { ...ep, avatars: ep.avatars.map((x, i) => i === 0 ? { ...x, speaker: { ...x.speaker, volumeSetByHand: true } } : x) };
    const same = replaceSpeaker(byHand, host.id, { entry: wav('same.wav', 'eeee', 900) });
    expect(same.lengthChanged).toBe(false);
    expect(same.episode.avatars[0].speaker.volumeDb).toBe(3.5);
    // another Avatar's recording is refused
    expect(replaceSpeaker(ep, host.id, { key: ep.avatars[1].speaker.media }).error).toMatch(/already another Avatar's Speaker track/);
  });
});

describe('Avatar names', () => {
  it('the optional name is validated, and a file without it stays valid', () => {
    const ep = withTwo();
    expect(validateEpisode(ep)).toEqual([]);
    const bad = { ...ep, avatars: ep.avatars.map(a => ({ ...a, name: ' ' })) };
    expect(validateEpisode(bad)).toEqual(['avatars[0].name: must be a non-empty string when present', 'avatars[1].name: must be a non-empty string when present']);
  });
  it('a name wins over the Character name; numbered only when two names are the same', () => {
    const ep = withTwo();
    const characters = { nur: { id: 'nur', name: 'Nur', poses: [], poseStatus: {} }, sam: { id: 'sam', name: 'Nur', poses: [], poseStatus: {} } };
    expect(Object.values(avatarNames(ep, characters))).toEqual(['Nur', 'Guest']);
    const renamed = renameAvatar(ep, ep.avatars[1].id, '');
    expect(renamed.avatars[1].name).toBeUndefined();
    expect('name' in renamed.avatars[1]).toBe(false);
    expect(Object.values(avatarNames(renamed, characters))).toEqual(['Nur 1', 'Nur 2']);
    expect(renameAvatar(ep, ep.avatars[1].id, ' Guest ')).toBe(ep);
  });
});

describe('placeNewAvatar', () => {
  const art = { width: 1000, height: 1200, anchor: [500, 1200] as [number, number], alignScale: 1 };
  it('the first Avatar stands mid-frame on the bottom edge, fitted to 90% of the height', () => {
    const l = placeNewAvatar([], art, 1920, 1080);
    expect(l).toEqual({ x: 960, y: 1080, scale: 0.81, flip: false });
    const r = avatarRect(l, art);
    expect(r.h).toBeCloseTo(972);
    expect(r.y + r.h).toBeCloseTo(1080);
  });
  it('never enlarges past scale 1', () => {
    expect(placeNewAvatar([], { ...art, width: 200, height: 300, anchor: [100, 300] }, 1920, 1080).scale).toBe(1);
  });
  it('goes in the widest free gap beside one Avatar, without overlapping it', () => {
    const first = placeNewAvatar([], art, 1920, 1080);
    const rect = avatarRect(first, art);
    const second = placeNewAvatar([{ x: first.x, rect }], art, 1920, 1080);
    const r2 = avatarRect(second, art);
    expect(r2.x + r2.w <= rect.x || r2.x >= rect.x + rect.w).toBe(true);
    expect(r2.x).toBeGreaterThanOrEqual(0);
    expect(second.y).toBe(1080);
  });
  it('with three Avatars, picks the widest gap; a flipped neighbour counts by its drawn rectangle', () => {
    const rects = [{ x: 100, w: 300 }, { x: 500, w: 300 }, { x: 1500, w: 300 }].map(r => ({ x: r.x + r.w / 2, rect: { x: r.x, y: 0, w: r.w, h: 1080 } }));
    const l = placeNewAvatar(rects, { ...art, width: 400, height: 1080, anchor: [200, 1080] }, 1920, 1080);
    // the gap 800..1500 is the widest
    const r = avatarRect(l, { ...art, width: 400, height: 1080, anchor: [200, 1080] });
    expect(r.x).toBeGreaterThanOrEqual(800);
    expect(r.x + r.w).toBeLessThanOrEqual(1500);
    const flipped = placeNewAvatar([{ x: 1500, rect: { x: 1000, y: 0, w: 900, h: 1080 } }], null, 1920, 1080);
    expect(flipped).toEqual({ x: 500, y: 1080, scale: 1, flip: false });
  });
  it('without art info, the anchor goes mid-gap at scale 1; an undrawn Avatar counts by its anchor', () => {
    expect(placeNewAvatar([{ x: 960, rect: null }], null, 1920, 1080)).toEqual({ x: 480, y: 1080, scale: 1, flip: false });
  });
});

describe('auto-level folded into the add', () => {
  it('amend replaces the present only while it is unchanged; undo then removes Avatar and gain together', () => {
    const ep = createEpisode();
    const history = new EpisodeHistory(ep);
    const r = addAvatar(ep, { characterId: 'nur', poseId: 'p', speaker: { entry: wav('nur.wav', 'aaaa') }, layout });
    const added = history.commit(r.episode);
    const levelled = history.amend(applyAutoLevel(added, { [r.id!]: 4.2 }), added);
    expect(levelled.avatars[0].speaker.volumeDb).toBe(4.2);
    expect(history.undo()).toBe(history.present);
    expect(history.present.avatars).toEqual([]);
    expect(history.canUndo).toBe(false);
    // redo brings both back
    expect(history.redo().avatars[0].speaker.volumeDb).toBe(4.2);
  });
  it('after another step, the level is a step of its own', () => {
    const ep = createEpisode();
    const history = new EpisodeHistory(ep);
    const r = addAvatar(ep, { characterId: 'nur', poseId: 'p', speaker: { entry: wav('nur.wav', 'aaaa') }, layout });
    const added = history.commit(r.episode);
    const moved = history.commit({ ...added, behaviorOffsetFrames: 2 });
    history.amend(applyAutoLevel(moved, { [r.id!]: 4.2 }), added);
    expect(history.undo().avatars[0].speaker.volumeDb).toBe(0);
    expect(history.undo().behaviorOffsetFrames).toBe(0);
  });
  it('an automatic level skips a gain set by hand', () => {
    const ep = withTwo();
    const byHand: Episode = { ...ep, avatars: ep.avatars.map((a, i) => i === 0 ? { ...a, speaker: { ...a.speaker, volumeDb: -2, volumeSetByHand: true } } : a) };
    expect(applyAutoLevel(byHand, { [ep.avatars[0].id]: 5 })).toBe(byHand);
  });
});

describe('the Episode page follows the document', () => {
  it('names the Characters and Speaker caches not loaded yet', () => {
    const ep = withTwo();
    expect(missingResources(ep, { characters: {}, caches: {} })).toEqual({ characters: ['nur', 'sam'], shas: ['aaaa', 'bbbb'] });
    const empty = { loudness: null, peaks: null, lipsync: null };
    // a Character that failed to load (null) counts as loaded: it isn't fetched again
    expect(missingResources(ep, { characters: { nur: null }, caches: { aaaa: empty } })).toEqual({ characters: ['sam'], shas: ['bbbb'] });
    expect(missingResources(createEpisode(), { characters: {}, caches: {} })).toEqual({ characters: [], shas: [] });
  });
});

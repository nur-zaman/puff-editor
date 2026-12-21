import { describe, expect, it } from 'vitest';
import { createEpisode } from '../src/episode/create';
import { validateEpisode } from '../src/episode/validate';
import type { Avatar, Episode } from '../src/episode/types';
import { episodeIds } from '../src/episode/ids';
import {
  addClip, addExpression, defaultBox, addMotion, addMute, addPoseSwitch, commitNormalize, copyItem, deleteItem, DUPLICATE_MARKER_FRAMES, duplicateItem, itemSpan,
  moveItem, nextPoseAt, pasteItem, resizeItem, snap, snapTargets, splitItem, updateItem,
} from '../src/timeline/edit';

const avatar = (o: Partial<Avatar> = {}): Avatar => ({ id: 'a', characterId: 'c', initialPoseId: 'sit', seed: 1, idleMotions: true, listeningReactions: true,
  speaker: { media: 'm', volumeDb: 0 }, layout: { x: 0, y: 0, scale: 1, flip: false }, motions: [], expressions: [], poseSwitches: [], muteMouth: [], ...o });
function episode(o: Partial<Avatar> = {}): Episode {
  const e = createEpisode();
  e.media = { m: { file: 'a.wav', kind: 'audio', sha256: 's', durationFrames: 900 }, img: { file: 'logo.png', kind: 'image', sha256: 'i', durationFrames: 0 }, vid: { file: 'b.mp4', kind: 'video', sha256: 'v', durationFrames: 90 } };
  e.avatars = [avatar(o)];
  return e;
}
const A = (e: Episode) => e.avatars[0];

describe('adding items', () => {
  it('adds Motions, Expression ranges, Mute-mouth (merging) and Pose switches with fresh ids', () => {
    let e = episode();
    const m = addMotion(e, 'a', 30.4, 'nod'); e = m.episode;
    expect(A(e).motions).toEqual([{ id: (m.ref as { id: string }).id, at: 30, motion: 'nod' }]);
    const x = addExpression(e, 'a', 100, 160, 'smile'); e = x.episode;
    expect(A(e).expressions[0]).toMatchObject({ start: 100, end: 160, expr: 'smile', fadeInFrames: 8, fadeOutFrames: 8, intensity: 1 });
    // an Expression starting inside another is refused; one running into the next is clamped
    expect(addExpression(e, 'a', 120, 200, 'shy').error).toMatch(/already/);
    expect(A(addExpression(e, 'a', 60, 130, 'shy').episode).expressions[0]).toMatchObject({ start: 60, end: 100 });
    e = addMute(e, 'a', 10, 20).episode;
    const touching = addMute(e, 'a', 20, 40);
    expect(A(touching.episode).muteMouth).toEqual([{ id: A(e).muteMouth[0].id, start: 10, end: 40 }]);
    expect(touching.ref).toMatchObject({ kind: 'mute', id: A(e).muteMouth[0].id });
    const p = addPoseSwitch(e, 'a', 300, 'stand');
    expect(A(p.episode).poseSwitches).toEqual([{ id: (p.ref as { id: string }).id, at: 300, poseId: 'stand', transition: 'crossfade', fadeFrames: 15 }]);
    expect(addPoseSwitch(p.episode, 'a', 300, 'sit').error).toMatch(/already/);
    const ids = [m.ref, x.ref, p.ref].map(r => r!.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('adds Overlay and Background clips from images (5 s) and video (its length); refuses audio', () => {
    const e = episode();
    const still = addClip(e, { kind: 'overlay', lane: 0 }, 'img', 50);
    expect(still.episode.overlays[0]).toEqual([expect.objectContaining({ media: 'img', start: 50, end: 200, placement: 'above', sourceIn: 0, loop: false })]);
    const second = addClip(still.episode, { kind: 'overlay', lane: 1 }, 'vid', 0);
    expect(second.episode.overlays[1][0]).toMatchObject({ start: 0, end: 90 });
    expect(addClip(e, { kind: 'background' }, 'vid', 10).episode.background[0]).toMatchObject({ start: 10, end: 100, loop: true });
    expect(addClip(e, { kind: 'background' }, 'm', 10).error).toBeTruthy();
  });

  it('a Background clip loops; a Background still fills to the next clip or the Episode end (#71)', () => {
    const e = episode();
    // the Episode is 900 frames (the Speaker track)
    const first = addClip(e, { kind: 'background' }, 'img', 0);
    expect(first.episode.background[0]).toMatchObject({ start: 0, end: 900, loop: true });
    // dropped before an existing clip: up to it
    const later = addClip(first.episode, { kind: 'background' }, 'vid', 600).episode;
    const between = addClip({ ...later, background: later.background.filter(c => c.media === 'vid') }, { kind: 'background' }, 'img', 100);
    expect(between.episode.background[0]).toMatchObject({ media: 'img', start: 100, end: 600, loop: true });
    // past the Episode end: the 5 s default
    expect(addClip(e, { kind: 'background' }, 'img', 950).episode.background[0]).toMatchObject({ start: 950, end: 1100 });
    // Overlays still hold their last frame
    expect(addClip(e, { kind: 'overlay', lane: 0 }, 'img', 0).episode.overlays[0][0].loop).toBe(false);
  });

  it('gives a palette Overlay a default box, so the Episode stays valid (#61)', () => {
    const e = episode();
    e.media.logo = { file: 'logo.png', kind: 'image', sha256: 'l', durationFrames: 0, width: 600, height: 200 };
    e.media.big = { file: 'big.png', kind: 'image', sha256: 'b', durationFrames: 0, width: 3840, height: 1080 };
    // a small logo keeps its own size, centred
    expect(defaultBox(e, 'logo')).toEqual({ x: 660, y: 440, w: 600, h: 200 });
    // a large image shrinks to fit half the frame, keeping its aspect
    expect(defaultBox(e, 'big')).toEqual({ x: 480, y: 405, w: 960, h: 270 });
    // no known size: a frame-shaped box at half size
    expect(defaultBox(e, 'vid')).toEqual({ x: 480, y: 270, w: 960, h: 540 });
    const added = addClip(e, { kind: 'overlay', lane: 0 }, 'logo', 0);
    expect(added.episode.overlays[0][0]).toMatchObject({ placement: 'above', box: { x: 660, y: 440, w: 600, h: 200 } });
    expect(validateEpisode(added.episode)).toEqual([]);
    // a cutaway switched back to a boxed placement gets a box again
    const ref = added.ref!;
    const cut = updateItem(added.episode, ref, { placement: 'cutaway', box: undefined });
    const back = updateItem(cut, ref, { placement: 'behind' });
    expect(back.overlays[0][0]).toMatchObject({ placement: 'behind', box: { w: 600, h: 200 } });
    expect(validateEpisode(back)).toEqual([]);
  });

  it('the next Pose follows the one showing at the frame, wrapping', () => {
    const a = avatar({ poseSwitches: [{ id: 's', at: 100, poseId: 'lean', transition: 'cut', fadeFrames: 0 }] });
    const poses = ['sit', 'stand', 'lean'], usable = () => true;
    expect(nextPoseAt(a, 50, poses, usable)).toBe('stand');
    expect(nextPoseAt(a, 150, poses, usable)).toBe('sit');
    expect(nextPoseAt(a, 50, ['sit'], usable)).toBeNull();
  });
});

describe('moving, resizing, splitting, deleting', () => {
  const base = () => episode({
    motions: [{ id: 'm', at: 40, motion: 'nod' }],
    expressions: [{ id: 'x', start: 100, end: 200, expr: 'smile', fadeInFrames: 8, fadeOutFrames: 8, intensity: 1 }, { id: 'y', start: 300, end: 400, expr: 'shy', fadeInFrames: 8, fadeOutFrames: 8, intensity: 1 }],
    muteMouth: [{ id: 'r1', start: 10, end: 20 }, { id: 'r2', start: 50, end: 60 }],
  });
  it('moves markers and ranges, never before frame 0', () => {
    expect(itemSpan(moveItem(base(), { kind: 'motion', avatarId: 'a', id: 'm' }, 12.6), { kind: 'motion', avatarId: 'a', id: 'm' })).toEqual({ start: 53, end: 53 });
    expect(itemSpan(moveItem(base(), { kind: 'motion', avatarId: 'a', id: 'm' }, -100), { kind: 'motion', avatarId: 'a', id: 'm' })!.start).toBe(0);
    // an Expression moved into the next is clamped to the gap; one moved onto another's start is unchanged
    const x = { kind: 'expression' as const, avatarId: 'a', id: 'x' };
    expect(itemSpan(moveItem(base(), x, 150), x)).toEqual({ start: 250, end: 300 });
    expect(itemSpan(moveItem(base(), x, 220), x)).toEqual({ start: 100, end: 200 });
  });
  it('Mute-mouth ranges merge only on commit', () => {
    const r1 = { kind: 'mute' as const, avatarId: 'a', id: 'r1' };
    const dragging = moveItem(base(), r1, 35);
    expect(A(dragging).muteMouth).toHaveLength(2);
    expect(A(commitNormalize(dragging)).muteMouth).toEqual([{ id: 'r1', start: 45, end: 60 }]);
    expect(A(moveItem(base(), r1, 35, { commit: true })).muteMouth).toHaveLength(1);
  });
  it('resizes either edge; a clip trimmed at the start moves its source in-point', () => {
    const x = { kind: 'expression' as const, avatarId: 'a', id: 'x' };
    expect(itemSpan(resizeItem(base(), x, 'end', 250), x)).toEqual({ start: 100, end: 250 });
    expect(itemSpan(resizeItem(base(), x, 'start', 500), x)).toEqual({ start: 199, end: 200 });
    const withClip = addClip(base(), { kind: 'overlay', lane: 0 }, 'vid', 0);
    const trimmed = resizeItem(withClip.episode, withClip.ref!, 'start', 30);
    expect(trimmed.overlays[0][0]).toMatchObject({ start: 30, end: 90, sourceIn: 30 });
    expect(resizeItem(base(), { kind: 'motion', avatarId: 'a', id: 'm' }, 'end', 90)).toEqual(base());
  });
  it('splits ranges at a frame inside them', () => {
    const x = { kind: 'expression' as const, avatarId: 'a', id: 'x' };
    const { episode: e, created } = splitItem(base(), x, 150);
    expect(A(e).expressions.slice(0, 2)).toEqual([
      expect.objectContaining({ id: 'x', start: 100, end: 150, fadeInFrames: 8, fadeOutFrames: 0 }),
      expect.objectContaining({ id: created!.id, start: 150, end: 200, fadeInFrames: 0, fadeOutFrames: 8 })]);
    expect(splitItem(base(), x, 100).created).toBeNull();
    const clip = addClip(base(), { kind: 'background' }, 'vid', 0);
    const split = splitItem(clip.episode, clip.ref!, 40);
    expect(split.episode.background.map(c => [c.start, c.end, c.sourceIn])).toEqual([[0, 40, 0], [40, 90, 40]]);
  });
  it('deletes and updates items', () => {
    expect(A(deleteItem(base(), { kind: 'mute', avatarId: 'a', id: 'r2' })).muteMouth.map(r => r.id)).toEqual(['r1']);
    expect(A(updateItem(base(), { kind: 'motion', avatarId: 'a', id: 'm' }, { motion: 'tilt' })).motions[0].motion).toBe('tilt');
    expect(A(updateItem(base(), { kind: 'mute', avatarId: 'a', id: 'r1' }, { end: 55 })).muteMouth).toEqual([{ id: 'r1', start: 10, end: 60 }]);
  });
});

describe('snapping', () => {
  it('snaps to the nearest target within 6 px, else to the frame', () => {
    const targets = snapTargets(episode({ motions: [{ id: 'm', at: 40, motion: 'nod' }, { id: 'n', at: 90, motion: 'nod' }] }), { kind: 'motion', avatarId: 'a', id: 'n' }, [120, null]);
    expect(targets.sort((a, b) => a - b)).toEqual([40, 120]);
    expect(snap(43.2, targets, 2)).toBe(43);      // 3.2 frames = 6.4 px: too far
    expect(snap(42.6, targets, 2)).toBe(40);      // 2.6 frames = 5.2 px
    expect(snap(43.6, targets, 2)).toBe(44);
    expect(snap(117, targets, 2)).toBe(120);
  });
});

describe('review fixes (#52)', () => {
  const base = () => {
    const ep = createEpisode();
    ep.avatars = [{ id: 'a', characterId: 'c', initialPoseId: 'sit', seed: 1, idleMotions: true, listeningReactions: true, speaker: { media: '', volumeDb: 0 },
      layout: { x: 0, y: 0, scale: 1, flip: false }, motions: [], expressions: [],
      poseSwitches: [{ id: 's1', at: 100, poseId: 'stand', transition: 'cut', fadeFrames: 0 }, { id: 's2', at: 200, poseId: 'sit', transition: 'cut', fadeFrames: 0 }],
      muteMouth: [{ id: 'm', start: 100, end: 200 }] }];
    ep.background = [{ id: 'bg', media: 'x', start: 0, end: 150, sourceIn: 0, loop: false }];
    return ep;
  };
  it('an inspector Start past the End keeps the range valid', () => {
    const clip = updateItem(base(), { kind: 'background', id: 'bg' }, { start: 300 }).background[0];
    expect([clip.start, clip.end]).toEqual([149, 150]);
    expect(clip.sourceIn).toBe(149);
    const mute = updateItem(base(), { kind: 'mute', avatarId: 'a', id: 'm' }, { start: 250 }).avatars[0].muteMouth;
    expect(mute).toEqual([{ id: 'm', start: 199, end: 200 }]);
    const end = updateItem(base(), { kind: 'background', id: 'bg' }, { end: -5 }).background[0];
    expect([end.start, end.end]).toEqual([0, 1]);
  });
  it('a Pose switch never moves onto another switch of its Avatar, and those do not attract it', () => {
    const ref = { kind: 'pose' as const, avatarId: 'a', id: 's1' };
    expect(moveItem(base(), ref, 100).avatars[0].poseSwitches[0].at).toBe(100);
    expect(updateItem(base(), ref, { at: 200 }).avatars[0].poseSwitches[0].at).toBe(100);
    expect(updateItem(base(), ref, { at: 150 }).avatars[0].poseSwitches[0].at).toBe(150);
    const noMute = { ...base(), background: [] };
    noMute.avatars[0].muteMouth = [];
    expect(snapTargets(noMute, ref, [])).not.toContain(200);
    expect(snapTargets(noMute, { kind: 'motion', avatarId: 'a', id: 'x' }, [])).toContain(200);
  });
});

describe('copy, paste and duplicate (#69)', () => {
  // Avatars a and b of Character c, and d of another Character
  const base = (): Episode => {
    const e = episode({
      motions: [{ id: 'mo', at: 30, motion: 'nod' }],
      expressions: [{ id: 'ex', start: 100, end: 160, expr: 'smile', fadeInFrames: 3, fadeOutFrames: 12, intensity: 0.6 }, { id: 'ex2', start: 400, end: 460, expr: 'shy', fadeInFrames: 8, fadeOutFrames: 8, intensity: 1 }],
      poseSwitches: [{ id: 'ps', at: 200, poseId: 'stand', transition: 'cut', fadeFrames: 0 }],
      muteMouth: [{ id: 'mm', start: 500, end: 530 }],
    });
    e.avatars.push(avatar({ id: 'b' }), avatar({ id: 'd', characterId: 'other' }));
    e.overlays = [[], [{ id: 'ov', media: 'vid', start: 10, end: 70, sourceIn: 5, loop: false, placement: 'behind', box: { x: 1, y: 2, w: 30, h: 40 } }]];
    e.background = [{ id: 'bg', media: 'img', start: 0, end: 90, sourceIn: 0, loop: true }];
    return e;
  };
  const ref = (kind: 'motion' | 'expression' | 'pose' | 'mute', id: string) => ({ kind, avatarId: 'a', id });
  const newIds = (before: Episode, after: Episode) => [...episodeIds(after)].filter(id => !episodeIds(before).has(id));

  it('pastes an Expression with its fades and intensity on another Avatar, under a fresh id', () => {
    const e = base();
    const copied = copyItem(e, ref('expression', 'ex'))!;
    const pasted = pasteItem(e, copied, 300, { avatarId: 'b' });
    const id = pasted.ref!.id;
    expect(pasted.episode.avatars[1].expressions).toEqual([{ id, start: 300, end: 360, expr: 'smile', fadeInFrames: 3, fadeOutFrames: 12, intensity: 0.6 }]);
    expect(newIds(e, pasted.episode)).toEqual([id]);
    expect(pasted.ref).toEqual({ kind: 'expression', avatarId: 'b', id });
    expect(validateEpisode(pasted.episode)).toEqual([]);
    expect(A(pasted.episode).expressions).toEqual(A(e).expressions);
    // the copy is a snapshot: later edits to the original don't change it
    const moved = moveItem(pasted.episode, ref('expression', 'ex'), 5);
    expect(A(pasteItem(moved, copied, 600).episode).expressions.at(-1)).toMatchObject({ start: 600, end: 660, fadeOutFrames: 12 });
  });

  it('follows the add rules for overlaps', () => {
    const e = base();
    const ex = copyItem(e, ref('expression', 'ex'))!;
    expect(pasteItem(e, ex, 130).error).toMatch(/already/);
    expect(A(pasteItem(e, ex, 380).episode).expressions[1]).toMatchObject({ start: 380, end: 400 });
    const mute = copyItem(e, ref('mute', 'mm'))!;
    const merged = pasteItem(e, mute, 520);
    expect(A(merged.episode).muteMouth).toEqual([{ id: 'mm', start: 500, end: 550 }]);
    expect(merged.ref).toEqual({ kind: 'mute', avatarId: 'a', id: 'mm' });
    const pose = copyItem(e, ref('pose', 'ps'))!;
    expect(pasteItem(e, pose, 200).error).toMatch(/already/);
    expect(pasteItem(e, pose, 250, { avatarId: 'b' }).episode.avatars[1].poseSwitches).toMatchObject([{ at: 250, poseId: 'stand', transition: 'cut' }]);
    expect(pasteItem(e, pose, 250, { avatarId: 'd' }).error).toMatch(/another Character/);
    const motion = copyItem(e, ref('motion', 'mo'))!;
    expect(A(pasteItem(e, motion, 30).episode).motions.map(m => [m.at, m.motion])).toEqual([[30, 'nod'], [30, 'nod']]);
  });

  it('pastes clips with their source, box and placement, on their own lane or the given one', () => {
    const e = base();
    const ov = copyItem(e, { kind: 'overlay', lane: 1, id: 'ov' })!;
    const same = pasteItem(e, ov, 200);
    expect(same.ref).toMatchObject({ kind: 'overlay', lane: 1 });
    expect(same.episode.overlays[1][1]).toEqual({ id: same.ref!.id, media: 'vid', start: 200, end: 260, sourceIn: 5, loop: false, placement: 'behind', box: { x: 1, y: 2, w: 30, h: 40 } });
    expect(same.episode.overlays[1][1].box).not.toBe(e.overlays[1][0].box);
    expect(pasteItem(e, ov, 200, { lane: 0 }).episode.overlays[0]).toHaveLength(1);
    const appended = pasteItem({ ...e, overlays: [[]] }, ov, 0);
    expect(appended.ref).toMatchObject({ lane: 1 });
    expect(appended.episode.overlays).toHaveLength(2);
    const bg = copyItem(e, { kind: 'background', id: 'bg' })!;
    expect(pasteItem(e, bg, 90).episode.background.map(c => [c.start, c.end, c.loop])).toEqual([[0, 90, true], [90, 180, true]]);
    expect(pasteItem({ ...e, media: { m: e.media.m } }, bg, 90).error).toMatch(/no longer imported/);
  });

  it('duplicates right after the original: a range at its end, a marker 1 s later', () => {
    const e = base();
    const ex = duplicateItem(e, ref('expression', 'ex'));
    expect(A(ex.episode).expressions.map(x => [x.start, x.end, x.fadeInFrames, x.fadeOutFrames])).toEqual([[100, 160, 3, 12], [160, 220, 3, 12], [400, 460, 8, 8]]);
    expect(ex.ref).toEqual({ kind: 'expression', avatarId: 'a', id: A(ex.episode).expressions[1].id });
    expect(A(duplicateItem(e, ref('motion', 'mo')).episode).motions.map(m => m.at)).toEqual([30, 30 + DUPLICATE_MARKER_FRAMES]);
    expect(A(duplicateItem(e, ref('pose', 'ps')).episode).poseSwitches.map(s => s.at)).toEqual([200, 230]);
    expect(duplicateItem(e, { kind: 'overlay', lane: 1, id: 'ov' }).episode.overlays[1].map(c => [c.start, c.end])).toEqual([[10, 70], [70, 130]]);
    // no room after it: refused, as an add would be
    const tight = { ...e, avatars: [{ ...A(e), expressions: [A(e).expressions[0], { ...A(e).expressions[1], start: 160, end: 200 }] }] };
    expect(duplicateItem(tight, ref('expression', 'ex')).error).toMatch(/already/);
    expect(duplicateItem(e, ref('motion', 'gone')).ref).toBeNull();
  });
});

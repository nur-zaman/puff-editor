// Make short from range (spec §12): the pure cut of the timeline.
import { describe, expect, it } from 'vitest';
import { cutShort, refitBox, sideBySide, sliceCues, stacked, type ArtInfo, type ShortFraming } from '../src/episode/short';
import { createEpisode } from '../src/episode/create';
import { motionFrames } from '../src/behavior/plan';
import { validateEpisode } from '../src/episode/validate';
import type { Avatar, Episode } from '../src/episode/types';

const avatar = (id: string, o: Partial<Avatar> = {}): Avatar => ({ id, characterId: 'c', initialPoseId: 'standing', seed: 7, idleMotions: true, listeningReactions: true,
  speaker: { media: `${id}-wav`, volumeDb: -3, volumeSetByHand: true }, layout: { x: 500, y: 1080, scale: 1, flip: false },
  motions: [], expressions: [], poseSwitches: [], muteMouth: [], ...o });

function parent(): Episode {
  const e = createEpisode('landscape');
  e.behaviorOffsetFrames = 0;
  e.gate = { bleedMarginDb: 9, floorOffsetDb: 7, startFrames: 3, holdFrames: 5 };
  e.media = {
    'host-wav': { file: 'media/host.wav', kind: 'audio', sha256: 'h', durationFrames: 3000 },
    'guest-wav': { file: 'media/guest.wav', kind: 'audio', sha256: 'g', durationFrames: 3000 },
    bg: { file: 'media/bg.mp4', kind: 'video', sha256: 'b', durationFrames: 100, width: 1920, height: 1080 },
    logo: { file: 'media/logo.png', kind: 'image', sha256: 'l', durationFrames: 0, width: 400, height: 200 },
    unused: { file: 'media/unused.png', kind: 'image', sha256: 'u', durationFrames: 0 },
  };
  e.avatars = [
    avatar('host', {
      motions: [{ id: 'm1', at: 950, motion: 'nod' }, { id: 'm2', at: 980, motion: 'nod' }, { id: 'm3', at: 1100, motion: 'tilt' }, { id: 'm4', at: 1300, motion: 'nod' }],
      expressions: [{ id: 'e1', start: 900, end: 1050, expr: 'smile', fadeInFrames: 8, fadeOutFrames: 8, intensity: 1 },
        { id: 'e2', start: 1250, end: 1400, expr: 'shy', fadeInFrames: 6, fadeOutFrames: 6, intensity: 0.5 },
        { id: 'e3', start: 100, end: 200, expr: 'wink', fadeInFrames: 4, fadeOutFrames: 4, intensity: 1 }],
      poseSwitches: [{ id: 'p1', at: 990, poseId: 'leaning', transition: 'crossfade', fadeFrames: 30 }, { id: 'p2', at: 1200, poseId: 'standing', transition: 'cut', fadeFrames: 0 }],
      muteMouth: [{ id: 'u1', start: 950, end: 1010 }, { id: 'u2', start: 1290, end: 1400 }],
    }),
    avatar('guest', { layout: { x: 1400, y: 1080, scale: 0.9, flip: true }, speaker: { media: 'guest-wav', volumeDb: 2, noiseFloorDb: -61 } }),
  ];
  e.background = [{ id: 'b1', media: 'bg', start: 0, end: 3000, sourceIn: 10, loop: true }];
  e.overlays = [[{ id: 'o1', media: 'logo', start: 990, end: 1100, sourceIn: 0, loop: false, placement: 'above', box: { x: 1400, y: 100, w: 400, h: 200 } },
    { id: 'o2', media: 'unused', start: 1400, end: 1500, sourceIn: 0, loop: false, placement: 'above', box: { x: 0, y: 0, w: 100, h: 100 } }],
  [{ id: 'o3', media: 'logo', start: 1250, end: 1350, sourceIn: 0, loop: false, placement: 'cutaway', box: { x: 0, y: 0, w: 1920, h: 1080 } }]];
  return e;
}

const IN = 1000, OUT = 1300;
const speakers = { host: { key: 'host-short', entry: { file: 'media/host-short.wav', kind: 'audio' as const, sha256: 'hs', durationFrames: 300 } },
  guest: { key: 'guest-short', entry: { file: 'media/guest-short.wav', kind: 'audio' as const, sha256: 'gs', durationFrames: 300 } } };
const cut = (e = parent(), framing?: ShortFraming, art?: (a: Avatar) => ArtInfo | null) => cutShort(e, { parentId: 'ep1', inFrame: IN, outFrame: OUT, speakers, noiseFloorDb: { host: -55.5 }, framing, art });

describe('cutShort', () => {
  it('makes a valid 1080×1920 Episode shifted by −in, with derivedFrom, gate, seeds and behavior offset carried over', () => {
    const s = cut();
    expect(validateEpisode(s)).toEqual([]);
    expect([s.width, s.height]).toEqual([1080, 1920]);
    expect(s.derivedFrom).toEqual({ episodeId: 'ep1', inFrame: IN, outFrame: OUT });
    expect(s.behaviorOffsetFrames).toBe(IN);
    expect(s.gate).toEqual(parent().gate);
    expect(s.avatars.map(a => a.seed)).toEqual([7, 7]);
    // a Short of a Short keeps counting from the original's frame 0
    const p = parent(); p.behaviorOffsetFrames = 500;
    expect(cut(p).behaviorOffsetFrames).toBe(1500);
  });

  it('points each Speaker at its trimmed WAV, keeps volume, and pins the parent noise floor', () => {
    const [host, guest] = cut().avatars;
    expect(host.speaker).toEqual({ media: 'host-short', volumeDb: -3, volumeSetByHand: true, noiseFloorDb: -55.5 });
    // a floor already pinned in the parent stays
    expect(guest.speaker).toEqual({ media: 'guest-short', volumeDb: 2, noiseFloorDb: -61 });
  });

  it('keeps every Avatar, even one with nothing in the range', () => {
    expect(cut().avatars.map(a => a.id)).toEqual(['host', 'guest']);
  });

  it('clips Expression ranges at the cut with fade 0 on the cut edge and drops those outside', () => {
    expect(cut().avatars[0].expressions).toEqual([
      { id: 'e1', start: 0, end: 50, expr: 'smile', fadeInFrames: 0, fadeOutFrames: 8, intensity: 1 },
      { id: 'e2', start: 250, end: 300, expr: 'shy', fadeInFrames: 6, fadeOutFrames: 0, intensity: 0.5 },
    ]);
  });

  it('clips Mute-mouth ranges', () => {
    expect(cut().avatars[0].muteMouth).toEqual([{ id: 'u1', start: 0, end: 10 }, { id: 'u2', start: 290, end: 300 }]);
  });

  it('keeps a Motion still playing at in with a negative at; drops finished ones and those at or after out', () => {
    const nod = motionFrames('nod');
    expect(nod).toBeGreaterThan(20);
    const p = parent();
    p.avatars[0].motions[0].at = IN - nod;        // finished exactly at in
    p.avatars[0].motions[1].at = IN - nod + 1;    // one frame left at in
    expect(cut(p).avatars[0].motions).toEqual([{ id: 'm2', at: -nod + 1, motion: 'nod' }, { id: 'm3', at: 100, motion: 'tilt' }]);
  });

  it('starts in the Pose in effect at in, taking the target of a crossfade in progress; keeps switches inside (in, out)', () => {
    const host = cut().avatars[0];
    expect(host.initialPoseId).toBe('leaning');
    expect(host.poseSwitches).toEqual([{ id: 'p2', at: 200, poseId: 'standing', transition: 'cut', fadeFrames: 0 }]);
    // a switch exactly at in becomes the initial Pose
    const p = parent(); p.avatars[0].poseSwitches[1].at = IN;
    const h2 = cut(p).avatars[0];
    expect(h2.initialPoseId).toBe('standing');
    expect(h2.poseSwitches).toEqual([]);
    // before any switch: the initial Pose
    const q = parent(); q.avatars[0].poseSwitches[0].at = 1100;
    expect(cut(q).avatars[0].initialPoseId).toBe('standing');
  });

  it('clips Background and Overlay clips; a clip cut at in advances sourceIn, modulo the length when it loops', () => {
    const s = cut();
    expect(s.background).toEqual([{ id: 'b1', media: 'bg', start: 0, end: 300, sourceIn: (10 + 1000) % 100, loop: true }]);
    const p = parent(); p.background[0].loop = false; p.background[0].start = 990;
    expect(cut(p).background[0].sourceIn).toBe(20);
    expect(s.overlays[0].map(o => [o.id, o.start, o.end, o.sourceIn])).toEqual([['o1', 0, 100, 10]]);
    expect(s.overlays[1].map(o => [o.id, o.start, o.end])).toEqual([['o3', 250, 300]]);
    expect(s.overlays).toHaveLength(2);
  });

  it('keeps only the media still used: the trimmed WAVs and the clips in the range', () => {
    expect(Object.keys(cut().media).sort()).toEqual(['bg', 'guest-short', 'host-short', 'logo']);
  });

  it('refits boxed Overlays to the 9:16 frame and drops the box of a cutaway', () => {
    const s = cut();
    const box = s.overlays[0][0].box!;
    // already fits: same size, centred, same relative height (centre at 200/1080 of the frame)
    expect(box).toEqual({ x: 340, y: Math.round(200 / 1080 * 1920 - 100), w: 400, h: 200 });
    expect(s.overlays[1][0].box).toBeUndefined();
  });

  it('stacks the Avatars by default, one row each, top to bottom in their left-to-right order, keeping flips (#78)', () => {
    const p = parent();
    [p.avatars[0].layout.x, p.avatars[1].layout.x] = [1500, 300];
    const [host, guest] = cut(p).avatars;
    expect([guest.layout.x, host.layout.x]).toEqual([540, 540]);
    // without art info each stands on its row's bottom edge, scaled by the row's height to the parent's
    expect([guest.layout.y, host.layout.y]).toEqual([960, 1920]);
    expect(host.layout.scale).toBe(Math.round(960 / 1080 * 1000) / 1000);
    expect(guest.layout.flip).toBe(true);
    expect(host.layout.flip).toBe(false);
  });

  it('stores the Layout rounded: whole pixels and a scale to 3 decimals (#78)', () => {
    // the test workspace's art: 1086×1448, anchor bottom centre, parent scale 0.6
    const art = { width: 1086, height: 1448, anchor: [543, 1448] as [number, number], alignScale: 1 };
    for (const framing of ['stacked', 'side-by-side'] as const) for (const a of cut(parent(), framing, () => art).avatars) {
      expect(Number.isInteger(a.layout.x) && Number.isInteger(a.layout.y)).toBe(true);
      expect(a.layout.scale).toBe(Math.round(a.layout.scale * 1000) / 1000);
    }
    const [host, guest] = cut(parent(), 'stacked', () => art).avatars;
    // each fills its 960 px row's height (the width allows 0.895)
    expect(host.layout.scale).toBe(0.663);
    expect([host.layout.y, guest.layout.y]).toEqual([960, 1920]);
  });

  it('lays the Avatars side by side in their left-to-right order on request, keeping flips', () => {
    const p = parent();
    [p.avatars[0].layout.x, p.avatars[1].layout.x] = [1500, 300];
    const [host, guest] = cut(p, 'side-by-side').avatars;
    expect(guest.layout.x).toBeLessThan(host.layout.x);
    expect([guest.layout.x, host.layout.x]).toEqual([270, 810]);
    expect(guest.layout.flip).toBe(true);
    expect(host.layout.flip).toBe(false);
  });
});

describe('sideBySide', () => {
  it('spaces Avatars evenly, bottom-aligns their art and scales it to fit its slot', () => {
    const art = { width: 1254, height: 1254, anchor: [627, 1200] as [number, number], alignScale: 0.8 };
    const out = sideBySide([{ layout: { x: 0, y: 1080, scale: 1, flip: false }, art }, { layout: { x: 900, y: 1080, scale: 1, flip: true }, art }], 1080, 1920);
    const scale = 540 / (1254 * 0.8);
    expect(out[0].scale).toBeCloseTo(scale, 6);
    expect(out.map(l => l.x)).toEqual([270, 810]);
    // the art's bottom edge (54 px below the anchor at align scale) sits on the frame's bottom
    expect(out[0].y + (1254 - 1200) * 0.8 * out[0].scale).toBeCloseTo(1920, 6);
    expect(out[1].flip).toBe(true);
  });

  it('keeps the art of an off-centre anchor inside its slot, flipped or not', () => {
    const offCentre = { width: 1000, height: 1000, anchor: [200, 1000] as [number, number], alignScale: 1 };
    for (const flip of [false, true]) {
      const [l] = sideBySide([{ layout: { x: 0, y: 1080, scale: 1, flip }, art: offCentre }, { layout: { x: 900, y: 1080, scale: 1, flip: false }, art: offCentre }], 1080, 1920);
      // the wider side (800 px from the anchor) fits in half of the 540 px slot
      expect(l.scale).toBeCloseTo(270 / 800, 6);
      const left = flip ? l.x - 800 * l.scale : l.x - 200 * l.scale, right = flip ? l.x + 200 * l.scale : l.x + 800 * l.scale;
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(540 + 1e-9);
    }
  });

  it('gives every Avatar with art one scale: the largest parent scale, or the most that fits them all (#104)', () => {
    const art = { width: 400, height: 1000, anchor: [200, 1000] as [number, number], alignScale: 1 };
    const wide = { ...art, width: 800, anchor: [400, 1000] as [number, number] };
    const grown = sideBySide([{ layout: { x: 0, y: 1080, scale: 0.5, flip: false }, art }, { layout: { x: 900, y: 1080, scale: 0.6, flip: false }, art }], 1920, 1080);
    expect(grown.map(l => l.scale)).toEqual([0.6, 0.6]);
    // the wide art fits its 960 px slot only up to 480 / 400 = 1.2, the frame height up to 1.08
    const capped = sideBySide([{ layout: { x: 0, y: 1080, scale: 2, flip: false }, art }, { layout: { x: 900, y: 1080, scale: 1, flip: false }, art: wide }], 1920, 1080);
    expect(capped.map(l => l.scale)).toEqual([1.08, 1.08]);
  });

  it('never enlarges past the parent scale, and without art info scales by the width ratio', () => {
    const small = { width: 200, height: 200, anchor: [100, 200] as [number, number], alignScale: 1 };
    expect(sideBySide([{ layout: { x: 0, y: 1080, scale: 0.7, flip: false }, art: small }], 1080, 1920)[0].scale).toBe(0.7);
    const out = sideBySide([{ layout: { x: 0, y: 1080, scale: 1, flip: false }, art: null }], 1080, 1920, 1920);
    expect(out[0]).toEqual({ x: 540, y: 1920, scale: 1080 / 1920, flip: false });
  });
});

describe('stacked', () => {
  const art = { width: 1000, height: 1254, anchor: [500, 1200] as [number, number], alignScale: 0.8 };
  it("fills each row's height, or 90% of the width when that is smaller, standing the art on the row's bottom", () => {
    const out = stacked([{ layout: { x: 0, y: 1080, scale: 0.3, flip: false }, art }, { layout: { x: 900, y: 1080, scale: 0.3, flip: true }, art }], 1080, 1920);
    const scale = Math.min(1080 * 0.9 / (1000 * 0.8), 960 / (1254 * 0.8));
    expect(out[0].scale).toBeCloseTo(scale, 6);
    // grows past the parent scale
    expect(out[0].scale).toBeGreaterThan(0.3);
    expect(out.map(l => l.x)).toEqual([540, 540]);
    for (const [i, l] of out.entries()) {
      // art bottom on the row's bottom, art top at or below the row's top
      expect(l.y + (1254 - 1200) * 0.8 * l.scale).toBeCloseTo(960 * (i + 1), 6);
      expect(l.y - 1200 * 0.8 * l.scale).toBeGreaterThanOrEqual(960 * i - 1e-6);
    }
  });

  it("frames one Avatar across the whole frame, never past the art's own pixels", () => {
    const [one] = stacked([{ layout: { x: 0, y: 1080, scale: 1, flip: false }, art }], 1080, 1920);
    expect(one.scale).toBeCloseTo(1080 * 0.9 / 800, 6);
    const tiny = { width: 100, height: 120, anchor: [50, 120] as [number, number], alignScale: 1 };
    expect(stacked([{ layout: { x: 0, y: 1080, scale: 1, flip: false }, art: tiny }], 1080, 1920)[0].scale).toBe(1);
  });
});

describe('refitBox', () => {
  it('shrinks a box wider than the frame to the width minus margins, keeping its aspect ratio', () => {
    const b = refitBox({ x: 0, y: 540, w: 1600, h: 400 }, 1920, 1080, 1080, 1920);
    expect(b.w).toBe(1080 - 2 * 54);
    expect(b.h).toBe(Math.round(400 * (1080 - 108) / 1600));
    expect(b.x).toBe(54);
    expect(b.y + b.h / 2).toBeCloseTo(740 / 1080 * 1920, 0);
  });
});

describe('sliceCues', () => {
  it('cuts Rhubarb cues to [in, out), shifted to 0, keeping the cues contiguous', () => {
    const cues = { rhubarb: '1.14.0', duration: 50, mouthCues: [
      { start: 0, end: 33.2, value: 'X' }, { start: 33.2, end: 33.5, value: 'B' }, { start: 33.5, end: 34.1, value: 'C' }, { start: 34.1, end: 44, value: 'X' }, { start: 44, end: 50, value: 'A' }] };
    const s = sliceCues(cues, 990, 1290);
    expect(s.duration).toBe(10);
    expect(s.rhubarb).toBe('1.14.0');
    expect(s.mouthCues).toEqual([
      { start: 0, end: 0.2, value: 'X' }, { start: 0.2, end: 0.5, value: 'B' }, { start: 0.5, end: 1.1, value: 'C' }, { start: 1.1, end: 10, value: 'X' }]);
  });
});

import type { Episode } from './types';

type Check = (ok: boolean, path: string, message: string) => void;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown) => Number.isInteger(v);
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown) => typeof v === 'string' && v.length > 0;

/** Validates a schemaVersion-1 Episode. Returns human-readable errors (empty when valid). */
export function validateEpisode(value: unknown): string[] {
  const errors: string[] = [];
  const check: Check = (ok, path, message) => { if (!ok) errors.push(`${path}: ${message}`); };
  if (!isObj(value)) return ['episode: must be an object'];
  const e = value as Record<string, unknown>;
  check(e.schemaVersion === 1, 'schemaVersion', 'must be 1');
  check(e.fps === 30, 'fps', 'must be 30');
  check(isInt(e.width) && (e.width as number) > 0, 'width', 'must be a positive integer');
  check(isInt(e.height) && (e.height as number) > 0, 'height', 'must be a positive integer');
  check(isInt(e.behaviorOffsetFrames), 'behaviorOffsetFrames', 'must be an integer');
  if (e.derivedFrom !== undefined) {
    const d = e.derivedFrom;
    check(isObj(d) && isStr(d.episodeId) && isInt(d.inFrame) && isInt(d.outFrame) && (d.outFrame as number) > (d.inFrame as number), 'derivedFrom', 'needs episodeId and integer inFrame < outFrame');
  }
  const g = e.gate;
  check(isObj(g) && ['bleedMarginDb', 'floorOffsetDb'].every(k => isNum(g[k])) && ['startFrames', 'holdFrames'].every(k => isInt(g[k]) && (g[k] as number) >= 0),
    'gate', 'needs bleedMarginDb, floorOffsetDb (numbers) and startFrames, holdFrames (integers ≥ 0)');
  const media = isObj(e.media) ? e.media : {};
  check(isObj(e.media), 'media', 'must be an object');
  for (const [id, m] of Object.entries(media)) {
    const p = `media.${id}`;
    if (!isObj(m)) { check(false, p, 'must be an object'); continue; }
    check(isStr(m.file), `${p}.file`, 'must be a path');
    check(['audio', 'video', 'image'].includes(m.kind as string), `${p}.kind`, 'must be audio, video or image');
    check(isStr(m.sha256), `${p}.sha256`, 'must be a hash');
    check(isInt(m.durationFrames) && (m.durationFrames as number) >= 0, `${p}.durationFrames`, 'must be an integer ≥ 0');
    for (const k of ['width', 'height']) check(m[k] === undefined || (isInt(m[k]) && (m[k] as number) > 0), `${p}.${k}`, 'must be a positive integer');
    check(m.proxy === undefined || isStr(m.proxy), `${p}.proxy`, 'must be a path');
  }
  const mediaOf = (path: string, id: unknown, kinds: string[]) => {
    const m = isStr(id) ? media[id as string] : undefined;
    check(isObj(m) && kinds.includes((m as Record<string, unknown>).kind as string), path, `must name ${kinds.join(' or ')} media`);
  };
  const ranges = (path: string, list: unknown, extra: (r: Record<string, unknown>, p: string) => void = () => {}) => {
    if (!Array.isArray(list)) { check(false, path, 'must be an array'); return []; }
    list.forEach((r, i) => {
      const p = `${path}[${i}]`;
      if (!isObj(r)) { check(false, p, 'must be an object'); return; }
      check(isStr(r.id), `${p}.id`, 'must be a string');
      check(isInt(r.start) && isInt(r.end) && (r.end as number) > (r.start as number), p, 'needs integer start < end');
      extra(r, p);
    });
    // only well-formed entries take part in ordering checks
    return list.filter(r => isObj(r) && isInt(r.start) && isInt(r.end)) as Record<string, number>[];
  };
  const avatars = Array.isArray(e.avatars) ? e.avatars : [];
  check(Array.isArray(e.avatars), 'avatars', 'must be an array');
  avatars.forEach((a, i) => {
    const p = `avatars[${i}]`;
    if (!isObj(a)) { check(false, p, 'must be an object'); return; }
    for (const k of ['id', 'characterId', 'initialPoseId']) check(isStr(a[k]), `${p}.${k}`, 'must be a string');
    check(a.name === undefined || (typeof a.name === 'string' && a.name.trim().length > 0), `${p}.name`, 'must be a non-empty string when present');
    check(isInt(a.seed), `${p}.seed`, 'must be an integer');
    check(typeof a.idleMotions === 'boolean' && typeof a.listeningReactions === 'boolean', p, 'idleMotions and listeningReactions must be booleans');
    const s = a.speaker;
    if (isObj(s)) {
      mediaOf(`${p}.speaker.media`, s.media, ['audio']);
      check(isNum(s.volumeDb), `${p}.speaker.volumeDb`, 'must be a number');
      check(s.noiseFloorDb === undefined || isNum(s.noiseFloorDb), `${p}.speaker.noiseFloorDb`, 'must be a number');
      check(s.volumeSetByHand === undefined || typeof s.volumeSetByHand === 'boolean', `${p}.speaker.volumeSetByHand`, 'must be a boolean');
    } else check(false, `${p}.speaker`, 'must be an object');
    const l = a.layout;
    check(isObj(l) && isNum(l.x) && isNum(l.y) && isNum(l.scale) && (l.scale as number) > 0 && typeof l.flip === 'boolean', `${p}.layout`, 'needs x, y, scale > 0 and flip');
    if (Array.isArray(a.motions)) a.motions.forEach((m, j) => check(isObj(m) && isStr(m.id) && isInt(m.at) && isStr(m.motion), `${p}.motions[${j}]`, 'needs id, integer at and motion'));
    else check(false, `${p}.motions`, 'must be an array');
    const ex = ranges(`${p}.expressions`, a.expressions, (r, q) => {
      check(isStr(r.expr), `${q}.expr`, 'must be a string');
      check(isInt(r.fadeInFrames) && isInt(r.fadeOutFrames) && (r.fadeInFrames as number) >= 0 && (r.fadeOutFrames as number) >= 0, q, 'fades must be integers ≥ 0');
      check(isNum(r.intensity) && (r.intensity as number) >= 0 && (r.intensity as number) <= 1, `${q}.intensity`, 'must be 0..1');
    });
    const sorted = [...ex].sort((x, y) => x.start - y.start);
    for (let k = 1; k < sorted.length; k++) check(sorted[k].start >= sorted[k - 1].end, `${p}.expressions`, 'ranges must not overlap');
    if (Array.isArray(a.poseSwitches)) a.poseSwitches.forEach((w, j) => check(isObj(w) && isStr(w.id) && isInt(w.at) && (w.at as number) >= 0 && isStr(w.poseId)
      && (w.transition === 'cut' || w.transition === 'crossfade') && isInt(w.fadeFrames) && (w.fadeFrames as number) >= 0, `${p}.poseSwitches[${j}]`, 'needs id, at ≥ 0, poseId, transition cut|crossfade, fadeFrames ≥ 0'));
    else check(false, `${p}.poseSwitches`, 'must be an array');
    const mm = ranges(`${p}.muteMouth`, a.muteMouth);
    for (let k = 1; k < mm.length; k++) check(mm[k].start > mm[k - 1].end, `${p}.muteMouth`, 'must be sorted with no overlapping or touching ranges');
  });
  const clip = (r: Record<string, unknown>, p: string) => {
    mediaOf(`${p}.media`, r.media, ['video', 'image']);
    check(isInt(r.sourceIn) && (r.sourceIn as number) >= 0, `${p}.sourceIn`, 'must be an integer ≥ 0');
    check(typeof r.loop === 'boolean', `${p}.loop`, 'must be a boolean');
  };
  ranges('background', e.background, clip);
  if (Array.isArray(e.overlays)) e.overlays.forEach((lane, i) => ranges(`overlays[${i}]`, lane, (r, p) => {
    clip(r, p);
    check(['above', 'behind', 'cutaway'].includes(r.placement as string), `${p}.placement`, 'must be above, behind or cutaway');
    if (r.placement !== 'cutaway') { const b = r.box; check(isObj(b) && ['x', 'y', 'w', 'h'].every(k => isNum(b[k])) && (b.w as number) > 0 && (b.h as number) > 0, `${p}.box`, 'needs x, y, w > 0, h > 0'); }
  }));
  else check(false, 'overlays', 'must be an array of lanes');
  // ids are unique within the file, media keys included; a clash names what already uses the id
  const owners = new Map<string, string>(Object.keys(media).map(k => [k, `media "${k}"`]));
  const ids = (list: unknown, path: string) => { if (Array.isArray(list)) list.forEach((item, i) => { if (isObj(item) && isStr(item.id)) {
    const id = item.id as string, owner = owners.get(id);
    check(owner === undefined, `${path}[${i}].id`, `"${id}" is already used by ${owner}`);
    if (owner === undefined) owners.set(id, `${path}[${i}]`);
  } }); };
  ids(avatars, 'avatars');
  avatars.forEach((a, i) => { if (isObj(a)) for (const k of ['motions', 'expressions', 'poseSwitches', 'muteMouth']) ids(a[k], `avatars[${i}].${k}`); });
  ids(e.background, 'background');
  if (Array.isArray(e.overlays)) e.overlays.forEach((lane, i) => ids(lane, `overlays[${i}]`));
  return errors;
}

export function isEpisode(value: unknown): value is Episode { return validateEpisode(value).length === 0; }

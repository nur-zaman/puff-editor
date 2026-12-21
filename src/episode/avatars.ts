// Adding and removing Avatars and imported Media (ADR 0008). Pure: each returns a new Episode,
// which the editor commits as one undo step. Ids are made here, never typed by the user.
import { episodeIds, newId } from './ids';
import type { Avatar, AvatarLayout, Episode, MediaEntry } from './types';

export interface NewAvatar {
  characterId: string;
  poseId: string;
  /** The Speaker track: a media key already in the Episode, or an entry imported for this Avatar. */
  speaker: { key: string } | { entry: MediaEntry };
  /** Kept only when it differs from the Character's name. */
  name?: string;
  layout: AvatarLayout;
}

export type Change = { episode: Episode; id: string; error?: undefined } | { episode: Episode; id?: undefined; error: string };

const fileName = (m: MediaEntry | undefined, key: string) => m?.file.split('/').pop() ?? key;

/** The Avatar whose Speaker track is this media key, if any. */
export const speakerOf = (episode: Episode, key: string) => episode.avatars.find(a => a.speaker.media === key);

/** Audio media no Avatar uses as its Speaker track, by key. */
export const unusedAudio = (episode: Episode) =>
  Object.keys(episode.media).filter(k => episode.media[k].kind === 'audio' && !speakerOf(episode, k));

/** The key of media with this content already in the Episode (an import of the same file again). */
export const mediaKeyFor = (episode: Episode, entry: MediaEntry) =>
  Object.keys(episode.media).find(k => episode.media[k].sha256 === entry.sha256 && episode.media[k].file === entry.file);

/** Records an imported file under a new key; the same file imported again keeps its key. */
export function addMedia(episode: Episode, entry: MediaEntry, random: () => number = Math.random): { episode: Episode; key: string } {
  const existing = mediaKeyFor(episode, entry);
  if (existing) return { episode, key: existing };
  const key = newId(episodeIds(episode), random);
  return { episode: { ...episode, media: { ...episode.media, [key]: { ...entry } } }, key };
}

/** What uses a media key: an Avatar's Speaker track or clips. */
export function mediaUsers(episode: Episode, key: string, names: Record<string, string> = {}): string[] {
  const users: string[] = [];
  for (const a of episode.avatars) if (a.speaker.media === key) users.push(`${names[a.id] ?? a.name ?? a.characterId}'s Speaker track`);
  const bg = episode.background.filter(c => c.media === key).length;
  if (bg) users.push(`${bg} Background clip${bg > 1 ? 's' : ''}`);
  const ov = episode.overlays.flat().filter(c => c.media === key).length;
  if (ov) users.push(`${ov} Overlay${ov > 1 ? 's' : ''}`);
  return users;
}

/** Removes media from the table (its file stays in media/); refused while anything uses it. */
export function removeMedia(episode: Episode, key: string, names: Record<string, string> = {}): Change {
  const m = episode.media[key];
  if (!m) return { episode, error: 'That media is not in the Episode.' };
  const users = mediaUsers(episode, key, names);
  if (users.length) return { episode, error: `${fileName(m, key)} is in use: ${users.join(', ')}.` };
  const media = { ...episode.media };
  delete media[key];
  return { episode: { ...episode, media }, id: key };
}

/**
 * Adds an Avatar last (drawn on top), with its Speaker media when that was imported for it.
 * Refuses a recording another Avatar already speaks with.
 */
export function addAvatar(episode: Episode, spec: NewAvatar, random: () => number = Math.random): Change {
  let next = episode, key: string;
  if ('entry' in spec.speaker) {
    if (spec.speaker.entry.kind !== 'audio') return { episode, error: `${fileName(spec.speaker.entry, '')} is not a recording.` };
    ({ episode: next, key } = addMedia(episode, spec.speaker.entry, random));
  } else key = spec.speaker.key;
  const media = next.media[key];
  if (!media || media.kind !== 'audio') return { episode, error: 'Choose a recording for the Speaker track.' };
  const user = speakerOf(next, key);
  if (user) return { episode, error: `${fileName(media, key)} is already ${user.name ?? user.characterId}'s Speaker track: each Avatar needs its own recording.` };
  const id = newId(episodeIds(next), random);
  const avatar: Avatar = {
    id, characterId: spec.characterId, initialPoseId: spec.poseId,
    ...(spec.name?.trim() ? { name: spec.name.trim() } : {}),
    seed: Math.floor(random() * 1_000_000), idleMotions: true, listeningReactions: true,
    speaker: { media: key, volumeDb: 0 },
    layout: { ...spec.layout },
    motions: [], expressions: [], poseSwitches: [], muteMouth: [],
  };
  return { episode: { ...next, avatars: [...next.avatars, avatar] }, id };
}

/** Removes an Avatar with all its markers and ranges. Its media stays in the table. */
export function removeAvatar(episode: Episode, id: string): Episode {
  return episode.avatars.some(a => a.id === id) ? { ...episode, avatars: episode.avatars.filter(a => a.id !== id) } : episode;
}

/**
 * Points an Avatar's Speaker track at another recording (spec §4): Mute-mouth ranges and markers
 * stay at their frames. A gain not set by hand goes back to 0 dB until it is levelled again.
 * `lengthChanged`: the new recording is not as long as the old one (ranges may now be misplaced).
 */
export function replaceSpeaker(episode: Episode, id: string, speaker: { key: string } | { entry: MediaEntry }, random: () => number = Math.random): Change & { lengthChanged?: boolean } {
  const avatar = episode.avatars.find(a => a.id === id);
  if (!avatar) return { episode, error: 'That Avatar is not in the Episode.' };
  let next = episode, key: string;
  if ('entry' in speaker) ({ episode: next, key } = addMedia(episode, speaker.entry, random));
  else key = speaker.key;
  const media = next.media[key];
  if (!media || media.kind !== 'audio') return { episode, error: 'Choose a recording for the Speaker track.' };
  if (key === avatar.speaker.media) return { episode, id };
  const user = speakerOf(next, key);
  if (user) return { episode, error: `${fileName(media, key)} is already another Avatar's Speaker track.` };
  const old = episode.media[avatar.speaker.media];
  const s = { ...avatar.speaker, media: key };
  // the noise floor was the old recording's
  delete s.noiseFloorDb;
  if (!s.volumeSetByHand) s.volumeDb = 0;
  next = { ...next, avatars: next.avatars.map(a => a.id === id ? { ...a, speaker: s } : a) };
  return { episode: next, id, lengthChanged: (old?.durationFrames ?? 0) !== media.durationFrames };
}

/** Sets or clears an Avatar's name (empty: the Character's name). */
export function renameAvatar(episode: Episode, id: string, name: string): Episode {
  const avatar = episode.avatars.find(a => a.id === id), trimmed = name.trim();
  if (!avatar || (avatar.name ?? '') === trimmed) return episode;
  const renamed: Avatar = { ...avatar, name: trimmed };
  if (!trimmed) delete renamed.name;
  return { ...episode, avatars: episode.avatars.map(a => a.id === id ? renamed : a) };
}

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** A short random id (8 chars) not in `taken`. */
export function newId(taken: Iterable<string> = [], random: () => number = Math.random): string {
  const used = new Set(taken);
  for (;;) {
    let id = '';
    for (let i = 0; i < 8; i++) id += ALPHABET[Math.floor(random() * ALPHABET.length)];
    if (!used.has(id)) return id;
  }
}

/** Every id used inside an Episode (media keys, avatars, markers, ranges and clips). */
export function episodeIds(episode: import('./types').Episode): Set<string> {
  const ids = new Set(Object.keys(episode.media));
  for (const a of episode.avatars) {
    ids.add(a.id);
    for (const item of [...a.motions, ...a.expressions, ...a.poseSwitches, ...a.muteMouth]) ids.add(item.id);
  }
  for (const clip of [...episode.background, ...episode.overlays.flat()]) ids.add(clip.id);
  return ids;
}

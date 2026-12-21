// Client routes of the one React SPA (spec §1). /render is a separate HTML entry, not a route here.
export type Route =
  | { page: 'home' }
  | { page: 'character'; characterId: string }
  | { page: 'rig'; characterId: string | null; poseId: string | null }
  | { page: 'episode'; episodeId: string }
  | { page: 'not-found'; path: string };

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return null; } };

/** Maps a pathname to a route. Trailing slashes are ignored; a bad escape is not found. */
export function matchRoute(pathname: string): Route {
  const parts = pathname.split('/').filter(Boolean).map(decode);
  if (parts.some(p => p === null)) return { page: 'not-found', path: pathname };
  const [head, a, b, ...rest] = parts as string[];
  if (!head) return { page: 'home' };
  if (head === 'library' && a && !b) return { page: 'character', characterId: a };
  // /rig alone opens the rig editor on its bundled sample (upstream's behaviour) until #32
  // routes Poses through the server
  if (head === 'rig' && !a) return { page: 'rig', characterId: null, poseId: null };
  if (head === 'rig' && a && b && !rest.length) return { page: 'rig', characterId: a, poseId: b };
  if (head === 'episode' && a && !b) return { page: 'episode', episodeId: a };
  return { page: 'not-found', path: pathname };
}

/** The path of a route (ids are escaped). */
export function routePath(route: Exclude<Route, { page: 'not-found' }>): string {
  const e = encodeURIComponent;
  switch (route.page) {
    case 'home': return '/';
    case 'character': return `/library/${e(route.characterId)}`;
    case 'rig': return route.characterId && route.poseId ? `/rig/${e(route.characterId)}/${e(route.poseId)}` : '/rig';
    case 'episode': return `/episode/${e(route.episodeId)}`;
  }
}

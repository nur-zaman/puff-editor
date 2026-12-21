import { describe, expect, it } from 'vitest';
import { matchRoute, routePath } from '../src/app/routes';

describe('client routes', () => {
  it('maps the four spec routes', () => {
    expect(matchRoute('/')).toEqual({ page: 'home' });
    expect(matchRoute('/library/miko')).toEqual({ page: 'character', characterId: 'miko' });
    expect(matchRoute('/rig/miko/standing')).toEqual({ page: 'rig', characterId: 'miko', poseId: 'standing' });
    expect(matchRoute('/episode/ep-1')).toEqual({ page: 'episode', episodeId: 'ep-1' });
  });

  it('/rig alone is the rig editor on its bundled sample', () => {
    expect(matchRoute('/rig')).toEqual({ page: 'rig', characterId: null, poseId: null });
  });

  it('ignores trailing slashes and decodes ids', () => {
    expect(matchRoute('/library/miko/')).toEqual({ page: 'character', characterId: 'miko' });
    expect(matchRoute('/episode/a%20b')).toEqual({ page: 'episode', episodeId: 'a b' });
  });

  it('anything else is not found', () => {
    for (const p of ['/library', '/library/a/b', '/rig/miko', '/rig/a/b/c', '/episode', '/render', '/x', '/episode/%E0%A4%A'])
      expect(matchRoute(p).page, p).toBe('not-found');
  });

  it('routePath round-trips', () => {
    const routes = [{ page: 'home' }, { page: 'character', characterId: 'a b' }, { page: 'rig', characterId: 'c', poseId: 'p/q' }, { page: 'rig', characterId: null, poseId: null }, { page: 'episode', episodeId: 'é' }] as const;
    for (const r of routes) expect(matchRoute(routePath(r))).toEqual(r);
  });
});

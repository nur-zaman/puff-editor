// The timeline's automatic Motions (#66): what the behavior plan places, read for each Avatar.
import { describe, expect, it } from 'vitest';
import { createEpisode } from '../src/episode/create';
import type { Avatar, Episode } from '../src/episode/types';
import { automaticMotions } from '../src/scene/inputs';
import { IDLE_IDS } from '../src/behavior/plan';

const avatar = (id: string, o: Partial<Avatar> = {}): Avatar => ({ id, characterId: 'c', initialPoseId: 'sit', seed: 1, idleMotions: true, listeningReactions: true,
  speaker: { media: `m-${id}`, volumeDb: 0 }, layout: { x: 100, y: 0, scale: 1, flip: false }, motions: [], expressions: [], poseSwitches: [], muteMouth: [], ...o });
function episode(o: Partial<Avatar> = {}): Episode {
  const e = createEpisode();
  e.media = { 'm-a': { file: 'a.wav', kind: 'audio', sha256: 'sa', durationFrames: 1800 } };
  e.avatars = [avatar('a', o)];
  return e;
}

describe('automaticMotions', () => {
  it('lists the idle one-shots of a silent Avatar (no loudness yet: nobody talks), none of them manual', () => {
    const [autos] = automaticMotions(episode(), {});
    expect(autos.length).toBeGreaterThan(2);
    for (const m of autos) {
      expect(m.manual).toBe(false);
      expect(IDLE_IDS).toContain(m.id);
      expect(m.start).toBeGreaterThanOrEqual(0);
      expect(m.start).toBeLessThan(1800);
    }
  });

  it('follows the Idle motions toggle and the seed', () => {
    expect(automaticMotions(episode({ idleMotions: false }), {})[0]).toEqual([]);
    const key = (seed: number) => automaticMotions(episode({ seed }), {})[0].map(m => `${m.id}@${m.start}`).join(' ');
    expect(key(1)).toBe(key(1));
    expect(key(2)).not.toBe(key(1));
  });

  it('leaves out manual Motions, and drops the automatic ones within 1 s of them', () => {
    const [before] = automaticMotions(episode(), {});
    const at = before[0].start;
    const [after] = automaticMotions(episode({ motions: [{ id: 'm', at, motion: 'nod' }] }), {});
    expect(after.some(m => Math.abs(m.start - at) < 30)).toBe(false);
    expect(after.every(m => !m.manual)).toBe(true);
  });
});

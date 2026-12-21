import { describe, expect, it } from 'vitest';
import type { EpisodeSummary } from '../src/home/api';
import { formatEdited, formatLength, freeId, groupEpisodes, sizeBadge, slugify } from '../src/home/format';

const ep = (id: string, updatedAt: string, o: Partial<EpisodeSummary> = {}): EpisodeSummary =>
  ({ id, name: id, width: 1920, height: 1080, short: false, lengthFrames: 0, updatedAt, parentId: null, readOnly: false, ...o });

describe('home page helpers', () => {
  it('slugify makes server-valid ids', () => {
    expect(slugify('Episode 12: The Return!')).toBe('episode-12-the-return');
    expect(slugify('Café Ünïcode')).toBe('cafe-unicode');
    expect(slugify('  --  ')).toBe('');
    expect(slugify('x'.repeat(80))).toHaveLength(63);
    expect(slugify('日本語')).toBe('');
  });

  it('freeId numbers duplicates and falls back for names with no slug', () => {
    expect(freeId('Ep', [], 'episode')).toBe('ep');
    expect(freeId('Ep', ['ep', 'ep-2'], 'episode')).toBe('ep-3');
    expect(freeId('日本語', [], 'character')).toBe('character');
    expect(freeId('x'.repeat(70), ['x'.repeat(63)], 'e')).toMatch(/^x{61}-2$/);
  });

  it('formats lengths at 30 fps', () => {
    expect(formatLength(0)).toBe('0:00');
    expect(formatLength(30 * 65 + 29)).toBe('1:05');
    expect(formatLength(30 * 3725)).toBe('1:02:05');
  });

  it('formats last edited relative to now', () => {
    const now = new Date(2026, 11, 21, 15, 0, 0);
    expect(formatEdited(new Date(2026, 11, 21, 14, 59, 30).toISOString(), now)).toBe('just now');
    expect(formatEdited(new Date(2026, 11, 21, 14, 30).toISOString(), now)).toBe('30 min ago');
    expect(formatEdited(new Date(2026, 11, 21, 9, 0).toISOString(), now)).toBe('6 h ago');
    expect(formatEdited(new Date(2026, 11, 20, 23, 0).toISOString(), now)).toBe('yesterday');
    expect(formatEdited('garbage', now)).toBe('');
  });

  it('groups Shorts under their parent, newest first; orphans stay top level', () => {
    const rows = groupEpisodes([
      ep('a', '2026-12-01T00:00:00Z'),
      ep('b', '2026-12-05T00:00:00Z'),
      ep('a-short-1', '2026-12-02T00:00:00Z', { short: true, parentId: 'a' }),
      ep('a-short-2', '2026-12-03T00:00:00Z', { short: true, parentId: 'a' }),
      ep('orphan', '2026-12-04T00:00:00Z', { short: true, parentId: 'deleted' }),
    ]);
    expect(rows.map(r => [r.episode.id, r.shorts.map(s => s.id)])).toEqual([
      ['b', []], ['orphan', []], ['a', ['a-short-2', 'a-short-1']],
    ]);
  });

  it('a Short of a Short, and parent cycles, still appear exactly once', () => {
    const rows = groupEpisodes([
      ep('a', '2026-12-01T00:00:00Z'),
      ep('s1', '2026-12-02T00:00:00Z', { parentId: 'a' }),
      ep('s2', '2026-12-03T00:00:00Z', { parentId: 's1' }),
      ep('x', '2026-12-04T00:00:00Z', { parentId: 'y' }),
      ep('y', '2026-12-05T00:00:00Z', { parentId: 'x' }),
      ep('self', '2026-12-06T00:00:00Z', { parentId: 'self' }),
    ]);
    const all = rows.flatMap(r => [r.episode.id, ...r.shorts.map(s => s.id)]);
    expect(all.sort()).toEqual(['a', 's1', 's2', 'self', 'x', 'y']);
    expect(rows.find(r => r.episode.id === 'a')!.shorts.map(s => s.id)).toEqual(['s1']);
  });

  it('size badges', () => {
    expect(sizeBadge({ width: 1920, height: 1080, short: false })).toBe('16:9');
    expect(sizeBadge({ width: 1080, height: 1920, short: true })).toBe('Short');
    expect(sizeBadge({ width: 1080, height: 1080, short: false })).toBe('1080×1080');
  });
});

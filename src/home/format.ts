// Pure formatting and grouping for the home page.
import type { EpisodeSummary } from './api';

/** Ids are fixed slugs set at creation (spec §1): lower-case letters, digits and dashes. */
export function slugify(name: string): string {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '');
}

/** A free id from a name: the slug, then slug-2, slug-3… */
export function freeId(name: string, taken: Iterable<string>, fallback: string): string {
  const used = new Set(taken);
  const base = slugify(name) || fallback;
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const id = `${base.slice(0, 63 - String(n).length - 1)}-${n}`;
    if (!used.has(id)) return id;
  }
}

/** Frames at 30 fps → m:ss, or h:mm:ss from an hour. */
export function formatLength(frames: number): string {
  const s = Math.floor(frames / 30), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** "just now", "5 min ago", "3 h ago", "yesterday", else a date. */
export function formatEdited(iso: string, now = new Date()): string {
  const then = new Date(iso), diff = (now.getTime() - then.getTime()) / 1000;
  if (!Number.isFinite(diff)) return '';
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400 && then.getDate() === now.getDate()) return `${Math.floor(diff / 3600)} h ago`;
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (then.toDateString() === yesterday.toDateString()) return 'yesterday';
  return then.toLocaleDateString(undefined, { year: then.getFullYear() === now.getFullYear() ? undefined : 'numeric', month: 'short', day: 'numeric' });
}

export interface EpisodeRow { episode: EpisodeSummary; shorts: EpisodeSummary[] }
/**
 * Episodes newest first, with each Short listed under its parent (newest first). Only one level
 * nests: a Short whose parent is gone, is itself nested, or is part of a cycle is listed at the
 * top level, so every Episode appears exactly once.
 */
export function groupEpisodes(episodes: EpisodeSummary[]): EpisodeRow[] {
  const byNewest = [...episodes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const ids = new Set(episodes.map(e => e.id));
  const hasParent = (e: EpisodeSummary) => !!e.parentId && e.parentId !== e.id && ids.has(e.parentId);
  const roots = new Set(episodes.filter(e => !hasParent(e)).map(e => e.id));
  const children = new Map<string, EpisodeSummary[]>();
  const rows: EpisodeRow[] = [];
  for (const e of byNewest) {
    if (hasParent(e) && roots.has(e.parentId!)) {
      if (!children.has(e.parentId!)) children.set(e.parentId!, []);
      children.get(e.parentId!)!.push(e);
    } else rows.push({ episode: e, shorts: [] });
  }
  for (const row of rows) row.shorts = children.get(row.episode.id) ?? [];
  return rows;
}

/** The size badge: "Short" for portrait, "16:9" for 16:9, else the pixel size. */
export function sizeBadge(e: { width: number; height: number; short: boolean }): string {
  if (e.short) return 'Short';
  return e.width * 9 === e.height * 16 ? '16:9' : `${e.width}×${e.height}`;
}

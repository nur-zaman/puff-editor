import type { Episode } from './types';

/** Recursively freezes a document: the Episode is immutable in memory (spec §2). */
export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v, seen);
  }
  return value;
}

/** Undo history: one snapshot per committed gesture. Not persisted. */
export class EpisodeHistory {
  private past: Episode[] = [];
  private future: Episode[] = [];
  present: Episode;
  constructor(initial: Episode, private limit = 500) { this.present = deepFreeze(initial); }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  /** Commits a new document (pointer-up, dialog OK). A no-op when nothing changed. */
  commit(next: Episode): Episode {
    if (next === this.present) return this.present;
    this.past.push(this.present);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    this.present = deepFreeze(next);
    return this.present;
  }
  /**
   * Folds a follow-up change into the latest step (auto-level after an add) while the present is
   * still `since`; once anything else was committed, undone or redone, it is a step of its own.
   */
  amend(next: Episode, since: Episode): Episode {
    if (next === this.present) return this.present;
    if (this.present !== since) return this.commit(next);
    this.future = [];
    this.present = deepFreeze(next);
    return this.present;
  }
  undo(): Episode {
    const previous = this.past.pop();
    if (previous) { this.future.push(this.present); this.present = previous; }
    return this.present;
  }
  redo(): Episode {
    const next = this.future.pop();
    if (next) { this.past.push(this.present); this.present = next; }
    return this.present;
  }
}

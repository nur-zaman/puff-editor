import { SCHEMA_VERSION } from './types';

/** migrations[N] upgrades a schemaVersion-N document to N+1. Chained on load. */
export type Migration = (doc: Record<string, unknown>) => Record<string, unknown>;
export const MIGRATIONS: Record<number, Migration> = {};

export interface Loaded {
  doc: Record<string, unknown>;
  /** The file's version before migration (equal to the current one when nothing ran). */
  fromVersion: number;
  /** A file written by a newer app opens read-only, untouched. */
  readOnly: boolean;
}

/** Runs the chained migrate_N→N+1 functions on a parsed episode.json. */
export function migrateEpisode(raw: unknown, current = SCHEMA_VERSION, migrations = MIGRATIONS): Loaded {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('episode.json is not an object');
  const fromVersion = (raw as { schemaVersion?: unknown }).schemaVersion;
  if (!Number.isInteger(fromVersion) || (fromVersion as number) < 1) throw new Error('episode.json has no valid schemaVersion');
  if ((fromVersion as number) > current) return { doc: raw as Record<string, unknown>, fromVersion: fromVersion as number, readOnly: true };
  let doc = structuredClone(raw) as Record<string, unknown>;
  for (let v = fromVersion as number; v < current; v++) {
    const step = migrations[v];
    if (!step) throw new Error(`No migration from schemaVersion ${v}`);
    doc = { ...step(doc), schemaVersion: v + 1 };
  }
  return { doc, fromVersion: fromVersion as number, readOnly: false };
}

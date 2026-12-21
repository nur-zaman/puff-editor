import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * A scratch folder for tests that read the owner's own recordings: files derived from user media
 * stay in the (git-ignored) Workspace, never in the system temp folder (CLAUDE.md).
 */
export function userMediaScratch(prefix: string) {
  const base = resolve(process.env.PUFF_WORKSPACE || 'workspace', '.test-scratch');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, prefix));
}

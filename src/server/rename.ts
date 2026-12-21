// rename() over a file that another handle has open fails on Windows with EPERM, even when that
// handle is only reading: antivirus, the indexer, an editor or a script polling the file. Such
// holds are brief, so retry.
import { rename } from 'node:fs/promises';

/** rename(from, to), retried with backoff (about 1.5 s in all) while the target is briefly held. */
export async function renameRetrying(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return; }
    catch (error) {
      if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await new Promise(done => setTimeout(done, 50 * 2 ** attempt));
    }
  }
}

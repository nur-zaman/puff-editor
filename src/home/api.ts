// The Workspace server's JSON routes used by the home page (ADR 0004).
export interface CharacterSummary { id: string; name: string; poses: { id: string; name: string }[]; thumbnail: string | null }
export interface EpisodeSummary { id: string; name: string; width: number; height: number; short: boolean; lengthFrames: number; updatedAt: string; parentId: string | null; readOnly: boolean }
export interface WorkspaceContext { workspacePath: string; displayPath: string }

export class ApiError extends Error { constructor(readonly status: number, message: string) { super(message); } }

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/${path}`, { ...init, headers: init?.body ? { 'Content-Type': 'application/json' } : undefined });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, typeof body.error === 'string' ? body.error : `${r.status} ${r.statusText}`);
  return body as T;
}

export const api = {
  context: () => call<WorkspaceContext>('context'),
  characters: () => call<{ characters: CharacterSummary[] }>('library').then(r => r.characters),
  episodes: () => call<{ episodes: EpisodeSummary[] }>('episodes').then(r => r.episodes),
  createCharacter: (id: string, name: string) => call<{ id: string }>('library', { method: 'POST', body: JSON.stringify({ id, name }) }),
  createEpisode: (id: string) => call<{ id: string }>('episodes', { method: 'POST', body: JSON.stringify({ id, kind: 'landscape' }) }),
  importCharacter: async (zip: Blob) => {
    const r = await fetch('/api/library/import', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(r.status, typeof body.error === 'string' ? body.error : `${r.status} ${r.statusText}`);
    return body as { id: string; name: string };
  },
  emptyTrash: () => call<{ emptied: boolean }>('trash/empty', { method: 'POST' }),
};

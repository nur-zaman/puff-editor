// The Workspace server's Library routes used by the Character page (ADR 0004).
import { ApiError } from '../home/api';
import type { Align, PoseInfo } from './compat';

export interface CharacterDetail { id: string; name: string; poses: { id: string; name: string; align: Align }[]; poseStatus: Record<string, PoseInfo['status']> }
export interface WorkspaceContext { workspacePath: string }

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/${path}`, init);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const users = body?.detail?.episodes;
    throw new ApiError(r.status, (typeof body.error === 'string' ? body.error : `${r.status} ${r.statusText}`) + (Array.isArray(users) && users.length ? ` Used by: ${users.join(', ')}.` : ''));
  }
  return body as T;
}
const json = (method: string, value: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
const e = encodeURIComponent;

export const libraryApi = {
  character: (id: string) => call<CharacterDetail>(`library/${e(id)}`),
  context: () => call<WorkspaceContext>('context'),
  rename: (id: string, name: string) => call<CharacterDetail>(`library/${e(id)}`, json('PATCH', { name })),
  setAlign: (id: string, poseId: string, align: Align) => call<CharacterDetail>(`library/${e(id)}`, json('PATCH', { poses: [{ id: poseId, align }] })),
  newPose: (id: string, poseId: string, name: string, png: Blob) =>
    call<{ id: string }>(`library/${e(id)}/poses?id=${e(poseId)}&name=${e(name)}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png }),
  deletePose: (id: string, poseId: string) => call<{ deleted: string }>(`library/${e(id)}/poses/${e(poseId)}`, { method: 'DELETE' }),
};

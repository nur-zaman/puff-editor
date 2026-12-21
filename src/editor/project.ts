import { parseRig } from '../rig/validate';
import type { Rig } from '../rig/types';
import type { LocalProject, LocalProjectEntry } from '../project-types';
export type { LocalProject, LocalProjectEntry } from '../project-types';

export interface ProjectAssets {
  sourceUrl: string;
  assets: Record<string, string>;
  rig?: Rig;
  urls: string[];
}
/** The Pose lock token of this tab (Workspace Poses); writes send it as X-Lock-Token. */
let poseLockToken: string | null = null;
export function setPoseLockToken(token: string | null) { poseLockToken = token; }
const writeHeaders = (): Record<string, string> => ({ 'Content-Type': 'application/json', ...(poseLockToken ? { 'X-Lock-Token': poseLockToken } : {}) });

/** A Workspace Pose as a project, served by the server at /__studio/poses/<c>/<p>/ (spec §1). */
export async function openWorkspacePose(pose: { characterId: string; poseId: string }): Promise<LocalProject> {
  const response = await fetch(`/__studio/poses/${encodeURIComponent(pose.characterId)}/${encodeURIComponent(pose.poseId)}`);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'The Pose could not be opened.');
  return body as LocalProject;
}

export async function localProjects(): Promise<LocalProjectEntry[] | null> {
  if (!import.meta.env.DEV) return null;
  try {
    const response = await fetch('/__studio/projects');
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return null;
    const list = await response.json();
    return Array.isArray(list) ? list : null;
  } catch { return null; }
}
const baseUrl = (project: LocalProject) => project.baseUrl ?? `/__studio/projects/${encodeURIComponent(project.name)}/`;
export async function repositoryContext(): Promise<{ rootPath: string; displayRootPath: string } | null> {
  if (!import.meta.env.DEV) return null;
  try { const response = await fetch('/__studio/context'); return response.ok && response.headers.get('content-type')?.includes('application/json') ? await response.json() : null; } catch { return null; }
}
export async function copySample(rig: Rig): Promise<LocalProject> {
  const response = await fetch('/__studio/copy-sample', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rig) });
  if (!response.ok) throw new Error('Could not copy the sample.');
  return response.json();
}
export async function revealRepository() {
  const response = await fetch('/__studio/reveal', { method: 'POST' });
  if (!response.ok) throw new Error('Could not open repository.');
}
export const variantNames = ['eyes_closed', 'eyes_half', 'eyes_smile', 'mouth_a', 'mouth_a_half', 'mouth_i', 'mouth_o'] as const;
export type VariantName = typeof variantNames[number];
export interface VariantRequest { name: VariantName; prompt: string; maskUrl: string }
export interface JobResult { path: string; log: string; requests?: VariantRequest[] }
export type ProjectJob = 'rebuild' | 'variant-requests' | 'import-variants';
export class ProjectJobError extends Error {
  constructor(public code: string, public log = '') { super(code); }
}
export async function runProjectJob(project: LocalProject, action: ProjectJob, rig: Rig, files: File[] = []): Promise<JobResult> {
  let body: object = { rig };
  if (action === 'import-variants') {
    if (!files.length || files.length > 7 || new Set(files.map(file => file.name)).size !== files.length || files.some(file => !variantNames.some(name => file.name === `${name}.png`) || file.size > 24 * 1024 * 1024) || files.reduce((sum, file) => sum + file.size, 0) > 26 * 1024 * 1024) throw new ProjectJobError('invalidImages');
    body = { files: await Promise.all(files.map(file => new Promise<{ name: string; data: string }>((done, reject) => {
      const reader = new FileReader(); reader.onload = () => done({ name: file.name, data: String(reader.result).split(',')[1] }); reader.onerror = () => reject(new ProjectJobError('invalidImages')); reader.readAsDataURL(file);
    }))) };
  }
  const response = await fetch(`${baseUrl(project)}${action}`, { method: 'POST', headers: writeHeaders(), body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new ProjectJobError(result.code ?? (response.status === 400 && action === 'import-variants' ? 'invalidImages' : 'toolFailed'), result.log ?? result.error);
  return result;
}
export async function projectVariantRequests(project: LocalProject): Promise<VariantRequest[]> {
  try { return (await jsonFile(`${baseUrl(project)}variants`)).requests ?? []; } catch { return []; }
}
async function jsonFile(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Project could not load.');
  return response.json();
}
export async function openLocalProject(project: LocalProject): Promise<ProjectAssets> {
  const base = baseUrl(project), metadata = await jsonFile(`${base}built/layers.json`), version = `?v=${Date.now()}`;
  const raw = await jsonFile(`${base}${project.rigFile ?? 'rig.json'}`);
  // A draft with built layers can use the curves recorded by build-layers.
  if (project.rigFile === 'rig.draft.json' && Array.isArray(metadata.eyes)) raw.eyes = raw.eyes.map((eye: object, index: number) => ({ ...eye, ...metadata.eyes[index] }));
  const rig = parseRig(raw);
  const assets: Record<string, string> = {};
  for (const name of ['layers.json', 'base.png', 'hairmask.png', ...Object.keys(metadata.layers).map(name => `${name}.png`)]) assets[name] = `${base}built/${name}${version}`;
  if (project.hasSprites) {
    const sprites = await jsonFile(`${base}built/sprites/sprites.json`);
    assets['sprites/sprites.json'] = `${base}built/sprites/sprites.json${version}`;
    for (const name of Object.keys(sprites.layers)) assets[`sprites/${name}.png`] = `${base}built/sprites/${name}.png${version}`;
  }
  // Check images before replacing the editor's current project.
  const urls = [`${base}source.png${version}`, ...Object.entries(assets).filter(([name]) => name.endsWith('.png')).map(([, url]) => url)];
  await Promise.all(urls.map(url => new Promise<void>((done, reject) => {
    const image = new Image(); image.onload = () => done(); image.onerror = () => reject(new Error('Missing project image.')); image.src = url;
  })));
  return { sourceUrl: `${base}source.png${version}`, assets, rig, urls: [] };
}
export async function projectAction(project: LocalProject, action: 'rig' | 'reveal', rig?: Rig): Promise<{ path: string }> {
  const response = await fetch(`${baseUrl(project)}${action}`, { method: 'POST', headers: writeHeaders(), body: rig ? JSON.stringify(rig) : '{}' });
  if (!response.ok) throw new Error('Project operation failed.');
  return response.json();
}

export function sampleImagesAvailable(): Promise<boolean> {
  return Promise.all(['/miko-qipao/source.png', '/miko-qipao/built/base.png'].map(url => new Promise<boolean>(resolve => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  }))).then(results => results.every(Boolean));
}

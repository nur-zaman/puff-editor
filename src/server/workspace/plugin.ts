import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';
import { createWorkspaceServer, type WorkspaceServer } from './http';

/** The Workspace root: PUFF_WORKSPACE, else ./workspace beside the app (spec §1). */
export const workspaceRoot = (appRoot: string, env = process.env) => resolve(env.PUFF_WORKSPACE || join(appRoot, 'workspace'));

/** Serves one Workspace per server run from the Vite dev server. */
export function workspacePlugin(appRoot: string): Plugin & { workspace: () => WorkspaceServer | null } {
  const root = workspaceRoot(appRoot);
  let server: WorkspaceServer | null = null;
  const inside = (file: string) => { const rel = relative(root, file); return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel)); };
  return {
    name: 'puff-workspace',
    workspace: () => server,
    // the Workspace holds media and renders: Vite's own file watcher must not crawl it
    config: () => ({ server: { watch: { ignored: [(file: string) => inside(resolve(file))] } } }),
    configureServer(vite) {
      const segmentFrames = Number(process.env.PUFF_RENDER_SEGMENT_FRAMES) || undefined;
      const renderStallMs = Number(process.env.PUFF_RENDER_STALL_MS) || undefined;
      server = createWorkspaceServer(root, { appRoot, segmentFrames, renderStallMs });
      vite.config.logger.info(`  Workspace: ${root}`);
      // probe the GPU H.264 encoders now, not when the first render starts (#80)
      void server.renders.videoEncoder().then(
        c => vite.config.logger.info(`  Video encoder: ${c.encoder}${c.hardware ? ' (GPU)' : ''}, ${c.reason}`),
        e => vite.config.logger.warn(`  Video encoder: ${e instanceof Error ? e.message : e}`));
      // the render page is its own lean entry (spec §11)
      vite.middlewares.use((req, _res, next) => { if (req.url === '/render' || req.url?.startsWith('/render?')) req.url = `/render.html${req.url.slice(7)}`; next(); });
      vite.middlewares.use((req, res, next) => { void server!.handle(req, res).then(handled => { if (!handled) next(); }, next); });
      vite.httpServer?.on('close', () => server?.close());
    },
  };
}

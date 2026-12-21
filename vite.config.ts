import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { localProjectsPlugin } from './src/server/local-projects';
import { workspacePlugin } from './src/server/workspace/plugin';
const appRoot = fileURLToPath(new URL('.', import.meta.url));
const workspace = workspacePlugin(appRoot);
// the rig editor opens Workspace Poses through the same server, with the Workspace's Pose locks
const poseAccess = () => { const ws = workspace.workspace(); return ws ? { workspace: ws.root, holds: (resource: string, token: string | undefined) => ws.locks.holds(resource, token) } : null; };
export default defineConfig({
  server: { host: '127.0.0.1' },
  plugins: [react(), localProjectsPlugin(appRoot, poseAccess), workspace, {
    name: 'sample-rig',
    resolveId(id) {
      if (id === 'virtual:sample-rig') return '\0sample-rig';
    },
    load(id) {
      if (id === '\0sample-rig') {
        const json = readFileSync(new URL('./samples/miko-qipao/rig.json', import.meta.url), 'utf8');
        return `export default ${json}`;
      }
    },
  }],
  publicDir: 'samples',
  build: { rollupOptions: { input: { editor: 'index.html', render: 'render.html' } } },
  test: { include: ['tests/**/*.test.ts'] },
});

/// <reference types="vitest/config" />
import { defineConfig } from 'vite'; // not vitest/config: an installed copy has no dev dependencies
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isAbsolute, relative, resolve } from 'node:path';
import { localProjectsPlugin } from './src/server/local-projects';
import { workspacePlugin } from './src/server/workspace/plugin';
const appRoot = fileURLToPath(new URL('.', import.meta.url));
const DATA_DIRS = ['workspace', 'projects', 'work', 'vendor', 'release', 'test-results', 'playwright-report'].map(dir => resolve(appRoot, dir));
const workspace = workspacePlugin(appRoot);
// the rig editor opens Workspace Poses through the same server, with the Workspace's Pose locks
const poseAccess = () => { const ws = workspace.workspace(); return ws ? { workspace: ws.root, holds: (resource: string, token: string | undefined) => ws.locks.holds(resource, token) } : null; };
export default defineConfig({
  // the data folders (Workspace, rig projects, scratch, bundled tools, installer builds, test output) aren't source: Vite
  // doesn't watch them, and on Windows its open folder handles would block renames there. Vite
  // hands ignore functions forward-slash paths, so compare with relative(), not string prefixes
  server: { host: '127.0.0.1', watch: { ignored: [(file: string) => DATA_DIRS.some(dir => { const rel = relative(dir, resolve(file)); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)); })] } },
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

import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
const port = Number(process.env.PLAYWRIGHT_PORT ?? 5173);
const baseURL = `http://127.0.0.1:${port}`;
export const isolatedPort = Number(process.env.PLAYWRIGHT_ISOLATED_PORT ?? 5179);
export const isolatedWorkspace = resolve('work/e2e-workspace');

export default defineConfig({
  testDir: 'e2e',
  // Real layer builds and pixel comparisons must not compete for GPU/CPU resources.
  workers: 1,
  use: {
    baseURL,
    viewport: { width: 1440, height: 1000 },
  },
  webServer: [{
    command: `npm run dev -- --port ${port}`,
    url: baseURL,
    reuseExistingServer: true,
  }, {
    // a second server on a throwaway Workspace (git-ignored work/), for specs that create and
    // delete Episodes and Characters; e2e/home.spec.ts empties it first
    command: `npm run dev -- --port ${isolatedPort} --strictPort`,
    url: `http://127.0.0.1:${isolatedPort}`,
    reuseExistingServer: false,
    // short render segments, so a few seconds of render still cover several segments and a concat
    env: { PUFF_WORKSPACE: isolatedWorkspace, PUFF_RENDER_SEGMENT_FRAMES: '45' },
  }],
});

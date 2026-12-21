import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

// A 60-frame, 30 fps H.264 test video (keyframe every 30 frames, with B-frames) made at test time
// in the git-ignored work/ folder: frame k is solid grey 4k.
const dir = path.resolve('work/e2e-clips');
const file = path.join(dir, 'count.mp4');
test.beforeAll(() => {
  mkdirSync(dir, { recursive: true });
  const raw = Buffer.alloc(64 * 64 * 3 * 60);
  for (let k = 0; k < 60; k++) for (let p = 0; p < 64 * 64; p++) {
    const o = (k * 64 * 64 + p) * 3;
    raw[o] = raw[o + 1] = raw[o + 2] = k * 4;
  }
  const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '64x64', '-r', '30', '-i', '-',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-bf', '2', '-crf', '0', file], { input: raw });
  expect(r.status, String(r.stderr)).toBe(0);
});

test('video clips decode frame-exactly: last frame ≤ t, seeks, hold, loop', async ({ page }) => {
  await page.goto('/dev/clips.html');
  const r = await page.evaluate(url => (window as unknown as { runClipCheck(u: string): Promise<Record<string, unknown>> }).runClipCheck(url), '/work/e2e-clips/count.mp4');
  expect(r.durationUs).toBe(2_000_000);
  expect(r.sequential).toEqual(Array.from({ length: 60 }, (_, k) => k));
  expect(r.justBefore).toEqual([0, 28, 29, 30, 58]);
  expect(r.seeks).toEqual([10, 45, 3, 59, 0]);
  expect(r.holdSeeks).toBe(0);
  expect(r.concurrent).toEqual([10, 5, 40, 41]);
  // a boxless Overlay whose media has no size yet covers the frame with the decoded size (square)
  expect(r.boxless).toEqual({ x: 0, y: -420, w: 1920, h: 1920 });
  expect(r.errors).toEqual(['broken']);
  // [frame, Background (loops over 60 frames), Overlay (starts at 100 with sourceIn 50, holds at 59)]
  expect(r.episodeFrames).toEqual([
    [0, 0, -1], [59, 59, -1], [60, 0, -1], [75, 15, -1], [100, 40, 50], [105, 45, 55],
    [109, 49, 59], [110, 50, 59], [140, 20, 59], [200, 20, 59], [601, 1, 59],
  ]);
  // a square video covers the 16:9 frame: full width, centred vertically
  // through the compositor: frame 140 shows Background source frame 20, Overlay frame 59 in its box
  expect(r.composited).toEqual({ background: 20, overlay: 59, outsideBox: 20 });
  expect(r.backgroundBox).toEqual({ x: 0, y: -420, w: 1920, h: 1920 });
});

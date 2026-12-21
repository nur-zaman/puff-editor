import { expect, test } from '@playwright/test';

// The shared WebGL2 compositor with the real engine: two Avatars (one flipped, mid-crossfade)
// over a two-colour background, read back through the flip pass and PBOs.
test('compositor: layer order, flip, straight alpha, crossfade mix', async ({ page }) => {
  await page.goto('/dev/compositor.html');
  const r = await page.evaluate(() => (window as unknown as { checkResult: Promise<Record<string, Record<string, number> & number[]>> }).checkResult);
  // readback rows come out top first: the background's top half is red, bottom half blue
  expect(r.mp4.topLeft).toEqual([200, 40, 40, 255]);
  expect(r.mp4.bottomLeft).toEqual([40, 40, 200, 255]);
  expect(r.mp4.length).toBe(1920 * 1080 * 4);
  // Alpha: Avatars only, on transparent
  expect(r.alpha.topLeft).toEqual([0, 0, 0, 0]);
  expect(r.alpha.coveredPixels ?? r.straightAlpha.coveredPixels).toBeGreaterThan(100_000);
  // straight alpha: colour × alpha equals the premultiplied render over black
  expect(r.straightAlpha.checked).toBeGreaterThan(1000);
  expect(r.straightAlpha.worstError).toBeLessThanOrEqual(1.5);
  // readbacks issued back to back each return the frame drawn before their call
  expect(r.inFlight).toEqual([[200, 40, 40, 255], [0, 0, 0, 0], [200, 40, 40, 255]]);
  expect(r.zeroWeightCovered).toBe(0);
  expect(r.afterDestroyMatches).toBe(true);
  // the crossfade is mix(A, B, t) of whole Poses
  expect(r.crossfadeWeights.reduce((a: number, b: number) => a + b, 0)).toBeCloseTo(1, 3);
  expect(r.crossfadeMix.differingChannels).toBeGreaterThan(1000);
  expect(r.crossfadeMix.worstError).toBeLessThanOrEqual(1);
});

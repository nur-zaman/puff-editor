// The Episode editor's shell (spec §8): header status, menus, shortcuts, narrow windows and keyboard use.
// Runs against the second dev server, whose Workspace is work/e2e-workspace (git-ignored).
import { expect, test, type Page } from '@playwright/test';
import { isolatedPort } from '../playwright.config';
import { seedEpisode } from './episode-fixture';

const base = `http://127.0.0.1:${isolatedPort}`;
const ID = 'sh-demo';

async function open(page: Page, width = 1600) {
  seedEpisode(ID);
  await page.setViewportSize({ width, height: 1000 });
  await page.goto(`${base}/episode/${ID}`);
  // the previous test's closed tab may still hold the Episode lock until it lapses: take over
  const banner = page.getByTestId('episode-lock'), chip = page.getByTestId('palette-item').first();
  await expect(banner.or(chip.and(page.locator('[draggable="true"]')))).toBeVisible();
  if (await banner.isVisible()) await banner.getByRole('button', { name: 'Open in this tab; take over' }).click();
  await expect(chip).toHaveAttribute('draggable', 'true');
}

test('a failed autosave shows in the header until an autosave succeeds (#62)', async ({ page }) => {
  await open(page);
  let fail = true;
  await page.route('**/api/episodes/*/autosave', route => fail
    ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'overlays[0][0].box is too small' }) })
    : route.continue());
  await page.keyboard.press('m');
  const status = page.getByTestId('save-status');
  await expect(status).toHaveText('Unsaved changes · Autosave failed: overlays[0][0].box is too small', { timeout: 8000 });
  await expect(status).toHaveClass(/error/);
  // still failing after another change: the message stays
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('m');
  await page.waitForTimeout(2600);
  await expect(status).toContainText('Autosave failed');
  // the next good autosave replaces it
  fail = false;
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('m');
  await expect(status).toContainText('autosaved', { timeout: 8000 });
  await expect(status).not.toHaveClass(/error/);
});

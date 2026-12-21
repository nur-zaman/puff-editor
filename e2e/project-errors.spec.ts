import { expect, test } from '@playwright/test';

const messages = {
  en: { unreadable: 'Cannot read this project.', missing: 'Required files are missing.', read: 'A file or folder could not be read.' },
  ja: { unreadable: 'このプロジェクトは読み取れません。', missing: '必要なファイルが足りません。', read: 'ファイルまたはフォルダを読み取れませんでした。' },
  zh: { unreadable: '无法读取此项目。', missing: '缺少必需文件。', read: '无法读取文件或文件夹。' },
};

for (const language of ['en', 'ja', 'zh'] as const) {
  test(`unreadable projects remain visible and disabled in the list (${language})`, async ({ page }, testInfo) => {
    await page.addInitScript(language => {
      localStorage.setItem('mesh-avatar-language', language);
      localStorage.setItem('mesh-avatar-guide-seen', '1');
    }, language);
    const opened: string[] = [];
    page.on('request', request => { if (request.url().includes('/__studio/projects/locked-project/')) opened.push(request.url()); });
    await page.route('**/__studio/projects', async route => {
      const response = await route.fetch();
      const sample = (await response.json()).filter((entry: { name: string }) => entry.name === 'sample-miko-qipao');
      await route.fulfill({ json: [...sample, { name: 'locked-project', relativePath: 'projects/locked-project', readOnly: false, error: { code: 'EACCES', path: 'projects/locked-project/rig.json' } }] });
    });
    await page.goto('/rig');
    await page.locator('.open-menu > summary').click();
    const blocked = page.getByTestId('project-locked-project');
    await expect(blocked).toBeDisabled();
    await expect(blocked).toContainText(messages[language].unreadable);
    await expect(blocked).toContainText('EACCES');
    await expect(blocked).toContainText('projects/locked-project/rig.json');
    await expect(blocked).not.toContainText('Invalid Date');
    expect(opened).toEqual([]);
    await testInfo.attach('project-menu', { body: await page.locator('.project-menu').screenshot(), contentType: 'image/png' });
    const sample = page.getByTestId('project-sample-miko-qipao');
    if (await sample.count()) {
      await expect(sample).toBeEnabled();
      await sample.click();
      await expect(page.getByTestId('project-location')).toBeVisible();
      await expect(page.getByTestId('preview-status')).toHaveAttribute('data-state', 'ready');
    }
  });
}

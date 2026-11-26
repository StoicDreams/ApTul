import { test, expect, openPage } from './support/site.mjs';

// What works without tracing. jsdom does not run the module script that sets up webui.worker, so tracing is
// tested in tests/browser/image-to-svg.spec.mjs.

const tool = page => page.locator('app-image-to-svg');

test.beforeEach(async ({ page }) => {
    await openPage(page, '/image-to-svg');
});

test('starts with only the file picker and settings', async ({ page }) => {
    await expect(tool(page).locator('.file-button')).toContainText('Choose an Image');
    await expect(tool(page).locator('.result')).toBeHidden();
    await expect(tool(page).locator('.status')).toBeHidden();
    await expect(tool(page).locator('input.background')).toBeChecked();
});

test('black and white has its own setting, in place of colors and background', async ({ page }) => {
    await expect(tool(page).locator('.threshold-box')).toBeHidden();
    await tool(page).locator('select.style').selectOption('bw');
    await expect(tool(page).locator('.threshold-box')).toBeVisible();
    await expect(tool(page).locator('.colors-box')).toBeHidden();
    await expect(tool(page).locator('.background-box')).toBeHidden();
    await tool(page).locator('select.style').selectOption('color');
    await expect(tool(page).locator('.colors-box')).toBeVisible();
    await expect(tool(page).locator('.threshold-box')).toBeHidden();
});

test('explains files that are not images it can trace', async ({ page }) => {
    await tool(page).locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await expect(tool(page).locator('.status')).toContainText('Choose a PNG, JPG, WebP, or BMP image');
    await expect(tool(page).locator('.result')).toBeHidden();
});

test('sliders show their values', async ({ page }) => {
    await tool(page).locator('input.speckle').fill('9');
    await expect(tool(page).locator('.speckle-value')).toHaveText('9');
});

test('has optional accessible name and description fields', async ({ page }) => {
    await expect(tool(page).getByLabel('Accessible name (optional)')).toHaveValue('');
    await expect(tool(page).getByLabel('Description (optional)')).toHaveValue('');
});

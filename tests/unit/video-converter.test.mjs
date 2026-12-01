import { test, expect, openPage } from './support/site.mjs';

// What works without the worker or WebCodecs, which jsdom doesn't have. Converting is tested in
// tests/browser/video-converter.spec.mjs.

const tool = page => page.locator('app-video-converter');

test.beforeEach(async ({ page }) => {
    await openPage(page, '/video-converter');
});

test('starts with only the file picker', async ({ page }) => {
    await expect(tool(page).locator('.file-button')).toContainText('Choose a Video');
    await expect(tool(page).locator('.about')).toBeHidden();
    await expect(tool(page).locator('.result')).toBeHidden();
});

test('offers every format, and takes WebM, MKV, and MPEG-TS files', async ({ page }) => {
    await expect(tool(page).locator('select.format option')).toHaveText(['MP4', 'MOV', 'WebM', 'MKV', 'M4A', 'WebM audio', 'WAV']);
    await expect(tool(page).locator('.file-name')).toHaveText('MP4, MOV, M4V, WebM, MKV, or MPEG-TS. Or drop one here.');
    const accept = await tool(page).locator('input[type=file]').getAttribute('accept');
    for (const type of ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.ts', '.mts', '.m2ts']) expect(accept).toContain(type);
});

test('explains files that are not MP4 or MOV videos', async ({ page }) => {
    await tool(page).locator('input[type=file]').setInputFiles({ name: 'notes.mp4', mimeType: 'video/mp4', buffer: Buffer.from('this is not a video at all') });
    await expect(tool(page).locator('.status')).toContainText('This is not a video this tool can read');
});

test('explains a video with no movie header', async ({ page }) => {
    // An ftyp and an mdat box, but no moov: a recording that was cut off.
    const ftyp = Buffer.from([0, 0, 0, 16, ...Buffer.from('ftypisom'), 0, 0, 2, 0]);
    const mdat = Buffer.from([0, 0, 0, 12, ...Buffer.from('mdat'), 1, 2, 3, 4]);
    await tool(page).locator('input[type=file]').setInputFiles({ name: 'cut.mp4', mimeType: 'video/mp4', buffer: Buffer.concat([ftyp, mdat]) });
    await expect(tool(page).locator('.status')).toContainText('no movie header');
});

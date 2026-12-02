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
    const accept = await tool(page).locator('input.video-file').getAttribute('accept');
    for (const type of ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.ts', '.mts', '.m2ts']) expect(accept).toContain(type);
});

test('explains files that are not MP4 or MOV videos', async ({ page }) => {
    await tool(page).locator('input.video-file').setInputFiles({ name: 'notes.mp4', mimeType: 'video/mp4', buffer: Buffer.from('this is not a video at all') });
    await expect(tool(page).locator('.status')).toContainText('This is not a video this tool can read');
});

test('explains a video with no movie header', async ({ page }) => {
    // An ftyp and an mdat box, but no moov: a recording that was cut off.
    const ftyp = Buffer.from([0, 0, 0, 16, ...Buffer.from('ftypisom'), 0, 0, 2, 0]);
    const mdat = Buffer.from([0, 0, 0, 12, ...Buffer.from('mdat'), 1, 2, 3, 4]);
    await tool(page).locator('input.video-file').setInputFiles({ name: 'cut.mp4', mimeType: 'video/mp4', buffer: Buffer.concat([ftyp, mdat]) });
    await expect(tool(page).locator('.status')).toContainText('no movie header');
});

// Each video tool is the same component with a tool attribute, showing only its own settings.
const TOOL_PAGES = [
    ['/trim-video', ['input.start', 'input.end', 'select.cut-mode', 'select.format'], ['select.resolution', 'select.speed']],
    ['/rotate-video', ['select.turn', 'select.flip', 'select.turn-method'], ['input.start', 'select.fps']],
    ['/video-frame-grabber', ['input.frame-time', 'button.save-frame', 'button.make-sheet'], ['select.format', 'button.convert']],
    ['/compress-video', ['select.target', 'select.format'], ['select.resolution', 'select.audio', 'input.target-mb']],
    ['/video-to-gif', ['input.start', 'select.gif-fps', 'select.gif-width', 'select.gif-format'], ['select.format']],
    ['/gif-to-mp4', ['select.loops', 'select.background', 'select.format'], ['input.start', 'select.resolution']],
    ['/crop-video', ['select.aspect', 'select.fill', 'input.zoom', 'input.pos-x', 'input.pos-y'], ['select.turn']],
    ['/change-video-speed', ['select.speed', 'input.reverse', 'input.keep-pitch'], ['select.fps', 'input.smooth']],
    ['/change-video-audio', ['select.soundtrack', 'select.loudness', 'select.volume'], ['select.audio', 'select.speed', 'input.music-file']],
];
for (const [route, shown, hidden] of TOOL_PAGES) {
    test(`${route} shows only its own settings`, async ({ page }) => {
        await openPage(page, route);
        for (const selector of shown) await expect(tool(page).locator(selector), selector).toBeAttached();
        // Settings wait in a panel that opens once a video is chosen; each is marked with the tools that show it.
        const offered = el => { const box = el.closest('[data-tools]'); return !box || !box.hidden; };
        for (const selector of shown) await expect.poll(() => tool(page).locator(selector).evaluate(offered), `${selector} shows`).toBe(true);
        for (const selector of hidden) await expect.poll(() => tool(page).locator(selector).evaluate(offered), `${selector} is hidden`).toBe(false);
    });
}

test('GIF to MP4 asks for a GIF, and offers only video formats', async ({ page }) => {
    await openPage(page, '/gif-to-mp4');
    await expect(tool(page).locator('.file-button')).toContainText('Choose a GIF');
    await expect(tool(page).locator('input.video-file')).toHaveAttribute('accept', '.gif,image/gif');
    const offered = await tool(page).locator('select.format option').evaluateAll(options => options.filter(o => !o.hidden).map(o => o.value));
    expect(offered).toEqual(['mp4', 'webm']);
});

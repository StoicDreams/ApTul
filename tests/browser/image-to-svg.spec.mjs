import { test, expect, openPage } from '../support/site.mjs';
import { LOGO_ON_WHITE, LOGO_ON_CLEAR, pngFile } from '../helpers/logos.mjs';
import { download } from '../helpers/pdf.mjs';

// Uses the Rust worker, so webapp/pkg must exist (run PowerShell/RunLocal.ps1 -PreBuildOnly or a Trunk build first).

const tool = page => page.locator('app-image-to-svg');
const choose = (page, file) => tool(page).locator('input[type=file]').setInputFiles(file);
const svg = page => tool(page).evaluate(el => el.svg || '');
const swatches = page => tool(page).locator('.swatch').evaluateAll(list => list.map(s => s.getAttribute('title')));

test.beforeEach(async ({ page }) => {
    await openPage(page, '/image-to-svg');
});

test('traces a logo into its exact flat colors, without the white background', async ({ page }) => {
    await choose(page, pngFile('brand-logo.png', LOGO_ON_WHITE));
    await expect.poll(() => swatches(page)).toEqual(['#dc1e1e', '#143cc8']);
    await expect(tool(page).locator('.details')).toContainText('2 colors');
    await expect(tool(page).locator('.details')).toContainText('background #ffffff removed');
    // Both sizes show, and the details compare them.
    await expect(tool(page).locator('.original-size')).toHaveText(`${Buffer.from(LOGO_ON_WHITE, 'base64').length} bytes`);
    const svgBytes = Buffer.byteLength(await svg(page));
    await expect(tool(page).locator('.svg-size')).toHaveText(svgBytes < 1024 ? `${svgBytes} bytes` : `${(svgBytes / 1024).toFixed(1)} KB`);
    await expect(tool(page).locator('.details')).toContainText(/(smaller than|larger than|times) the original/);
    const text = await svg(page);
    expect(text).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+" width="64" height="48">/);
    expect(text).not.toContain('#ffffff');
    await expect(tool(page).locator('input.name')).toHaveValue('brand-logo.svg');
    // The preview is a real, drawable SVG image.
    await expect.poll(() => tool(page).locator('img.svg').evaluate(img => img.complete && img.naturalWidth)).toBe(64);
});

test('keeps the background when asked, and traces again when a setting changes', async ({ page }) => {
    await choose(page, pngFile('logo.png', LOGO_ON_WHITE));
    await expect.poll(() => swatches(page)).toEqual(['#dc1e1e', '#143cc8']);
    await tool(page).locator('input.background').uncheck();
    await expect.poll(() => swatches(page)).toEqual(['#ffffff', '#dc1e1e', '#143cc8']);
    await expect.poll(() => svg(page)).toContain('fill="#ffffff"');
    await expect(tool(page).locator('.details')).not.toContainText('removed');
});

test('a transparent logo keeps its transparency', async ({ page }) => {
    await choose(page, pngFile('icon.png', LOGO_ON_CLEAR));
    await expect.poll(() => swatches(page)).toEqual(['#143cc8']);
    await expect(tool(page).locator('.details')).toContainText('1 shape');
    await expect(tool(page).locator('.details')).not.toContainText('removed');
});

test('a color count limits the colors', async ({ page }) => {
    await choose(page, pngFile('logo.png', LOGO_ON_WHITE));
    await expect.poll(() => swatches(page)).toHaveLength(2);
    await tool(page).locator('input.background').uncheck();
    await expect.poll(() => swatches(page)).toHaveLength(3);
    await tool(page).locator('select.colors').selectOption('2');
    await expect.poll(() => swatches(page)).toHaveLength(2);
});

test('black and white draws only black shapes', async ({ page }) => {
    await choose(page, pngFile('logo.png', LOGO_ON_WHITE));
    await expect.poll(() => swatches(page)).toHaveLength(2);
    await tool(page).locator('select.style').selectOption('bw');
    await expect.poll(() => swatches(page)).toEqual(['#000000']);
    const text = await svg(page);
    expect(text).toContain('fill="#000000"');
    expect(text).not.toMatch(/fill="#(?!000000)/);
});

test('explains an image it cannot read', async ({ page }) => {
    await choose(page, { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not really a png') });
    await expect(tool(page).locator('.status')).toContainText('The image could not be read');
    await expect(tool(page).locator('.result')).toBeHidden();
});

test('downloads the SVG with the name typed, and copies its code', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await choose(page, pngFile('brand-logo.png', LOGO_ON_WHITE));
    await expect.poll(() => swatches(page)).toHaveLength(2);
    await tool(page).locator('input.name').fill('Logo');
    const file = await download(page, () => tool(page).locator('button.download').click());
    expect(file.name).toBe('Logo.svg');
    expect(file.bytes.toString()).toBe(await svg(page));
    await tool(page).locator('button.copy').click();
    await expect(tool(page).locator('button.copy')).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await svg(page));
});

test('reads a dropped image', async ({ page }) => {
    await tool(page).locator('app-file-drop').evaluate((el, base64) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], 'dropped.png', { type: 'image/png' }));
        for (const event of ['dragenter', 'dragover', 'drop']) {
            el.dispatchEvent(new DragEvent(event, { bubbles: true, cancelable: true, dataTransfer: transfer }));
        }
    }, LOGO_ON_CLEAR);
    await expect.poll(() => swatches(page)).toEqual(['#143cc8']);
    await expect(tool(page).locator('input.name')).toHaveValue('dropped.svg');
});

test('shows the original and the SVG side by side on wide screens, and stacked on phones', async ({ page }) => {
    await choose(page, pngFile('logo.png', LOGO_ON_WHITE));
    await expect(tool(page).locator('.result')).toBeVisible();
    const frames = tool(page).locator('figure');
    const [a, b] = [await frames.nth(0).boundingBox(), await frames.nth(1).boundingBox()];
    expect(Math.abs(a.y - b.y)).toBeLessThan(2);
    await page.setViewportSize({ width: 375, height: 812 });
    await expect.poll(async () => (await frames.nth(1).boundingBox()).y > (await frames.nth(0).boundingBox()).y + 50).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('adds an accessible name and description to the SVG, as text', async ({ page }) => {
    await choose(page, pngFile('logo.png', LOGO_ON_WHITE));
    await expect.poll(() => swatches(page)).toHaveLength(2);
    // With neither, the SVG is left as traced, for decorative images.
    expect(await svg(page)).not.toContain('aria-label');
    const plainSize = await tool(page).locator('.svg-size').textContent();
    await tool(page).locator('input.label').fill('Acme & Co <logo>');
    await tool(page).locator('input.description').fill('A red "square" and a blue circle');
    await expect.poll(() => svg(page)).toContain('role="img" aria-label="Acme &amp; Co &lt;logo&gt;"');
    const text = await svg(page);
    expect(text).toContain('<title>Acme &amp; Co &lt;logo&gt;</title>');
    expect(text).toContain('<desc>A red &quot;square&quot; and a blue circle</desc>');
    // Still a valid SVG, with the name and description where screen readers look for them.
    const read = await page.evaluate(source => {
        const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
        const root = doc.documentElement;
        return { error: !!doc.querySelector('parsererror'), label: root.getAttribute('aria-label'), title: root.querySelector('title')?.textContent, desc: root.querySelector('desc')?.textContent, paths: root.querySelectorAll('path').length };
    }, text);
    expect(read).toEqual({ error: false, label: 'Acme & Co <logo>', title: 'Acme & Co <logo>', desc: 'A red "square" and a blue circle', paths: 2 });
    await expect(tool(page).locator('.svg-size')).not.toHaveText(plainSize);
    // The download has them too.
    const file = await download(page, () => tool(page).locator('button.download').click());
    expect(file.bytes.toString()).toBe(text);
    await tool(page).locator('input.label').fill('');
    await tool(page).locator('input.description').fill('');
    await expect.poll(() => svg(page)).not.toContain('<title>');
});

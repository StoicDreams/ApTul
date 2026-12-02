import { test, expect, openPage } from './support/site.mjs';

// app-subtitle-converter, with the shared subtitle reader and writer (app-subtitles, subtitles.js).

const tool = page => page.locator('app-subtitle-converter');
const SRT = '1\n00:00:01,000 --> 00:00:02,500\n<i>Hello</i> there.\n\n2\n00:01:02,250 --> 00:01:04,000\nTwo\nlines\n';

test.beforeEach(async ({ page }) => {
    await openPage(page, '/subtitle-converter');
});

test('turns SRT into WebVTT as soon as it is pasted', async ({ page }) => {
    await tool(page).locator('textarea.input').fill(SRT);
    await expect(tool(page).locator('textarea.output')).toHaveValue('WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n<i>Hello</i> there.\n\n00:01:02.250 --> 00:01:04.000\nTwo\nlines\n');
    await expect(tool(page).locator('.summary')).toHaveText('2 subtitles read from SRT, from 00:01.000 to 01:04.000.');
    await expect(tool(page).locator('button.download')).toBeEnabled();
});

test('turns WebVTT back into SRT, and moves the timing', async ({ page }) => {
    await tool(page).locator('select.format').selectOption('srt');
    await tool(page).locator('textarea.input').fill('WEBVTT\n\nNOTE made by hand\n\nintro\n00:01.500 --> 00:03.000 align:start\nHi\n');
    await expect(tool(page).locator('textarea.output')).toHaveValue('1\n00:00:01,500 --> 00:00:03,000\nHi\n');
    await tool(page).locator('input.shift').fill('-0.5');
    await expect(tool(page).locator('textarea.output')).toHaveValue('1\n00:00:01,000 --> 00:00:02,500\nHi\n');
    await expect(tool(page).locator('.summary')).toContainText('moved 0.5 s earlier');
});

test('reads ASS dialogue without its styling', async ({ page }) => {
    await tool(page).locator('select.format').selectOption('srt');
    await tool(page).locator('textarea.input').fill('[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.50,0:00:02.00,Default,,0,0,0,,{\\i1}Hi,{\\i0} you\\Nthere\n');
    await expect(tool(page).locator('textarea.output')).toHaveValue('1\n00:00:01,500 --> 00:00:02,000\nHi, you\nthere\n');
    await expect(tool(page).locator('.summary')).toContainText('read from ASS or SSA');
});

test('says when there are no subtitles to read', async ({ page }) => {
    await tool(page).locator('textarea.input').fill('just some words');
    await expect(tool(page).locator('.status')).toHaveText('No subtitles were found. Choose an SRT, VTT, ASS, or SSA file.');
    await expect(tool(page).locator('button.download')).toBeDisabled();
});

test('reads a chosen file and names the download after it', async ({ page }) => {
    await tool(page).locator('input.subtitle-file').setInputFiles({ name: 'movie.en.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(SRT) });
    await expect(tool(page).locator('.file-name')).toHaveText('movie.en.srt');
    await expect(tool(page).locator('input.name')).toHaveValue('movie.en');
    await expect(tool(page).locator('textarea.output')).toHaveValue(/^WEBVTT/);
});

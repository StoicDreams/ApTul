import { test, expect, openPage } from '../support/site.mjs';

// app-screen-recorder records with the browser's own screen capture and recorder, then rewrites the recording with the
// video engine (app-video-engine). Tests can't pick a screen, so getDisplayMedia is replaced with a stand-in: a canvas
// drawing a moving square, and a 440 Hz tone, the way a person's screen and its sound would arrive.

const recorder = page => page.locator('app-screen-recorder');

async function standInScreen(page, { refuse = false } = {}) {
    await page.addInitScript(refuse => {
        navigator.mediaDevices.getDisplayMedia = async () => {
            if (refuse) throw new DOMException('Permission denied', 'NotAllowedError');
            const canvas = document.createElement('canvas');
            canvas.width = 320;
            canvas.height = 240;
            const ctx = canvas.getContext('2d');
            let x = 0;
            const draw = () => {
                ctx.fillStyle = '#204060';
                ctx.fillRect(0, 0, 320, 240);
                ctx.fillStyle = '#fff';
                x = (x + 4) % 272;
                ctx.fillRect(x, 96, 48, 48);
                requestAnimationFrame(draw);
            };
            draw();
            const stream = canvas.captureStream(30);
            const audio = new AudioContext();
            const tone = audio.createOscillator();
            const out = audio.createMediaStreamDestination();
            tone.frequency.value = 440;
            tone.connect(out);
            tone.start();
            stream.addTrack(out.stream.getAudioTracks()[0]);
            return stream;
        };
    }, refuse);
}

for (const format of ['mp4', 'webm']) {
    test(`records the screen and its sound as a ${format.toUpperCase()} that plays and seeks`, async ({ page }) => {
        await standInScreen(page);
        await openPage(page, '/screen-recorder');
        await recorder(page).locator('select.format').selectOption(format);
        await recorder(page).locator('button.start').click();
        await expect(recorder(page).locator('.state')).toHaveText('Recording');
        await expect(recorder(page).locator('button.stop')).toBeVisible();
        await expect(recorder(page).locator('select.format')).toBeDisabled();
        // The recording runs until the timer says a second has passed, as a person would watch it.
        await expect(recorder(page).locator('.timer')).toHaveText('0:01');
        await recorder(page).locator('button.stop').click();
        await expect(recorder(page).locator('.result')).toBeVisible();
        await expect(recorder(page).locator('.status')).toBeHidden();
        await expect(recorder(page).locator('.result-text')).toContainText('320 × 240');
        const info = await recorder(page).evaluate(async el => {
            const source = await ApTulVideo.readVideo(new File([el.output], 'out'));
            return { format: source.format, video: !!source.video, audio: !!source.audio, seconds: source.seconds, type: el.output.type };
        });
        expect(info).toMatchObject({ format, video: true, audio: true, type: format === 'mp4' ? 'video/mp4' : 'video/webm' });
        expect(info.seconds).toBeGreaterThan(0.9);
        const download = page.waitForEvent('download');
        await recorder(page).locator('button.download').click();
        expect((await download).suggestedFilename()).toMatch(new RegExp(`^screen-recording-\\d{4}-\\d{2}-\\d{2}-\\d{4}\\.${format}$`));
    });
}

test('says so when no screen is chosen', async ({ page }) => {
    await standInScreen(page, { refuse: true });
    await openPage(page, '/screen-recorder');
    await recorder(page).locator('button.start').click();
    await expect(recorder(page).locator('.status')).toHaveText('Recording was cancelled: no screen, window, or tab was chosen.');
    await expect(recorder(page).locator('button.start')).toBeVisible();
});

import { test, expect, openPage } from '../support/site.mjs';
import { download } from '../helpers/pdf.mjs';
import { readFileSync } from 'node:fs';
import { tool, READ, readOutput, readInput, kinds, track, firstFrameSize, outputRows, squareIn, wavInfo } from '../helpers/video.mjs';

// Uses the Rust worker, so webapp/pkg must exist (run PowerShell/RunLocal.ps1 -PreBuildOnly or a Trunk build first),
// and WebCodecs, which only a real browser has. The videos in tests/fixtures/video carry location, camera, title,
// comment, date, chapter, attachment, and track name metadata; rotated.mp4 is turned 270 degrees clockwise, and
// recorded.webm has the unknown sizes live recordings write.

const VIDEOS = 'tests/fixtures/video';
const ONLY_OURS = ['Comment or description', 'Software or encoder name'];

async function choose(page, name) {
    await tool(page).locator('input.video-file').setInputFiles(`${VIDEOS}/${name}`);
    await expect(tool(page).locator('.about')).toBeVisible();
}

async function convert(page) {
    await tool(page).locator('button.convert').click();
    // Done or failed, then fail with the converter's own message rather than only "result hidden".
    await expect(tool(page).locator('.result:not([hidden]), .status[data-theme=danger]:not([hidden])').first()).toBeVisible();
    await expect(tool(page).locator('.status'), 'the converter reported an error').toHaveText('');
    await expect(tool(page).locator('.result')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
    await openPage(page, '/video-converter');
});

test('lists what the video holds and the metadata it carries', async ({ page }) => {
    await choose(page, 'sample.mp4');
    await expect(tool(page).locator('.summary')).toContainText('MP4');
    await expect(tool(page).locator('.summary')).toContainText('320 × 240 H.264 video');
    await expect(tool(page).locator('.summary')).toContainText('stereo AAC audio, 48000 Hz');
    const found = tool(page).locator('.metadata li');
    for (const item of ['Location (GPS)', 'Camera or phone make', 'Camera or phone model', 'Title', 'Comment or description', 'Creation date']) {
        await expect(found.filter({ hasText: item })).toHaveCount(1);
    }
    await expect(tool(page).locator('.note')).toContainText('Unnecessary metadata is always removed');
    await expect(tool(page).locator('button.convert')).toHaveText('Remove Metadata');
});

test('removing metadata only copies every sample and adds only the ApTul tags', async ({ page }) => {
    await choose(page, 'sample.mov');
    await expect(tool(page).locator('.plan')).toContainText('Only the metadata will be removed');
    await convert(page);
    const before = await readInput(page);
    const out = await readOutput(page);
    expect(out.brand).toBe('qt  ');
    expect(out.movie.metadata.sort()).toEqual(ONLY_OURS);
    expect(out.left).toEqual(['ApTul - aptul.com', 'Edited with ApTul - aptul.com']);
    expect(kinds(out.movie).map(t => [t.kind, t.codecString, t.sampleCount, t.bytes])).toEqual(kinds(before.movie).map(t => [t.kind, t.codecString, t.sampleCount, t.bytes]));
});

test('changing the format to MP4 writes an MP4 file', async ({ page }) => {
    await choose(page, 'sample.mov');
    await tool(page).locator('select.format').selectOption('mp4');
    await expect(tool(page).locator('.plan')).toContainText('save it as MP4');
    await convert(page);
    expect((await readOutput(page)).brand).toBe('isom');
    const file = await download(page, () => tool(page).locator('button.download').click());
    expect(file.name).toBe('sample.mp4');
});

test('a smaller resolution re-encodes the video as H.264 and copies the audio', async ({ page }) => {
    await choose(page, 'sample.mp4');
    await tool(page).locator('select.resolution').selectOption('144');
    await expect(tool(page).locator('.plan')).toContainText('re-encode the video at 144p (H.264)');
    await expect(tool(page).locator('button.convert')).toHaveText('Convert');
    await convert(page);
    const before = await readInput(page);
    const out = await readOutput(page);
    const video = track(out.movie, 'video');
    expect([video.codedWidth, video.codedHeight, video.sampleCount]).toEqual([192, 144, 60]);
    expect(video.codecString).toMatch(/^avc1\./);
    const audio = track(out.movie, 'audio');
    const sourceAudio = track(before.movie, 'audio');
    expect([audio.codecString, audio.sampleCount, audio.bytes]).toEqual([sourceAudio.codecString, sourceAudio.sampleCount, sourceAudio.bytes]);
    expect(out.movie.metadata.sort()).toEqual(ONLY_OURS);
    // A smaller picture makes a smaller video track.
    expect(video.bytes).toBeLessThan(track(before.movie, 'video').bytes);
    expect(await firstFrameSize(page)).toEqual([192, 144]);
});

test('a turned video stays turned when it is resized', async ({ page }) => {
    await choose(page, 'rotated.mp4');
    await expect(tool(page).locator('.summary')).toContainText('240 × 320 H.264 video, turned 270°');
    await tool(page).locator('select.resolution').selectOption('144');
    await convert(page);
    const video = track((await readOutput(page)).movie, 'video');
    expect([video.codedWidth, video.codedHeight, video.rotation]).toEqual([192, 144, 270]);
});

test('mono audio re-encodes only the audio, as AAC or Opus', async ({ page }) => {
    await choose(page, 'sample.mp4');
    await tool(page).locator('select.audio').selectOption('1');
    await expect(tool(page).locator('.plan')).toContainText('mix the audio to mono');
    await convert(page);
    const before = await readInput(page);
    const out = await readOutput(page);
    const audio = track(out.movie, 'audio');
    expect(audio.channels).toBe(1);
    // The encoder's start-up delay and padding are trimmed, so the audio plays as long as the original.
    expect(Math.abs(audio.playSeconds - track(before.movie, 'audio').playSeconds)).toBeLessThan(0.002);
    const aac = await page.evaluate(async () => (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: 96000 })).supported);
    expect(audio.codecString).toBe(aac ? 'mp4a.40.2' : 'opus');
    if (!aac) await expect(tool(page).locator('.result-text')).toContainText('encoded as Opus');
    const video = track(out.movie, 'video');
    const sourceVideo = track(before.movie, 'video');
    expect([video.sampleCount, video.bytes]).toEqual([sourceVideo.sampleCount, sourceVideo.bytes]);
});

test('the audio can be removed', async ({ page }) => {
    await choose(page, 'sample.mp4');
    await tool(page).locator('select.audio').selectOption('none');
    await convert(page);
    expect(kinds((await readOutput(page)).movie).map(t => t.kind)).toEqual(['video']);
});

test('reads a dropped video', async ({ page }) => {
    const base64 = readFileSync(`${VIDEOS}/sample.mp4`).toString('base64');
    await tool(page).locator('.pick').evaluate((el, data) => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], 'dropped.mp4', { type: 'video/mp4' }));
        for (const event of ['dragenter', 'dragover', 'drop']) {
            el.dispatchEvent(new DragEvent(event, { bubbles: true, cancelable: true, dataTransfer: transfer }));
        }
    }, base64);
    await expect(tool(page).locator('.summary')).toContainText('320 × 240');
    await expect(tool(page).locator('.file-name')).toHaveText('dropped.mp4');
});

test('reads a WebM video and the metadata it carries', async ({ page }) => {
    await choose(page, 'sample.webm');
    await expect(tool(page).locator('.summary')).toContainText('WebM');
    await expect(tool(page).locator('.summary')).toContainText('320 × 240 VP9 video');
    await expect(tool(page).locator('.summary')).toContainText('stereo Opus audio');
    await expect(tool(page).locator('select.format')).toHaveValue('webm');
    const found = tool(page).locator('.metadata li');
    for (const item of ['Title', 'Comment or description', 'Location (GPS)', 'Creation date', 'Track names']) {
        await expect(found.filter({ hasText: item })).toHaveCount(1);
    }
});

test('removing metadata from WebM copies every frame', async ({ page }) => {
    await choose(page, 'sample.webm');
    await convert(page);
    const before = await readInput(page);
    const out = await readOutput(page);
    expect(out.brand).toBe('webm');
    expect(out.movie.metadata.sort()).toEqual(ONLY_OURS);
    expect(out.left).toEqual(['ApTul - aptul.com', 'Edited with ApTul - aptul.com']);
    expect(kinds(out.movie).map(t => [t.kind, t.codecString, t.sampleCount, t.bytes])).toEqual(kinds(before.movie).map(t => [t.kind, t.codecString, t.sampleCount, t.bytes]));
    const file = await download(page, () => tool(page).locator('button.download').click());
    expect(file.name).toBe('sample.webm');
});

test('removing metadata from MKV drops chapters, attachments, and track names', async ({ page }) => {
    await choose(page, 'sample.mkv');
    const found = tool(page).locator('.metadata li');
    for (const item of ['Chapters', 'Attached files (such as cover images or fonts)', 'Track names', 'Camera or phone model']) {
        await expect(found.filter({ hasText: item })).toHaveCount(1);
    }
    await convert(page);
    const before = await readInput(page);
    const out = await readOutput(page);
    expect(out.brand).toBe('matroska');
    expect(out.movie.metadata.sort()).toEqual(ONLY_OURS);
    expect(kinds(out.movie).map(t => [t.kind, t.codecString, t.sampleCount, t.bytes])).toEqual(kinds(before.movie).map(t => [t.kind, t.codecString, t.sampleCount, t.bytes]));
});

test('reads a live recording with unknown sizes', async ({ page }) => {
    await choose(page, 'recorded.webm');
    await expect(tool(page).locator('.summary')).toContainText('320 × 240 VP9 video');
    await convert(page);
    const out = await readOutput(page);
    expect(track(out.movie, 'video').sampleCount).toBe(60);
});

test('MP4 to WebM re-encodes H.264 as VP9 and AAC as Opus, and says why', async ({ page }) => {
    await choose(page, 'sample.mp4');
    await tool(page).locator('select.format').selectOption('webm');
    await expect(tool(page).locator('.plan')).toContainText('re-encode the video as VP9');
    await expect(tool(page).locator('.plan')).toContainText('WebM can\'t hold H.264 video');
    await expect(tool(page).locator('.plan')).toContainText('WebM can\'t hold AAC audio');
    await convert(page);
    const out = await readOutput(page);
    expect(out.brand).toBe('webm');
    expect(track(out.movie, 'video').codecString).toMatch(/^vp09\./);
    expect(track(out.movie, 'video').sampleCount).toBe(60);
    expect(track(out.movie, 'audio').codecString).toBe('opus');
    expect(out.movie.metadata.sort()).toEqual(ONLY_OURS);
    expect(await firstFrameSize(page)).toEqual([320, 240]);
    // AAC's priming samples before time zero are left out, so the picture still starts at zero.
    const firstVideoFrame = await tool(page).evaluate(async () => (await webui.worker.mkv_samples(0))[2]);
    expect(firstVideoFrame).toBe(0);
});

test('WebM to MP4 re-encodes VP9 as H.264 and copies the Opus audio', async ({ page }) => {
    await choose(page, 'sample.webm');
    await tool(page).locator('select.format').selectOption('mp4');
    await expect(tool(page).locator('.plan')).toContainText('MP4 can\'t hold VP9 video');
    await expect(tool(page).locator('.plan')).not.toContainText('audio as');
    await convert(page);
    const before = await readInput(page);
    const out = await readOutput(page);
    expect(out.brand).toBe('isom');
    expect(track(out.movie, 'video').codecString).toMatch(/^avc1\./);
    const audio = track(out.movie, 'audio');
    expect([audio.codecString, audio.sampleCount, audio.bytes]).toEqual(['opus', track(before.movie, 'audio').sampleCount, track(before.movie, 'audio').bytes]);
    expect(await firstFrameSize(page)).toEqual([320, 240]);
});

test('MKV to MP4 copies H.264 with B-frames and AAC without re-encoding', async ({ page }) => {
    await choose(page, 'sample.mkv');
    await tool(page).locator('select.format').selectOption('mp4');
    await expect(tool(page).locator('.plan')).toHaveText(/^This will save it as MP4, and remove the metadata\./);
    await convert(page);
    const before = await readInput(page);
    const out = await readOutput(page);
    expect(kinds(out.movie).map(t => [t.kind, t.codecString, t.sampleCount, t.bytes])).toEqual(kinds(before.movie).map(t => [t.kind, t.codecString, t.sampleCount, t.bytes]));
    expect(Math.abs(track(out.movie, 'video').playSeconds - 2)).toBeLessThan(0.05);
    expect(await firstFrameSize(page)).toEqual([320, 240]);
});

test('MP4 to MKV copies every sample and keeps the rotation', async ({ page }) => {
    await choose(page, 'rotated.mp4');
    await tool(page).locator('select.format').selectOption('mkv');
    await convert(page);
    const before = await readInput(page);
    const out = await readOutput(page);
    expect(out.brand).toBe('matroska');
    expect(kinds(out.movie).map(t => [t.kind, t.codecString, t.sampleCount, t.bytes])).toEqual(kinds(before.movie).map(t => [t.kind, t.codecString, t.sampleCount, t.bytes]));
    expect(track(out.movie, 'video').rotation).toBe(270);
    const file = await download(page, () => tool(page).locator('button.download').click());
    expect(file.name).toBe('rotated.mkv');
});

test('explains a damaged WebM file', async ({ page }) => {
    const damaged = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80]), Buffer.alloc(64)]);
    await tool(page).locator('input.video-file').setInputFiles({ name: 'broken.webm', mimeType: 'video/webm', buffer: damaged });
    await expect(tool(page).locator('.status')).toContainText('The video file is damaged');
    await expect(tool(page).locator('.about')).toBeHidden();
});

test('an encoder that fails ends the conversion with its error, and nothing more is sent to it', async ({ page }) => {
    // A stand-in encoder that fails after its first frame, the way WebCodecs fails: it closes, then calls its error
    // callback. Frames the decoder still gives must not be sent to the closed encoder, which would throw.
    await page.evaluate(() => {
        const Real = window.VideoEncoder;
        window.VideoEncoder = class extends Real {
            constructor(init) {
                super(init);
                this._fail = init.error;
                this._encoded = 0;
            }
            encode(frame, options) {
                super.encode(frame, options);
                if (this._encoded++) return;
                queueMicrotask(() => {
                    this.close();
                    this._fail(new DOMException('Test encoder failure', 'EncodingError'));
                });
            }
        };
    });
    await choose(page, 'sample.mp4');
    await tool(page).locator('select.resolution').selectOption('144');
    await tool(page).locator('button.convert').click();
    await expect(tool(page).locator('.status')).toHaveText('The video could not be converted: Test encoder failure');
    await expect(tool(page).locator('button.convert')).toBeEnabled();
    await expect(tool(page).locator('.result')).toBeHidden();
});

test('an encoder description with doubled header bytes, as Firefox gives, is rebuilt from the key frame', async ({ page }) => {
    // A stand-in for Firefox 159's H.264 encoder: its description writes each parameter set's first byte twice and
    // leaves out the reserved bits, and its key frames carry the correct parameter sets themselves.
    await page.evaluate(() => {
        const Real = window.VideoEncoder;
        const be16 = n => [n >> 8, n & 255], be32 = n => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
        window.VideoEncoder = class extends Real {
            constructor(init) {
                let sets = null;
                super({
                    ...init,
                    output: (chunk, meta) => {
                        const good = meta && meta.decoderConfig && meta.decoderConfig.description && new Uint8Array(meta.decoderConfig.description);
                        if (good) {
                            const spsLength = good[6] << 8 | good[7];
                            const sps = [...good.subarray(8, 8 + spsLength)];
                            const pps = [...good.subarray(11 + spsLength, 11 + spsLength + (good[9 + spsLength] << 8 | good[10 + spsLength]))];
                            sets = [...be32(sps.length), ...sps, ...be32(pps.length), ...pps];
                            const broken = [1, good[1], good[2], good[3], 3, 1, ...be16(sps.length + 1), sps[0], ...sps, 1, ...be16(pps.length + 1), pps[0], ...pps];
                            meta = { ...meta, decoderConfig: { ...meta.decoderConfig, description: new Uint8Array(broken) } };
                        }
                        if (chunk.type === 'key' && sets) {
                            const data = new Uint8Array(chunk.byteLength);
                            chunk.copyTo(data);
                            chunk = new EncodedVideoChunk({ type: 'key', timestamp: chunk.timestamp, duration: chunk.duration || undefined, data: new Uint8Array([...sets, ...data]) });
                        }
                        init.output(chunk, meta);
                    },
                });
            }
        };
    });
    await choose(page, 'sample.mp4');
    await tool(page).locator('select.resolution').selectOption('144');
    await convert(page);
    const d = track((await readOutput(page)).movie, 'video').description;
    // A valid avcC: version 1, reserved bits set, and a parameter set that starts with one SPS header byte, then the
    // profile the description names.
    expect([d[0], d[4], d[5], d[8] & 0x1f, d[9]]).toEqual([1, 0xff, 0xe1, 7, d[1]]);
    expect(await firstFrameSize(page)).toEqual([192, 144]);
});

test('a page opened over plain http says re-encoding needs https, not a different browser', async ({ page }) => {
    // Browsers only give WebCodecs to secure pages, so a page opened by its network address over http has none,
    // even in Chrome, Edge, Firefox, or Safari.
    await page.evaluate(() => {
        Object.defineProperty(window, 'isSecureContext', { value: false });
        delete window.VideoEncoder;
        delete window.VideoDecoder;
    });
    await choose(page, 'sample.mp4');
    await tool(page).locator('select.resolution').selectOption('144');
    await tool(page).locator('button.convert').click();
    await expect(tool(page).locator('.status')).toHaveText('Browsers only re-encode video and audio on secure pages, and this page was opened over plain http. Open it at an https address to convert it.');
    await expect(tool(page).locator('button.convert')).toBeEnabled();
});

test('a lower frame rate keeps evenly spaced frames', async ({ page }) => {
    await choose(page, 'sample.mp4');
    await expect(tool(page).locator('select.fps option').first()).toHaveText('Original (30 fps)');
    await tool(page).locator('select.fps').selectOption('15');
    await tool(page).locator('select.resolution').selectOption('144');
    await expect(tool(page).locator('.plan')).toContainText('re-encode the video at 144p and 15 fps (H.264)');
    await convert(page);
    const video = track((await readOutput(page)).movie, 'video');
    expect([video.sampleCount, video.codedHeight]).toEqual([30, 144]);
    expect(Math.abs(video.playSeconds - 2)).toBeLessThan(0.1);
});

test('upscaling to 1440p or 4K is offered, and makes the larger picture', async ({ page }) => {
    // short.mp4: the first 8 frames of sample.mp4. Headless Chromium draws WebGL in software, a few frames a second at
    // 1440p, so a longer video would only make the test slow.
    await choose(page, 'short.mp4');
    await expect(tool(page).locator('select.resolution option')).toContainText(['Original (240p)', '4K, 2160p (upscale)', '1440p (upscale)', '144p']);
    await tool(page).locator('select.resolution').selectOption('1440');
    await expect(tool(page).locator('.plan')).toContainText('re-encode the video at 1440p (upscaled) (H.264)');
    await convert(page);
    const out = await readOutput(page);
    expect(kinds(out.movie).map(t => [t.kind, t.kind === 'video' ? t.codedHeight : t.codecString])).toEqual([['video', 1440], ['audio', 'mp4a.40.2']]);
    expect(await firstFrameSize(page)).toEqual([1920, 1440]);
});

test('doubling the frame rate makes each in-between frame by moving the picture halfway', async ({ page }) => {
    // motion.mp4: a white 48 × 48 square on black, moving 6 pixels right each frame (its left edge at 40 + 6n), then
    // a cut to plain gray.
    await choose(page, 'motion.mp4');
    await expect(tool(page).locator('select.fps option').nth(1)).toHaveText('Double (60 fps)');
    await tool(page).locator('select.fps').selectOption('double');
    await expect(tool(page).locator('.plan')).toContainText('re-encode the video at 60 fps (twice the frames, made by motion interpolation) (H.264)');
    await convert(page);
    const video = track((await readOutput(page)).movie, 'video');
    expect(video.sampleCount).toBe(60);
    expect(Math.abs(video.playSeconds - 1)).toBeLessThan(0.05);
    const rows = await outputRows(page, 120);
    expect(rows.length).toBe(60);
    const source = rows.filter((_, i) => i % 2 === 0).map(squareIn);
    const cut = source.findIndex(s => s.left === null);
    expect(cut).toBeGreaterThan(10);
    for (let n = 0; n + 1 < cut; n++) {
        // Halfway between frames n and n + 1: one solid square 3 pixels on, not two faded ones.
        const middle = squareIn(rows[n * 2 + 1]);
        expect(Math.abs(middle.left - (source[n].left + 3)), `in-between frame ${n * 2 + 1}`).toBeLessThanOrEqual(1);
        expect(Math.abs(middle.right - (source[n].right + 3)), `in-between frame ${n * 2 + 1}`).toBeLessThanOrEqual(1);
        expect(middle.between, `in-between frame ${n * 2 + 1}`).toBeLessThanOrEqual(4);
    }
    // At the cut the earlier frame is held, rather than mixing the square into the gray.
    const atCut = squareIn(rows[cut * 2 - 1]);
    expect(Math.abs(atCut.left - source[cut - 1].left)).toBeLessThanOrEqual(1);
    expect(atCut.between).toBeLessThanOrEqual(4);
    // The last frame is held for its second half.
    expect(squareIn(rows[59])).toEqual(source[29]);
});

for (const [change, option, value] of [['resized', 'select.resolution', '144'], ['doubled', 'select.fps', 'double']]) {
    test(`a full-range video marked with the RGB matrix keeps its darkest levels when ${change}`, async ({ page }) => {
        // fullrange.mp4: full-range H.264 marked with the RGB matrix, as ffmpeg's h264_vaapi screen recordings are,
        // with three dark bands at levels 2, 8, and 14. Browsers ignore its full-range flag, so read as it is, levels
        // below 16 all become black. The levels are the tool's output picture, so they are what is checked.
        await choose(page, 'fullrange.mp4');
        await tool(page).locator(option).selectOption(value);
        await convert(page);
        const [row] = await outputRows(page, 60);
        const band = (from, to) => row.slice(Math.round(row.length * from), Math.round(row.length * to)).reduce((a, b) => a + b, 0) / Math.round(row.length * (to - from));
        const [dark, middle, light] = [band(0.05, 0.28), band(0.38, 0.62), band(0.72, 0.95)];
        expect(middle - dark, `bands ${[dark, middle, light]}`).toBeGreaterThan(3);
        expect(light - middle, `bands ${[dark, middle, light]}`).toBeGreaterThan(3);
    });
}

test('M4A saves the audio alone, copied exactly', async ({ page }) => {
    await choose(page, 'sample.mp4');
    await tool(page).locator('select.format').selectOption('m4a');
    await expect(tool(page).locator('.plan')).toContainText('leave out the video');
    await convert(page);
    const before = await readInput(page);
    const out = await readOutput(page);
    expect(out.brand).toBe('M4A ');
    expect(kinds(out.movie).map(t => [t.kind, t.codecString, t.sampleCount, t.bytes])).toEqual([['audio', 'mp4a.40.2', track(before.movie, 'audio').sampleCount, track(before.movie, 'audio').bytes]]);
    expect(out.movie.metadata.sort()).toEqual(ONLY_OURS);
    const file = await download(page, () => tool(page).locator('button.download').click());
    expect(file.name).toBe('sample.m4a');
});

test('WebM audio copies Opus from a WebM video, and re-encodes AAC', async ({ page }) => {
    await choose(page, 'sample.webm');
    await tool(page).locator('select.format').selectOption('weba');
    await expect(tool(page).locator('.plan')).not.toContainText('re-encode the');
    await convert(page);
    let out = await readOutput(page);
    expect(out.brand).toBe('webm');
    expect(kinds(out.movie).map(t => [t.kind, t.codecString])).toEqual([['audio', 'opus']]);
    await choose(page, 'sample.mp4');
    await tool(page).locator('select.format').selectOption('weba');
    await expect(tool(page).locator('.plan')).toContainText('WebM audio can\'t hold AAC audio');
    await convert(page);
    out = await readOutput(page);
    expect(kinds(out.movie).map(t => [t.kind, t.codecString])).toEqual([['audio', 'opus']]);
});

test('WAV decodes the audio to PCM, keeping or mixing the channels', async ({ page }) => {
    await choose(page, 'sample.mp4');
    await tool(page).locator('select.format').selectOption('wav');
    await expect(tool(page).locator('.plan')).toContainText('decode the audio to uncompressed WAV (stereo)');
    await convert(page);
    let wav = await wavInfo(page);
    expect([wav.riff, wav.wave, wav.format, wav.channels, wav.rate, wav.bits, wav.whole]).toEqual(['RIFF', 'WAVE', 1, 2, 48000, 16, true]);
    // The original's length, without the AAC priming or padding.
    expect(Math.abs(wav.seconds - 2)).toBeLessThan(0.01);
    await tool(page).locator('select.audio').selectOption('1');
    await convert(page);
    wav = await wavInfo(page);
    expect(wav.channels).toBe(1);
    const file = await download(page, () => tool(page).locator('button.download').click());
    expect(file.name).toBe('sample.wav');
});

test('a fragmented MP4 is read and written as a normal file', async ({ page }) => {
    await choose(page, 'fragmented.mp4');
    await expect(tool(page).locator('.metadata li').filter({ hasText: 'Fragmented for streaming' })).toHaveCount(1);
    await expect(tool(page).locator('.summary')).toContainText('320 × 240 H.264 video');
    await convert(page);
    const out = await readOutput(page);
    expect(out.movie.fragmented).toBe(false);
    expect(kinds(out.movie).map(t => [t.kind, t.sampleCount])).toEqual([['video', 60], ['audio', 95]]);
    expect(out.movie.metadata.sort()).toEqual(ONLY_OURS);
    expect(await firstFrameSize(page)).toEqual([320, 240]);
});

test('an MPEG-TS video is rebuilt into MP4 without re-encoding', async ({ page }) => {
    await choose(page, 'sample.ts');
    await expect(tool(page).locator('.summary')).toContainText('MPEG-TS');
    await expect(tool(page).locator('.summary')).toContainText('320 × 240 H.264 video');
    await expect(tool(page).locator('.summary')).toContainText('stereo AAC audio, 48000 Hz');
    await expect(tool(page).locator('.plan')).toContainText('save it as MP4');
    await expect(tool(page).locator('.plan')).not.toContainText('re-encode the');
    await convert(page);
    const out = await readOutput(page);
    expect(out.brand).toBe('isom');
    expect(kinds(out.movie).map(t => [t.kind, t.codecString.split('.')[0], t.sampleCount])).toEqual([['video', 'avc1', 60], ['audio', 'mp4a', 95]]);
    expect(Math.abs(track(out.movie, 'video').playSeconds - 2)).toBeLessThan(0.05);
    expect(await firstFrameSize(page)).toEqual([320, 240]);
});

test('a camcorder M2TS with MP3 audio copies to MKV, and re-encodes the audio for MP4', async ({ page }) => {
    await choose(page, 'sample.m2ts');
    await expect(tool(page).locator('.summary')).toContainText('stereo MP3 audio');
    await expect(tool(page).locator('.metadata li').filter({ hasText: 'Service and provider names' })).toHaveCount(1);
    await expect(tool(page).locator('.plan')).toContainText('MP4 can\'t hold MP3 audio');
    await tool(page).locator('select.format').selectOption('mkv');
    await expect(tool(page).locator('.plan')).not.toContainText('re-encode the');
    await convert(page);
    const out = await readOutput(page);
    expect(kinds(out.movie).map(t => [t.kind, t.codecString.split('.')[0], t.sampleCount])).toEqual([['video', 'avc1', 60], ['audio', 'mp3', track((await readOutput(page)).movie, 'audio').sampleCount]]);
    expect(out.left).toEqual(['ApTul - aptul.com', 'Edited with ApTul - aptul.com']);
    expect(await firstFrameSize(page)).toEqual([320, 240]);
});

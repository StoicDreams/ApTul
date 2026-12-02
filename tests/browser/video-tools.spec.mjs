import { test, expect, openPage } from '../support/site.mjs';
import { tool, readOutput, readInput, kinds, track, firstFrameSize, outputRows, squareIn } from '../helpers/video.mjs';

// The video tools other than the plain converter: each is app-video-converter with a tool attribute, on its own page,
// on the shared engine, app-video-engine (webapp/wc/video-engine.js). They use the Rust worker and WebCodecs, which
// only a real browser has. motion.mp4 is a white 48 × 48 square on black moving 6 pixels right a frame (its left edge at
// 40 + 6n, rows 96 to 143), then a cut to gray; sample.mp4 is 2 seconds at 30 fps with key frames at 0 and 1 second,
// and stereo audio; tone.mp4 is 2 seconds of gray with a 440 Hz tone; motion.gif is 10 frames of motion.mp4 at 160 × 120.

const VIDEOS = 'tests/fixtures/video';

async function open(page, route, name) {
    await openPage(page, route);
    await tool(page).locator('input.video-file').setInputFiles(`${VIDEOS}/${name}`);
    await expect(tool(page).locator('.about')).toBeVisible();
}

async function run(page) {
    await tool(page).locator('button.convert').click();
    // Done or failed, then fail with the tool's own message rather than only "result hidden".
    await expect(tool(page).locator('.result:not([hidden]), .status[data-theme=danger]:not([hidden])').first()).toBeVisible();
    await expect(tool(page).locator('.status'), 'the tool reported an error').toHaveText('');
    await expect(tool(page).locator('.result')).toBeVisible();
}

/** Type into a text box, the way a person does. */
async function type(page, selector, text) {
    await tool(page).locator(selector).fill(text);
}

/** The output's edit list for a track: [length in seconds, where it starts in the track, in seconds]. */
const editOf = (page, kind) => tool(page).evaluate(async (el, kind) => {
    const bytes = new Uint8Array(await el.output.arrayBuffer());
    const view = new DataView(bytes.buffer);
    let pos = 0, moov = null, brand = '';
    while (pos + 8 <= bytes.length) {
        const size = view.getUint32(pos);
        const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
        if (type === 'ftyp') brand = String.fromCharCode(...bytes.subarray(pos + 8, pos + 12));
        if (type === 'moov') moov = bytes.slice(pos, pos + size);
        pos += size;
    }
    const movie = JSON.parse(await webui.worker.mp4_read(moov, brand === 'qt  '));
    const t = movie.tracks.find(t => t.kind === kind);
    const settings = JSON.parse(await webui.worker.mp4_track_settings(moov, brand === 'qt  ', t.index));
    const [length, start] = settings.edits[0];
    return [length / settings.editTimescale, start / settings.timescale];
}, kind);

/** The loudness of the output's (or the input's) audio: RMS level in dB and LUFS, decoded with WebCodecs. */
const audioLevel = (page, which = 'output') => tool(page).evaluate(async (el, which) => {
    const file = which === 'output' ? el.output : el._source.file;
    const source = await ApTulVideo.readVideo(file);
    const audio = source.audio;
    const frames = await ApTulVideo.framesOf(source, audio);
    const config = { codec: audio.codecString, sampleRate: Math.round(audio.sampleRate), numberOfChannels: audio.channels };
    if (audio.description && audio.description.length) config.description = new Uint8Array(audio.description);
    let sum = 0, count = 0, meter = null;
    const decoder = new AudioDecoder({
        output: data => {
            const planes = [];
            for (let c = 0; c < data.numberOfChannels; c++) {
                const p = new Float32Array(data.numberOfFrames);
                data.copyTo(p, { planeIndex: c, format: 'f32-planar' });
                planes.push(p);
                for (const v of p) { sum += v * v; count++; }
            }
            meter = meter || new ApTulVideo.Loudness(planes.length, data.sampleRate);
            meter.add(planes, data.numberOfFrames);
            data.close();
        },
        error: () => { },
    });
    decoder.configure(config);
    const bytes = new Uint8Array(await (audio.blob || file).arrayBuffer());
    for (let i = 0; i < frames.length; i += 6) {
        decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(frames[i + 2]), data: bytes.subarray(frames[i], frames[i] + frames[i + 1]) }));
    }
    await decoder.flush();
    return { db: 10 * Math.log10(sum / count), lufs: meter.lufs };
}, which);

/** A WAV file of a 440 Hz tone, `seconds` long, as a file to choose. */
function toneWav(seconds) {
    const rate = 48000, n = Math.round(rate * seconds);
    const buffer = Buffer.alloc(44 + n * 2);
    buffer.write('RIFF', 0);
    buffer.writeUInt32LE(36 + n * 2, 4);
    buffer.write('WAVEfmt ', 8);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(rate, 24);
    buffer.writeUInt32LE(rate * 2, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write('data', 36);
    buffer.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) buffer.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 12000), 44 + i * 2);
    return { name: 'tone.wav', mimeType: 'audio/wav', buffer };
}

test('MOV to MP4 starts with MP4 chosen and copies the tracks', async ({ page }) => {
    await open(page, '/mov-to-mp4', 'sample.mov');
    await expect(tool(page).locator('select.format')).toHaveValue('mp4');
    await expect(tool(page).locator('.plan')).toContainText('save it as MP4');
    await run(page);
    const out = await readOutput(page);
    expect(out.brand).toBe('isom');
    const input = (await readInput(page)).movie;
    expect(kinds(out.movie).map(t => [t.kind, t.sampleCount, t.bytes])).toEqual(kinds(input).map(t => [t.kind, t.sampleCount, t.bytes]));
});

test('Extract Audio starts with M4A chosen and saves the sound alone', async ({ page }) => {
    await open(page, '/video-to-audio', 'sample.mp4');
    await expect(tool(page).locator('select.format')).toHaveValue('m4a');
    await run(page);
    expect(kinds((await readOutput(page)).movie).map(t => t.kind)).toEqual(['audio']);
});

test('a fast trim of an MP4 copies from the key frame before, and starts playing exactly at the cut', async ({ page }) => {
    await open(page, '/trim-video', 'sample.mp4');
    await expect(tool(page).locator('select.resolution')).toBeHidden();
    await type(page, 'input.start', '1.2');
    await type(page, 'input.end', '0:01.8');
    await expect(tool(page).locator('.plan')).toContainText('keep 0:01.2 to 0:01.8 (0:00.6) without re-encoding');
    await expect(tool(page).locator('.plan')).toContainText('copied from the key frame at 0:01.0 and starts playing exactly at 0:01.2');
    await expect(tool(page).locator('button.convert')).toHaveText('Trim');
    await run(page);
    const out = (await readOutput(page)).movie;
    const input = (await readInput(page)).movie;
    // From the key frame at 1.0 s to the last frame before 1.8 s, copied byte for byte.
    expect(track(out, 'video').sampleCount).toBe(24);
    expect(track(out, 'video').bytes).toBeLessThan(track(input, 'video').bytes);
    const [length, start] = await editOf(page, 'video');
    expect(Math.abs(length - 0.6)).toBeLessThan(0.01);
    expect(Math.abs(start - 0.2)).toBeLessThan(0.01);
    expect(Math.abs((await editOf(page, 'audio'))[0] - 0.6)).toBeLessThan(0.01);
    expect(await firstFrameSize(page)).toEqual([320, 240]);
    await tool(page).locator('input.name').fill('clip');
    const download = page.waitForEvent('download');
    await tool(page).locator('button.download').click();
    expect((await download).suggestedFilename()).toBe('clip-trimmed.mp4');
});

test('an exact trim re-encodes the video to start on the chosen frame', async ({ page }) => {
    await open(page, '/trim-video', 'sample.mp4');
    await type(page, 'input.start', '0:00.5');
    await type(page, 'input.end', '0:01.5');
    await tool(page).locator('select.cut-mode').selectOption('exact');
    await expect(tool(page).locator('.plan')).toContainText('re-encoding the video as H.264 so it starts exactly there');
    await run(page);
    const video = track((await readOutput(page)).movie, 'video');
    expect(video.sampleCount).toBe(30);
    expect(Math.abs(video.playSeconds - 1)).toBeLessThan(0.05);
});

test('a fast trim to MKV starts at the key frame before, and says so', async ({ page }) => {
    await open(page, '/trim-video', 'sample.mp4');
    await tool(page).locator('select.format').selectOption('mkv');
    await type(page, 'input.start', '1.2');
    await type(page, 'input.end', '1.8');
    await expect(tool(page).locator('.plan')).toContainText('it will start at 0:01.0, the key frame just before');
    await run(page);
    const out = (await readOutput(page)).movie;
    expect(Math.abs(out.seconds - 0.8)).toBeLessThan(0.05);
    expect(await firstFrameSize(page)).toEqual([320, 240]);
});

test('trim explains times it cannot use', async ({ page }) => {
    await open(page, '/trim-video', 'sample.mp4');
    await type(page, 'input.start', '1.5');
    await type(page, 'input.end', '1');
    await expect(tool(page).locator('.plan')).toHaveText('The end must come after the start.');
    await expect(tool(page).locator('button.convert')).toBeDisabled();
    await type(page, 'input.start', 'soon');
    await expect(tool(page).locator('.plan')).toHaveText('Type the start and end as minutes and seconds, such as 1:05.5.');
});

test('a lossless turn copies every sample and changes only which way up it shows', async ({ page }) => {
    await open(page, '/rotate-video', 'sample.mp4');
    await expect(tool(page).locator('.plan')).toContainText('turn the video 90° right by changing how players turn it, without re-encoding');
    await run(page);
    const video = track((await readOutput(page)).movie, 'video');
    const input = track((await readInput(page)).movie, 'video');
    expect([video.rotation, video.sampleCount, video.bytes]).toEqual([90, input.sampleCount, input.bytes]);
    expect(await firstFrameSize(page)).toEqual([320, 240]);
});

test('turning the picture itself makes it upright, and a flip mirrors it', async ({ page }) => {
    await open(page, '/rotate-video', 'motion.mp4');
    await tool(page).locator('select.turn-method').selectOption('encode');
    await run(page);
    expect(track((await readOutput(page)).movie, 'video').rotation).toBe(0);
    expect(await firstFrameSize(page)).toEqual([240, 320]);
    await tool(page).locator('select.turn').selectOption('0');
    await tool(page).locator('select.flip').selectOption('h');
    await expect(tool(page).locator('.plan')).toContainText('flip it left to right');
    await run(page);
    // The new picture is the tool's output, so the test checks where the square is drawn: its left edge at 40 is
    // mirrored to 320 - 40 - 48 = 232.
    const [first] = await outputRows(page, 120);
    expect(Math.abs(squareIn(first).left - 232)).toBeLessThanOrEqual(2);
});

test('the frame grabber saves the frame showing at the chosen time, full size', async ({ page }) => {
    await open(page, '/video-frame-grabber', 'motion.mp4');
    await expect(tool(page).locator('select.format')).toBeHidden();
    await expect(tool(page).locator('canvas.preview')).toBeVisible();
    await tool(page).locator('input.frame-clock').fill('0:00.5');
    await tool(page).locator('input.frame-clock').dispatchEvent('change');
    await tool(page).locator('button.save-frame').click();
    await expect(tool(page).locator('img.output')).toBeVisible();
    // The saved frame is the tool's output picture: frame 15, with the square's left edge at 40 + 6 × 15 = 130.
    const row = await tool(page).evaluate(async el => {
        const bitmap = await createImageBitmap(el.output);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        const data = ctx.getImageData(0, 120, bitmap.width, 1).data;
        return { size: [bitmap.width, bitmap.height], type: el.output.type, row: [...Array(bitmap.width).keys()].map(x => data[x * 4]) };
    });
    expect(row.size).toEqual([320, 240]);
    expect(row.type).toBe('image/png');
    expect(Math.abs(squareIn(row.row).left - 130)).toBeLessThanOrEqual(2);
    const download = page.waitForEvent('download');
    await tool(page).locator('button.download').click();
    expect((await download).suggestedFilename()).toBe('motion-frame-0-00-5.png');
});

test('the frame grabber makes a contact sheet of pictures from through the video', async ({ page }) => {
    await open(page, '/video-frame-grabber', 'sample.mp4');
    await tool(page).locator('select.sheet').selectOption('3x3');
    await tool(page).locator('select.image-type').selectOption('image/jpeg');
    await tool(page).locator('button.make-sheet').click();
    await expect(tool(page).locator('img.output')).toBeVisible();
    await expect.poll(() => tool(page).evaluate(el => el.output.type)).toBe('image/jpeg');
    await expect.poll(() => tool(page).evaluate(async el => (await createImageBitmap(el.output)).width)).toBe(1600);
});

test('compressing to a size makes a file under that size that still plays', async ({ page }) => {
    await open(page, '/compress-video', 'sample.mp4');
    await expect(tool(page).locator('select.format option:not([hidden])')).toHaveText(['MP4', 'WebM']);
    await tool(page).locator('select.target').selectOption('custom');
    await type(page, 'input.target-mb', '0.03');
    await expect(tool(page).locator('.plan')).toContainText('re-encode the video at');
    await run(page);
    expect(await tool(page).evaluate(el => el.output.size)).toBeLessThanOrEqual(30000);
    expect(await firstFrameSize(page)).toBeTruthy();
});

test('compressing says when a video is too long for the size', async ({ page }) => {
    await open(page, '/compress-video', 'sample.mp4');
    await tool(page).locator('select.target').selectOption('custom');
    await type(page, 'input.target-mb', '0.01');
    await expect(tool(page).locator('.plan')).toContainText('too long to fit in 0.01 MB');
    await expect(tool(page).locator('button.convert')).toBeDisabled();
});

test('video to GIF makes an animated GIF of the chosen part at the chosen rate', async ({ page }) => {
    await open(page, '/video-to-gif', 'motion.mp4');
    await type(page, 'input.end', '1');
    await tool(page).locator('select.gif-fps').selectOption('10');
    await tool(page).locator('select.gif-width').selectOption('240');
    await expect(tool(page).locator('.plan')).toContainText('make a 240 × 180 animated GIF of 0:00.0 to 0:01.0, at 10 frames a second');
    await run(page);
    await expect(tool(page).locator('img.output')).toBeVisible();
    const gif = await tool(page).evaluate(async el => JSON.parse(await webui.worker.gif_open(new Uint8Array(await el.output.arrayBuffer()))));
    expect([gif.width, gif.height, gif.loops]).toEqual([240, 180, 0]);
    expect(gif.delays).toEqual(Array(10).fill(10));
});

test('video to GIF can make an animated WebP instead', async ({ page }) => {
    await open(page, '/video-to-gif', 'motion.mp4');
    await type(page, 'input.end', '1');
    await tool(page).locator('select.gif-fps').selectOption('10');
    await tool(page).locator('select.gif-width').selectOption('240');
    await tool(page).locator('select.gif-format').selectOption('webp');
    await run(page);
    const webp = await tool(page).evaluate(async el => {
        const bytes = new Uint8Array(await el.output.arrayBuffer());
        const text = new TextDecoder('latin1').decode(bytes);
        return { head: text.slice(0, 4) + text.slice(8, 12), frames: text.split('ANMF').length - 1, anim: text.includes('ANIM') };
    });
    expect(webp).toEqual({ head: 'RIFFWEBP', frames: 10, anim: true });
    // The browser reads it as a picture of the right size.
    await expect.poll(() => tool(page).locator('img.output').evaluate(img => img.naturalWidth)).toBe(240);
});

test('GIF to MP4 makes a video of every frame, played as many times as asked', async ({ page }) => {
    await openPage(page, '/gif-to-mp4');
    await expect(tool(page).locator('.file-button')).toContainText('Choose a GIF');
    await tool(page).locator('input.video-file').setInputFiles(`${VIDEOS}/motion.gif`);
    await expect(tool(page).locator('.summary')).toContainText('160 × 120 · 10 frames');
    await tool(page).locator('select.loops').selectOption('2');
    await run(page);
    const video = track((await readOutput(page)).movie, 'video');
    expect(video.sampleCount).toBe(20);
    expect(Math.abs(video.playSeconds - 2)).toBeLessThan(0.05);
    expect(await firstFrameSize(page)).toEqual([160, 120]);
});

test('crop makes a vertical video, cropped or fitted over a blurred copy', async ({ page }) => {
    await open(page, '/crop-video', 'sample.mp4');
    await expect(tool(page).locator('canvas.preview')).toBeVisible();
    await expect(tool(page).locator('.plan')).toContainText('make the picture 136 × 240, cropped to fill it');
    await run(page);
    expect(await firstFrameSize(page)).toEqual([136, 240]);
    expect(kinds((await readOutput(page)).movie).map(t => t.kind)).toEqual(['video', 'audio']);
    // Fitted, the picture is 240 × 180 in the middle of 240 × 426. Row 10 is above it: dark grey-to-black bars, or
    // a blurred copy of the colourful picture. The new picture is the tool's output, so its pixels are checked.
    const top = async fill => {
        await tool(page).locator('select.fill').selectOption(fill);
        await run(page);
        expect(await firstFrameSize(page)).toEqual([240, 426]);
        const [row] = await outputRows(page, 10);
        return Math.max(...row);
    };
    expect(await top('bars')).toBeLessThan(24);
    expect(await top('blur')).toBeGreaterThan(40);
});

test('speeding up halves the length of the video and its sound, showing every frame faster', async ({ page }) => {
    await open(page, '/change-video-speed', 'sample.mp4');
    await expect(tool(page).locator('.plan')).toContainText('re-encode the video to play 2× as fast');
    await expect(tool(page).locator('.plan')).toContainText('change the audio to match, keeping its pitch');
    await run(page);
    const out = (await readOutput(page)).movie;
    // 30 frames a second, twice as fast, is 60 a second, so every frame is kept.
    expect(track(out, 'video').sampleCount).toBe(60);
    expect(Math.abs(track(out, 'video').playSeconds - 1)).toBeLessThan(0.05);
    expect(Math.abs(track(out, 'audio').playSeconds - 1)).toBeLessThan(0.1);
});

/** The pitch of the output's audio in Hz, from how often its middle second crosses zero. */
const audioPitch = page => tool(page).evaluate(async el => {
    const source = await ApTulVideo.readVideo(el.output);
    const audio = source.audio;
    const frames = await ApTulVideo.framesOf(source, audio);
    const config = { codec: audio.codecString, sampleRate: Math.round(audio.sampleRate), numberOfChannels: audio.channels };
    if (audio.description && audio.description.length) config.description = new Uint8Array(audio.description);
    const samples = [];
    let rate = 48000;
    const decoder = new AudioDecoder({
        output: data => {
            rate = data.sampleRate;
            const p = new Float32Array(data.numberOfFrames);
            data.copyTo(p, { planeIndex: 0, format: 'f32-planar' });
            samples.push(...p);
            data.close();
        },
        error: () => { },
    });
    decoder.configure(config);
    const bytes = new Uint8Array(await audio.blob.arrayBuffer());
    for (let i = 0; i < frames.length; i += 6) decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(frames[i + 2]), data: bytes.subarray(frames[i], frames[i] + frames[i + 1]) }));
    await decoder.flush();
    const middle = samples.slice(Math.floor(samples.length / 2 - rate / 4), Math.floor(samples.length / 2 + rate / 4));
    let crossings = 0;
    for (let i = 1; i < middle.length; i++) if ((middle[i - 1] < 0) !== (middle[i] < 0)) crossings++;
    return crossings / 2 / (middle.length / rate);
});

for (const [keep, pitch] of [[true, 440], [false, 880]]) {
    test(`speeding up a 440 Hz tone ${keep ? 'keeps its pitch' : 'raises its pitch, like a tape, when asked'}`, async ({ page }) => {
        // tone.mp4: 2 seconds of gray with a 440 Hz tone.
        await open(page, '/change-video-speed', 'tone.mp4');
        if (!keep) await tool(page).locator('input.keep-pitch').uncheck();
        await expect(tool(page).locator('.plan')).toContainText(keep ? 'keeping its pitch' : 'changing its pitch');
        await run(page);
        expect(Math.abs(track((await readOutput(page)).movie, 'audio').playSeconds - 1)).toBeLessThan(0.1);
        expect(Math.abs(await audioPitch(page) - pitch)).toBeLessThan(pitch * 0.03);
    });
}

test('a time-lapse keeps 60 frames a second and leaves out the sound', async ({ page }) => {
    await open(page, '/change-video-speed', 'tone.mp4');
    await tool(page).locator('select.speed').selectOption('8');
    await expect(tool(page).locator('.plan')).toContainText('the audio is removed');
    await run(page);
    const out = (await readOutput(page)).movie;
    expect(kinds(out).map(t => t.kind)).toEqual(['video']);
    // 2 seconds at 8 × is a quarter of a second: 15 frames at 60 a second, from 480 a second.
    expect(track(out, 'video').sampleCount).toBe(15);
});

test('reversing plays the frames last first', async ({ page }) => {
    await open(page, '/change-video-speed', 'motion.mp4');
    await tool(page).locator('select.speed').selectOption('1');
    await tool(page).locator('input.reverse').check();
    await expect(tool(page).locator('.plan')).toContainText('re-encode the video to backwards');
    await run(page);
    const rows = await outputRows(page, 120);
    expect(rows.length).toBe(30);
    // The video ended on plain gray, so the reversed one starts on it, and ends with the square where it began.
    expect(squareIn(rows[0]).left).toBeNull();
    expect(Math.abs(squareIn(rows[29]).left - 40)).toBeLessThanOrEqual(2);
    expect(Math.abs(squareIn(rows[28]).left - 46)).toBeLessThanOrEqual(2);
});

test('smooth slow motion doubles the length and makes the frames in between', async ({ page }) => {
    await open(page, '/change-video-speed', 'motion.mp4');
    await tool(page).locator('select.speed').selectOption('0.5');
    await expect(tool(page).locator('.plan')).toContainText('motion interpolation for smooth slow motion');
    await run(page);
    const video = track((await readOutput(page)).movie, 'video');
    expect(video.sampleCount).toBe(60);
    expect(Math.abs(video.playSeconds - 2)).toBeLessThan(0.05);
});

test('turning the sound up 6 dB doubles its level and copies the video', async ({ page }) => {
    await open(page, '/change-video-audio', 'sample.mp4');
    await tool(page).locator('select.loudness').selectOption('0');
    await tool(page).locator('select.volume').selectOption('6');
    await expect(tool(page).locator('.plan')).toContainText('turn the audio up 6 dB');
    await run(page);
    const out = (await readOutput(page)).movie, input = (await readInput(page)).movie;
    expect([track(out, 'video').sampleCount, track(out, 'video').bytes]).toEqual([track(input, 'video').sampleCount, track(input, 'video').bytes]);
    const before = await audioLevel(page, 'input'), after = await audioLevel(page);
    expect(Math.abs(after.db - before.db - 6)).toBeLessThan(0.75);
});

test('evening out the loudness brings the sound to the level asked for', async ({ page }) => {
    await open(page, '/change-video-audio', 'sample.mp4');
    await tool(page).locator('select.loudness').selectOption('-23');
    await expect(tool(page).locator('.plan')).toContainText('bring the audio to -23 LUFS');
    await run(page);
    expect(Math.abs((await audioLevel(page)).lufs + 23)).toBeLessThan(1);
});

test('a new soundtrack replaces the audio, repeated to fill the video', async ({ page }) => {
    await open(page, '/change-video-audio', 'sample.mp4');
    await expect(tool(page).locator('input.music-file')).toBeHidden();
    await tool(page).locator('select.soundtrack').selectOption('replace');
    await expect(tool(page).locator('input.music-file')).toBeVisible();
    await expect(tool(page).locator('.plan')).toHaveText('Choose an audio file for the new soundtrack.');
    await tool(page).locator('input.music-file').setInputFiles(toneWav(0.5));
    await expect(tool(page).locator('.plan')).toContainText('replace the audio with tone.wav, repeated to fill the video');
    await run(page);
    const audio = track((await readOutput(page)).movie, 'audio');
    expect(Math.abs(audio.playSeconds - 2)).toBeLessThan(0.1);
    await tool(page).locator('select.soundtrack').selectOption('remove');
    await run(page);
    expect(kinds((await readOutput(page)).movie).map(t => t.kind)).toEqual(['video']);
});

/** Add videos to Join Videos, and wait until they're listed. */
async function addClips(page, ...names) {
    const before = await tool(page).locator('ol.clips li').count();
    await tool(page).locator('input.video-file').setInputFiles(names.map(n => `${VIDEOS}/${n}`));
    await expect(tool(page).locator('ol.clips li')).toHaveCount(before + names.length);
}

test('joining matching clips copies them without re-encoding', async ({ page }) => {
    await openPage(page, '/merge-videos');
    await expect(tool(page).locator('.file-button')).toContainText('Add Videos');
    await addClips(page, 'sample.mp4');
    await expect(tool(page).locator('.plan')).toHaveText('Add at least two videos to join.');
    await addClips(page, 'sample.mp4');
    await expect(tool(page).locator('.plan')).toContainText('join 2 videos (0:04 in all) in this order, copying the video without re-encoding, copying the audio');
    await expect(tool(page).locator('button.convert')).toHaveText('Join Videos');
    await run(page);
    const out = (await readOutput(page)).movie;
    const clipBytes = await tool(page).evaluate(el => el._clips[0].video.bytes);
    expect([track(out, 'video').sampleCount, track(out, 'video').bytes]).toEqual([120, clipBytes * 2]);
    expect(Math.abs(track(out, 'video').playSeconds - 4)).toBeLessThan(0.05);
    expect(Math.abs(track(out, 'audio').playSeconds - 4)).toBeLessThan(0.1);
    expect(await firstFrameSize(page)).toEqual([320, 240]);
});

test('joining clips that differ re-encodes them, with silence where a clip has no sound', async ({ page }) => {
    await openPage(page, '/merge-videos');
    await addClips(page, 'motion.mp4', 'sample.mp4');
    await expect(tool(page).locator('ol.clips li .clip-name')).toHaveText(['motion.mp4', 'sample.mp4']);
    // The order can be changed: sample.mp4 first.
    await tool(page).locator('ol.clips button[aria-label="Move sample.mp4 up"]').click();
    await expect(tool(page).locator('ol.clips li .clip-name')).toHaveText(['sample.mp4', 'motion.mp4']);
    await expect(tool(page).locator('.plan')).toContainText('re-encoding the video as H.264 at 320 × 240, the first video\'s size');
    await expect(tool(page).locator('.plan')).toContainText('re-encoding the audio, silent where a video has none');
    await run(page);
    const out = (await readOutput(page)).movie;
    expect(track(out, 'video').sampleCount).toBe(90);
    expect(Math.abs(track(out, 'video').playSeconds - 3)).toBeLessThan(0.05);
    expect(Math.abs(track(out, 'audio').playSeconds - 3)).toBeLessThan(0.1);
    // The second clip starts where the first ends: frame 60 is motion.mp4's first, its square's left edge at 40.
    const rows = await outputRows(page, 120);
    expect(Math.abs(squareIn(rows[60]).left - 40)).toBeLessThanOrEqual(2);
    await tool(page).locator('ol.clips button[aria-label="Remove sample.mp4"]').click();
    await expect(tool(page).locator('ol.clips li .clip-name')).toHaveText(['motion.mp4']);
});

const SRT = `1
00:00:00,200 --> 00:00:00,900
First line

2
00:00:01,000 --> 00:00:01,600
<i>Second</i>, with
two lines

3
00:00:01,700 --> 00:00:01,950
Third
`;

test('extracting subtitles saves an MKV video\'s tracks as SRT or WebVTT', async ({ page }) => {
    // subtitled.mkv: sample.mp4 with subtitles.srt as an SRT track (English) and as an ASS track (French).
    await open(page, '/extract-subtitles', 'subtitled.mkv');
    await expect(tool(page).locator('select.sub-track option')).toHaveText(['Track 1 (eng): SRT', 'Track 2 (fra): ASS']);
    await expect(tool(page).locator('button.convert')).toHaveText('Extract Subtitles');
    await run(page);
    await expect(tool(page).locator('pre.output-text')).toContainText('First line');
    expect(await tool(page).evaluate(el => el.output.text())).toBe(SRT);
    await tool(page).locator('select.sub-track').selectOption('1');
    await tool(page).locator('select.sub-format').selectOption('vtt');
    await run(page);
    const vtt = await tool(page).evaluate(el => el.output.text());
    expect(vtt).toContain('WEBVTT');
    expect(vtt).toContain('00:00:01.000 --> 00:00:01.600\nSecond, with\ntwo lines');
    const download = page.waitForEvent('download');
    await tool(page).locator('button.download').click();
    expect((await download).suggestedFilename()).toBe('subtitled.vtt');
});

test('extracting subtitles reads an MP4 video\'s timed text track', async ({ page }) => {
    await open(page, '/extract-subtitles', 'subtitled.mp4');
    await expect(tool(page).locator('select.sub-track option')).toHaveText(['Track 1 (eng): MP4 text']);
    await run(page);
    // MP4 timed text has no tags, so the italics are gone; the words and times are the same.
    expect(await tool(page).evaluate(el => el.output.text())).toBe(SRT.replace('<i>Second</i>', 'Second'));
});

test('extracting subtitles says when a video has none', async ({ page }) => {
    await open(page, '/extract-subtitles', 'sample.mp4');
    await expect(tool(page).locator('.plan')).toContainText('This video has no subtitle tracks.');
    await expect(tool(page).locator('button.convert')).toBeDisabled();
});

test('burning in subtitles draws each line only while it shows', async ({ page }) => {
    await open(page, '/burn-subtitles', 'motion.mp4');
    await expect(tool(page).locator('.plan')).toContainText('Choose a subtitle file');
    await tool(page).locator('input.sub-file').setInputFiles(`${VIDEOS}/subtitles.srt`);
    await expect(tool(page).locator('.plan')).toContainText('draw the subtitles from subtitles.srt into the picture');
    await run(page);
    // The subtitles are drawn into the picture, the tool's output, so the pixels are checked: row 218, near the
    // bottom of motion.mp4's black picture, has white letters while "First line" shows (0.2 to 0.9 s) and not before.
    const rows = await outputRows(page, 218);
    const white = row => row.filter(v => v > 200).length;
    expect(white(rows[3])).toBe(0);
    expect(white(rows[15])).toBeGreaterThan(10);
});

test('burning in subtitles can use the video\'s own track', async ({ page }) => {
    await open(page, '/burn-subtitles', 'subtitled.mkv');
    await tool(page).locator('select.burn-source').selectOption('0');
    await expect(tool(page).locator('input.sub-file')).toBeHidden();
    await run(page);
    expect(kinds((await readOutput(page)).movie).map(t => t.kind)).toEqual(['video', 'audio']);
});

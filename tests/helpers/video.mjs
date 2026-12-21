// Helpers for reading what the video tools make, in the browser tests: the files are read back in the page with the
// same worker the tools use, and their frames decoded with WebCodecs.

export const tool = page => page.locator('app-video-converter');

/**
 * Read a file in the page with the worker, the way the converter does: MP4 and MOV by their moov box, WebM and MKV
 * by feeding the Matroska reader. Gives its kind, tracks, metadata, and the personal text left in it.
 */
export const READ = async (bytes) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = new TextDecoder('latin1').decode(bytes);
    const left = ['iPhone', 'Private family trip', 'Shot near our house', '+47.6062', 'Lavf', 'Phone camera', 'Main audio', 'ApTul - aptul.com', 'Edited with ApTul - aptul.com'].filter(s => text.includes(s));
    if (view.getUint32(0) === 0x1a45dfa3) {
        await webui.worker.mkv_begin();
        let at = 0, need = 0;
        while (at < bytes.length) {
            const end = Math.min(bytes.length, at + Math.max(1 << 20, need));
            const [next, n] = await webui.worker.mkv_feed(bytes.slice(at, end), at);
            if (next < 0 || (next <= at && end >= bytes.length)) break;
            at = next;
            need = n;
        }
        const info = JSON.parse(await webui.worker.mkv_finish());
        return { brand: info.docType, movie: info, left };
    }
    let pos = 0, moov = null, brand = '';
    while (pos + 8 <= bytes.length) {
        let size = view.getUint32(pos);
        const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
        if (size === 1) size = Number(view.getBigUint64(pos + 8));
        if (type === 'ftyp') brand = String.fromCharCode(...bytes.subarray(pos + 8, pos + 12));
        if (type === 'moov') moov = bytes.slice(pos, pos + size);
        pos += size;
    }
    return { brand, movie: JSON.parse(await webui.worker.mp4_read(moov, brand === 'qt  ')), left };
};

/** The converted file, read back. */
export const readOutput = page => tool(page).evaluate(async (el, read) => new Function(`return (${read})`)()(new Uint8Array(await el.output.arrayBuffer())), READ.toString());
/** The original file, read the same way. */
export const readInput = page => tool(page).evaluate(async (el, read) => new Function(`return (${read})`)()(new Uint8Array(await el._source.file.arrayBuffer())), READ.toString());
export const kinds = movie => movie.tracks.filter(t => t.kind === 'video' || t.kind === 'audio');
export const track = (movie, kind) => movie.tracks.find(t => t.kind === kind);

/** Decode the first frame of the output's video track, to prove it plays, and give its visible size. */
export const firstFrameSize = page => tool(page).evaluate(async (el, read) => {
    const bytes = new Uint8Array(await el.output.arrayBuffer());
    const out = await new Function(`return (${read})`)()(bytes);
    const video = out.movie.tracks.find(t => t.kind === 'video');
    const samples = out.movie.docType ? await webui.worker.mkv_samples(video.index) : await (async () => {
        const view = new DataView(bytes.buffer);
        let pos = 0, moov = null;
        while (pos + 8 <= bytes.length) {
            const size = view.getUint32(pos);
            if (String.fromCharCode(...bytes.subarray(pos + 4, pos + 8)) === 'moov') moov = bytes.slice(pos, pos + size);
            pos += size;
        }
        return webui.worker.mp4_samples(moov, out.brand === 'qt  ', video.index);
    })();
    return new Promise((resolve, reject) => {
        const decoder = new VideoDecoder({ output: frame => { resolve([frame.displayWidth, frame.displayHeight]); frame.close(); }, error: reject });
        const config = { codec: video.codecString };
        if (video.description.length) config.description = new Uint8Array(video.description);
        decoder.configure(config);
        decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: 0, data: bytes.subarray(samples[0], samples[0] + samples[1]) }));
        decoder.flush().then(() => reject(new Error('The decoder gave no frame.')), reject);
    });
}, READ.toString());

/**
 * Decode every frame of the output's video track and give the brightness of row `y` of each, in the order they
 * play. The converter's output is its drawing here, so the test checks the pixels.
 */
export const outputRows = (page, y) => tool(page).evaluate(async (el, [read, y]) => {
    const bytes = new Uint8Array(await el.output.arrayBuffer());
    const out = await new Function(`return (${read})`)()(bytes);
    const video = out.movie.tracks.find(t => t.kind === 'video');
    const view = new DataView(bytes.buffer);
    let pos = 0, moov = null;
    while (pos + 8 <= bytes.length) {
        const size = view.getUint32(pos);
        if (String.fromCharCode(...bytes.subarray(pos + 4, pos + 8)) === 'moov') moov = bytes.slice(pos, pos + size);
        pos += size;
    }
    const samples = await webui.worker.mp4_samples(moov, false, video.index);
    const frames = [];
    let failed = null;
    const canvas = new OffscreenCanvas(video.codedWidth, video.codedHeight);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const decoder = new VideoDecoder({
        output: frame => {
            context.drawImage(frame, 0, 0);
            const pixels = context.getImageData(0, y, canvas.width, 1).data;
            const row = [];
            for (let x = 0; x < canvas.width; x++) row.push(Math.round(0.299 * pixels[x * 4] + 0.587 * pixels[x * 4 + 1] + 0.114 * pixels[x * 4 + 2]));
            frames.push({ timestamp: frame.timestamp, row });
            frame.close();
        },
        error: e => { failed = e; },
    });
    const config = { codec: video.codecString };
    if (video.description.length) config.description = new Uint8Array(video.description);
    decoder.configure(config);
    for (let i = 0; i < samples.length; i += 6) {
        decoder.decode(new EncodedVideoChunk({ type: samples[i + 5] ? 'key' : 'delta', timestamp: samples[i + 2] + samples[i + 3], data: bytes.subarray(samples[i], samples[i] + samples[i + 1]) }));
    }
    await decoder.flush();
    if (failed) throw failed;
    return frames.sort((a, b) => a.timestamp - b.timestamp).map(f => f.row);
}, [READ.toString(), y]);

/** Where the white square is in a row, and how many pixels are neither background nor square (a ghost). */
export function squareIn(row) {
    const white = row.map((v, x) => v > 200 ? x : -1).filter(x => x >= 0);
    return { left: white.length ? white[0] : null, right: white.length ? white.at(-1) : null, between: row.filter(v => v > 60 && v <= 200).length };
}

/** The format, channels, rate, and length in seconds of a WAV output. */
export const wavInfo = page => tool(page).evaluate(async el => {
    const view = new DataView(await el.output.arrayBuffer());
    const text = at => String.fromCharCode(...new Uint8Array(view.buffer, at, 4));
    const channels = view.getUint16(22, true), rate = view.getUint32(24, true), size = view.getUint32(40, true);
    return { riff: text(0), wave: text(8), format: view.getUint16(20, true), channels, rate, bits: view.getUint16(34, true), seconds: size / (rate * channels * 2), whole: size + 44 === view.byteLength };
});

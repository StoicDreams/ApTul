/*!
 * Ap Tul Video Engine
 * Reads, decodes, edits, encodes, and writes videos in the browser, for Ap Tul's video tools.
 * Authored by Erik Gassler - Stoic Dreams
 * Copyright © 2026 Stoic Dreams - https://www.stoicdreams.com
 * Licensed under the MIT license - https://github.com/StoicDreams/MyFiCDN/blob/main/LICENSE
 */
"use strict";
(() => {
    /*
     * window.ApTulVideo, loaded by app-video-converter with preload: 'app:video-engine'.
     *
     * The Rust worker reads and writes the files (src/video: mp4_* for MP4, MOV, and M4V, mkv_* for WebM and MKV,
     * ts_* for MPEG-TS, and gif_* for GIF). The browser's own codecs (WebCodecs) decode and encode, and only for what
     * changes: a track whose settings stay the same, and that the new format can hold, is copied untouched, so cleaning
     * metadata, cutting at key frames, or turning a video loses nothing. Output files are built as Blobs from new headers
     * and slices of the original file, so large videos are never read into memory whole.
     *
     * Each track is described the same way whichever file it came from: its codec (a WebCodecs codec string) and
     * description, sizes, and frames, six numbers each (FIELDS): offset, size, presentation time and duration in
     * microseconds, and key frame. MP4 tracks also keep their original sample tables, so MP4 to MP4 or MOV copies are
     * exact.
     *
     * Work that takes a while gets a job: { cancelled(), progress(done, total, label), notes: [] }. Notes are
     * sentences for the person, shown with the result.
     */
    if (window.ApTulVideo) return;
    const FIELDS = 6;
    const HEIGHTS = [2160, 1440, 1080, 720, 480, 360, 240, 144];
    const MAX_QUEUE = 12;
    const CHUNK = 8 * 1048576;
    /** Frames held at once when reversing a video: about 1.5 GB at 4K, 90 MB at 1080p. */
    const REVERSE_WINDOW = 30;

    /**
     * Frames kept in Blobs rather than in memory: every 16 MB becomes a Blob, which the browser can keep on disk.
     * Each frame's offset in the final Blob is its place in the frame table, so stored frames are sliced just like
     * frames in the original file.
     */
    class FrameStore {
        constructor() {
            this.parts = [];
            this.pending = [];
            this.pendingSize = 0;
            this.size = 0;
        }
        add(bytes) {
            const offset = this.size;
            this.pending.push(bytes);
            this.pendingSize += bytes.length;
            this.size += bytes.length;
            if (this.pendingSize >= 16 * 1048576) this.flush();
            return offset;
        }
        flush() {
            if (!this.pending.length) return;
            this.parts.push(new Blob(this.pending));
            this.pending = [];
            this.pendingSize = 0;
        }
        finish(type) {
            this.flush();
            return new Blob(this.parts, type ? { type } : undefined);
        }
    }

    /**
     * Frames scaled, sharpened, and made in between on the GPU with WebGL2.
     *
     * Scaling is Lanczos-3 in two passes. Upscaled pixels are kept within their nearest source pixels, so edges don't
     * ring, then sharpened, but never past the brightest and darkest pixel around them, so no halos appear.
     *
     * In-between frames come from motion found in 8 × 8 blocks, coarse to fine over a pyramid of half-size pictures.
     * Each block of the new frame looks the same distance back into the earlier frame and forward into the later one,
     * so every pixel gets a match, with no holes or overlaps. Each pixel then mixes the four nearest block motions,
     * and standing still, weighted by how well each matches around that pixel, which keeps the edges of moving
     * things clean. At a scene change the earlier frame is repeated rather than mixing two scenes.
     */
    class FrameGpu {
        constructor(srcWidth, srcHeight, outWidth, outHeight, interpolate) {
            const canvas = new OffscreenCanvas(outWidth, outHeight);
            const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
            if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw new Error('WebGL2 is not available');
            const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
            if (Math.max(srcWidth, srcHeight, outWidth, outHeight) > max) throw new Error(`this device's graphics can't hold pictures over ${max} pixels wide`);
            Object.assign(this, { canvas, gl, srcWidth, srcHeight, outWidth, outHeight, interpolate, programs: {} });
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            const rgba = (w, h, filter) => this._target(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, filter);
            // Decoded frames upload at whatever size they are, then are drawn to the size the rest works in.
            this.staging = rgba(1, 1, gl.LINEAR);
            this.frames = [rgba(srcWidth, srcHeight, gl.LINEAR), rgba(srcWidth, srcHeight, gl.LINEAR)];
            this.scaled = outWidth !== srcWidth || outHeight !== srcHeight;
            this.sharpen = outWidth * outHeight > srcWidth * srcHeight;
            if (this.scaled) {
                this.across = rgba(outWidth, srcHeight, gl.NEAREST);
                if (this.sharpen) this.upscaled = rgba(outWidth, outHeight, gl.NEAREST);
            }
            if (interpolate) {
                this.levels = [];
                let w = srcWidth, h = srcHeight;
                while (true) {
                    const bw = Math.ceil(w / 8), bh = Math.ceil(h / 8);
                    this.levels.push({
                        w, h, bw, bh,
                        luma: [this._target(w, h, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR), this._target(w, h, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR)],
                        motion: this._target(bw, bh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST),
                    });
                    if (this.levels.length >= 5 || Math.min(w, h) < 64) break;
                    w = Math.ceil(w / 2);
                    h = Math.ceil(h / 2);
                }
                const top = this.levels[0];
                this.smooth = this._target(top.bw, top.bh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST);
                this.scene = this._target(1, 1, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST);
                this.middleFrame = rgba(srcWidth, srcHeight, gl.LINEAR);
            }
            this.current = 0;
            this.count = 0;
        }
        _target(w, h, internal, format, type, filter) {
            const gl = this.gl;
            const texture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            const framebuffer = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
            return { texture, framebuffer, w, h };
        }
        _program(name) {
            const gl = this.gl;
            if (this.programs[name]) return this.programs[name];
            const compile = (type, source) => {
                const shader = gl.createShader(type);
                gl.shaderSource(shader, source);
                gl.compileShader(shader);
                if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || `the ${name} shader did not compile`);
                return shader;
            };
            const program = gl.createProgram();
            gl.attachShader(program, compile(gl.VERTEX_SHADER, SHADERS.vertex));
            gl.attachShader(program, compile(gl.FRAGMENT_SHADER, SHADERS.common + SHADERS[name]));
            gl.linkProgram(program);
            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || `the ${name} shader did not link`);
            const locations = {};
            this.programs[name] = { program, at: key => key in locations ? locations[key] : (locations[key] = gl.getUniformLocation(program, key)) };
            return this.programs[name];
        }
        /** Run one shader over a target (or the canvas, upright), with textures and uniforms by name. */
        _draw(name, target, textures, uniforms = {}) {
            const gl = this.gl;
            const { program, at } = this._program(name);
            gl.useProgram(program);
            const w = target ? target.w : this.outWidth, h = target ? target.h : this.outHeight;
            gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.framebuffer : null);
            gl.viewport(0, 0, w, h);
            gl.uniform2f(at('outSize'), w, h);
            gl.uniform1i(at('flip'), target ? 0 : 1);
            Object.entries(textures).forEach(([key, value], unit) => {
                gl.activeTexture(gl.TEXTURE0 + unit);
                gl.bindTexture(gl.TEXTURE_2D, value.texture);
                gl.uniform1i(at(key), unit);
                const size = at(`${key}Size`);
                if (size) gl.uniform2f(size, value.w, value.h);
            });
            for (const [key, value] of Object.entries(uniforms)) {
                const values = Array.isArray(value) ? value : [value];
                if (key.startsWith('i')) gl[`uniform${values.length}i`](at(key), ...values);
                else gl[`uniform${values.length}f`](at(key), ...values);
            }
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        /** Take the next decoded frame. */
        push(frame) {
            const gl = this.gl;
            this.current = 1 - this.current;
            this.count++;
            const target = this.frames[this.current];
            gl.bindTexture(gl.TEXTURE_2D, this.staging.texture);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, frame);
            this._draw('copy', target, { src: this.staging });
            if (!this.interpolate) return;
            const levels = this.levels;
            this._draw('luma', levels[0].luma[this.current], { src: target });
            for (let i = 1; i < levels.length; i++) this._draw('half', levels[i].luma[this.current], { src: levels[i - 1].luma[this.current] });
        }
        /** The latest frame, scaled, on the canvas. */
        latest() {
            this._output(this.frames[this.current]);
            return this.canvas;
        }
        /** The frame halfway between the last two, scaled, on the canvas. */
        middle() {
            const later = this.current, earlier = 1 - later;
            const levels = this.levels;
            for (let i = levels.length - 1; i >= 0; i--) {
                const level = levels[i], top = i === levels.length - 1;
                this._draw('motion', level.motion,
                    top ? { a: level.luma[earlier], b: level.luma[later] } : { a: level.luma[earlier], b: level.luma[later], parent: levels[i + 1].motion },
                    { iRadius: top ? 6 : 2, iParent: top ? 0 : 1 });
            }
            this._draw('median', this.smooth, { motion: levels[0].motion });
            this._draw('scene', this.scene, { motion: levels[levels.length - 1].motion });
            this._draw('compose', this.middleFrame, { a: this.frames[earlier], b: this.frames[later], motion: this.smooth, scene: this.scene });
            this._output(this.middleFrame);
            return this.canvas;
        }
        _output(source) {
            if (!this.scaled) {
                this._draw('copy', null, { src: source });
                return;
            }
            this._draw('lanczos', this.across, { src: source }, { direction: [1, 0] });
            this._draw('lanczos', this.sharpen ? this.upscaled : null, { src: this.across }, { direction: [0, 1] });
            if (this.sharpen) this._draw('sharpen', null, { src: this.upscaled }, { amount: 0.5 });
        }
        close() {
            const lose = this.gl.getExtension('WEBGL_lose_context');
            if (lose) lose.loseContext();
        }
    }

    const SHADERS = {
        // One triangle that covers the target.
        vertex: `#version 300 es
void main() {
    vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`,
        // Targets are stored top row first, as frames upload. Only the canvas is drawn flipped, so it shows upright.
        common: `#version 300 es
precision highp float;
precision highp int;
out vec4 color;
uniform vec2 outSize;
uniform bool flip;
vec2 here() {
    vec2 p = gl_FragCoord.xy;
    if (flip) p.y = outSize.y - p.y;
    return p;
}
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
`,
        copy: `
uniform sampler2D src;
void main() { color = vec4(texture(src, here() / outSize).rgb, 1.0); }`,
        luma: `
uniform sampler2D src;
void main() { color = vec4(luma(texture(src, here() / outSize).rgb)); }`,
        // Sampling at the corner where four pixels meet averages them.
        half: `
uniform sampler2D src;
uniform vec2 srcSize;
void main() { color = vec4(texture(src, 2.0 * here() / srcSize).r); }`,
        lanczos: `
uniform sampler2D src;
uniform vec2 srcSize;
uniform vec2 direction;
float lanczos(float x) {
    x = abs(x);
    if (x < 1e-5) return 1.0;
    if (x >= 3.0) return 0.0;
    float px = 3.14159265 * x;
    return 3.0 * sin(px) * sin(px / 3.0) / (px * px);
}
void main() {
    vec2 p = here() * srcSize / outSize;
    vec2 across = vec2(1.0) - direction;
    float scale = dot(outSize / srcSize, direction);
    float stretch = min(scale, 1.0);
    float centre = dot(p, direction);
    int line = int(floor(dot(p, across)));
    int last = int(dot(srcSize, direction)) - 1;
    int lastLine = int(dot(srcSize, across)) - 1;
    float reach = 3.0 / stretch;
    int first = int(floor(centre - reach));
    vec3 sum = vec3(0.0);
    float total = 0.0;
    for (int k = 0; k < 64; k++) {
        int i = first + k;
        if (float(i) > centre + reach) break;
        float w = lanczos((float(i) + 0.5 - centre) * stretch);
        int at = clamp(i, 0, last);
        ivec2 xy = direction.x > 0.5 ? ivec2(at, clamp(line, 0, lastLine)) : ivec2(clamp(line, 0, lastLine), at);
        sum += w * texelFetch(src, xy, 0).rgb;
        total += w;
    }
    vec3 c = sum / total;
    if (scale > 1.0) {
        // Upscaling stays within the two nearest source pixels, so edges don't ring.
        int near = int(floor(centre - 0.5));
        ivec2 a = direction.x > 0.5 ? ivec2(clamp(near, 0, last), clamp(line, 0, lastLine)) : ivec2(clamp(line, 0, lastLine), clamp(near, 0, last));
        ivec2 b = direction.x > 0.5 ? ivec2(clamp(near + 1, 0, last), clamp(line, 0, lastLine)) : ivec2(clamp(line, 0, lastLine), clamp(near + 1, 0, last));
        vec3 ca = texelFetch(src, a, 0).rgb, cb = texelFetch(src, b, 0).rgb;
        c = clamp(c, min(ca, cb), max(ca, cb));
    }
    color = vec4(c, 1.0);
}`,
        sharpen: `
uniform sampler2D src;
uniform float amount;
void main() {
    ivec2 q = ivec2(here());
    ivec2 last = ivec2(outSize) - 1;
    vec3 c = texelFetch(src, q, 0).rgb;
    vec3 low = c, high = c, around = vec3(0.0);
    for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
            if (x == 0 && y == 0) continue;
            vec3 n = texelFetch(src, clamp(q + ivec2(x, y), ivec2(0), last), 0).rgb;
            low = min(low, n);
            high = max(high, n);
            around += (x == 0 || y == 0) ? n * 2.0 : n;
        }
    }
    vec3 blur = around / 12.0;
    color = vec4(clamp(c + amount * (c - blur), low, high), 1.0);
}`,
        // One 8 × 8 block per fragment. The motion v runs from the earlier frame to the later one; the block, in the
        // new frame, is matched at half of it back in the earlier frame and half of it forward in the later one.
        motion: `
uniform sampler2D a;
uniform sampler2D b;
uniform vec2 aSize;
uniform sampler2D parent;
uniform vec2 parentSize;
uniform int iRadius;
uniform int iParent;
float sad(vec2 origin, vec2 v) {
    float s = 0.0;
    for (int y = 0; y < 8; y++) {
        for (int x = 0; x < 8; x++) {
            vec2 p = origin + vec2(float(x), float(y)) + 0.5;
            s += abs(texture(a, (p - 0.5 * v) / aSize).r - texture(b, (p + 0.5 * v) / aSize).r);
        }
    }
    return s / 64.0;
}
vec2 parentAt(ivec2 block) {
    return 2.0 * texelFetch(parent, clamp(block, ivec2(0), ivec2(parentSize) - 1), 0).xy;
}
void main() {
    ivec2 block = ivec2(gl_FragCoord.xy);
    vec2 origin = vec2(block * 8);
    vec2 guess = vec2(0.0);
    float best = 1e9;
    vec2 bestV = vec2(0.0);
    // Standing still, and the motion found for this block and its neighbours one level coarser.
    vec2 candidates[6];
    int count = 1;
    candidates[0] = vec2(0.0);
    if (iParent == 1) {
        ivec2 up = block / 2;
        guess = parentAt(up);
        candidates[1] = guess;
        candidates[2] = parentAt(up + ivec2(1, 0));
        candidates[3] = parentAt(up - ivec2(1, 0));
        candidates[4] = parentAt(up + ivec2(0, 1));
        candidates[5] = parentAt(up - ivec2(0, 1));
        count = 6;
    }
    for (int i = 0; i < 6; i++) {
        if (i >= count) break;
        vec2 v = candidates[i];
        float cost = sad(origin, v) + 0.002 * (abs(v.x - guess.x) + abs(v.y - guess.y));
        if (cost < best) { best = cost; bestV = v; }
    }
    vec2 start = bestV;
    for (int y = -iRadius; y <= iRadius; y++) {
        for (int x = -iRadius; x <= iRadius; x++) {
            vec2 v = start + vec2(float(x), float(y));
            float cost = sad(origin, v) + 0.002 * (abs(v.x - guess.x) + abs(v.y - guess.y)) + 0.001 * (abs(v.x) + abs(v.y));
            if (cost < best) { best = cost; bestV = v; }
        }
    }
    color = vec4(bestV, sad(origin, bestV), 1.0);
}`,
        // The motion of each block that sits closest to all its neighbours', so a stray match doesn't stand out.
        median: `
uniform sampler2D motion;
uniform vec2 motionSize;
void main() {
    ivec2 block = ivec2(gl_FragCoord.xy);
    ivec2 last = ivec2(motionSize) - 1;
    vec2 v[9];
    int n = 0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) v[n++] = texelFetch(motion, clamp(block + ivec2(x, y), ivec2(0), last), 0).xy;
    float best = 1e9;
    vec2 chosen = v[4];
    for (int i = 0; i < 9; i++) {
        float d = 0.0;
        for (int j = 0; j < 9; j++) d += abs(v[i].x - v[j].x) + abs(v[i].y - v[j].y);
        if (d < best) { best = d; chosen = v[i]; }
    }
    color = vec4(chosen, texelFetch(motion, block, 0).z, 1.0);
}`,
        // How well the coarsest blocks matched, on average: a new scene matches badly everywhere.
        scene: `
uniform sampler2D motion;
uniform vec2 motionSize;
void main() {
    ivec2 size = ivec2(motionSize);
    float sum = 0.0;
    for (int y = 0; y < size.y; y++) for (int x = 0; x < size.x; x++) sum += texelFetch(motion, ivec2(x, y), 0).z;
    color = vec4(sum / float(size.x * size.y));
}`,
        compose: `
uniform sampler2D a;
uniform sampler2D b;
uniform vec2 aSize;
uniform sampler2D motion;
uniform vec2 motionSize;
uniform sampler2D scene;
float mismatch(vec2 p, vec2 v) {
    float e = 0.0;
    for (int i = 0; i < 5; i++) {
        vec2 o = i == 0 ? vec2(0.0) : i == 1 ? vec2(1.0, 0.0) : i == 2 ? vec2(-1.0, 0.0) : i == 3 ? vec2(0.0, 1.0) : vec2(0.0, -1.0);
        e += abs(luma(texture(a, (p + o - 0.5 * v) / aSize).rgb) - luma(texture(b, (p + o + 0.5 * v) / aSize).rgb));
    }
    return e / 5.0;
}
void main() {
    vec2 p = gl_FragCoord.xy;
    if (texelFetch(scene, ivec2(0), 0).r > 0.1) {
        color = vec4(texture(a, p / aSize).rgb, 1.0);
        return;
    }
    vec2 g = p / 8.0 - 0.5;
    ivec2 corner = ivec2(floor(g));
    vec2 f = g - floor(g);
    ivec2 last = ivec2(motionSize) - 1;
    vec3 sum = vec3(0.0);
    float total = 0.0;
    for (int i = 0; i < 5; i++) {
        vec2 v = vec2(0.0);
        float near = 0.25;
        if (i < 4) {
            ivec2 side = ivec2(i & 1, i >> 1);
            v = texelFetch(motion, clamp(corner + side, ivec2(0), last), 0).xy;
            near = (side.x == 1 ? f.x : 1.0 - f.x) * (side.y == 1 ? f.y : 1.0 - f.y) + 0.05;
        }
        float e = mismatch(p, v);
        float w = near / (e * e + 1e-4);
        sum += w * 0.5 * (texture(a, (p - 0.5 * v) / aSize).rgb + texture(b, (p + 0.5 * v) / aSize).rgb);
        total += w;
    }
    color = vec4(sum / total, 1.0);
}`,
    };

    const FORMATS = {
        mp4: { label: 'MP4', ext: 'mp4', mime: 'video/mp4' },
        mov: { label: 'MOV', ext: 'mov', mime: 'video/quicktime' },
        webm: { label: 'WebM', ext: 'webm', mime: 'video/webm' },
        mkv: { label: 'MKV', ext: 'mkv', mime: 'video/x-matroska' },
        m4a: { label: 'M4A', ext: 'm4a', mime: 'audio/mp4', audioOnly: true },
        weba: { label: 'WebM audio', ext: 'webm', mime: 'audio/webm', audioOnly: true },
        wav: { label: 'WAV', ext: 'wav', mime: 'audio/wav', audioOnly: true },
    };
    /** The codecs each format can hold, by the first part of their codec string. */
    const HOLDS = {
        mp4: { video: ['avc1', 'avc3', 'hvc1', 'hev1', 'av01'], audio: ['mp4a', 'opus'] },
        mov: { video: ['avc1', 'avc3', 'hvc1', 'hev1', 'av01'], audio: ['mp4a', 'opus'] },
        webm: { video: ['vp8', 'vp09', 'av01'], audio: ['opus', 'vorbis'] },
        mkv: { video: ['avc1', 'avc3', 'hvc1', 'hev1', 'av01', 'vp8', 'vp09'], audio: ['mp4a', 'opus', 'vorbis', 'flac', 'mp3'] },
        m4a: { video: [], audio: ['mp4a', 'opus'] },
        weba: { video: [], audio: ['opus', 'vorbis'] },
        wav: { video: [], audio: [] },
    };
    const CODEC_NAMES = { avc1: 'H.264', avc3: 'H.264', hvc1: 'HEVC', hev1: 'HEVC', av01: 'AV1', vp8: 'VP8', vp09: 'VP9', mp4a: 'AAC', opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC', mp3: 'MP3' };

    const family = codec => `${codec || ''}`.split('.')[0];
    const codecName = codec => CODEC_NAMES[family(codec)] || codec || 'an unknown codec';
    /**
     * Why the browser gives no video or audio codecs. Browsers only give them to secure pages, so a page opened over
     * plain http, such as on a network address, has none even in a browser that has them.
     */
    const noCodecs = what => window.isSecureContext
        ? `This browser can't ${what}. Try a current version of Chrome, Edge, Firefox, or Safari.`
        : `Browsers only ${what === 'decode audio' ? 'decode audio' : 're-encode video and audio'} on secure pages, and this page was opened over plain http. Open it at an https address to convert it.`;
    const formatBytes = n => n < 1024 ? `${n} bytes` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;
    const formatTime = s => {
        s = Math.max(0, Math.round(s || 0));
        const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
        return h ? `${h}:${`${m}`.padStart(2, '0')}:${`${sec}`.padStart(2, '0')}` : `${m}:${`${sec}`.padStart(2, '0')}`;
    };
    /** A time to a tenth of a second, such as 1:05.3, as the time boxes show it. */
    const formatClock = s => {
        const tenths = Math.max(0, Math.round((s || 0) * 10));
        const whole = Math.floor(tenths / 10);
        return `${formatTime(whole)}.${tenths % 10}`;
    };
    /** Seconds from a time someone typed: 75, 75.5, 1:15, 1:15.5, or 0:01:15. NaN when it isn't one. */
    const parseClock = text => {
        const parts = `${text || ''}`.trim().split(':');
        if (!parts[0] && parts.length === 1) return NaN;
        if (parts.length > 3 || parts.some(p => !/^\d+(\.\d+)?$/.test(p.trim()))) return NaN;
        return parts.reduce((sum, p) => sum * 60 + parseFloat(p), 0);
    };
    const even = n => Math.max(2, Math.round(n / 2) * 2);
    const channelName = n => n === 1 ? 'mono' : n === 2 ? 'stereo' : `${n} channels`;
    /** A three letter language as MP4 packs it. */
    const packLanguage = lang => /^[a-z]{3}$/.test(lang || '') ? [...lang].reduce((v, c) => (v << 5) | (c.charCodeAt(0) - 0x60), 0) : 0x55c4;
    /** The MP4 display matrix that turns a picture of this size clockwise. */
    function matrixFor(rotation, width, height) {
        const one = 0x10000, w = 0x40000000;
        switch (((rotation % 360) + 360) % 360) {
            case 90: return [0, one, 0, -one, 0, 0, height * one, 0, w];
            case 180: return [-one, 0, 0, 0, -one, 0, width * one, height * one, w];
            case 270: return [0, -one, 0, one, 0, 0, 0, width * one, w];
            default: return [one, 0, 0, 0, one, 0, 0, 0, w];
        }
    }
    /** Opus's start-up delay in 48 kHz samples, from its OpusHead. */
    const opusPreSkip = head => head && head.length >= 12 && head[8] === 1 ? head[10] | (head[11] << 8) : 312;
    const cancelledError = 'Cancelled.';

    /** The top-level boxes of an MP4 or MOV file, read 16 bytes at a time. */
    async function topBoxes(file) {
        const boxes = [];
        let pos = 0;
        while (pos + 8 <= file.size && boxes.length < 500000) {
            const view = new DataView(await file.slice(pos, pos + 16).arrayBuffer());
            let size = view.getUint32(0);
            const type = String.fromCharCode(view.getUint8(4), view.getUint8(5), view.getUint8(6), view.getUint8(7));
            if (size === 1) size = Number(view.getBigUint64(8));
            else if (size === 0) size = file.size - pos;
            if (size < 8) break;
            boxes.push({ type, pos, size });
            pos += size;
        }
        return boxes;
    }

    /** Wait until a codec has room for more work, so memory stays small. */
    function room(codec, size) {
        if (codec.state !== 'configured' || codec[size] < MAX_QUEUE) return Promise.resolve();
        return new Promise(resolve => {
            const check = () => {
                if (codec.state !== 'configured' || codec[size] < MAX_QUEUE) {
                    codec.removeEventListener('dequeue', check);
                    resolve();
                }
            };
            codec.addEventListener('dequeue', check);
        });
    }

    /**
     * Read frames `from` to `to` (in file order) from the file, in reads of up to a few megabytes, and hand each one to
     * `each`. Neighbouring frames are read together, so a long video isn't thousands of tiny reads.
     */
    async function eachFrame(file, frames, each, cancelled, from = 0, to = frames.length / FIELDS - 1) {
        let i = from;
        while (i <= to) {
            if (cancelled()) return;
            const start = frames[i * FIELDS];
            let end = start + frames[i * FIELDS + 1];
            let last = i;
            while (last + 1 <= to && end - start < 4 * 1048576) {
                const next = frames[(last + 1) * FIELDS];
                if (next < start || next > end + 65536) break;
                end = Math.max(end, next + frames[(last + 1) * FIELDS + 1]);
                last++;
            }
            const bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
            for (let j = i; j <= last; j++) {
                const at = frames[j * FIELDS] - start;
                await each(j, bytes.subarray(at, at + frames[j * FIELDS + 1]));
            }
            i = last + 1;
        }
    }

    /** WebCodecs names for ITU-T H.273 colour codes. */
    const PRIMARIES = { 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020', 12: 'smpte432' };
    const TRANSFERS = { 1: 'bt709', 6: 'smpte170m', 8: 'linear', 13: 'iec61966-2-1', 16: 'pq', 18: 'hlg' };
    const MATRICES = { 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020-ncl' };
    /**
     * The colour space to read a full-range H.264 stream's frames with, or null when the browser's own reading is
     * right. Screen recorders write full-range video, and some (ffmpeg's h264_vaapi) mark it with the RGB matrix, which
     * makes Chrome and Firefox ignore the full-range flag: they read it as limited range, which clips the darkest and
     * brightest levels and turns shadows into black patches. Unknown codes get the usual HD or SD ones.
     */
    function fullRangeColors(colors, height) {
        if (!colors || !colors.fullRange) return null;
        const hd = height >= 720;
        return {
            fullRange: true,
            matrix: MATRICES[colors.matrix] || (hd ? 'bt709' : 'smpte170m'),
            primaries: PRIMARIES[colors.primaries] || (hd ? 'bt709' : 'smpte170m'),
            transfer: TRANSFERS[colors.transfer] || 'bt709',
        };
    }
    /**
     * A decoded frame as a new frame the browser reads correctly: its YUV planes marked with `colorSpace`, or its
     * pixels as they are when the browser already gave RGB (Firefox does, read correctly, but its WebGL upload still
     * reads the original YUV with the wrong range). With no `colorSpace`, the frame's pixels as they are, which also
     * frees the decoder's own buffer (reversing holds frames this way). Closes `frame`.
     */
    async function reread(frame, colorSpace) {
        const rect = frame.visibleRect;
        const rgb = /^(RGB|BGR)/.test(frame.format || '');
        try {
            const data = new Uint8Array(frame.allocationSize({ rect }));
            const layout = await frame.copyTo(data, { rect });
            const init = { format: frame.format, codedWidth: rect.width, codedHeight: rect.height, layout, timestamp: frame.timestamp, displayWidth: frame.displayWidth, displayHeight: frame.displayHeight };
            if (frame.duration) init.duration = frame.duration;
            if (!rgb) init.colorSpace = colorSpace || frame.colorSpace.toJSON();
            return new VideoFrame(data, init);
        } finally {
            frame.close();
        }
    }

    /** H.264 levels: level_idc, most macroblocks a second, and most macroblocks a picture. */
    const AVC_LEVELS = [[31, 108000, 3600], [32, 216000, 5120], [40, 245760, 8192], [42, 522240, 8704], [50, 589824, 22080], [51, 983040, 36864], [52, 2073600, 36864], [60, 4177920, 139264], [61, 8355840, 139264], [62, 16711680, 139264]];
    /** VP9 levels: level, most luma samples a second, and most luma samples a picture. */
    const VP9_LEVELS = [[10, 829440, 36864], [11, 2764800, 73728], [20, 4608000, 122880], [21, 9216000, 245760], [30, 20736000, 552960], [31, 36864000, 983040], [40, 83558400, 2228224], [41, 160432128, 2228224], [50, 311951360, 8912896], [51, 588251136, 8912896], [52, 1176502272, 8912896], [61, 2353004544, 35651584], [62, 4706009088, 35651584]];
    /**
     * The codec strings to try for a picture size and frame rate: the lowest level that allows them, then the next,
     * as High, Main, and Baseline profile for H.264.
     */
    function encoderCodecs(kind, width, height, framerate) {
        if (kind === 'vp9') {
            const samples = width * height;
            return VP9_LEVELS.filter(([, rate, size]) => samples <= size && samples * framerate <= rate).slice(0, 2).map(([level]) => `vp09.00.${level}.08`);
        }
        const blocks = Math.ceil(width / 16) * Math.ceil(height / 16);
        const levels = AVC_LEVELS.filter(([, rate, size]) => blocks <= size && blocks * framerate <= rate).slice(0, 2).map(([level]) => level.toString(16).padStart(2, '0'));
        return ['64', '4d', '42'].flatMap(profile => levels.map(level => `avc1.${profile}00${level}`));
    }

    /**
     * A video encoder setting the browser supports: at `bitrate` when one is given (making a file of a set size), or
     * at about 0.1 bits a pixel and never above `maxBitrate`.
     */
    async function videoConfig(kind, width, height, framerate, maxBitrate, bitrate) {
        const pixels = width * height;
        // As streaming sites use, but never more than the original spent on the same picture area, so a smaller
        // resolution makes a smaller file.
        const rate = Math.round(bitrate ? Math.max(40e3, bitrate) : Math.max(100e3, Math.min(40e6, pixels * framerate * 0.1, maxBitrate || Infinity)));
        for (const codec of encoderCodecs(kind, width, height, framerate)) {
            const config = { codec, width, height, bitrate: rate, framerate };
            if (kind !== 'vp9') config.avc = { format: 'avc' };
            try {
                if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
            } catch (_) { }
        }
        return null;
    }

    /** An audio encoder setting: AAC where the format and browser allow it, or Opus, which every browser can encode. */
    async function audioConfig(codecs, sampleRate, numberOfChannels, bitrate) {
        for (const codec of codecs) {
            // Opus runs at 48 kHz whatever it is given; AAC encoders take the usual rates.
            const config = { codec, sampleRate, numberOfChannels, bitrate: bitrate || (numberOfChannels === 1 ? 96000 : 160000) };
            try {
                if ((await AudioEncoder.isConfigSupported(config)).supported) return config;
            } catch (_) { }
        }
        return null;
    }

    /** Mix audio to one or two channels. Surround is folded down the usual way: centre and rears at -3 dB. */
    function mixPlanes(planes, frames, target) {
        const n = planes.length;
        if (n === target) return planes;
        const left = new Float32Array(frames), right = new Float32Array(frames);
        if (n === 1) {
            left.set(planes[0]);
            right.set(planes[0]);
        } else if (n === 2) {
            left.set(planes[0]);
            right.set(planes[1]);
        } else {
            const k = Math.SQRT1_2;
            const [l, r, c, , ls, rs] = planes;
            for (let i = 0; i < frames; i++) {
                left[i] = l[i] + (c ? k * c[i] : 0) + (ls ? k * ls[i] : 0);
                right[i] = r[i] + (c ? k * c[i] : 0) + (rs ? k * rs[i] : 0);
            }
        }
        if (target === 2) return [left, right];
        const out = new Float32Array(frames);
        for (let i = 0; i < frames; i++) out[i] = (left[i] + right[i]) / 2;
        return [out];
    }

    /**
     * MP4 sample tables (decode time, composition offset, and duration in `timescale` ticks) for frames given by
     * presentation time. Decode times are the presentation times in order, so reordered frames get offsets. `first`
     * is the earliest presentation time, which the file's timeline starts at.
     */
    function mp4Samples(frames, timescale) {
        const count = frames.length / FIELDS;
        const pts = new Array(count);
        for (let i = 0; i < count; i++) pts[i] = Math.round(frames[i * FIELDS + 2] * timescale / 1e6);
        const sorted = [...pts].sort((a, b) => a - b);
        const out = new Float64Array(count * FIELDS);
        let last = 1;
        for (let i = 0; i < count; i++) {
            const dts = sorted[i];
            const given = Math.round(frames[i * FIELDS + 4] * timescale / 1e6);
            const duration = i + 1 < count ? Math.max(1, sorted[i + 1] - dts) : Math.max(1, given || last);
            last = duration;
            out.set([frames[i * FIELDS], frames[i * FIELDS + 1], dts - sorted[0], pts[i] - dts, duration, frames[i * FIELDS + 5]], i * FIELDS);
        }
        return { samples: out, first: sorted[0] || 0 };
    }

    // ---------------------------------------------------------------- Reading

    /**
     * Read a video's header (and for WebM, MKV, or MPEG-TS, where its frames are). `isCurrent()` turning false stops
     * the read (another file was chosen); `status(text)` shows how far a long read has got.
     */
    async function readVideo(file, isCurrent = () => true, status = () => { }) {
        const head = new Uint8Array(await file.slice(0, 400).arrayBuffer());
        const ts = (head[0] === 0x47 && head[188] === 0x47) || (head[4] === 0x47 && head[196] === 0x47);
        const source = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3
            ? await readMkv(file, isCurrent, status)
            : ts ? await readTs(file, isCurrent, status) : await readMp4(file);
        if (!source || !isCurrent()) return null;
        const video = source.tracks.find(tr => tr.kind === 'video');
        const audio = source.tracks.find(tr => tr.kind === 'audio');
        if (!video && !audio) throw 'This file has no video or audio track.';
        const subtitles = window.ApTulSubtitles ? source.tracks.filter(tr => tr !== video && tr !== audio && window.ApTulSubtitles.isSubtitles(tr)) : [];
        Object.assign(source, { file, video, audio, subtitles });
        for (const tr of source.tracks) tr.blob = tr.blob || file;
        if (video) {
            // The video's frame table, read now so its key frames are known while choosing a cut.
            await framesOf(source, video);
            const [w, h] = video.rotation % 180 ? [video.codedHeight, video.codedWidth] : [video.codedWidth, video.codedHeight];
            Object.assign(video, { shownWidth: w, shownHeight: h, fps: video.sampleCount / Math.max(0.001, video.seconds || source.seconds) });
        }
        return source;
    }
    async function readMp4(file) {
        const boxes = await topBoxes(file);
        if (!boxes.some(b => ['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(b.type))) {
            throw 'This is not a video this tool can read. Choose an MP4, MOV, M4V, WebM, MKV, or MPEG-TS file.';
        }
        const moovBox = boxes.find(b => b.type === 'moov');
        if (!moovBox) throw 'This video has no movie header (moov). The file may be cut short, or still being recorded.';
        const ftyp = boxes.find(b => b.type === 'ftyp');
        let quicktime = !ftyp;
        if (ftyp) quicktime = new TextDecoder().decode(new Uint8Array(await file.slice(ftyp.pos + 8, ftyp.pos + 12).arrayBuffer())) === 'qt  ';
        const moov = new Uint8Array(await file.slice(moovBox.pos, moovBox.pos + moovBox.size).arrayBuffer());
        const movie = JSON.parse(await webui.worker.mp4_read(moov, quicktime));
        const moofs = boxes.filter(b => b.type === 'moof');
        if (movie.fragmented || moofs.length) {
            // A fragmented file: the samples are listed in moof boxes through the file. Read them all (they are
            // small), and keep each track's sample table.
            const all = new Uint8Array(moofs.reduce((n, b) => n + b.size, 0));
            let at = 0;
            for (const b of moofs) {
                all.set(new Uint8Array(await file.slice(b.pos, b.pos + b.size).arrayBuffer()), at);
                at += b.size;
            }
            const offsets = moofs.map(b => b.pos);
            for (const track of movie.tracks) {
                if (track.kind !== 'video' && track.kind !== 'audio') continue;
                const samples = await webui.worker.mp4_fragment_samples(moov, quicktime, all, offsets, track.index);
                track.nativeSamples = samples;
                let bytes = 0, ticks = 0;
                for (let i = 0; i < samples.length; i += FIELDS) { bytes += samples[i + 1]; ticks += samples[i + 4]; }
                Object.assign(track, { sampleCount: samples.length / FIELDS, bytes, seconds: ticks / track.timescale, playSeconds: ticks / track.timescale });
            }
            movie.seconds = Math.max(movie.seconds || 0, ...movie.tracks.map(tr => tr.seconds || 0));
            if (!movie.metadata.includes('Fragmented for streaming (rewritten as a normal file)')) movie.metadata.push('Fragmented for streaming (rewritten as a normal file)');
        }
        return { kind: 'mp4', format: quicktime ? 'mov' : 'mp4', label: quicktime ? 'MOV' : 'MP4', moov, quicktime, seconds: movie.seconds, metadata: movie.metadata, tracks: movie.tracks };
    }
    /** Feed the file to the worker's Matroska reader a chunk at a time, going where it asks. */
    async function readMkv(file, isCurrent, status) {
        await webui.worker.mkv_begin();
        let at = 0, need = 0;
        while (at < file.size) {
            if (!isCurrent()) return null;
            const end = Math.min(file.size, at + Math.max(CHUNK, need));
            const bytes = new Uint8Array(await file.slice(at, end).arrayBuffer());
            const [next, n] = await webui.worker.mkv_feed(bytes, at);
            if (next < 0 || (next <= at && end >= file.size)) break;
            if (next === at && n <= end - at) throw 'The video file is damaged and could not be read.';
            at = next;
            need = n;
            if (file.size > CHUNK) status(`Reading the video... ${Math.round(Math.min(at, file.size) / file.size * 100)}%`);
        }
        const info = JSON.parse(await webui.worker.mkv_finish());
        for (const track of info.tracks) {
            // Subtitle tracks (type 17) too, for reading their text.
            if (track.kind === 'video' || track.kind === 'audio' || track.kind === 'type 17') track.frames = await webui.worker.mkv_samples(track.index);
        }
        const webm = info.docType === 'webm';
        return { kind: 'mkv', format: webm ? 'webm' : 'mkv', label: webm ? 'WebM' : 'MKV', seconds: info.seconds, metadata: info.metadata, tracks: info.tracks };
    }
    /** Feed a transport stream to the worker a chunk at a time, keeping the frames it rebuilds in Blobs. */
    async function readTs(file, isCurrent, status) {
        await webui.worker.ts_begin();
        const stores = new Map();
        const lists = new Map();
        const take = bytes => {
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            for (let at = 0; at + 30 <= bytes.length;) {
                const track = bytes[at], key = bytes[at + 1];
                const pts = view.getFloat64(at + 2, true), duration = view.getFloat64(at + 18, true);
                const size = view.getUint32(at + 26, true);
                if (!stores.has(track)) { stores.set(track, new FrameStore()); lists.set(track, []); }
                const offset = stores.get(track).add(bytes.slice(at + 30, at + 30 + size));
                lists.get(track).push(offset, size, pts, 0, duration, key);
                at += 30 + size;
            }
        };
        let at = 0;
        while (at < file.size) {
            if (!isCurrent()) return null;
            const end = Math.min(file.size, at + CHUNK);
            const out = await webui.worker.ts_feed(new Uint8Array(await file.slice(at, end).arrayBuffer()), at);
            const next = new DataView(out.buffer, out.byteOffset, 8).getFloat64(0, true);
            take(out.subarray(8));
            if (next <= at) break;
            at = next;
            if (file.size > CHUNK) status(`Reading the video... ${Math.round(Math.min(at, file.size) / file.size * 100)}%`);
        }
        take(await webui.worker.ts_finish());
        const info = JSON.parse(await webui.worker.ts_info());
        // Transport streams rarely start at zero, so move every track back by the earliest time.
        let start = Infinity;
        for (const list of lists.values()) for (let i = 2; i < list.length; i += FIELDS) start = Math.min(start, list[i]);
        if (!Number.isFinite(start)) start = 0;
        for (const track of info.tracks) {
            const frames = Float64Array.from(lists.get(track.index) || []);
            for (let i = 2; i < frames.length; i += FIELDS) frames[i] -= start;
            track.frames = frames;
            track.blob = stores.get(track.index).finish();
        }
        const seconds = Math.max(0, ...info.tracks.map(tr => tr.seconds));
        return { kind: 'ts', format: 'mp4', label: 'MPEG-TS', seconds, metadata: info.metadata, tracks: info.tracks, skipped: info.skipped };
    }

    /** A source track's frames by presentation time in microseconds, from either kind of file. */
    async function framesOf(source, track) {
        if (track.frames) return track.frames;
        const ts = track.timescale;
        const settings = JSON.parse(await webui.worker.mp4_track_settings(source.moov, source.quicktime, track.index));
        const native = track.nativeSamples || await webui.worker.mp4_samples(source.moov, source.quicktime, track.index);
        // Presentation starts where the edit list says, such as after AAC's priming samples.
        const edit = (settings.edits || []).find(e => e[1] >= 0);
        const shift = edit ? edit[1] : 0;
        const frames = new Float64Array(native.length);
        for (let i = 0; i < native.length; i += FIELDS) {
            frames.set([native[i], native[i + 1], (native[i + 2] + native[i + 3] - shift) * 1e6 / ts, 0, native[i + 4] * 1e6 / ts, native[i + 5]], i);
        }
        track.frames = frames;
        return frames;
    }

    /** How long a track plays, in microseconds: its last frame's end. */
    function trackEnd(frames) {
        let end = 0;
        for (let i = 0; i < frames.length; i += FIELDS) end = Math.max(end, frames[i + 2] + frames[i + 4]);
        return end;
    }

    /**
     * The frames (in file order, `first` to `last`) a stretch of video needs: from the key frame at or before `start`,
     * through every frame shown before `end`. `origin` is that key frame's time, where a cut made without re-encoding
     * starts.
     */
    function videoSpan(frames, range) {
        const n = frames.length / FIELDS;
        if (!range) return { first: 0, last: n - 1, origin: 0 };
        let first = -1;
        for (let i = 0; i < n; i++) {
            if (frames[i * FIELDS + 5] && frames[i * FIELDS + 2] <= range.start + 1) first = i;
        }
        if (first < 0) first = Math.max(0, [...Array(n).keys()].find(i => frames[i * FIELDS + 5]) ?? 0);
        let last = first;
        for (let i = first; i < n; i++) if (frames[i * FIELDS + 2] < range.end) last = i;
        return { first, last, origin: frames[first * FIELDS + 2] };
    }

    /** The key frame time at or before `time`, where a cut without re-encoding can start. */
    function keyFrameBefore(source, time) {
        const frames = source.video && source.video.frames;
        if (!frames) return time;
        return videoSpan(frames, { start: time, end: time + 1 }).origin;
    }

    /**
     * A track copied as it is. MP4 to MP4 or MOV keeps the original sample tables exactly. With `cut`, only the frames
     * from `cut.origin` to `cut.end` are kept, moved so `cut.origin` is time zero; `cut.edits` (MP4 and MOV) keeps
     * frames that start a little early, so their edit list can start at the exact cut. `turn` adds to its rotation.
     */
    async function copyTrack(source, track, { cut = null, turn = 0 } = {}) {
        let frames = await framesOf(source, track);
        const out = {
            video: track.kind === 'video',
            codec: track.codecString,
            description: new Uint8Array(track.description || []),
            width: track.codedWidth,
            height: track.codedHeight,
            displayWidth: track.width,
            displayHeight: track.height,
            rotation: ((track.rotation || 0) + turn) % 360,
            sampleRate: track.sampleRate,
            channels: track.channels,
            language: track.language || 'und',
            playSeconds: track.playSeconds || track.seconds,
            codecDelayUs: track.codecDelayUs || 0,
            frames,
            blob: track.blob || source.file,
        };
        if (cut) {
            const list = [];
            const n = frames.length / FIELDS;
            if (out.video) {
                const span = videoSpan(frames, cut);
                for (let i = span.first; i <= span.last; i++) {
                    const at = i * FIELDS;
                    list.push(frames[at], frames[at + 1], frames[at + 2] - cut.origin, 0, frames[at + 4], frames[at + 5]);
                }
            } else {
                for (let i = 0; i < n; i++) {
                    const at = i * FIELDS, pts = frames[at + 2], end = pts + frames[at + 4];
                    // MP4 keeps the frame that is playing at the start, and its edit list trims it; Matroska has no
                    // edit lists, so it starts with the first frame at or after the start.
                    if (cut.edits ? end <= cut.origin : pts < cut.origin) continue;
                    if (pts >= cut.end) break;
                    list.push(frames[at], frames[at + 1], pts - cut.origin, 0, frames[at + 4], frames[at + 5]);
                }
            }
            out.frames = Float64Array.from(list);
            out.playSeconds = (cut.end - cut.start) / 1e6;
            if (cut.edits) Object.assign(out, { trimUs: cut.start - cut.origin, lengthUs: cut.end - cut.start });
            return out;
        }
        if (source.kind === 'mp4' && !turn) {
            out.native = {
                settings: JSON.parse(await webui.worker.mp4_track_settings(source.moov, source.quicktime, track.index)),
                entry: await webui.worker.mp4_track_entry(source.moov, source.quicktime, track.index),
                samples: track.nativeSamples || await webui.worker.mp4_samples(source.moov, source.quicktime, track.index),
            };
        }
        return out;
    }

    // ---------------------------------------------------------------- Decoding video

    /** A decoder setting for a source's video, or a message saying why this browser can't decode it. */
    async function videoDecoderConfig(track) {
        if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined') throw noCodecs('re-encode video');
        const config = { codec: track.codecString, codedWidth: track.codedWidth, codedHeight: track.codedHeight };
        if (track.description && track.description.length) config.description = new Uint8Array(track.description);
        const supported = track.codecString && await VideoDecoder.isConfigSupported(config).then(r => r.supported, () => false);
        if (!supported) {
            throw `This browser can't decode ${codecName(track.codecString)} video, so it can't change it. Choose a format that can hold ${codecName(track.codecString)}, such as MKV, to remove the metadata only, or try another browser.`;
        }
        // Frames of a full-range H.264 stream are read again with the right colours (see fullRangeColors).
        const avc = family(track.codecString) === 'avc1' || family(track.codecString) === 'avc3';
        const colors = avc && config.description ? await webui.worker.h264_colors(config.description) : '';
        return { config, fixColors: fullRangeColors(colors ? JSON.parse(colors) : null, track.codedHeight) };
    }

    /**
     * Decode a source's video and hand its frames to `onFrame(frame)`, one at a time and in order, waiting for each
     * (it may be async, and must close the frame). Only frames `keep(time)` accepts are handed on.
     *
     * Forwards, frames come in presentation order. With `reverse`, they come last first: the video is decoded a
     * window of frames at a time, from the end, each window from the key frame before it, and its frames held (copied
     * out of the decoder) until they can be handed on backwards.
     */
    async function decodeVideo(source, job, { range = null, keep = () => true, reverse = false }, onFrame) {
        const track = source.video;
        const { config, fixColors } = await videoDecoderConfig(track);
        const frames = await framesOf(source, track);
        const span = videoSpan(frames, range);
        let failure = null;
        let chain = Promise.resolve(), pending = 0;
        const run = work => {
            pending++;
            chain = chain.then(() => failure ? null : work())
                .catch(ex => { failure = failure || ex; })
                .finally(() => { pending--; });
        };
        let take = frame => run(async () => onFrame(fixColors ? await reread(frame, fixColors) : frame));
        const decoder = new VideoDecoder({
            output: frame => {
                if (failure || !keep(frame.timestamp)) {
                    frame.close();
                    return;
                }
                take(frame);
            },
            error: e => { failure = failure || e; },
        });
        decoder.configure(config);
        const feed = async (from, to) => {
            await eachFrame(track.blob || source.file, frames, async (i, data) => {
                if (failure) return;
                await room(decoder, 'decodeQueueSize');
                if (pending > MAX_QUEUE) await chain;
                const at = i * FIELDS;
                decoder.decode(new EncodedVideoChunk({ type: frames[at + 5] ? 'key' : 'delta', timestamp: Math.round(frames[at + 2]), duration: Math.round(frames[at + 4]) || undefined, data }));
            }, () => job.cancelled() || !!failure, from, to);
            if (!job.cancelled() && !failure) await decoder.flush().catch(ex => { failure = failure || ex; });
            await chain;
        };
        try {
            if (!reverse) {
                await feed(span.first, span.last);
            } else {
                // The frames to show, by time, last first, in windows.
                const shown = [];
                for (let i = span.first; i <= span.last; i++) if (keep(frames[i * FIELDS + 2])) shown.push(i);
                shown.sort((a, b) => frames[b * FIELDS + 2] - frames[a * FIELDS + 2]);
                for (let w = 0; w < shown.length && !failure && !job.cancelled(); w += REVERSE_WINDOW) {
                    const window = shown.slice(w, w + REVERSE_WINDOW);
                    const times = new Set(window.map(i => Math.round(frames[i * FIELDS + 2])));
                    const lowest = Math.min(...window.map(i => frames[i * FIELDS + 2]));
                    const from = videoSpan(frames, { start: lowest, end: lowest + 1 }).first;
                    const to = Math.max(...window);
                    const held = [];
                    take = frame => run(async () => {
                        if (!times.has(Math.round(frame.timestamp))) return frame.close();
                        held.push(await reread(frame, fixColors));
                    });
                    await feed(from, to);
                    held.sort((a, b) => b.timestamp - a.timestamp);
                    for (const frame of held) {
                        if (failure || job.cancelled()) frame.close();
                        else await onFrame(frame);
                    }
                }
            }
        } finally {
            await chain;
            if (decoder.state !== 'closed') decoder.close();
        }
        if (failure) throw failure;
        if (job.cancelled()) throw cancelledError;
    }

    /**
     * Draws decoded frames turned, flipped, cropped, and fitted, as `geometry` says, onto a canvas of its size.
     * `crop` is a rectangle of the picture as it is shown (after its turn and flip). With `fill` 'crop' it fills the
     * whole canvas; with 'bars' or 'blur' it is fitted inside, over black or over a blurred, darkened copy of the
     * picture filling the canvas.
     */
    function placer(geometry, sourceWidth, sourceHeight) {
        const { width, height, turn = 0, flipH = false, flipV = false, fill = 'crop' } = geometry;
        const shownW = turn % 180 ? sourceHeight : sourceWidth, shownH = turn % 180 ? sourceWidth : sourceHeight;
        const crop = geometry.crop || { x: 0, y: 0, w: shownW, h: shownH };
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        let dest = { x: 0, y: 0, w: width, h: height };
        if (fill !== 'crop') {
            const s = Math.min(width / crop.w, height / crop.h);
            dest = { w: crop.w * s, h: crop.h * s };
            dest.x = (width - dest.w) / 2;
            dest.y = (height - dest.h) / 2;
        }
        // The blurred fill: the picture drawn tiny, then stretched back up, which blurs it smoothly and cheaply.
        const tinyScale = 24 / Math.max(width, height);
        const tiny = fill === 'blur' ? new OffscreenCanvas(Math.max(2, Math.round(width * tinyScale)), Math.max(2, Math.round(height * tinyScale))) : null;
        const draw = (c, frame, to, from) => {
            c.save();
            c.beginPath();
            c.rect(to.x, to.y, to.w, to.h);
            c.clip();
            c.translate(to.x, to.y);
            c.scale(to.w / from.w, to.h / from.h);
            c.translate(-from.x, -from.y);
            c.translate(shownW / 2, shownH / 2);
            c.scale(flipH ? -1 : 1, flipV ? -1 : 1);
            c.rotate(turn * Math.PI / 180);
            c.drawImage(frame, -sourceWidth / 2, -sourceHeight / 2, sourceWidth, sourceHeight);
            c.restore();
        };
        return frame => {
            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, width, height);
            if (tiny) {
                const t = tiny.getContext('2d');
                const s = Math.max(tiny.width / shownW, tiny.height / shownH);
                draw(t, frame, { x: (tiny.width - shownW * s) / 2, y: (tiny.height - shownH * s) / 2, w: shownW * s, h: shownH * s }, { x: 0, y: 0, w: shownW, h: shownH });
                ctx.drawImage(tiny, 0, 0, width, height);
                ctx.fillStyle = 'rgba(0,0,0,0.3)';
                ctx.fillRect(0, 0, width, height);
            }
            draw(ctx, frame, dest, crop);
            return canvas;
        };
    }

    // ---------------------------------------------------------------- Encoding video

    /**
     * Decode the video, change it as `plan` says, and encode it as H.264 or VP9.
     *
     * plan: encodeAs ('h264' or 'vp9'), height (a new short side, or 0), fps (a lower rate, or 0), double (motion
     * interpolated in-between frames), upscale, bitrate (exact, for a set file size), geometry (see placer), speed,
     * reverse, and range ({ start, end } of the source, in microseconds; the output starts at range.start).
     */
    async function encodeVideo(source, plan, job) {
        if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined') throw noCodecs('re-encode video');
        const track = source.video;
        const frames = await framesOf(source, track);
        const range = plan.range || null;
        const speed = plan.speed || 1;
        const count = frames.length / FIELDS;
        const seconds = Math.max(0.001, track.seconds || source.seconds);
        const sourceRate = count / seconds;
        // The picture before scaling: the source, or the turned and cropped picture.
        const geometry = plan.geometry || null;
        const baseW = geometry ? geometry.width : track.codedWidth, baseH = geometry ? geometry.height : track.codedHeight;
        const scale = plan.height ? plan.height / Math.min(baseW, baseH) : 1;
        const width = even(baseW * scale), height = even(baseH * scale);
        // Faster video shows more source frames a second; past 60 a second, evenly spaced ones are kept.
        const shownRate = sourceRate * speed;
        const interval = plan.fps ? 1e6 / plan.fps : shownRate > 60.5 ? 1e6 / 60 : 0;
        const baseRate = plan.fps || Math.min(shownRate, 60);
        const framerate = plan.double ? baseRate * 2 : baseRate;
        const start = range ? range.start : 0;
        const end = range ? range.end : trackEnd(frames);
        const sourceBitrate = track.bytes * 8 / seconds;
        const area = (width * height) / (track.codedWidth * track.codedHeight);
        const config = await videoConfig(plan.encodeAs, width, height, framerate, sourceBitrate * area * (framerate / sourceRate) * 1.2, plan.bitrate);
        if (!config) throw `This browser can't encode ${plan.encodeAs === 'vp9' ? 'VP9' : 'H.264'} video at ${width} × ${height} and ${Math.round(framerate)} fps.`;
        const place = geometry ? placer(geometry, track.codedWidth, track.codedHeight) : null;
        // Upscaling and in-between frames run on the GPU. Other sizes are scaled by the browser.
        let gpu = null;
        if (plan.upscale || plan.double) {
            try {
                gpu = new FrameGpu(baseW, baseH, width, height, !!plan.double);
            } catch (ex) {
                if (plan.double) throw `Making in-between frames needs WebGL2 graphics, which this browser or device can't give: ${ex.message || ex}.`;
                job.notes.push('This browser can\'t give WebGL2 graphics, so the video was upscaled without sharpening.');
            }
        }
        const canvas = gpu ? null : new OffscreenCanvas(width, height);
        const context = canvas && canvas.getContext('2d');
        if (context) context.imageSmoothingQuality = 'high';
        const store = new FrameStore();
        const list = [];
        let description = null, firstKey = null, failure = null;
        let kept = 0, done = 0, previous = null, nextTime = null;
        const gop = Math.max(1, Math.round(framerate * 2));
        const frameLength = 1e6 / sourceRate;
        const encoder = new VideoEncoder({
            output: (chunk, meta) => {
                if (meta && meta.decoderConfig && meta.decoderConfig.description) description = new Uint8Array(meta.decoderConfig.description);
                const data = new Uint8Array(chunk.byteLength);
                chunk.copyTo(data);
                if (!firstKey && chunk.type === 'key') firstKey = data;
                list.push(store.add(data), data.length, chunk.timestamp, 0, chunk.duration || 0, chunk.type === 'key' ? 1 : 0);
            },
            error: e => { failure = failure || e; },
        });
        encoder.configure(config);
        const emit = (picture, timestamp, duration) => {
            const frame = new VideoFrame(picture, { timestamp: Math.round(timestamp), duration: Math.round(duration) || undefined });
            encoder.encode(frame, { keyFrame: kept % gop === 0 });
            frame.close();
            kept++;
        };
        const total = videoSpan(frames, range);
        const todo = Math.max(1, total.last - total.first + 1);
        try {
            await decodeVideo(source, job, { range, keep: pts => pts >= start - 1 && pts < end, reverse: !!plan.reverse }, async frame => {
                if (failure) return frame.close();
                await room(encoder, 'encodeQueueSize');
                const sourceDuration = frame.duration || frameLength;
                // Where the frame lands in the new video.
                const timestamp = plan.reverse ? (end - frame.timestamp - sourceDuration) / speed : (frame.timestamp - start) / speed;
                const duration = sourceDuration / speed;
                done++;
                // A lower frame rate keeps one frame each interval, evenly spaced, and drops the rest.
                if (interval) {
                    if (nextTime === null) nextTime = timestamp;
                    // Each kept frame stands for one slot of the new frame rate; none starts at or after the end.
                    if (timestamp + interval / 4 < nextTime || nextTime >= (end - start) / speed - 1) return frame.close();
                    nextTime += interval;
                    while (nextTime <= timestamp) nextTime += interval;
                }
                try {
                    const picture = place ? place(frame) : frame;
                    if (!gpu) {
                        const shownAt = frame.timestamp;
                        context.drawImage(picture, 0, 0, width, height);
                        frame.close();
                        // Captions and other drawing over the new picture, by the time in the source.
                        if (plan.overlay) plan.overlay(context, shownAt, width, height);
                        emit(canvas, timestamp, interval || duration);
                    } else {
                        gpu.push(picture);
                        frame.close();
                        if (plan.double) {
                            // The frame halfway between this one and the last, then this one, each for half as long.
                            if (previous) emit(gpu.middle(), (previous.timestamp + timestamp) / 2, (timestamp - previous.timestamp) / 2);
                            emit(gpu.latest(), timestamp, duration / 2);
                        } else {
                            emit(gpu.latest(), timestamp, interval || duration);
                        }
                    }
                } catch (ex) {
                    if (frame.format !== null) frame.close();
                    throw ex;
                }
                previous = { timestamp, duration };
                if (done % 10 === 0) job.progress(done, todo, `Video: frame ${done} of ${todo}`);
            });
            if (failure) throw failure;
            // The last frame's second half: it is held, since there is no later frame to move towards.
            if (plan.double && previous) emit(gpu.latest(), previous.timestamp + previous.duration / 2, previous.duration / 2);
            await encoder.flush();
        } catch (ex) {
            // Messages for the person (such as a codec this browser lacks) are shown as they are.
            if (ex === cancelledError || (typeof ex === 'string' && !failure)) throw ex;
            failure = failure || ex;
        } finally {
            if (gpu) gpu.close();
            if (encoder.state !== 'closed') encoder.close();
        }
        if (failure) throw `The video could not be converted: ${failure.message || failure}`;
        if (job.cancelled()) throw cancelledError;
        if (!list.length) throw 'There are no video frames in the chosen part of the video.';
        // Firefox's H.264 encoder gives a malformed description; it is rebuilt from the first key frame.
        if (description && plan.encodeAs !== 'vp9') description = await webui.worker.h264_repair_avcc(description, firstKey || new Uint8Array());
        const ratio = !geometry && track.width && track.codedWidth ? track.width / track.codedWidth : 1;
        return {
            video: true,
            codec: config.codec,
            description: description || new Uint8Array(),
            width, height,
            displayWidth: Math.round(width * ratio),
            displayHeight: height,
            rotation: geometry ? 0 : track.rotation || 0,
            language: track.language || 'und',
            playSeconds: (end - start) / speed / 1e6,
            frames: Float64Array.from(list),
            blob: store.finish(),
        };
    }

    // ---------------------------------------------------------------- Audio

    /** BS.1770 K-weighting: a high shelf, then a high pass, as two biquads for this sample rate. */
    function kWeighting(rate) {
        const shelf = (() => {
            const f0 = 1681.974450955533, g = 3.999843853973347, q = 0.7071752369554196;
            const k = Math.tan(Math.PI * f0 / rate), vh = Math.pow(10, g / 20), vb = Math.pow(vh, 0.4996667741545416);
            const a0 = 1 + k / q + k * k;
            return [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0];
        })();
        const pass = (() => {
            const f0 = 38.13547087602444, q = 0.5003270373238773;
            const k = Math.tan(Math.PI * f0 / rate);
            const a0 = 1 + k / q + k * k;
            return [1, -2, 1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0];
        })();
        return [shelf, pass];
    }

    /**
     * Integrated loudness in LUFS (EBU R128 / ITU-R BS.1770): K-weighted, in 400 ms blocks every 100 ms, gated at
     * -70 LUFS and 10 LU below the average. Also the highest sample, for keeping the result from clipping.
     */
    class Loudness {
        constructor(channels, rate) {
            this.filters = kWeighting(rate);
            this.state = Array.from({ length: channels }, () => [[0, 0, 0, 0], [0, 0, 0, 0]]);
            this.step = Math.round(rate / 10);
            this.part = 0;
            this.filled = 0;
            this.parts = [];
            this.blocks = [];
            this.peak = 0;
        }
        add(planes, n) {
            for (let i = 0; i < n; i++) {
                let sum = 0;
                for (let c = 0; c < planes.length; c++) {
                    let x = planes[c][i];
                    const a = Math.abs(x);
                    if (a > this.peak) this.peak = a;
                    for (let f = 0; f < 2; f++) {
                        const [b0, b1, b2, a1, a2] = this.filters[f];
                        const s = this.state[c][f];
                        const y = b0 * x + b1 * s[0] + b2 * s[1] - a1 * s[2] - a2 * s[3];
                        s[1] = s[0]; s[0] = x; s[3] = s[2]; s[2] = y;
                        x = y;
                    }
                    sum += x * x;
                }
                this.part += sum;
                if (++this.filled === this.step) {
                    this.parts.push(this.part / this.step);
                    this.part = 0;
                    this.filled = 0;
                    if (this.parts.length >= 4) {
                        const p = this.parts.length;
                        this.blocks.push((this.parts[p - 1] + this.parts[p - 2] + this.parts[p - 3] + this.parts[p - 4]) / 4);
                    }
                }
            }
        }
        /** The loudness in LUFS, or -Infinity for silence. */
        get lufs() {
            const loud = z => -0.691 + 10 * Math.log10(z);
            const above = this.blocks.filter(z => loud(z) > -70);
            if (!above.length) return -Infinity;
            const gate = loud(above.reduce((a, b) => a + b, 0) / above.length) - 10;
            const kept = above.filter(z => loud(z) > gate);
            return loud(kept.reduce((a, b) => a + b, 0) / kept.length);
        }
    }

    /**
     * Changes audio speed while keeping its pitch: WSOLA. Overlapping 40 ms pieces are taken from the input at the
     * new speed and joined, each piece moved up to 10 ms to where it best continues the piece before, so the sound
     * stays smooth with no echoes or clicks.
     */
    class Stretch {
        constructor(channels, rate, speed) {
            this.channels = channels;
            this.speed = speed;
            this.n = 2 * Math.round(rate * 0.02);
            this.hop = this.n / 2;
            this.tolerance = Math.round(rate * 0.01);
            this.window = Float32Array.from({ length: this.n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / this.n));
            this.input = Array.from({ length: channels }, () => new Float32Array(0));
            this.inputStart = 0;
            this.received = 0;
            this.frame = 0;
            this.previous = 0;
            this.overlap = Array.from({ length: channels }, () => new Float32Array(this.n));
            this.made = 0;
        }
        _append(planes, n) {
            // Kept from the earliest sample the next piece can use: near its own place, or where the piece before
            // it naturally continues, which lags behind when speeding up.
            const lowest = Math.min(Math.round(this.frame * this.hop * this.speed) - this.tolerance, this.previous + this.hop);
            const keepFrom = Math.max(0, Math.min(lowest - 4, this.inputStart + this.input[0].length) - this.inputStart);
            this.input = this.input.map((buf, c) => {
                const next = new Float32Array(buf.length - keepFrom + n);
                next.set(buf.subarray(keepFrom));
                next.set(planes[c].subarray(0, n), buf.length - keepFrom);
                return next;
            });
            this.inputStart += keepFrom;
            this.received += n;
        }
        /** Where piece `k` best starts: near k × hop × speed, matched against the natural continuation of piece k-1. */
        _position(k) {
            const nominal = Math.round(k * this.hop * this.speed);
            if (k === 0) return nominal;
            const target = this.previous + this.hop;
            let best = nominal, bestScore = -Infinity;
            const mono = (pos, i) => {
                let v = 0;
                for (let c = 0; c < this.channels; c++) v += this.input[c][pos - this.inputStart + i] || 0;
                return v;
            };
            // Compared at every 4th sample, which is accurate enough and four times cheaper.
            for (let d = -this.tolerance; d <= this.tolerance; d += 4) {
                const pos = nominal + d;
                if (pos < this.inputStart) continue;
                let score = 0;
                for (let i = 0; i < this.n; i += 4) score += mono(pos, i) * mono(target, i);
                if (score > bestScore) { bestScore = score; best = pos; }
            }
            return best;
        }
        /** Take `n` more input samples a channel; returns the output samples now finished. */
        push(planes, n) {
            this._append(planes, n);
            return this._run(false);
        }
        /** The rest of the output, once the input has ended. */
        flush() {
            const out = this._run(true);
            const total = Math.round(this.received / this.speed);
            const left = Math.max(0, total - this.made);
            const tail = this.overlap.map(o => o.slice(0, Math.min(left, this.hop)));
            this.made += tail[0].length;
            return out.map((o, c) => {
                const joined = new Float32Array(o.length + tail[c].length);
                joined.set(o);
                joined.set(tail[c], o.length);
                return joined;
            });
        }
        _run(ending) {
            const outs = Array.from({ length: this.channels }, () => []);
            while (true) {
                const nominal = Math.round(this.frame * this.hop * this.speed);
                const needed = nominal + this.tolerance + this.n + this.hop;
                if (!ending && needed > this.received) break;
                if (ending && nominal >= this.received) break;
                const pos = this._position(this.frame);
                for (let c = 0; c < this.channels; c++) {
                    const o = this.overlap[c];
                    const src = this.input[c];
                    for (let i = 0; i < this.n; i++) o[i] += (src[pos - this.inputStart + i] || 0) * this.window[i];
                    outs[c].push(o.slice(0, this.hop));
                    o.copyWithin(0, this.hop);
                    o.fill(0, this.n - this.hop);
                }
                this.made += this.hop;
                this.previous = pos;
                this.frame++;
            }
            return outs.map(parts => {
                const joined = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
                let at = 0;
                for (const p of parts) { joined.set(p, at); at += p.length; }
                return joined;
            });
        }
    }

    /** Changes audio speed by playing it faster or slower, which changes its pitch too, like a tape. */
    class Resample {
        constructor(channels, speed) {
            this.channels = channels;
            this.speed = speed;
            this.pos = 0;
            this.last = Array.from({ length: channels }, () => 0);
            this.offset = 0;
        }
        push(planes, n) {
            const outs = Array.from({ length: this.channels }, () => []);
            while (this.pos < this.offset + n - 1) {
                const i = this.pos - this.offset;
                const at = Math.floor(i), f = i - at;
                for (let c = 0; c < this.channels; c++) {
                    const a = at < 0 ? this.last[c] : planes[c][at];
                    outs[c].push(a + (planes[c][at + 1] - a) * f);
                }
                this.pos += this.speed;
            }
            for (let c = 0; c < this.channels; c++) this.last[c] = planes[c][n - 1];
            this.offset += n;
            return outs.map(o => Float32Array.from(o));
        }
        flush() {
            return Array.from({ length: this.channels }, () => new Float32Array(0));
        }
    }

    /**
     * Decode a source's audio and hand it on as planes of 32-bit samples, from `range.start` to `range.end` (in
     * microseconds of the source). Audio before time zero, such as AAC's priming, is left out.
     */
    async function decodeAudio(source, job, range, onData) {
        const track = source.audio;
        if (typeof AudioDecoder === 'undefined') throw noCodecs('decode audio');
        const decoderConfig = { codec: track.codecString, sampleRate: Math.round(track.sampleRate), numberOfChannels: track.channels };
        if (track.description && track.description.length) decoderConfig.description = new Uint8Array(track.description);
        const supported = track.codecString && await AudioDecoder.isConfigSupported(decoderConfig).then(r => r.supported, () => false);
        if (!supported) throw `This browser can't decode ${codecName(track.codecString)} audio, so it can't change it. Keep the original audio, and choose a format that can hold it, such as MKV.`;
        const frames = await framesOf(source, track);
        const count = frames.length / FIELDS;
        const start = Math.max(0, range ? range.start : 0);
        const end = range ? range.end : (track.playSeconds || track.seconds || source.seconds) * 1e6;
        let failure = null;
        let chain = Promise.resolve();
        const decoder = new AudioDecoder({
            output: data => {
                if (failure) return data.close();
                const rate = data.sampleRate;
                const from = Math.max(0, Math.round((start - data.timestamp) * rate / 1e6));
                const to = Math.min(data.numberOfFrames, Math.round((end - data.timestamp) * rate / 1e6));
                const n = to - from;
                if (n <= 0) return data.close();
                const planes = [];
                for (let c = 0; c < data.numberOfChannels; c++) {
                    const plane = new Float32Array(n);
                    data.copyTo(plane, { planeIndex: c, format: 'f32-planar', frameOffset: from, frameCount: n });
                    planes.push(plane);
                }
                data.close();
                chain = chain.then(() => failure ? null : onData(planes, n, rate)).catch(ex => { failure = failure || ex; });
            },
            error: e => { failure = failure || e; },
        });
        decoder.configure(decoderConfig);
        // Only the frames of the part wanted are read and decoded, and one before it, as AAC needs the frame before to
        // decode the next exactly.
        let from = 0, to = count - 1;
        for (let i = 0; i < count; i++) if (frames[i * FIELDS + 2] <= start) from = i;
        from = Math.max(0, from - 1);
        while (to > from && frames[to * FIELDS + 2] > end) to--;
        let done = 0;
        try {
            await eachFrame(track.blob || source.file, frames, async (i, data) => {
                if (failure) return;
                const at = i * FIELDS, pts = frames[at + 2];
                await room(decoder, 'decodeQueueSize');
                decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(pts), duration: Math.round(frames[at + 4]) || undefined, data }));
                if (++done % 50 === 0) {
                    await chain;
                    job.progress(Math.min(pts, end) - start, end - start, `Audio: ${Math.round(Math.max(0, Math.min(1, (pts - start) / Math.max(1, end - start))) * 100)}%`);
                }
            }, () => job.cancelled() || !!failure, from, to);
            if (!job.cancelled() && !failure) await decoder.flush().catch(ex => { failure = failure || ex; });
            await chain;
        } finally {
            if (decoder.state !== 'closed') decoder.close();
        }
        if (failure) throw failure;
        if (job.cancelled()) throw cancelledError;
    }

    /** Decode an audio file (MP3, M4A, WAV, OGG, FLAC, and whatever else the browser plays) to planes at 48 kHz. */
    async function decodeAudioFile(file, channels) {
        const Context = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        if (!Context) throw 'This browser can\'t read audio files.';
        const context = new Context(channels, 1, 48000);
        let buffer;
        try {
            buffer = await context.decodeAudioData(await file.arrayBuffer());
        } catch (_) {
            throw `This browser can't read the audio in ${file.name}. Try an MP3, M4A, WAV, or OGG file.`;
        }
        const planes = [];
        for (let c = 0; c < buffer.numberOfChannels; c++) planes.push(buffer.getChannelData(c));
        return { planes: mixPlanes(planes, buffer.length, channels), length: buffer.length, rate: buffer.sampleRate };
    }

    /**
     * Make a new soundtrack: the source's audio (from `plan.range`), or a replacement, then mixed to `plan.channels`,
     * turned up or down, sped up or slowed, reversed, and faded, as `plan` says, and handed to `sink` a piece at a
     * time: sink.write(planes, n, rate), then sink.finish().
     *
     * plan: channels, gainDb, normalize (a target in LUFS, or 0), speed, keepPitch, reverse, replace ({ planes,
     * length, rate }), loop (repeat a replacement to fill the video), lengthUs (the video's new length), fadeOut.
     */
    async function makeAudio(source, plan, job, sink) {
        const channels = plan.channels;
        const speed = plan.speed || 1;
        const pump = async (each) => {
            if (plan.replace) {
                const { planes, length, rate } = plan.replace;
                const wanted = plan.lengthUs ? Math.round(plan.lengthUs * rate / 1e6) : length;
                const step = 65536;
                let sent = 0;
                while (sent < wanted && !job.cancelled()) {
                    const at = sent % length;
                    if (!plan.loop && sent >= length) break;
                    const n = Math.min(step, length - at, wanted - sent);
                    await each(planes.map(p => p.subarray(at, at + n)), n, rate);
                    sent += n;
                }
                if (job.cancelled()) throw cancelledError;
                return;
            }
            await decodeAudio(source, job, plan.range, async (planes, n, rate) => each(mixPlanes(planes, n, channels), n, rate));
        };
        // Loudness first, when the audio is to be brought to a set level: a pass that only measures it.
        let gain = Math.pow(10, (plan.gainDb || 0) / 20);
        if (plan.normalize) {
            let meter = null;
            await pump(async (planes, n, rate) => {
                meter = meter || new Loudness(channels, rate);
                meter.add(planes, n);
            });
            if (meter && Number.isFinite(meter.lufs)) {
                gain = Math.pow(10, (plan.normalize - meter.lufs) / 20);
                // Never louder than 1 dB below full scale, so it doesn't clip.
                const ceiling = Math.pow(10, -1 / 20);
                if (meter.peak * gain > ceiling) {
                    gain = ceiling / meter.peak;
                    job.notes.push(`The audio was brought up as far as it could go without clipping, to ${(meter.lufs + 20 * Math.log10(gain)).toFixed(1)} LUFS.`);
                }
            }
        }
        let changer = null, rateSeen = 0;
        const reversed = plan.reverse ? new FrameStore() : null;
        const reversedSizes = [];
        let total = 0;
        const fadeSamples = rate => plan.fadeOut ? Math.round(rate * 2) : 0;
        const outLength = rate => plan.lengthUs ? Math.round(plan.lengthUs * rate / 1e6) : Infinity;
        const fade = (planes, n, rate) => {
            const length = outLength(rate), f = fadeSamples(rate);
            if (!f || !Number.isFinite(length)) return;
            for (let i = 0; i < n; i++) {
                const left = length - (total + i);
                if (left < f) for (const p of planes) p[i] *= Math.max(0, left / f);
            }
        };
        const out = async (planes, n, rate) => {
            if (!n) return;
            const limit = outLength(rate) - total;
            if (limit <= 0) return;
            if (n > limit) {
                planes = planes.map(p => p.subarray(0, limit));
                n = limit;
            }
            fade(planes, n, rate);
            total += n;
            if (reversed) {
                // Kept interleaved in Blobs until the end, then played back from the end.
                const block = new Float32Array(n * channels);
                for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) block[i * channels + c] = planes[c][i];
                reversed.add(new Uint8Array(block.buffer));
                reversedSizes.push(n);
                return;
            }
            await sink.write(planes, n, rate);
        };
        await pump(async (planes, n, rate) => {
            rateSeen = rate;
            if (gain !== 1) planes = planes.map(p => { const q = new Float32Array(n); for (let i = 0; i < n; i++) q[i] = p[i] * gain; return q; });
            if (speed !== 1) {
                changer = changer || (plan.keepPitch === false ? new Resample(channels, speed) : new Stretch(channels, rate, speed));
                const made = changer.push(planes, n);
                return out(made, made[0].length, rate);
            }
            return out(planes, n, rate);
        });
        if (changer) {
            const rest = changer.flush();
            await out(rest, rest[0].length, rateSeen);
        }
        if (reversed) {
            const blob = reversed.finish();
            let end = blob.size;
            for (let k = reversedSizes.length - 1; k >= 0 && !job.cancelled(); k--) {
                const n = reversedSizes[k];
                const bytes = n * channels * 4;
                const block = new Float32Array(await blob.slice(end - bytes, end).arrayBuffer());
                end -= bytes;
                const planes = Array.from({ length: channels }, () => new Float32Array(n));
                for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) planes[c][n - 1 - i] = block[i * channels + c];
                await sink.write(planes, n, rateSeen);
            }
        }
        if (job.cancelled()) throw cancelledError;
        return sink.finish();
    }

    /** An audio sink that encodes to AAC or Opus. Its finish() gives the new track. */
    async function encoderSink(source, plan, job) {
        if (typeof AudioEncoder === 'undefined') throw noCodecs('re-encode audio');
        const rate = plan.sampleRate || (plan.replace ? plan.replace.rate : Math.round(source.audio.sampleRate));
        const config = await audioConfig(plan.encodeAs, rate, plan.channels, plan.bitrate);
        if (!config) throw `This browser can't encode ${plan.encodeAs.map(codecName).join(' or ')} audio.`;
        const store = new FrameStore();
        const list = [];
        let description = null, failure = null, written = 0;
        const encoder = new AudioEncoder({
            output: (chunk, meta) => {
                if (meta && meta.decoderConfig && meta.decoderConfig.description) description = new Uint8Array(meta.decoderConfig.description);
                const data = new Uint8Array(chunk.byteLength);
                chunk.copyTo(data);
                list.push(store.add(data), data.length, chunk.timestamp, 0, chunk.duration || 0, 1);
            },
            error: e => { failure = failure || e; },
        });
        encoder.configure(config);
        const opus = config.codec === 'opus';
        return {
            async write(planes, n, sampleRate) {
                if (failure) throw failure;
                await room(encoder, 'encodeQueueSize');
                const joined = new Float32Array(n * planes.length);
                planes.forEach((p, c) => joined.set(p.subarray(0, n), c * n));
                const data = new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: n, numberOfChannels: planes.length, timestamp: Math.round(written * 1e6 / sampleRate), data: joined });
                written += n;
                encoder.encode(data);
                data.close();
            },
            async finish() {
                try {
                    if (!failure) await encoder.flush();
                } catch (ex) {
                    failure = failure || ex;
                } finally {
                    if (encoder.state !== 'closed') encoder.close();
                }
                if (failure) throw `The audio could not be converted: ${failure.message || failure}`;
                if (opus && plan.encodeAs.includes('mp4a.40.2')) job.notes.push('The audio was encoded as Opus, since this browser cannot encode AAC. Most current players play it; for older ones, use Chrome or Edge on Windows or a Mac, or Safari.');
                return {
                    video: false,
                    codec: opus ? 'opus' : config.codec,
                    description: description || new Uint8Array(),
                    // Opus always runs at 48 kHz; AAC keeps the source rate.
                    sampleRate: opus ? 48000 : rate,
                    channels: plan.channels,
                    language: (source && source.audio && source.audio.language) || 'und',
                    playSeconds: written / rate,
                    frames: Float64Array.from(list),
                    blob: store.finish(),
                };
            },
            abort() {
                if (encoder.state !== 'closed') encoder.close();
            },
        };
    }

    /** Decode, change, and encode the audio as `plan` says (see makeAudio), as AAC or Opus. */
    async function encodeAudio(source, plan, job) {
        const sink = await encoderSink(source, plan, job);
        try {
            return await makeAudio(source, plan, job, sink);
        } catch (ex) {
            sink.abort();
            if (ex === cancelledError) throw ex;
            throw typeof ex === 'string' ? ex : `The audio could not be converted: ${ex.message || ex}`;
        }
    }

    /** Decode, change, and write the audio as 16-bit PCM in a WAV file. */
    async function buildWav(source, plan, job) {
        const store = new FrameStore();
        let rate = 48000;
        const channels = plan.channels;
        await makeAudio(source, plan, job, {
            write(planes, n, sampleRate) {
                rate = sampleRate;
                const pcm = new Int16Array(n * channels);
                for (let i = 0; i < n; i++) {
                    for (let c = 0; c < channels; c++) {
                        const v = Math.max(-1, Math.min(1, planes[c][i]));
                        pcm[i * channels + c] = v < 0 ? v * 0x8000 : v * 0x7fff;
                    }
                }
                store.add(new Uint8Array(pcm.buffer));
            },
            finish() { },
        });
        const data = store.finish();
        // The WAV header: RIFF, a fmt chunk for 16-bit PCM, and the data chunk's size. WAV has no place for a
        // comment players show, so nothing else is added.
        const header = new DataView(new ArrayBuffer(44));
        const text = (at, value) => [...value].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)));
        text(0, 'RIFF');
        header.setUint32(4, 36 + data.size, true);
        text(8, 'WAVE');
        text(12, 'fmt ');
        header.setUint32(16, 16, true);
        header.setUint16(20, 1, true);
        header.setUint16(22, channels, true);
        header.setUint32(24, rate, true);
        header.setUint32(28, rate * channels * 2, true);
        header.setUint16(32, channels * 2, true);
        header.setUint16(34, 16, true);
        text(36, 'data');
        header.setUint32(40, data.size, true);
        return new Blob([header.buffer, data], { type: 'audio/wav' });
    }

    // ---------------------------------------------------------------- Writing files

    /** An MP4 or MOV file: the new header, then each run of samples. */
    async function buildMp4(source, tracks, brand) {
        const quicktime = brand === 'mov';
        const built = [];
        for (const tr of tracks) {
            if (tr.native) {
                built.push({ settings: tr.native.settings, entry: tr.native.entry, samples: tr.native.samples, track: tr });
                continue;
            }
            const opus = family(tr.codec) === 'opus';
            const timescale = tr.video ? 90000 : opus ? 48000 : Math.round(tr.sampleRate) || 48000;
            const { samples, first } = mp4Samples(tr.frames, timescale);
            const settings = {
                video: tr.video,
                timescale,
                language: packLanguage(tr.language),
                matrix: matrixFor(tr.rotation || 0, tr.width || 0, tr.height || 0),
                width: tr.video ? Math.round((tr.displayWidth || tr.width) * 65536) : 0,
                height: tr.video ? Math.round((tr.displayHeight || tr.height) * 65536) : 0,
                edits: [],
                editTimescale: 1000,
            };
            // Where playback starts in the track: past Opus's start-up delay, audio before time zero, and, for a cut
            // made without re-encoding, the frames before the exact start (the media's own timeline starts at its
            // earliest frame). It ends where the original's audio ended, or at the cut's end, rather than at an
            // encoder's padding, so sound stays in step with the picture.
            let skip = opus ? opusPreSkip(tr.description) : 0;
            skip += Math.round((tr.trimUs || 0) * timescale / 1e6) - Math.min(first, 0) - (tr.trimUs ? Math.max(first, 0) : 0);
            const lengthMs = Math.round(tr.lengthUs ? tr.lengthUs / 1000 : (tr.playSeconds || 0) * 1000);
            if (skip > 0 || tr.lengthUs || (!tr.video && skip)) settings.edits = [[lengthMs, Math.max(0, skip), 0x10000]];
            let entry;
            try {
                entry = await webui.worker.mp4_sample_entry(tr.codec, tr.description, tr.width || 0, tr.height || 0, tr.channels || 0, tr.video ? 0 : (opus ? 48000 : Math.round(tr.sampleRate)));
            } catch (ex) {
                throw `${codecName(tr.codec)} can't be written to ${quicktime ? 'MOV' : 'MP4'}: ${ex}`;
            }
            built.push({ settings, entry, samples, track: tr });
        }
        const spec = { quicktime, brand, tracks: built.map(b => ({ ...b.settings, entryLength: b.entry.length, sampleCount: b.samples.length / FIELDS })) };
        const entries = new Uint8Array(built.reduce((n, b) => n + b.entry.length, 0));
        let at = 0;
        for (const b of built) { entries.set(b.entry, at); at += b.entry.length; }
        const samples = new Float64Array(built.reduce((n, b) => n + b.samples.length, 0));
        at = 0;
        for (const b of built) { samples.set(b.samples, at); at += b.samples.length; }
        const out = await webui.worker.mp4_header(JSON.stringify(spec), entries, samples);
        const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
        const headerLength = view.getUint32(0);
        const parts = [out.slice(4, 4 + headerLength)];
        for (let pos = 4 + headerLength; pos + 12 <= out.length; pos += 12) {
            const b = built[view.getUint32(pos)];
            const first = view.getUint32(pos + 4), count = view.getUint32(pos + 8);
            const blob = b.track.native ? source.file : (b.track.blob || source.file);
            // Copied samples that sit next to each other in the original become one slice.
            let start = -1, end = -1;
            for (let i = first; i < first + count; i++) {
                const offset = b.samples[i * FIELDS], size = b.samples[i * FIELDS + 1];
                if (offset === end) { end += size; continue; }
                if (start >= 0) parts.push(blob.slice(start, end));
                start = offset;
                end = offset + size;
            }
            if (start >= 0) parts.push(blob.slice(start, end));
        }
        return new Blob(parts, { type: brand === 'm4a' ? 'audio/mp4' : quicktime ? 'video/quicktime' : 'video/mp4' });
    }

    /** A WebM or MKV file, laid out by the worker, with each frame put in its place. */
    async function buildMkv(source, tracks, webm) {
        const spec = {
            webm,
            tracks: tracks.map(tr => {
                const opus = family(tr.codec) === 'opus';
                const delayUs = opus ? (tr.codecDelayUs || opusPreSkip(tr.description) * 1e6 / 48000) : 0;
                return {
                    video: tr.video,
                    codec: tr.codec,
                    privateLength: tr.description.length,
                    language: tr.language || 'und',
                    width: tr.width || 0,
                    height: tr.height || 0,
                    displayWidth: tr.displayWidth || 0,
                    displayHeight: tr.displayHeight || 0,
                    rotation: tr.rotation || 0,
                    sampleRate: tr.sampleRate || 48000,
                    channels: tr.channels || 0,
                    codecDelayNs: Math.round(delayUs * 1000),
                    seekPreRollNs: opus ? 80000000 : 0,
                    sampleCount: tr.frames.length / FIELDS,
                };
            }),
        };
        const privates = new Uint8Array(tracks.reduce((n, tr) => n + tr.description.length, 0));
        let at = 0;
        for (const tr of tracks) { privates.set(tr.description, at); at += tr.description.length; }
        const frames = new Float64Array(tracks.reduce((n, tr) => n + tr.frames.length, 0));
        at = 0;
        for (const tr of tracks) { frames.set(tr.frames, at); at += tr.frames.length; }
        const out = await webui.worker.mkv_write(JSON.stringify(spec), privates, frames);
        const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
        const parts = [];
        for (let pos = 0; pos < out.length;) {
            if (out[pos] === 0) {
                const length = view.getUint32(pos + 1);
                parts.push(out.subarray(pos + 5, pos + 5 + length));
                pos += 5 + length;
            } else {
                const tr = tracks[view.getUint32(pos + 1)];
                const i = view.getUint32(pos + 5);
                const offset = tr.frames[i * FIELDS], size = tr.frames[i * FIELDS + 1];
                parts.push((tr.blob || source.file).slice(offset, offset + size));
                pos += 9;
            }
        }
        const audioOnly = tracks.every(tr => !tr.video);
        return new Blob(parts, { type: webm ? (audioOnly ? 'audio/webm' : 'video/webm') : 'video/x-matroska' });
    }

    /** Write tracks into the chosen format. */
    function buildFile(source, tracks, format) {
        return ['mp4', 'mov', 'm4a'].includes(format)
            ? buildMp4(source, tracks, format === 'mov' ? 'mov' : format === 'm4a' ? 'm4a' : 'mp4')
            : buildMkv(source, tracks, format === 'webm' || format === 'weba');
    }

    /**
     * Make the new file. plan: format, video ({ action: 'copy', turn } or { action: 'encode', ...encodeVideo's
     * plan }), audio ({ action: 'copy' }, { action: 'encode' or 'pcm', ...makeAudio's plan }), range ({ start, end }
     * in microseconds), and fast (cut at the key frame before the start, without re-encoding).
     */
    async function convert(source, plan, job) {
        if (source.skipped && source.skipped.length) job.notes.push(...source.skipped.map(x => `Left out: ${x}.`));
        const range = plan.range || null;
        const mp4 = ['mp4', 'mov', 'm4a'].includes(plan.format);
        const copyVideo = plan.video && plan.video.action === 'copy';
        // Where the new file starts in the source: the start itself, or, for a cut without re-encoding, the key frame
        // before it. MP4 and MOV keep that frame and start playback exactly at the cut with an edit list.
        let cut = null;
        if (range) {
            const origin = plan.fast && copyVideo ? keyFrameBefore(source, range.start) : range.start;
            cut = { start: plan.fast && copyVideo && !mp4 ? origin : range.start, end: range.end, origin, edits: mp4 };
        }
        const span = cut ? { start: cut.origin, end: cut.end } : null;
        const lengthUs = cut ? cut.end - cut.start : 0;
        if (plan.audio && plan.audio.action === 'pcm') {
            return buildWav(source, { ...plan.audio, range: span || plan.audio.range, lengthUs: plan.audio.lengthUs || lengthUs / (plan.audio.speed || 1) || 0 }, job);
        }
        const tracks = [];
        if (plan.video) {
            tracks.push(copyVideo
                ? await copyTrack(source, source.video, { cut, turn: plan.video.turn || 0 })
                : await encodeVideo(source, { ...plan.video, range: span }, job));
        }
        if (plan.audio) {
            let audio;
            if (plan.audio.action === 'copy') audio = await copyTrack(source, source.audio, { cut });
            else {
                const videoLength = tracks[0] ? tracks[0].playSeconds * 1e6 : 0;
                audio = await encodeAudio(source, { ...plan.audio, range: span, lengthUs: plan.audio.replace ? videoLength || plan.audio.replace.length / plan.audio.replace.rate * 1e6 : plan.audio.lengthUs || 0 }, job);
                if (cut && cut.edits) Object.assign(audio, { trimUs: cut.start - cut.origin, lengthUs: lengthUs / (plan.audio.speed || 1) });
            }
            tracks.push(audio);
        }
        if (job.cancelled()) throw cancelledError;
        return buildFile(source, tracks, plan.format);
    }

    // ---------------------------------------------------------------- Merging

    const sameBytes = (a, b) => (a || []).length === (b || []).length && [...(a || [])].every((v, i) => v === b[i]);
    /**
     * Whether every clip's track of this kind can be joined without re-encoding: each clip has one, with the same codec,
     * codec settings (description), and size or sample rate and channels.
     */
    function sameTracks(sources, kind) {
        const tracks = sources.map(s => s[kind]);
        if (tracks.some(t => !t)) return false;
        const [a] = tracks;
        return tracks.every(t => t.codecString === a.codecString && sameBytes(t.description, a.description)
            && (kind === 'video' ? t.codedWidth === a.codedWidth && t.codedHeight === a.codedHeight && (t.rotation || 0) === (a.rotation || 0)
                : Math.round(t.sampleRate) === Math.round(a.sampleRate) && t.channels === a.channels));
    }
    /** How long a clip lasts in a merge, in microseconds: its video, or its audio when it has no video. */
    async function clipLength(source) {
        const track = source.video || source.audio;
        return trackEnd(await framesOf(source, track));
    }

    /**
     * Join clips end to end. plan: format, video ('copy' or 'encode', with encodeAs, width, and height: clips of
     * another shape are fitted inside with black bars), audio ('copy', 'encode' with encodeAs, channels, and
     * sampleRate, or null). Copied tracks keep every clip's frames as they are, with the files joined into one Blob;
     * encoded audio is silent where a clip has none.
     */
    async function mergeVideos(sources, plan, job) {
        const lengths = [];
        for (const s of sources) lengths.push(await clipLength(s));
        const starts = lengths.map((_, k) => lengths.slice(0, k).reduce((a, b) => a + b, 0));
        const total = lengths.reduce((a, b) => a + b, 0);
        const copied = async kind => {
            const blobs = [], list = [];
            let bytes = 0;
            for (let k = 0; k < sources.length; k++) {
                const s = sources[k], track = s[kind];
                const frames = await framesOf(s, track);
                const blob = track.blob || s.file;
                for (let i = 0; i < frames.length; i += FIELDS) {
                    const pts = frames[i + 2];
                    // Audio from before a clip's start (codec priming) or past its end would overlap its neighbours.
                    if (kind === 'audio' && ((k > 0 && pts < 0) || pts >= lengths[k])) continue;
                    list.push(frames[i] + bytes, frames[i + 1], pts + starts[k], 0, frames[i + 4], frames[i + 5]);
                }
                blobs.push(blob);
                bytes += blob.size;
            }
            const first = sources[0][kind];
            return {
                video: kind === 'video',
                codec: first.codecString,
                description: new Uint8Array(first.description || []),
                width: first.codedWidth,
                height: first.codedHeight,
                displayWidth: first.width,
                displayHeight: first.height,
                rotation: first.rotation || 0,
                sampleRate: first.sampleRate,
                channels: first.channels,
                language: first.language || 'und',
                playSeconds: total / 1e6,
                codecDelayUs: first.codecDelayUs || 0,
                frames: Float64Array.from(list),
                blob: new Blob(blobs),
            };
        };
        const tracks = [];
        if (plan.video === 'copy') tracks.push(await copied('video'));
        else if (plan.video) tracks.push(await mergeEncodeVideo(sources, plan, starts, total, job));
        if (plan.audio === 'copy') tracks.push(await copied('audio'));
        else if (plan.audio) {
            const sink = await encoderSink(null, { ...plan.audio }, job);
            const rate = plan.audio.sampleRate, channels = plan.audio.channels;
            try {
                for (let k = 0; k < sources.length; k++) {
                    let written = 0;
                    const wanted = Math.round(lengths[k] * rate / 1e6);
                    const write = async (planes, n) => {
                        n = Math.min(n, wanted - written);
                        if (n <= 0) return;
                        await sink.write(planes.map(p => p.subarray(0, n)), n, rate);
                        written += n;
                    };
                    if (sources[k].audio) {
                        let resample = null;
                        await decodeAudio(sources[k], job, null, async (planes, n, inRate) => {
                            planes = mixPlanes(planes, n, channels);
                            if (Math.round(inRate) !== rate) {
                                resample = resample || new Resample(channels, inRate / rate);
                                planes = resample.push(planes, n);
                                n = planes[0].length;
                            }
                            await write(planes, n);
                        });
                    }
                    // Silence for the rest of the clip: one with no sound, or sound shorter than its picture.
                    while (written < wanted) {
                        const n = Math.min(48000, wanted - written);
                        await write(Array.from({ length: channels }, () => new Float32Array(n)), n);
                    }
                    if (job.cancelled()) throw cancelledError;
                }
                tracks.push(await sink.finish());
            } catch (ex) {
                sink.abort();
                throw ex;
            }
        }
        if (job.cancelled()) throw cancelledError;
        return buildFile({ file: tracks[0].blob }, tracks, plan.format);
    }

    /** Decode every clip's video, fit it to the first clip's size, and encode it as one video. */
    async function mergeEncodeVideo(sources, plan, starts, total, job) {
        if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined') throw noCodecs('re-encode video');
        const { width, height } = plan;
        const framerate = Math.min(60, Math.max(...sources.map(s => s.video ? s.video.fps || 30 : 0), 1));
        const config = await videoConfig(plan.encodeAs, width, height, framerate, 0);
        if (!config) throw `This browser can't encode ${plan.encodeAs === 'vp9' ? 'VP9' : 'H.264'} video at ${width} × ${height}.`;
        const store = new FrameStore();
        const list = [];
        let description = null, firstKey = null, failure = null, kept = 0;
        const encoder = new VideoEncoder({
            output: (chunk, meta) => {
                if (meta && meta.decoderConfig && meta.decoderConfig.description) description = new Uint8Array(meta.decoderConfig.description);
                const data = new Uint8Array(chunk.byteLength);
                chunk.copyTo(data);
                if (!firstKey && chunk.type === 'key') firstKey = data;
                list.push(store.add(data), data.length, chunk.timestamp, 0, chunk.duration || 0, chunk.type === 'key' ? 1 : 0);
            },
            error: e => { failure = failure || e; },
        });
        encoder.configure(config);
        const gop = Math.round(framerate * 2);
        const black = new OffscreenCanvas(width, height);
        black.getContext('2d').fillRect(0, 0, width, height);
        const count = sources.reduce((n, s) => n + (s.video ? s.video.sampleCount : 0), 0);
        try {
            for (let k = 0; k < sources.length; k++) {
                const s = sources[k];
                let first = true;
                const emit = (picture, timestamp, duration) => {
                    const frame = new VideoFrame(picture, { timestamp: Math.round(timestamp), duration: Math.round(duration) || undefined });
                    // Each clip starts with a key frame, so the joins seek cleanly.
                    encoder.encode(frame, { keyFrame: kept % gop === 0 || first });
                    first = false;
                    frame.close();
                    kept++;
                };
                if (!s.video) {
                    // A clip with only sound shows black for its length.
                    emit(black, starts[k], (k + 1 < starts.length ? starts[k + 1] : total) - starts[k]);
                    continue;
                }
                const place = placer({ width, height, turn: s.video.rotation || 0, fill: 'bars' }, s.video.codedWidth, s.video.codedHeight);
                const frameLength = 1e6 / (s.video.fps || 30);
                await decodeVideo(s, job, {}, async frame => {
                    if (failure) return frame.close();
                    await room(encoder, 'encodeQueueSize');
                    const timestamp = frame.timestamp + starts[k], duration = frame.duration || frameLength;
                    const picture = place(frame);
                    frame.close();
                    emit(picture, timestamp, duration);
                    if (kept % 10 === 0) job.progress(kept, count, `Video: frame ${kept} of ${count}`);
                });
                if (failure) break;
            }
            if (!failure) await encoder.flush();
        } catch (ex) {
            if (ex === cancelledError || (typeof ex === 'string' && !failure)) throw ex;
            failure = failure || ex;
        } finally {
            if (encoder.state !== 'closed') encoder.close();
        }
        if (failure) throw `The videos could not be joined: ${failure.message || failure}`;
        if (job.cancelled()) throw cancelledError;
        if (description && plan.encodeAs !== 'vp9') description = await webui.worker.h264_repair_avcc(description, firstKey || new Uint8Array());
        return {
            video: true,
            codec: config.codec,
            description: description || new Uint8Array(),
            width, height,
            displayWidth: width,
            displayHeight: height,
            rotation: 0,
            language: 'und',
            playSeconds: total / 1e6,
            frames: Float64Array.from(list),
            blob: store.finish(),
        };
    }

    // ---------------------------------------------------------------- Pictures from videos

    /**
     * Pictures of the video at `times` (microseconds), as shown (turned upright), each on its own canvas, at most
     * `maxSide` pixels on its longer side. Each is the frame showing at that time.
     */
    async function grabFrames(source, times, job, { maxSide = 0 } = {}) {
        const track = source.video;
        const frames = await framesOf(source, track);
        const n = frames.length / FIELDS;
        const turn = track.rotation || 0;
        const shownW = track.shownWidth, shownH = track.shownHeight;
        const s = maxSide && Math.max(shownW, shownH) > maxSide ? maxSide / Math.max(shownW, shownH) : 1;
        const out = [];
        for (const time of times) {
            // The frame showing at `time`: the last one that starts at or before it.
            let target = -1, best = -Infinity;
            for (let i = 0; i < n; i++) {
                const pts = frames[i * FIELDS + 2];
                if (pts <= time + 1 && pts > best) { best = pts; target = i; }
            }
            if (target < 0) {
                for (let i = 0; i < n; i++) if (frames[i * FIELDS + 2] < (target < 0 ? Infinity : frames[target * FIELDS + 2])) target = i;
                best = frames[target * FIELDS + 2];
            }
            const canvas = new OffscreenCanvas(Math.max(1, Math.round(shownW * s)), Math.max(1, Math.round(shownH * s)));
            const draw = placer({ width: canvas.width, height: canvas.height, turn }, track.codedWidth, track.codedHeight);
            let found = false;
            await decodeVideo(source, job, { range: { start: best, end: best + 1 }, keep: pts => Math.abs(pts - best) < 1 }, frame => {
                if (!found) canvas.getContext('2d').drawImage(draw(frame), 0, 0);
                found = true;
                frame.close();
            });
            if (!found) throw 'That frame could not be decoded.';
            out.push({ time: best, canvas });
        }
        return out;
    }

    /** Encode a canvas as a PNG, JPG, or WebP image. */
    async function canvasImage(canvas, type, quality = 0.92) {
        const blob = await canvas.convertToBlob({ type, quality });
        if (blob.type !== type) throw `This browser can't save ${type === 'image/webp' ? 'WebP' : type === 'image/jpeg' ? 'JPG' : 'PNG'} images. Choose another image format.`;
        return blob;
    }

    /** A contact sheet: `columns` × `rows` pictures from through the video, each with its time, on one image. */
    async function contactSheet(source, { columns, rows, width = 1600 }, job) {
        const count = columns * rows;
        const seconds = (source.video.playSeconds || source.video.seconds || source.seconds);
        const times = Array.from({ length: count }, (_, i) => Math.round((i + 0.5) * seconds * 1e6 / count));
        const gap = Math.round(width / 160);
        const cellW = Math.floor((width - gap * (columns + 1)) / columns);
        const aspect = source.video.shownHeight / source.video.shownWidth;
        const cellH = Math.round(cellW * aspect);
        const label = Math.max(14, Math.round(cellW / 14));
        const canvas = new OffscreenCanvas(width, gap + rows * (cellH + gap + label + gap));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#111';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingQuality = 'high';
        for (let i = 0; i < count; i++) {
            if (job.cancelled()) throw cancelledError;
            const [shot] = await grabFrames(source, [times[i]], job, { maxSide: Math.max(cellW, cellH) * 2 });
            const x = gap + (i % columns) * (cellW + gap), y = gap + Math.floor(i / columns) * (cellH + gap + label + gap);
            ctx.drawImage(shot.canvas, x, y, cellW, cellH);
            ctx.fillStyle = '#eee';
            ctx.font = `${label}px sans-serif`;
            ctx.textBaseline = 'top';
            ctx.fillText(formatTime(shot.time / 1e6), x, y + cellH + gap / 2);
            job.progress(i + 1, count, `Picture ${i + 1} of ${count}`);
        }
        return canvas;
    }

    /** Chunks of a RIFF WebP file: [fourcc, bytes]. */
    function webpChunks(bytes) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const out = [];
        for (let at = 12; at + 8 <= bytes.length;) {
            const id = String.fromCharCode(...bytes.subarray(at, at + 4));
            const size = view.getUint32(at + 4, true);
            out.push([id, bytes.subarray(at + 8, at + 8 + size)]);
            at += 8 + size + (size & 1);
        }
        return out;
    }
    function riffChunk(id, data) {
        const out = new Uint8Array(8 + data.length + (data.length & 1));
        out.set([...id].map(c => c.charCodeAt(0)), 0);
        new DataView(out.buffer).setUint32(4, data.length, true);
        out.set(data, 8);
        return out;
    }
    const le24 = v => [v & 255, (v >> 8) & 255, (v >> 16) & 255];

    /**
     * An animated GIF or WebP from part of a video. opts: range ({ start, end } in microseconds), fps, width, format
     * ('gif' or 'webp'), loops (0 = forever).
     */
    async function makeAnimation(source, opts, job) {
        const track = source.video;
        const { range, format } = opts;
        // Never more frames a second than the video has, so it plays at the right speed.
        const fps = Math.min(opts.fps, Math.max(1, Math.round(track.fps || opts.fps)));
        const shownW = track.shownWidth, shownH = track.shownHeight;
        const width = Math.min(opts.width || shownW, shownW);
        const height = Math.max(1, Math.round(width * shownH / shownW));
        const draw = placer({ width, height, turn: track.rotation || 0 }, track.codedWidth, track.codedHeight);
        const step = 1e6 / fps;
        const total = Math.max(1, Math.round((range.end - range.start) / step));
        let next = range.start, made = 0;
        const parts = [];
        const webpFrames = [];
        if (format === 'gif') await webui.worker.gif_begin(width, height, opts.loops || 0);
        await decodeVideo(source, job, { range, keep: pts => pts >= range.start - 1 && pts < range.end }, async frame => {
            // Frames are taken at the animation's own rate, evenly spaced: the frame showing at each step.
            if (frame.timestamp + (frame.duration || 1e6 / (track.fps || 30)) / 2 < next) return frame.close();
            while (next <= frame.timestamp) next += step;
            const canvas = draw(frame);
            frame.close();
            const at = made++;
            const delayCs = Math.round((at + 1) * 100 / fps) - Math.round(at * 100 / fps);
            if (format === 'gif') {
                const rgba = canvas.getContext('2d').getImageData(0, 0, width, height).data;
                parts.push(await webui.worker.gif_add(new Uint8Array(rgba.buffer), delayCs));
            } else {
                const blob = await canvasImage(canvas, 'image/webp', 0.82);
                webpFrames.push({ chunks: webpChunks(new Uint8Array(await blob.arrayBuffer())), ms: delayCs * 10 });
            }
            job.progress(made, total, `Frame ${made} of ${total}`);
        });
        if (!made) throw 'There are no video frames in the chosen part of the video.';
        if (format === 'gif') {
            parts.push(await webui.worker.gif_finish());
            return new Blob(parts, { type: 'image/gif' });
        }
        // Animated WebP: VP8X with the animation flag, ANIM, then an ANMF chunk for each frame.
        const vp8x = new Uint8Array([0x02, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)]);
        const loops = opts.loops || 0;
        const anim = new Uint8Array([0, 0, 0, 0, loops & 255, loops >> 8]);
        const body = [riffChunk('VP8X', vp8x), riffChunk('ANIM', anim)];
        for (const f of webpFrames) {
            const image = f.chunks.filter(([id]) => id === 'VP8 ' || id === 'VP8L' || id === 'ALPH').map(([id, data]) => riffChunk(id, data));
            const size = image.reduce((n, c) => n + c.length, 0);
            const payload = new Uint8Array(16 + size);
            payload.set([0, 0, 0, 0, 0, 0, ...le24(width - 1), ...le24(height - 1), ...le24(Math.max(1, f.ms)), 0x02], 0);
            let at = 16;
            for (const c of image) { payload.set(c, at); at += c.length; }
            body.push(riffChunk('ANMF', payload));
        }
        const length = 4 + body.reduce((n, c) => n + c.length, 0);
        const header = new Uint8Array(12);
        header.set([...'RIFF'].map(c => c.charCodeAt(0)), 0);
        new DataView(header.buffer).setUint32(4, length, true);
        header.set([...'WEBP'].map(c => c.charCodeAt(0)), 8);
        return new Blob([header, ...body], { type: 'image/webp' });
    }

    /** Read a GIF's size, loop count, and frame delays. */
    async function readGif(file) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.length < 6 || String.fromCharCode(...bytes.subarray(0, 3)) !== 'GIF') throw 'This is not a GIF file. Choose an animated GIF.';
        const info = JSON.parse(await webui.worker.gif_open(bytes));
        // Browsers show a delay under 2 hundredths of a second as a tenth of a second, so the video matches them.
        info.delays = info.delays.map(d => d < 2 ? 10 : d);
        info.seconds = info.delays.reduce((a, b) => a + b, 0) / 100;
        return { file, bytes, ...info };
    }

    /**
     * A video from an animated GIF: H.264 (MP4) or VP9 (WebM), played `loops` times, with transparent parts on
     * `background`.
     */
    async function gifToVideo(gif, { format, loops = 1, background = '#ffffff' }, job) {
        if (typeof VideoEncoder === 'undefined') throw noCodecs('re-encode video');
        const width = even(gif.width), height = even(gif.height);
        const frameCount = gif.delays.length;
        const fps = Math.min(60, frameCount / Math.max(0.01, gif.seconds));
        const encodeAs = format === 'webm' ? 'vp9' : 'h264';
        const config = await videoConfig(encodeAs, width, height, fps, 0, Math.max(300e3, width * height * fps * 0.15));
        if (!config) throw `This browser can't encode ${encodeAs === 'vp9' ? 'VP9' : 'H.264'} video at ${width} × ${height}.`;
        const store = new FrameStore();
        const list = [];
        let description = null, firstKey = null, failure = null;
        const encoder = new VideoEncoder({
            output: (chunk, meta) => {
                if (meta && meta.decoderConfig && meta.decoderConfig.description) description = new Uint8Array(meta.decoderConfig.description);
                const data = new Uint8Array(chunk.byteLength);
                chunk.copyTo(data);
                if (!firstKey && chunk.type === 'key') firstKey = data;
                list.push(store.add(data), data.length, chunk.timestamp, 0, chunk.duration || 0, chunk.type === 'key' ? 1 : 0);
            },
            error: e => { failure = failure || e; },
        });
        encoder.configure(config);
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext('2d');
        const picture = new OffscreenCanvas(gif.width, gif.height);
        const pictureCtx = picture.getContext('2d');
        let time = 0, made = 0;
        const gop = Math.max(1, Math.round(fps * 2));
        try {
            for (let loop = 0; loop < loops; loop++) {
                if (loop > 0) await webui.worker.gif_open(gif.bytes);
                for (let i = 0; i < frameCount; i++) {
                    if (failure || job.cancelled()) break;
                    const rgba = await webui.worker.gif_next();
                    pictureCtx.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), gif.width, gif.height), 0, 0);
                    ctx.fillStyle = background;
                    ctx.fillRect(0, 0, width, height);
                    ctx.drawImage(picture, 0, 0, width, height);
                    const duration = gif.delays[i] * 10000;
                    await room(encoder, 'encodeQueueSize');
                    const frame = new VideoFrame(canvas, { timestamp: time, duration });
                    encoder.encode(frame, { keyFrame: made % gop === 0 });
                    frame.close();
                    time += duration;
                    made++;
                    job.progress(made, frameCount * loops, `Frame ${made} of ${frameCount * loops}`);
                }
            }
            if (!failure && !job.cancelled()) await encoder.flush();
        } catch (ex) {
            failure = failure || ex;
        } finally {
            if (encoder.state !== 'closed') encoder.close();
        }
        if (failure) throw `The GIF could not be converted: ${failure.message || failure}`;
        if (job.cancelled()) throw cancelledError;
        if (description && encodeAs !== 'vp9') description = await webui.worker.h264_repair_avcc(description, firstKey || new Uint8Array());
        const track = {
            video: true,
            codec: config.codec,
            description: description || new Uint8Array(),
            width, height,
            displayWidth: width,
            displayHeight: height,
            rotation: 0,
            language: 'und',
            playSeconds: time / 1e6,
            frames: Float64Array.from(list),
            blob: store.finish(),
        };
        return buildFile({ file: track.blob }, [track], format);
    }

    // ---------------------------------------------------------------- Sizing

    /**
     * Settings that make a file of about `bytes`: bitrates for video and audio, and the largest short side and frame
     * rate that still look good at that bitrate. Null when even the smallest picture wouldn't fit.
     */
    function sizeFor(source, bytes, { lengthUs = 0, audio = true } = {}) {
        const seconds = Math.max(0.1, (lengthUs || (source.seconds * 1e6)) / 1e6);
        // A little is kept back for the file's own headers.
        const total = (bytes * 8 * 0.97 - 20000) / seconds;
        const audioRate = audio && source.audio ? (total < 400e3 ? 48000 : total < 1.5e6 ? 96000 : 128000) : 0;
        const videoRate = total - audioRate;
        const video = source.video;
        if (!video) return audioRate > 0 ? { audioRate: Math.min(audioRate, Math.max(24000, total)), videoRate: 0, height: 0, fps: 0 } : null;
        if (videoRate < 40e3) return null;
        const short = Math.min(video.codedWidth, video.codedHeight);
        const aspect = Math.max(video.codedWidth, video.codedHeight) / short;
        const sourceFps = Math.min(60, video.fps || 30);
        // H.264 looks good from about 0.06 bits a pixel; below 2 Mbit/s, 30 frames a second leaves more for each.
        const fps = videoRate < 2e6 ? Math.min(30, sourceFps) : sourceFps;
        const heights = [short, ...HEIGHTS.filter(h => h < short)];
        const height = heights.find(h => videoRate / (h * h * aspect * fps) >= 0.06) || 144;
        return { videoRate, audioRate, height: height === short ? 0 : Math.min(height, short), fps: fps < sourceFps - 0.5 ? fps : 0 };
    }

    window.ApTulVideo = {
        FIELDS, HEIGHTS, FORMATS, HOLDS, cancelledError,
        family, codecName, formatBytes, formatTime, formatClock, parseClock, channelName, even,
        readVideo, framesOf, keyFrameBefore, trackEnd,
        convert, buildFile, grabFrames, mergeVideos, sameTracks, clipLength, contactSheet, canvasImage, makeAnimation, readGif, gifToVideo, decodeAudioFile, sizeFor,
        // For tests of the parts.
        Loudness, Stretch, placer,
    };
})();

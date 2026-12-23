/*!
 * Ap Tul Subtitles
 * Read and write SRT, WebVTT, and ASS subtitles, read subtitle tracks from videos, and draw captions on pictures.
 * Authored by Erik Gassler - Stoic Dreams
 * Copyright © 2026 Stoic Dreams - https://www.stoicdreams.com
 * Licensed under the MIT license or the Apache License 2.0, at your option - https://github.com/StoicDreams/ApTul#license
 */
"use strict";
(() => {
    /*
     * window.ApTulSubtitles, preloaded by app-subtitle-converter and app-video-converter ('app:subtitles').
     *
     * Subtitles are lists of cues: { start, end } in seconds, and text, with lines split by \n. SRT and VTT keep
     * their simple tags (<i>, <b>, <u>) in the text; drawing leaves them out.
     */
    if (window.ApTulSubtitles) return;

    /** Seconds from 01:02:03,456, 01:02:03.456, 02:03.456, or ASS's 1:02:03.45. NaN when it isn't a time. */
    function parseTime(text) {
        const m = /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?\s*$/.exec(text || '');
        if (!m) return NaN;
        const fraction = m[4] ? parseInt(m[4], 10) / 10 ** m[4].length : 0;
        return (parseInt(m[1] || '0', 10) * 3600) + parseInt(m[2], 10) * 60 + parseInt(m[3], 10) + fraction;
    }
    /** A time as SRT (00:01:02,345) or VTT (00:01:02.345) writes it. */
    function formatTime(seconds, separator) {
        const ms = Math.max(0, Math.round(seconds * 1000));
        const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
        const pad = (v, n = 2) => `${v}`.padStart(n, '0');
        return `${pad(h)}:${pad(m)}:${pad(s)}${separator}${pad(ms % 1000, 3)}`;
    }

    /** The blocks of a subtitle file: runs of lines with blank lines between. */
    const blocks = text => text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(b => b.split('\n').filter(line => line.trim())).filter(b => b.length);

    /** Cues from SRT or WebVTT: each block's time line, then its text. */
    function parseTimed(text) {
        const cues = [];
        for (const block of blocks(text)) {
            const at = block.findIndex(line => line.includes('-->'));
            if (at < 0) continue;
            const [from, rest] = block[at].split('-->');
            const start = parseTime(from), end = parseTime((rest || '').trim().split(/\s+/)[0]);
            if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
            const lines = block.slice(at + 1);
            if (!lines.length) continue;
            cues.push({ start, end, text: lines.join('\n').trim() });
        }
        return cues;
    }
    /** The text of an ASS or SSA event, without its override tags. */
    const assText = text => text.replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ').trim();
    /** Cues from an ASS or SSA file's Dialogue lines, using the [Events] Format line to find the times and text. */
    function parseAss(text) {
        const cues = [];
        let format = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];
        for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
            const m = /^(Format|Dialogue):\s*(.*)$/.exec(line.trim());
            if (!m) continue;
            if (m[1] === 'Format') { format = m[2].split(',').map(s => s.trim()); continue; }
            const parts = m[2].split(',');
            const fields = parts.slice(0, format.length - 1).concat(parts.slice(format.length - 1).join(','));
            const value = name => fields[format.indexOf(name)] || '';
            const start = parseTime(value('Start')), end = parseTime(value('End'));
            const body = assText(value('Text'));
            if (Number.isFinite(start) && Number.isFinite(end) && body) cues.push({ start, end, text: body });
        }
        return cues.sort((a, b) => a.start - b.start);
    }
    /** What kind of subtitles a text holds: vtt, ass, or srt. */
    function detect(text) {
        const head = text.replace(/^﻿/, '').trimStart();
        if (head.startsWith('WEBVTT')) return 'vtt';
        if (/^\[Script Info\]/im.test(head) || /^Dialogue:/m.test(head)) return 'ass';
        return 'srt';
    }
    /** Read subtitles in any of the formats. Throws a message when there are none. */
    function parse(text) {
        const format = detect(text);
        const cues = format === 'ass' ? parseAss(text) : parseTimed(text);
        if (!cues.length) throw 'No subtitles were found. Choose an SRT, VTT, ASS, or SSA file.';
        return { format, cues };
    }

    function toSrt(cues) {
        return cues.map((c, i) => `${i + 1}\n${formatTime(c.start, ',')} --> ${formatTime(c.end, ',')}\n${c.text}`).join('\n\n') + '\n';
    }
    function toVtt(cues) {
        // A line that is only "-->" or blank would end the cue early, so blank lines inside a cue are dropped.
        return 'WEBVTT\n\n' + cues.map(c => `${formatTime(c.start, '.')} --> ${formatTime(c.end, '.')}\n${c.text.split('\n').filter(l => l.trim()).join('\n')}`).join('\n\n') + '\n';
    }
    /** Move every cue by `seconds` (earlier when negative); cues moved wholly before zero are left out. */
    function shift(cues, seconds) {
        return cues.map(c => ({ ...c, start: Math.max(0, c.start + seconds), end: c.end + seconds })).filter(c => c.end > 0);
    }

    // ---------------------------------------------------------------- Subtitle tracks in videos

    const MKV_TEXT = ['S_TEXT/UTF8', 'S_TEXT/WEBVTT', 'S_TEXT/ASS', 'S_TEXT/SSA', 'S_TEXT/ASCII'];
    const MP4_TEXT = ['tx3g', 'wvtt'];
    /** Whether a track from the engine's readers is subtitles this can read. */
    const readable = track => MKV_TEXT.includes(track.codec) || MP4_TEXT.includes(track.codec);
    /** Whether a track is subtitles of any kind. */
    const isSubtitles = track => track.kind === 'type 17' || ['text', 'sbtl', 'subt', 'clcp'].includes(track.kind) || readable(track);
    /** A track's name for a list: its language and format. */
    function trackName(track, n) {
        const lang = track.language && track.language !== 'und' ? track.language : '';
        const kind = { 'S_TEXT/UTF8': 'SRT', 'S_TEXT/WEBVTT': 'WebVTT', 'S_TEXT/ASS': 'ASS', 'S_TEXT/SSA': 'SSA', 'S_TEXT/ASCII': 'text', tx3g: 'MP4 text', wvtt: 'WebVTT' }[track.codec] || track.codec || 'unknown';
        return `Track ${n}${lang ? ` (${lang})` : ''}: ${kind}${readable(track) ? '' : ', pictures, which can\'t be read as text'}`;
    }

    const utf8 = new TextDecoder('utf-8');
    /** The text of one MP4 timed-text (tx3g) sample: a 16-bit length, then UTF-8 (or UTF-16 after a BOM). */
    function tx3gText(bytes) {
        if (bytes.length < 2) return '';
        const n = (bytes[0] << 8) | bytes[1];
        const body = bytes.subarray(2, 2 + n);
        if (body[0] === 0xfe && body[1] === 0xff) return new TextDecoder('utf-16be').decode(body.subarray(2));
        return utf8.decode(body);
    }
    /** The cue texts in one MP4 WebVTT (wvtt) sample: each vttc box's payl box. */
    function wvttTexts(bytes) {
        const out = [];
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const boxes = (from, to) => {
            const list = [];
            for (let at = from; at + 8 <= to;) {
                const size = view.getUint32(at);
                if (size < 8) break;
                list.push({ type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), from: at + 8, to: Math.min(to, at + size) });
                at += size;
            }
            return list;
        };
        for (const box of boxes(0, bytes.length)) {
            if (box.type !== 'vttc') continue;
            const payload = boxes(box.from, box.to).find(b => b.type === 'payl');
            if (payload) out.push(utf8.decode(bytes.subarray(payload.from, payload.to)));
        }
        return out;
    }
    /** Cues from a subtitle track of a video read by the engine (window.ApTulVideo). */
    async function fromTrack(source, track) {
        const V = window.ApTulVideo;
        const frames = await V.framesOf(source, track);
        const blob = track.blob || source.file;
        const cues = [];
        for (let i = 0; i < frames.length; i += 6) {
            const bytes = new Uint8Array(await blob.slice(frames[i], frames[i] + frames[i + 1]).arrayBuffer());
            const start = frames[i + 2] / 1e6, end = (frames[i + 2] + frames[i + 4]) / 1e6;
            let texts;
            if (track.codec === 'tx3g') texts = [tx3gText(bytes)];
            else if (track.codec === 'wvtt') texts = wvttTexts(bytes);
            else if (track.codec === 'S_TEXT/ASS' || track.codec === 'S_TEXT/SSA') {
                // Matroska keeps ASS events without their times: ReadOrder, Layer, Style, Name, MarginL, MarginR,
                // MarginV, Effect, Text.
                texts = [assText(utf8.decode(bytes).split(',').slice(8).join(','))];
            } else texts = [utf8.decode(bytes)];
            for (const text of texts) {
                const clean = text.replace(/\r\n?/g, '\n').trim();
                if (clean && end > start) cues.push({ start, end, text: clean });
            }
        }
        if (!cues.length) throw 'This subtitle track is empty.';
        return cues.sort((a, b) => a.start - b.start);
    }

    // ---------------------------------------------------------------- Drawing

    /** Lines of `text` that fit in `width` at the context's font, breaking between words. */
    function wrap(ctx, text, width) {
        const out = [];
        for (const line of text.split('\n')) {
            let current = '';
            for (const word of line.split(/\s+/).filter(Boolean)) {
                const next = current ? `${current} ${word}` : word;
                if (current && ctx.measureText(next).width > width) {
                    out.push(current);
                    current = word;
                } else current = next;
            }
            if (current) out.push(current);
        }
        return out;
    }
    /**
     * Draw the cues showing at `seconds` onto a picture `width` × `height`. style: size ('small', 'medium', or
     * 'large'), place ('bottom' or 'top'), and look ('outline': white with a black edge; 'box': white on a dark box).
     */
    function draw(ctx, cues, seconds, width, height, style = {}) {
        const showing = cues.filter(c => seconds >= c.start && seconds < c.end);
        if (!showing.length) return;
        // Sized by the picture's short side, so captions look the same on wide and upright videos.
        const scale = { small: 0.045, medium: 0.055, large: 0.07 }[style.size || 'medium'] || 0.055;
        const fontSize = Math.max(10, Math.round(Math.min(width, height) * scale));
        ctx.save();
        ctx.font = `600 ${fontSize}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const lines = showing.flatMap(c => wrap(ctx, c.text.replace(/<[^>]+>/g, ''), width * 0.9));
        const lineHeight = fontSize * 1.25;
        const margin = height * 0.06;
        const top = style.place === 'top' ? margin + lineHeight / 2 : height - margin - (lines.length - 0.5) * lineHeight;
        lines.forEach((line, i) => {
            const y = top + i * lineHeight;
            if (style.look === 'box') {
                const w = ctx.measureText(line).width + fontSize * 0.6;
                ctx.fillStyle = 'rgba(0,0,0,0.75)';
                ctx.fillRect(width / 2 - w / 2, y - lineHeight / 2, w, lineHeight);
            } else {
                ctx.lineJoin = 'round';
                ctx.lineWidth = Math.max(2, fontSize / 7);
                ctx.strokeStyle = '#000';
                ctx.strokeText(line, width / 2, y);
            }
            ctx.fillStyle = '#fff';
            ctx.fillText(line, width / 2, y);
        });
        ctx.restore();
    }

    window.ApTulSubtitles = { parse, detect, parseTime, formatTime, toSrt, toVtt, shift, isSubtitles, readable, trackName, fromTrack, draw };
})();

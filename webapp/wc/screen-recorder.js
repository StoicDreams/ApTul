/*!
 * Ap Tul Screen Recorder
 * Record the screen, a window, or a tab, with its sound and the microphone, in the browser.
 * Authored by Erik Gassler - Stoic Dreams
 * Copyright © 2026 Stoic Dreams - https://www.stoicdreams.com
 * Licensed under the MIT license - https://github.com/StoicDreams/MyFiCDN/blob/main/LICENSE
 */
"use strict"
{
    /*
     * <app-screen-recorder></app-screen-recorder>
     *
     * The browser's own screen capture (getDisplayMedia) and recorder (MediaRecorder) make the recording; the screen's
     * sound and the microphone are mixed with Web Audio. Browsers record files meant for streaming, with no length
     * or index, so the recording is then rewritten by the video engine (video-engine.js) into a normal MP4 or WebM that
     * seeks everywhere: copied where the chosen format can hold what the browser recorded, re-encoded otherwise.
     * Nothing is uploaded.
     */
    /** What to record as, for each format, best first. */
    const TYPES = {
        mp4: ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,opus', 'video/mp4', 'video/webm;codecs=h264,opus', 'video/webm;codecs=vp9,opus', 'video/webm'],
        webm: ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'],
    };
    function loaded() {
        if (window.ApTulVideo) return Promise.resolve(window.ApTulVideo);
        const script = [...document.scripts].find(el => /\/video-engine(\.min)?\.js/.test(el.src));
        if (!script) return Promise.reject('The video tools did not load. Reload the page to try again.');
        return new Promise((resolve, reject) => {
            script.addEventListener('load', () => resolve(window.ApTulVideo));
            script.addEventListener('error', () => reject('The video tools did not load. Reload the page to try again.'));
        });
    }
    const clock = ms => {
        const s = Math.floor(ms / 1000);
        return `${Math.floor(s / 60)}:${`${s % 60}`.padStart(2, '0')}`;
    };

    webui.define('app-screen-recorder', {
        preload: 'app:video-engine',
        constructor() {
            const t = this;
            const q = selector => t.template.querySelector(selector);
            t._format = q('select.format');
            t._fps = q('select.fps');
            t._screenSound = q('input.screen-sound');
            t._mic = q('input.mic');
            t._start = q('button.start');
            t._stop = q('button.stop');
            t._state = q('.state');
            t._timer = q('.timer');
            t._status = q('.status');
            t._live = q('video.live');
            t._result = q('.result');
            t._resultText = q('.result-text');
            t._preview = q('video.output');
            t._name = q('input.name');
            t._download = q('button.download');
            for (const el of [t._format, t._fps, t._screenSound, t._mic]) el.addEventListener('change', ev => ev.stopPropagation());
            t._name.addEventListener('input', ev => ev.stopPropagation());
            t._start.addEventListener('click', () => t.start());
            t._stop.addEventListener('click', () => t.stop());
            t._download.addEventListener('click', () => t.download());
        },
        disconnected() {
            this._release();
            if (this._outputUrl) URL.revokeObjectURL(this._outputUrl);
        },
        _setStatus(text, theme = 'info') {
            const t = this;
            t._status.textContent = text || '';
            t._status.dataset.theme = theme;
            t._status.hidden = !text;
        },
        /** Stop every capture and the sound mixer. */
        _release() {
            const t = this;
            clearInterval(t._ticker);
            for (const stream of t._streams || []) for (const track of stream.getTracks()) track.stop();
            t._streams = [];
            if (t._audioContext) t._audioContext.close().catch(() => { });
            t._audioContext = null;
            t._live.srcObject = null;
        },
        /** Ask which screen, window, or tab to record, then record it. */
        async start() {
            const t = this;
            if (t._recorder) return;
            t._setStatus('');
            t._result.hidden = true;
            const media = navigator.mediaDevices;
            if (!media || !media.getDisplayMedia || typeof MediaRecorder === 'undefined') {
                return t._setStatus(window.isSecureContext
                    ? 'This browser can\'t record the screen. Try Chrome, Edge, or Firefox on a computer.'
                    : 'Browsers only record the screen on secure pages, and this page was opened over plain http. Open it at an https address to record.', 'danger');
            }
            const fps = parseInt(t._fps.value);
            t._streams = [];
            let screen;
            try {
                screen = await media.getDisplayMedia({ video: { frameRate: { ideal: fps, max: fps } }, audio: t._screenSound.checked });
            } catch (ex) {
                return t._setStatus(ex && ex.name === 'NotAllowedError' ? 'Recording was cancelled: no screen, window, or tab was chosen.' : `The screen could not be recorded: ${ex && ex.message ? ex.message : ex}`, ex && ex.name === 'NotAllowedError' ? 'info' : 'danger');
            }
            t._streams.push(screen);
            // The screen's sound and the microphone, mixed into one track.
            const sounds = [...screen.getAudioTracks()];
            if (t._mic.checked) {
                try {
                    const mic = await media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
                    t._streams.push(mic);
                    sounds.push(...mic.getAudioTracks());
                } catch (_) {
                    t._setStatus('The microphone could not be used, so only the screen is recorded.', 'info');
                }
            }
            const tracks = [...screen.getVideoTracks()];
            if (sounds.length) {
                const context = t._audioContext = new AudioContext();
                const mix = context.createMediaStreamDestination();
                for (const sound of sounds) context.createMediaStreamSource(new MediaStream([sound])).connect(mix);
                tracks.push(...mix.stream.getAudioTracks());
            }
            const stream = new MediaStream(tracks);
            const type = TYPES[t._format.value].find(x => MediaRecorder.isTypeSupported(x)) || '';
            const chunks = [];
            let recorder;
            try {
                recorder = new MediaRecorder(stream, { mimeType: type || undefined, videoBitsPerSecond: fps > 30 ? 12e6 : 8e6, audioBitsPerSecond: 160000 });
            } catch (ex) {
                t._release();
                return t._setStatus(`This browser can't record video: ${ex && ex.message ? ex.message : ex}`, 'danger');
            }
            t._recorder = recorder;
            t._recordedType = recorder.mimeType || type;
            recorder.addEventListener('dataavailable', ev => { if (ev.data && ev.data.size) chunks.push(ev.data); });
            recorder.addEventListener('stop', () => t._finish(chunks));
            // Choosing "Stop sharing" in the browser ends the recording too.
            screen.getVideoTracks()[0].addEventListener('ended', () => t.stop());
            t._live.srcObject = screen;
            t._live.hidden = false;
            recorder.start(1000);
            const began = performance.now();
            t._timer.textContent = '0:00';
            t._ticker = setInterval(() => { t._timer.textContent = clock(performance.now() - began); }, 250);
            t._state.textContent = 'Recording';
            t.setAttribute('recording', '');
            t._start.hidden = true;
            t._stop.hidden = false;
            for (const el of [t._format, t._fps, t._screenSound, t._mic]) el.disabled = true;
            t._stop.focus();
        },
        stop() {
            const t = this;
            if (t._recorder && t._recorder.state !== 'inactive') t._recorder.stop();
        },
        /** Rewrite the browser's recording as a normal file, then show it. */
        async _finish(chunks) {
            const t = this;
            const recorded = new Blob(chunks, { type: (t._recordedType || 'video/webm').split(';')[0] });
            t._recorder = null;
            t._release();
            t.removeAttribute('recording');
            t._live.hidden = true;
            t._start.hidden = false;
            t._stop.hidden = true;
            t._state.textContent = 'Preparing the video...';
            t._timer.textContent = '';
            try {
                if (!recorded.size) throw 'Nothing was recorded.';
                const V = await loaded();
                const format = t._format.value;
                const file = new File([recorded], `recording.${recorded.type.includes('mp4') ? 'mp4' : 'webm'}`, { type: recorded.type });
                const source = await V.readVideo(file);
                if (!source.video) throw 'The recording has no video.';
                const holds = (kind, track) => V.HOLDS[format][kind].includes(V.family(track.codecString));
                const plan = {
                    format,
                    video: holds('video', source.video) ? { action: 'copy' } : { action: 'encode', encodeAs: format === 'webm' ? 'vp9' : 'h264' },
                    audio: !source.audio ? null : holds('audio', source.audio) ? { action: 'copy' } : { action: 'encode', channels: Math.min(2, source.audio.channels || 2), encodeAs: format === 'webm' ? ['opus'] : ['mp4a.40.2', 'opus'] },
                };
                const notes = [];
                const job = { cancelled: () => false, progress: (done, total) => { t._state.textContent = `Preparing the video... ${Math.round(done / Math.max(1, total) * 100)}%`; }, notes };
                const blob = await V.convert(source, plan, job);
                t._show(blob, V, source, notes);
                t._state.textContent = '';
            } catch (ex) {
                t._state.textContent = '';
                t._setStatus(`The recording could not be saved: ${ex && ex.message ? ex.message : ex}`, 'danger');
            } finally {
                for (const el of [t._format, t._fps, t._screenSound, t._mic]) el.disabled = false;
            }
        },
        _show(blob, V, source, notes) {
            const t = this;
            t.output = blob;
            t._outputExt = V.FORMATS[t._format.value].ext;
            if (t._outputUrl) URL.revokeObjectURL(t._outputUrl);
            t._outputUrl = URL.createObjectURL(blob);
            t._preview.src = t._outputUrl;
            const video = source.video;
            const what = [V.formatTime(source.seconds), `${video.shownWidth} × ${video.shownHeight}`, V.codecName(video.codecString), source.audio ? 'with sound' : 'no sound', V.formatBytes(blob.size)];
            t._resultText.textContent = [`Recorded: ${what.join(' · ')}.`, ...notes].join(' ');
            const now = new Date();
            const pad = n => `${n}`.padStart(2, '0');
            t._name.value = `screen-recording-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
            t._result.hidden = false;
            t.dispatchEvent(new CustomEvent('recorded', { bubbles: true, detail: { size: blob.size } }));
        },
        download() {
            const t = this;
            if (!t.output) return;
            const base = `${t._name.value || ''}`.trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\.(mp4|webm)$/i, '') || 'screen-recording';
            const link = webui.create('a', { href: t._outputUrl, download: `${base}.${t._outputExt}` });
            document.body.appendChild(link);
            link.click();
            link.remove();
        },
        shadowTemplate: `
<div class="settings">
<label><span>Save as</span><select class="format"><option value="mp4">MP4</option><option value="webm">WebM</option></select></label>
<label><span>Frames a second</span><select class="fps"><option value="30">30</option><option value="60">60</option></select></label>
<label class="check"><input class="screen-sound" type="checkbox" checked><span>Record the screen's sound</span></label>
<label class="check"><input class="mic" type="checkbox"><span>Record the microphone</span></label>
</div>
<div class="controls">
<button type="button" class="start">Start Recording</button>
<button type="button" class="stop" hidden>Stop Recording</button>
<span class="state" aria-live="polite"></span>
<span class="timer" role="timer" aria-label="Time recorded"></span>
</div>
<p class="status" role="status" hidden></p>
<video class="live" muted autoplay playsinline hidden></video>
<div class="result" hidden>
<p class="result-text" aria-live="polite"></p>
<video class="output" controls preload="metadata"></video>
<div class="actions">
<label class="name-box"><span>File name</span><input class="name" type="text" spellcheck="false"></label>
<button type="button" class="download">Download</button>
</div>
</div>
<style type="text/css">
:host { display:flex; flex-direction:column; gap:var(--padding, 0.5rem); }
[hidden] { display:none !important; }
.settings, .controls, .actions { display:flex; flex-wrap:wrap; align-items:end; gap:var(--padding, 0.5rem) calc(var(--padding, 0.5rem) * 2); }
.controls { align-items:center; }
label { display:flex; flex-direction:column; gap:0.2rem; font-size:0.95em; }
label > span { font-weight:bold; }
label.check { flex-direction:row; align-items:center; gap:0.4rem; }
label.check > span { font-weight:normal; }
button { font:inherit; padding:0.45em 1.1em; border-radius:var(--corners, 3px); border:1px solid transparent; background-color:var(--color-button, #0b78ce); color:var(--color-button-offset, #fff); font-weight:bold; cursor:pointer; }
button.stop { background-color:var(--color-danger, #b00); color:var(--color-danger-offset, #fff); }
button:focus-visible, select:focus-visible, input:focus-visible, video:focus-visible { outline:var(--focus-outline, 2px solid currentColor); outline-offset:var(--focus-offset, 2px); }
.state { font-weight:bold; }
:host([recording]) .state::before { content:'●'; color:var(--color-danger, #d00); margin-right:0.3em; }
.timer { font-variant-numeric:tabular-nums; font-size:1.2em; }
.status { margin:0; padding:var(--padding, 0.5rem); border-radius:var(--corners, 3px); background-color:var(--color-info); color:var(--color-info-offset); }
.status[data-theme=danger] { background-color:var(--color-danger); color:var(--color-danger-offset); }
select, input[type=text] { font:inherit; color:inherit; background-color:color-mix(in srgb, currentColor 8%, transparent); border:1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius:var(--corners, 3px); padding:0.35em 0.5em; }
select option { color:#000; background-color:#fff; }
video { width:100%; max-height:28rem; background-color:#000; border-radius:var(--corners, 3px); }
.result { display:flex; flex-direction:column; gap:var(--padding, 0.5rem); }
.result-text { margin:0; }
.name-box { flex:0 1 18rem; }
/* The native look ignores the background on some systems, such as WebKitGTK, leaving light text on a light box. */
select { appearance:none; -webkit-appearance:none; cursor:pointer; background-image:linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%); background-position:right calc(0.5em + 5px) center, right 0.5em center; background-size:5px 5px; background-repeat:no-repeat; padding-right:calc(1em + 10px); }
select option, select optgroup { color:#000; background-color:#fff; }
</style>
`
    });
}

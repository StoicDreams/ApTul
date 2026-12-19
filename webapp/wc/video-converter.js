/*!
 * Ap Tul Video Tools
 * Convert, trim, turn, crop, speed up, compress, and fix the sound of videos, save frames and GIFs, and turn GIFs into
 * videos, in the browser.
 * Authored by Erik Gassler - Stoic Dreams
 * Copyright © 2026 Stoic Dreams - https://www.stoicdreams.com
 * Licensed under the MIT license - https://github.com/StoicDreams/MyFiCDN/blob/main/LICENSE
 */
"use strict"
{
    /*
     * <app-video-converter></app-video-converter>
     * <app-video-converter format="mp4"></app-video-converter>
     * <app-video-converter tool="trim"></app-video-converter>
     *
     * tool: convert (the default), trim, rotate, frames, compress, gif, gif-to-video, crop, speed, or audio. Each shows
     * only its own settings; the work is done by the video engine (video-engine.js, window.ApTulVideo).
     * format: the output format chosen when a video is opened, for pages such as MOV to MP4 (mp4, mov, webm, mkv,
     * m4a, weba, or wav).
     *
     * Every new video has its unnecessary metadata removed, as the converter always did.
     */
    const ACCEPT = '.mp4,.m4v,.mov,.qt,.webm,.mkv,.ts,.mts,.m2ts,video/mp4,video/quicktime,video/webm,video/x-matroska,video/mp2t';
    const TOOLS = ['convert', 'trim', 'rotate', 'frames', 'compress', 'gif', 'gif-to-video', 'crop', 'speed', 'audio', 'merge', 'extract-subtitles', 'burn-subtitles'];
    const FRAME_RATES = [60, 50, 30, 25, 24, 20, 15, 12, 10];
    /** Sizes a video can be upscaled to, by its short side. */
    const UPSCALE_HEIGHTS = [2160, 1440];
    const heightName = height => height === 2160 ? '4K, 2160p' : `${height}p`;
    /** What each tool adds to a file's name. */
    const SUFFIX = { trim: '-trimmed', rotate: '-rotated', compress: '-compressed', crop: '-cropped', speed: '', audio: '-new-audio', 'gif-to-video': '', merge: '-joined', 'burn-subtitles': '-subtitled', 'extract-subtitles': '' };
    const ASPECTS = { original: 0, '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:5': 4 / 5, '4:3': 4 / 3, '21:9': 21 / 9 };
    const V = () => window.ApTulVideo;
    /** A script the tool preloads, once it has run: the engine or the subtitle reader. */
    function loaded(global, name) {
        if (window[global]) return Promise.resolve(window[global]);
        const script = [...document.scripts].find(el => new RegExp(`/${name}(\\.min)?\\.js`).test(el.src));
        if (!script) return Promise.reject('The video tools did not load. Reload the page to try again.');
        return new Promise((resolve, reject) => {
            script.addEventListener('load', () => resolve(window[global]));
            script.addEventListener('error', () => reject('The video tools did not load. Reload the page to try again.'));
        });
    }
    const engine = () => Promise.all([loaded('ApTulVideo', 'video-engine'), loaded('ApTulSubtitles', 'subtitles')]);
    const Subs = () => window.ApTulSubtitles;
    // The formats, for showing which ones a tool offers before the engine has loaded.
    const V0 = { FORMATS: { mp4: {}, mov: {}, webm: {}, mkv: {}, m4a: { audioOnly: true }, weba: { audioOnly: true }, wav: { audioOnly: true } } };

    webui.define('app-video-converter', {
        preload: 'app:video-engine app:subtitles',
        attr: ['tool', 'format'],
        constructor() {
            const t = this;
            const q = selector => t.template.querySelector(selector);
            t._tool = 'convert';
            t._drop = q('.pick');
            t._file = q('input.video-file');
            t._fileButton = q('.file-button span');
            t._fileName = q('.file-name');
            t._status = q('.status');
            t._about = q('.about');
            t._summary = q('.summary');
            t._metadataBox = q('.metadata-box');
            t._metadata = q('.metadata');
            t._sourceVideo = q('video.source');
            t._previewBox = q('.preview-box');
            t._previewCanvas = q('canvas.preview');
            t._settings = q('.settings');
            t._format = q('select.format');
            t._resolution = q('select.resolution');
            t._fps = q('select.fps');
            t._audio = q('select.audio');
            t._start = q('input.start');
            t._end = q('input.end');
            t._cutMode = q('select.cut-mode');
            t._turn = q('select.turn');
            t._flip = q('select.flip');
            t._turnMethod = q('select.turn-method');
            t._frameTime = q('input.frame-time');
            t._frameClock = q('input.frame-clock');
            t._imageType = q('select.image-type');
            t._sheet = q('select.sheet');
            t._saveFrame = q('button.save-frame');
            t._makeSheet = q('button.make-sheet');
            t._target = q('select.target');
            t._targetMb = q('input.target-mb');
            t._gifFps = q('select.gif-fps');
            t._gifWidth = q('select.gif-width');
            t._gifFormat = q('select.gif-format');
            t._loops = q('select.loops');
            t._background = q('select.background');
            t._aspect = q('select.aspect');
            t._fill = q('select.fill');
            t._zoom = q('input.zoom');
            t._posX = q('input.pos-x');
            t._posY = q('input.pos-y');
            t._speed = q('select.speed');
            t._reverse = q('input.reverse');
            t._keepPitch = q('input.keep-pitch');
            t._smooth = q('input.smooth');
            t._volume = q('select.volume');
            t._loudness = q('select.loudness');
            t._soundtrack = q('select.soundtrack');
            t._musicFile = q('input.music-file');
            t._loopMusic = q('input.loop-music');
            t._clipList = q('ol.clips');
            t._subTrack = q('select.sub-track');
            t._subFormat = q('select.sub-format');
            t._burnSource = q('select.burn-source');
            t._subFile = q('input.sub-file');
            t._subSize = q('select.sub-size');
            t._subPlace = q('select.sub-place');
            t._subLook = q('select.sub-look');
            t._outputText = q('pre.output-text');
            t._plan = q('.plan');
            t._buttons = q('.buttons');
            t._convert = q('button.convert');
            t._cancel = q('button.cancel');
            t._progressBox = q('.progress');
            t._progress = q('progress');
            t._progressText = q('.progress-text');
            t._result = q('.result');
            t._resultText = q('.result-text');
            t._preview = q('video.output');
            t._image = q('img.output');
            t._name = q('input.name');
            t._download = q('button.download');
            t._file.addEventListener('change', ev => {
                ev.stopPropagation();
                if (t._file.files && t._file.files.length) t._tool === 'merge' ? t.addClips([...t._file.files]) : t.load(t._file.files[0]);
                t._file.value = '';
            });
            // Dropped files are handled here rather than by app-file-drop, which reads the whole file into memory.
            let depth = 0;
            t._drop.addEventListener('dragenter', ev => {
                if (!ev.dataTransfer || !ev.dataTransfer.types.includes('Files')) return;
                ev.preventDefault();
                if (depth++ === 0) t._drop.setAttribute('dragging', '');
            });
            t._drop.addEventListener('dragover', ev => {
                if (!ev.dataTransfer || !ev.dataTransfer.types.includes('Files')) return;
                ev.preventDefault();
                ev.dataTransfer.dropEffect = 'copy';
            });
            t._drop.addEventListener('dragleave', () => {
                if (depth > 0 && --depth === 0) t._drop.removeAttribute('dragging');
            });
            t._drop.addEventListener('drop', ev => {
                const files = ev.dataTransfer && ev.dataTransfer.files ? [...ev.dataTransfer.files] : [];
                if (!files.length) return;
                ev.preventDefault();
                depth = 0;
                t._drop.removeAttribute('dragging');
                t._tool === 'merge' ? t.addClips(files) : t.load(files[0]);
            });
            // The clip list's buttons: move a clip up or down, or take it out.
            t._clipList.addEventListener('click', ev => {
                const button = ev.target.closest('button[data-move]');
                if (!button || t._busy) return;
                const i = parseInt(button.dataset.index), move = button.dataset.move;
                const clips = t._clips;
                if (move === 'remove') clips.splice(i, 1);
                else {
                    const j = move === 'up' ? i - 1 : i + 1;
                    if (j < 0 || j >= clips.length) return;
                    [clips[i], clips[j]] = [clips[j], clips[i]];
                }
                t._showClips();
                const focus = t._clipList.querySelector(`button[data-index="${move === 'remove' ? Math.min(i, clips.length - 1) : move === 'up' ? i - 1 : i + 1}"][data-move="${move === 'remove' ? 'remove' : move}"]`);
                if (focus) focus.focus();
            });
            // Every setting re-describes the plan; settings that change the picture redraw the preview too.
            t._settings.addEventListener('change', ev => {
                ev.stopPropagation();
                if (ev.target === t._musicFile) return t._showPlan();
                if (ev.target === t._frameClock) {
                    const s = V().parseClock(t._frameClock.value);
                    if (Number.isFinite(s)) t._frameTime.value = `${s}`;
                }
                t._showPlan();
                t._updatePreview();
            });
            t._settings.addEventListener('input', ev => {
                ev.stopPropagation();
                if (ev.target.type === 'range') {
                    if (ev.target === t._frameTime) t._frameClock.value = V().formatClock(parseFloat(t._frameTime.value));
                    t._showPlan();
                    t._updatePreview();
                } else if ((ev.target.type === 'text' || ev.target.type === 'number') && ev.target !== t._frameClock) {
                    t._showPlan();
                }
            });
            for (const [selector, field] of [['button.use-start', '_start'], ['button.use-end', '_end']]) {
                q(selector).addEventListener('click', () => {
                    t[field].value = V().formatClock(t._sourceVideo.currentTime);
                    t._showPlan();
                });
            }
            t._sourceVideo.addEventListener('error', () => { t._sourceVideo.hidden = true; });
            t._convert.addEventListener('click', () => t.convert());
            t._saveFrame.addEventListener('click', () => t.saveFrame());
            t._makeSheet.addEventListener('click', () => t.makeSheet());
            t._cancel.addEventListener('click', () => { t._cancelled = true; });
            t._name.addEventListener('input', ev => ev.stopPropagation());
            t._download.addEventListener('click', () => t.download());
            t._applyTool();
        },
        attrChanged(property, value) {
            const t = this;
            if (property === 'tool') {
                t._tool = TOOLS.includes(value) ? value : 'convert';
                t._applyTool();
            }
        },
        disconnected() {
            this._cancelled = true;
            for (const url of [this._outputUrl, this._sourceUrl]) if (url) URL.revokeObjectURL(url);
        },
        /** Show only this tool's settings and wording. */
        _applyTool() {
            const t = this;
            const tool = t._tool;
            for (const el of t.shadowRoot ? t.shadowRoot.querySelectorAll('[data-tools]') : []) el.hidden = !el.dataset.tools.split(' ').includes(tool);
            for (const el of t.template.querySelectorAll('[data-tools]')) el.hidden = !el.dataset.tools.split(' ').includes(tool);
            const gif = tool === 'gif-to-video', merge = tool === 'merge';
            t._file.accept = gif ? '.gif,image/gif' : ACCEPT;
            t._file.multiple = merge;
            t._fileButton.textContent = gif ? 'Choose a GIF' : merge ? 'Add Videos' : 'Choose a Video';
            t._fileName.textContent = gif ? 'An animated GIF. Or drop one here.' : merge ? 'Two or more MP4, MOV, WebM, MKV, or MPEG-TS videos. Or drop them here.' : 'MP4, MOV, M4V, WebM, MKV, or MPEG-TS. Or drop one here.';
            t._metadataBox.hidden = gif || tool === 'frames' || merge || tool === 'extract-subtitles';
            // Pictures and GIFs aren't videos, so these tools offer only the formats that make sense for them.
            const allowed = { convert: null, trim: null, audio: null, compress: ['mp4', 'webm'], 'gif-to-video': ['mp4', 'webm'] }[tool];
            const videoOnly = ['rotate', 'crop', 'speed', 'merge', 'burn-subtitles'].includes(tool);
            for (const option of t._format.querySelectorAll('option')) {
                option.hidden = (allowed && !allowed.includes(option.value)) || (videoOnly && !!V0.FORMATS[option.value].audioOnly);
            }
            for (const group of t._format.querySelectorAll('optgroup')) group.hidden = [...group.querySelectorAll('option')].every(o => o.hidden);
            t._showChoices();
        },
        _setStatus(text, theme = 'info') {
            const t = this;
            t._status.textContent = text || '';
            t._status.dataset.theme = theme;
            t._status.hidden = !text;
        },
        _progressTo(done, total, label) {
            const t = this;
            t._progress.max = total || 1;
            t._progress.value = Math.min(done, total || 1);
            t._progressText.textContent = label || '';
        },
        _job() {
            const t = this;
            t._cancelled = false;
            t._notes = [];
            return { cancelled: () => !!t._cancelled, progress: (done, total, label) => t._progressTo(done, total, label), notes: t._notes };
        },
        /** Open a video (or, for GIF to Video, a GIF) and show what it holds. */
        async load(file) {
            const t = this;
            t._cancelled = true;
            t._source = null;
            t._gif = null;
            t._about.hidden = true;
            t._result.hidden = true;
            t._fileName.textContent = file.name;
            t._setStatus(t._tool === 'gif-to-video' ? 'Reading the GIF...' : 'Reading the video...');
            const run = t._run = (t._run || 0) + 1;
            try {
                await engine();
                if (t._tool === 'gif-to-video') {
                    const gif = await V().readGif(file);
                    if (run !== t._run) return;
                    t._gif = gif;
                    t._showGif();
                } else {
                    const source = await V().readVideo(file, () => run === t._run, text => t._setStatus(text));
                    if (run !== t._run || !source) return;
                    if (!['convert', 'audio', 'trim', 'extract-subtitles'].includes(t._tool) && !source.video) throw 'This file has no video to work with. Choose a video.';
                    t._source = source;
                    t._showSource();
                }
                t._setStatus('');
            } catch (ex) {
                if (run !== t._run) return;
                t._setStatus(`${ex && ex.message ? ex.message : ex}`, 'danger');
            }
        },
        /** Read videos to join, and add them to the end of the list. */
        async addClips(files) {
            const t = this;
            if (t._busy) return;
            t._clips = t._clips || [];
            t._result.hidden = true;
            const run = t._run = (t._run || 0) + 1;
            try {
                await engine();
                for (const [n, file] of files.entries()) {
                    t._setStatus(`Reading ${file.name}${files.length > 1 ? ` (${n + 1} of ${files.length})` : ''}...`);
                    const source = await V().readVideo(file, () => run === t._run, text => t._setStatus(text));
                    if (run !== t._run) return;
                    if (source) t._clips.push(source);
                }
                t._setStatus('');
            } catch (ex) {
                if (run === t._run) t._setStatus(`${ex && ex.message ? ex.message : ex}`, 'danger');
            }
            t._showClips();
        },
        /** List the clips to join, in order, with buttons to move and remove them. */
        _showClips() {
            const t = this;
            const v = V();
            const clips = t._clips || [];
            t._fileName.textContent = clips.length ? `${clips.length} video${clips.length === 1 ? '' : 's'} chosen. Add more, or drop them here.` : 'Two or more MP4, MOV, WebM, MKV, or MPEG-TS videos. Or drop them here.';
            const button = (i, move, text, label, disabled) => {
                const b = webui.create('button', { type: 'button', text, 'aria-label': label, title: label, 'data-move': move, 'data-index': `${i}` });
                b.disabled = !!disabled;
                return b;
            };
            t._clipList.replaceChildren(...clips.map((c, i) => {
                const what = [v.formatTime(c.seconds), c.video ? `${c.video.shownWidth} × ${c.video.shownHeight} ${v.codecName(c.video.codecString)}` : 'audio only', c.audio ? v.codecName(c.audio.codecString) : 'no audio'].join(' · ');
                const li = webui.create('li');
                li.append(webui.create('span', { class: 'clip-name', text: `${c.file.name}` }), webui.create('span', { class: 'clip-facts', text: what }),
                    button(i, 'up', '↑', `Move ${c.file.name} up`, i === 0), button(i, 'down', '↓', `Move ${c.file.name} down`, i === clips.length - 1), button(i, 'remove', '✕', `Remove ${c.file.name}`));
                return li;
            }));
            if (!clips.length) {
                t._about.hidden = true;
                return;
            }
            const seconds = clips.reduce((n, c) => n + c.seconds, 0), bytes = clips.reduce((n, c) => n + c.file.size, 0);
            t._summary.textContent = `${clips.length} video${clips.length === 1 ? '' : 's'} · ${v.formatTime(seconds)} in all · ${v.formatBytes(bytes)}`;
            if (t._format.value === '' || !t._format.value || t._format.selectedOptions[0].hidden) t._format.value = clips[0].format === 'webm' ? 'webm' : clips[0].format === 'mkv' ? 'mkv' : 'mp4';
            t._name.value = (clips[0].file.name.replace(/\.[^.]+$/, '') || 'video');
            t._about.hidden = false;
            t._showPlan();
        },
        _showGif() {
            const t = this;
            const g = t._gif;
            t._summary.textContent = [`GIF`, V().formatBytes(g.file.size), `${g.width} × ${g.height}`, `${g.delays.length} frames`, `${g.seconds.toFixed(1)} s`].join(' · ');
            t._format.value = ['mp4', 'webm'].includes(t.format) ? t.format : 'mp4';
            t._name.value = g.file.name.replace(/\.[^.]+$/, '') || 'animation';
            t._about.hidden = false;
            t._showPlan();
        },
        _showSource() {
            const t = this;
            const v = V();
            const { file, seconds, video, audio, metadata, format, label } = t._source;
            const facts = [label, v.formatBytes(file.size), v.formatTime(seconds)];
            if (t._source.skipped && t._source.skipped.length) facts.push(`left out: ${t._source.skipped.join('; ')}`);
            if (video) facts.push(`${video.shownWidth} × ${video.shownHeight} ${v.codecName(video.codecString)} video${video.rotation ? `, turned ${video.rotation}°` : ''}`);
            if (audio) facts.push(`${v.channelName(audio.channels)} ${v.codecName(audio.codecString)} audio, ${Math.round(audio.sampleRate)} Hz`);
            else facts.push('no audio');
            t._summary.textContent = facts.join(' · ');
            t._metadata.replaceChildren(...(metadata.length ? metadata : ['None found']).map(item => webui.create('li', { text: item })));
            const preset = v.FORMATS[t.format] ? t.format : null;
            let chosen = preset && !(v.FORMATS[preset].audioOnly && !audio) ? preset : format;
            if (t._format.querySelector(`option[value="${chosen}"]`).hidden) chosen = 'mp4';
            t._format.value = chosen;
            const short = video ? Math.min(video.codedWidth, video.codedHeight) : 0;
            const options = [webui.create('option', { value: '0', text: video ? `Original (${short}p)` : 'No video' })];
            for (const height of UPSCALE_HEIGHTS) {
                if (video && height > short) options.push(webui.create('option', { value: `${height}`, text: `${heightName(height)} (upscale)` }));
            }
            for (const height of v.HEIGHTS) {
                if (video && height < short) options.push(webui.create('option', { value: `${height}`, text: `${height}p` }));
            }
            t._resolution.replaceChildren(...options);
            t._resolution.disabled = !video;
            const fps = video ? video.fps : 0;
            const rates = [webui.create('option', { value: '0', text: video ? `Original (${Math.round(fps * 100) / 100} fps)` : 'No video' })];
            if (video && fps <= 60.5) rates.push(webui.create('option', { value: 'double', text: `Double (${Math.round(fps * 2)} fps)` }));
            for (const rate of FRAME_RATES) {
                if (video && rate < fps - 0.5) rates.push(webui.create('option', { value: `${rate}`, text: `${rate} fps` }));
            }
            t._fps.replaceChildren(...rates);
            t._fps.disabled = !video;
            for (const option of t._format.querySelectorAll('option')) {
                // Audio-only formats need audio. Video formats can hold audio alone too.
                option.disabled = !!v.FORMATS[option.value].audioOnly && !audio;
            }
            const audioOptions = [webui.create('option', { value: 'keep', text: audio ? `Original (${v.channelName(audio.channels)})` : 'No audio' })];
            if (audio) {
                if (audio.channels !== 2) audioOptions.push(webui.create('option', { value: '2', text: 'Stereo' }));
                if (audio.channels !== 1) audioOptions.push(webui.create('option', { value: '1', text: 'Mono' }));
                audioOptions.push(webui.create('option', { value: 'none', text: 'Remove audio' }));
            }
            t._audio.replaceChildren(...audioOptions);
            t._audio.disabled = !audio;
            for (const option of t._soundtrack.querySelectorAll('option')) option.disabled = option.value !== 'replace' && !audio;
            t._soundtrack.value = audio ? 'keep' : 'replace';
            // Times: the whole video to start with; a GIF starts with its first five seconds.
            t._start.value = v.formatClock(0);
            t._end.value = v.formatClock(t._tool === 'gif' ? Math.min(seconds, 5) : seconds);
            if (video) {
                t._frameTime.max = `${Math.max(0, seconds - 0.001)}`;
                t._frameTime.step = `${1 / Math.max(1, Math.round(video.fps || 30))}`;
                t._frameTime.value = '0';
                t._frameClock.value = v.formatClock(0);
                const widths = [240, 320, 480, 640, 800].filter(w => w < video.shownWidth);
                t._gifWidth.replaceChildren(...widths.map(w => webui.create('option', { value: `${w}`, text: `${w} pixels wide` })), webui.create('option', { value: '0', text: `Original (${video.shownWidth} wide)` }));
                t._gifWidth.value = widths.includes(480) ? '480' : widths.length ? `${widths[widths.length - 1]}` : '0';
                for (const option of t._gifFps.querySelectorAll('option')) option.disabled = parseInt(option.value) > Math.round(video.fps || 30);
                if (t._gifFps.selectedOptions[0] && t._gifFps.selectedOptions[0].disabled) t._gifFps.value = [...t._gifFps.options].reverse().find(o => !o.disabled).value;
            }
            // Subtitle tracks, for extracting or burning in.
            const subs = t._source.subtitles || [];
            t._subTrack.replaceChildren(...(subs.length ? subs.map((tr, n) => webui.create('option', { value: `${n}`, text: Subs().trackName(tr, n + 1) })) : [webui.create('option', { value: '', text: 'No subtitle tracks' })]));
            t._subTrack.disabled = !subs.length;
            t._burnSource.replaceChildren(webui.create('option', { value: 'file', text: 'From a subtitle file' }), ...subs.map((tr, n) => webui.create('option', { value: `${n}`, text: Subs().trackName(tr, n + 1) })));
            // A player for picking times, where this browser can play the file.
            if (t._sourceUrl) URL.revokeObjectURL(t._sourceUrl);
            t._sourceUrl = null;
            if (['trim', 'gif'].includes(t._tool)) {
                t._sourceUrl = URL.createObjectURL(file);
                t._sourceVideo.hidden = false;
                t._sourceVideo.src = t._sourceUrl;
            }
            t._name.value = file.name.replace(/\.[^.]+$/, '') || 'video';
            t._about.hidden = false;
            t._showPlan();
            t._updatePreview();
        },
        /** The chosen part of the video, in microseconds, or a message saying what is wrong with it. */
        _range() {
            const t = this;
            const v = V();
            const length = t._source.seconds;
            const start = v.parseClock(t._start.value), end = v.parseClock(t._end.value);
            if (!Number.isFinite(start) || !Number.isFinite(end)) return { error: 'Type the start and end as minutes and seconds, such as 1:05.5.' };
            if (start >= length) return { error: `The start is after the end of the video (${v.formatClock(length)}).` };
            if (end <= start) return { error: 'The end must come after the start.' };
            return { start: Math.round(start * 1e6), end: Math.round(Math.min(end, length) * 1e6) };
        },
        /** The new picture's geometry for Crop and for Rotate when it re-encodes: see placer in the engine. */
        _geometry() {
            const t = this;
            const video = t._source.video;
            const base = video.rotation || 0;
            if (t._tool === 'rotate') {
                const turn = (base + parseInt(t._turn.value)) % 360;
                const flip = t._flip.value;
                const [w, h] = turn % 180 ? [video.codedHeight, video.codedWidth] : [video.codedWidth, video.codedHeight];
                return { turn, flipH: flip === 'h', flipV: flip === 'v', width: V().even(w), height: V().even(h) };
            }
            const sw = video.shownWidth, sh = video.shownHeight;
            const fill = t._fill.value;
            const zoom = parseFloat(t._zoom.value) || 1;
            const aspect = ASPECTS[t._aspect.value] || sw / sh;
            // What part of the picture is kept: the biggest rectangle of the new shape (or, when fitting, the
            // picture's own shape), made smaller by the zoom, and moved by the position sliders.
            const shape = fill === 'crop' ? aspect : sw / sh;
            let cw = sw, ch = sw / shape;
            if (ch > sh) { ch = sh; cw = sh * shape; }
            cw /= zoom;
            ch /= zoom;
            const x = (sw - cw) * (parseFloat(t._posX.value) / 100), y = (sh - ch) * (parseFloat(t._posY.value) / 100);
            let width, height;
            if (fill === 'crop') {
                width = cw;
                height = ch;
            } else {
                // Fitted pictures keep the video's short side, so a 1920 × 1080 video becomes 1080 × 1920 when made
                // upright.
                const short = Math.min(sw, sh);
                [width, height] = aspect >= 1 ? [short * aspect, short] : [short, short / aspect];
            }
            return { turn: base, fill, crop: { x, y, w: cw, h: ch }, width: V().even(width), height: V().even(height) };
        },
        /**
         * What happens to each track for the chosen settings, and how to say so. Tracks whose settings stay the same,
         * and that the new format can hold, are copied without any loss.
         */
        _decide() {
            const t = this;
            const v = V();
            const tool = t._tool;
            if (tool === 'gif-to-video') {
                const g = t._gif;
                const format = t._format.value === 'webm' ? 'webm' : 'mp4';
                const loops = parseInt(t._loops.value) || 1;
                const text = `This will make a ${v.even(g.width)} × ${v.even(g.height)} ${format === 'webm' ? 'WebM (VP9)' : 'MP4 (H.264)'} video of the GIF${loops > 1 ? `, played ${loops} times` : ''}. Videos are usually far smaller than GIFs, and play everywhere.`;
                return { plan: { format, gif: { format, loops, background: t._background.value } }, button: 'Make Video', text };
            }
            if (tool === 'merge') return t._decideMerge();
            const s = t._source;
            const format = v.FORMATS[t._format.value] ? t._format.value : s.format;
            const audioOnly = !!v.FORMATS[format].audioOnly;
            // MP4 and MOV copy any track of another MP4 or MOV exactly, sample tables and all.
            const native = s.kind === 'mp4' && (format === 'mp4' || format === 'mov' || format === 'm4a');
            const holds = (kind, track) => native || v.HOLDS[format][kind].includes(v.family(track.codecString));
            const videoAs = format === 'webm' ? 'vp9' : 'h264';
            const audioAs = format === 'webm' || format === 'weba' ? ['opus'] : ['mp4a.40.2', 'opus'];
            const asName = kind => kind === 'vp9' ? 'VP9' : 'H.264';
            const plan = { format, audioOnly, video: null, audio: null };
            const steps = [];
            const reasons = [];
            const notes = [];
            let error = '';
            let button = 'Convert';
            // The audio, kept as it is where the format can hold it.
            const keepAudio = (extra = {}) => {
                if (!s.audio) return;
                if (format === 'wav') {
                    plan.audio = { action: 'pcm', channels: s.audio.channels, ...extra };
                    steps.push(`decode the audio to uncompressed WAV (${v.channelName(s.audio.channels)})`);
                } else if (Object.keys(extra).length) {
                    plan.audio = { action: 'encode', channels: Math.min(2, s.audio.channels || 2), encodeAs: audioAs, ...extra };
                } else if (!holds('audio', s.audio)) {
                    plan.audio = { action: 'encode', channels: Math.min(2, s.audio.channels || 2), encodeAs: audioAs };
                    steps.push(`re-encode the audio as ${audioAs[0] === 'opus' ? 'Opus' : 'AAC or Opus'}`);
                    reasons.push(`${v.FORMATS[format].label} can't hold ${v.codecName(s.audio.codecString)} audio`);
                } else plan.audio = { action: 'copy' };
            };
            const keepVideo = () => {
                if (!s.video || audioOnly) return;
                if (holds('video', s.video)) plan.video = { action: 'copy' };
                else {
                    plan.video = { action: 'encode', encodeAs: videoAs };
                    steps.push(`re-encode the video as ${asName(videoAs)}`);
                    reasons.push(`${v.FORMATS[format].label} can't hold ${v.codecName(s.video.codecString)} video`);
                }
            };
            switch (tool) {
                case 'convert': {
                    const height = s.video && !audioOnly ? parseInt(t._resolution.value) || 0 : 0;
                    const fps = s.video && !audioOnly ? parseFloat(t._fps.value) || 0 : 0;
                    const double = !!s.video && !audioOnly && t._fps.value === 'double';
                    const channels = !s.audio || t._audio.value === 'keep' ? 0 : t._audio.value === 'none' ? -1 : parseInt(t._audio.value);
                    if (s.video && !audioOnly) {
                        const upscale = height > Math.min(s.video.codedWidth, s.video.codedHeight);
                        if (height || fps || double) {
                            plan.video = { action: 'encode', height, fps, double, upscale, encodeAs: videoAs };
                            const at = [
                                height ? (upscale ? `${heightName(height)} (upscaled)` : `${height}p`) : '',
                                fps ? `${fps} fps` : double ? `${Math.round(s.video.fps * 2)} fps (twice the frames, made by motion interpolation)` : '',
                            ].filter(Boolean).join(' and ');
                            steps.push(`re-encode the video at ${at} (${asName(videoAs)})`);
                        } else keepVideo();
                    }
                    if (audioOnly) {
                        if (!s.audio) return { error: 'This video has no audio to save.' };
                        if (s.video) steps.push('leave out the video');
                    }
                    if (s.audio && channels >= 0) {
                        if (format === 'wav') {
                            plan.audio = { action: 'pcm', channels: channels || s.audio.channels };
                            steps.push(`decode the audio to uncompressed WAV (${v.channelName(plan.audio.channels)})`);
                        } else if (channels) {
                            plan.audio = { action: 'encode', channels, encodeAs: audioAs };
                            steps.push(`mix the audio to ${v.channelName(channels)}`);
                        } else keepAudio();
                    }
                    if (s.audio && !plan.audio && !audioOnly) steps.push('remove the audio');
                    break;
                }
                case 'trim': {
                    const range = t._range();
                    if (range.error) return { error: range.error };
                    plan.range = range;
                    const exact = t._cutMode.value === 'exact';
                    const length = v.formatClock((range.end - range.start) / 1e6);
                    if (s.video && !audioOnly) {
                        if (!exact && holds('video', s.video)) {
                            plan.video = { action: 'copy' };
                            plan.fast = true;
                            const key = v.keyFrameBefore(s, range.start);
                            const mp4 = ['mp4', 'mov'].includes(format);
                            steps.push(`keep ${v.formatClock(range.start / 1e6)} to ${v.formatClock(range.end / 1e6)} (${length}) without re-encoding`);
                            if (key < range.start - 1000 && !mp4) notes.push(`${v.FORMATS[format].label} has no way to start between key frames, so it will start at ${v.formatClock(key / 1e6)}, the key frame just before. Choose MP4 or MOV, or an exact cut, to start exactly there.`);
                            if (key < range.start - 1000 && mp4) notes.push(`The cut is copied from the key frame at ${v.formatClock(key / 1e6)} and starts playing exactly at ${v.formatClock(range.start / 1e6)}.`);
                        } else {
                            plan.video = { action: 'encode', encodeAs: videoAs };
                            steps.push(`keep ${v.formatClock(range.start / 1e6)} to ${v.formatClock(range.end / 1e6)} (${length}), re-encoding the video as ${asName(videoAs)} so it starts exactly there`);
                            if (!exact) reasons.push(`${v.FORMATS[format].label} can't hold ${v.codecName(s.video.codecString)} video`);
                        }
                    } else steps.push(`keep ${v.formatClock(range.start / 1e6)} to ${v.formatClock(range.end / 1e6)} (${length}) of the audio`);
                    if (audioOnly && !s.audio) return { error: 'This video has no audio to save.' };
                    keepAudio();
                    button = 'Trim';
                    break;
                }
                case 'rotate': {
                    const turn = parseInt(t._turn.value);
                    const flip = t._flip.value;
                    if (!turn && flip === 'none') return { error: 'Choose a way to turn or flip the video.' };
                    const lossless = t._turnMethod.value === 'lossless' && flip === 'none' && holds('video', s.video);
                    const what = [turn ? `turn the video ${turn === 90 ? '90° right' : turn === 180 ? 'upside down' : '90° left'}` : '', flip !== 'none' ? `flip it ${flip === 'h' ? 'left to right' : 'upside down'}` : ''].filter(Boolean).join(' and ');
                    if (lossless) {
                        plan.video = { action: 'copy', turn };
                        steps.push(`${what} by changing how players turn it, without re-encoding`);
                    } else {
                        plan.video = { action: 'encode', encodeAs: videoAs, geometry: t._geometry() };
                        steps.push(`${what}, re-encoding the video as ${asName(videoAs)}`);
                        if (flip !== 'none' && t._turnMethod.value === 'lossless') notes.push('Flipping changes the picture itself, so the video is re-encoded.');
                    }
                    keepAudio();
                    button = 'Rotate';
                    break;
                }
                case 'crop': {
                    const g = t._geometry();
                    plan.video = { action: 'encode', encodeAs: videoAs, geometry: g };
                    const fill = { crop: 'cropped to fill it', bars: 'fitted inside, with black bars', blur: 'fitted inside, over a blurred copy' }[g.fill];
                    steps.push(`make the picture ${g.width} × ${g.height}, ${fill}, re-encoding the video as ${asName(videoAs)}`);
                    keepAudio();
                    button = 'Crop';
                    break;
                }
                case 'speed': {
                    const speed = parseFloat(t._speed.value);
                    const reverse = t._reverse.checked;
                    if (speed === 1 && !reverse) return { error: 'Choose a new speed, or reverse the video.' };
                    const smooth = speed < 1 && t._smooth.checked;
                    plan.video = { action: 'encode', encodeAs: videoAs, speed, reverse, double: smooth };
                    const what = [speed !== 1 ? `play ${speed > 1 ? `${speed}× as fast` : `at ${speed}× speed`}` : '', reverse ? 'backwards' : ''].filter(Boolean).join(', ');
                    steps.push(`re-encode the video to ${what}${smooth ? ', with in-between frames made by motion interpolation for smooth slow motion' : ''}`);
                    if (s.audio) {
                        if (speed >= 0.25 && speed <= 4) {
                            keepAudio({ speed, reverse, keepPitch: t._keepPitch.checked });
                            if (format !== 'wav') steps.push(`change the audio to match${speed !== 1 ? (t._keepPitch.checked ? ', keeping its pitch' : ', changing its pitch') : ''}`);
                        } else {
                            notes.push(`Sound at ${speed}× speed isn't useful, so the audio is removed.`);
                            steps.push('remove the audio');
                        }
                    }
                    button = 'Change Speed';
                    break;
                }
                case 'audio': {
                    const gainDb = parseFloat(t._volume.value) || 0;
                    const normalize = parseFloat(t._loudness.value) || 0;
                    const soundtrack = t._soundtrack.value;
                    keepVideo();
                    if (soundtrack === 'remove') {
                        steps.push('remove the audio');
                    } else if (soundtrack === 'replace') {
                        const music = t._musicFile.files && t._musicFile.files[0];
                        if (!music) return { error: 'Choose an audio file for the new soundtrack.' };
                        plan.audio = { action: format === 'wav' ? 'pcm' : 'encode', channels: 2, encodeAs: audioAs, gainDb, normalize, music, loop: t._loopMusic.checked, fadeOut: true };
                        steps.push(`replace the audio with ${music.name}${t._loopMusic.checked ? ', repeated to fill the video' : ''}, faded out at the end`);
                    } else {
                        if (!s.audio) return { error: 'This video has no audio. Choose a new soundtrack for it.' };
                        if (!gainDb && !normalize) return { error: 'Choose a change to the volume or loudness.' };
                        keepAudio({ gainDb, normalize });
                        steps.push(normalize ? `bring the audio to ${normalize} LUFS${gainDb ? `, then ${gainDb > 0 ? 'up' : 'down'} ${Math.abs(gainDb)} dB` : ''}` : `turn the audio ${gainDb > 0 ? 'up' : 'down'} ${Math.abs(gainDb)} dB`);
                        steps.push(`re-encode it as ${format === 'wav' ? 'WAV' : audioAs[0] === 'opus' ? 'Opus' : 'AAC or Opus'}`);
                    }
                    if (plan.video && plan.video.action === 'copy') notes.push('The video is copied without any loss.');
                    button = 'Change Audio';
                    break;
                }
                case 'compress': {
                    const mb = t._target.value === 'custom' ? parseFloat(t._targetMb.value) : parseFloat(t._target.value);
                    if (!(mb > 0)) return { error: 'Type a size in MB.' };
                    const bytes = Math.round(mb * 1e6);
                    if (bytes >= s.file.size) return { error: `The video is already ${v.formatBytes(s.file.size)}, smaller than ${mb} MB.` };
                    const size = v.sizeFor(s, bytes);
                    if (!size) {
                        const least = Math.ceil((s.seconds * (40e3 + (s.audio ? 48000 : 0)) / 8 + 20000) / 1048576 * 10) / 10;
                        return { error: `This video is too long to fit in ${mb} MB and still be watchable. It needs at least ${least} MB.` };
                    }
                    plan.bytes = bytes;
                    plan.video = { action: 'encode', encodeAs: videoAs, height: size.height, fps: size.fps, bitrate: size.videoRate };
                    if (s.audio) plan.audio = { action: 'encode', channels: Math.min(2, s.audio.channels || 2), encodeAs: audioAs, bitrate: size.audioRate };
                    const short = Math.min(s.video.codedWidth, s.video.codedHeight);
                    steps.push(`re-encode the video at ${size.height || short}p${size.fps ? ` and ${size.fps} fps` : ''}, about ${Math.round(size.videoRate / 1000)} kbit/s (${asName(videoAs)})`);
                    if (s.audio) steps.push(`re-encode the audio at ${Math.round(size.audioRate / 1000)} kbit/s`);
                    notes.push(`The new file should be under ${mb} MB. If it comes out larger, it is made again, a little smaller.`);
                    button = 'Compress';
                    break;
                }
                case 'extract-subtitles': {
                    const track = (s.subtitles || [])[parseInt(t._subTrack.value)];
                    if (!track) return { error: 'This video has no subtitle tracks. Subtitles shown as part of the picture can\'t be taken out.' };
                    if (!Subs().readable(track)) return { error: 'This track holds subtitles as pictures (such as DVD or Blu-ray subtitles), which can\'t be saved as text.' };
                    const as = t._subFormat.value === 'vtt' ? 'WebVTT' : 'SRT';
                    return { plan: { extract: { track, format: t._subFormat.value } }, button: 'Extract Subtitles', text: `This will save the subtitles of ${Subs().trackName(track, parseInt(t._subTrack.value) + 1).replace(/^Track \d+/, 'this track').replace(/:.*$/, '')} as ${as}. The video isn't changed.` };
                }
                case 'burn-subtitles': {
                    const fromFile = t._burnSource.value === 'file';
                    const file = t._subFile.files && t._subFile.files[0];
                    if (fromFile && !file) return { error: 'Choose a subtitle file (SRT, VTT, ASS, or SSA) to burn into the video.' };
                    const track = fromFile ? null : (s.subtitles || [])[parseInt(t._burnSource.value)];
                    if (track && !Subs().readable(track)) return { error: 'This track holds subtitles as pictures, which can\'t be drawn again.' };
                    plan.video = { action: 'encode', encodeAs: videoAs };
                    plan.burn = { file, track, style: { size: t._subSize.value, place: t._subPlace.value, look: t._subLook.value } };
                    steps.push(`draw the subtitles ${fromFile ? `from ${file.name}` : 'of the chosen track'} into the picture, re-encoding the video as ${asName(videoAs)}`);
                    keepAudio();
                    button = 'Burn In Subtitles';
                    break;
                }
                case 'gif': {
                    const range = t._range();
                    if (range.error) return { error: range.error };
                    const seconds = (range.end - range.start) / 1e6;
                    const fps = parseInt(t._gifFps.value);
                    if (seconds * fps > 1500) return { error: `That's ${Math.round(seconds * fps)} frames. Choose a part of ${Math.floor(1500 / fps)} seconds or less, or fewer frames a second.` };
                    const width = parseInt(t._gifWidth.value) || s.video.shownWidth;
                    const height = Math.round(width * s.video.shownHeight / s.video.shownWidth);
                    const webp = t._gifFormat.value === 'webp';
                    plan.animation = { range, fps, width, format: webp ? 'webp' : 'gif', loops: 0 };
                    steps.push(`make a ${width} × ${height} animated ${webp ? 'WebP' : 'GIF'} of ${v.formatClock(range.start / 1e6)} to ${v.formatClock(range.end / 1e6)}, at ${fps} frames a second, without sound`);
                    button = webp ? 'Make WebP' : 'Make GIF';
                    return { plan, button, text: `This will ${steps.join(', ')}.` };
                }
                default:
                    return { error: '' };
            }
            if (plan.format !== s.format || s.kind === 'ts') steps.push(`save it as ${v.FORMATS[plan.format].label}`);
            if (error) return { error };
            if (tool === 'convert' && !steps.length) {
                return { plan, button: 'Remove Metadata', text: 'Only the metadata will be removed. The video and audio are copied as they are, without any loss.' };
            }
            const text = `This will ${steps.join(', ')}, and remove the metadata.${reasons.length ? ` ${reasons.join('. ')}.` : ''}${notes.length ? ` ${notes.join(' ')}` : ''} Anything not re-encoded is copied without any loss.`;
            return { plan, button, text };
        },
        /** What joining the chosen clips will do: copied when they all match, or re-encoded to the first one's size. */
        _decideMerge() {
            const t = this;
            const v = V();
            const clips = t._clips || [];
            if (clips.length < 2) return { error: 'Add at least two videos to join.' };
            const format = v.FORMATS[t._format.value] && !v.FORMATS[t._format.value].audioOnly ? t._format.value : 'mp4';
            const holds = (kind, track) => v.HOLDS[format][kind].includes(v.family(track.codecString));
            const videoAs = format === 'webm' ? 'vp9' : 'h264';
            const audioAs = format === 'webm' ? ['opus'] : ['mp4a.40.2', 'opus'];
            const first = clips.find(c => c.video);
            if (!first) return { error: 'None of these files has video. Choose videos to join.' };
            const plan = { format, merge: true };
            const steps = [], reasons = [];
            if (clips.every(c => c.video) && v.sameTracks(clips, 'video') && holds('video', first.video)) {
                plan.video = 'copy';
                steps.push('copying the video without re-encoding');
            } else {
                plan.video = 'encode';
                Object.assign(plan, { encodeAs: videoAs, width: v.even(first.video.shownWidth), height: v.even(first.video.shownHeight) });
                steps.push(`re-encoding the video as ${videoAs === 'vp9' ? 'VP9' : 'H.264'} at ${plan.width} × ${plan.height}, the first video's size`);
                reasons.push(clips.every(c => c.video) && v.sameTracks(clips, 'video') ? `${v.FORMATS[format].label} can't hold ${v.codecName(first.video.codecString)} video` : 'the videos differ in codec, size, or settings, so they can\'t be copied as one; videos of another shape get black bars');
            }
            const firstAudio = clips.find(c => c.audio);
            if (!firstAudio) plan.audio = null;
            else if (clips.every(c => c.audio) && v.sameTracks(clips, 'audio') && holds('audio', firstAudio.audio)) {
                plan.audio = 'copy';
                steps.push('copying the audio');
            } else {
                const channels = Math.min(2, Math.max(...clips.filter(c => c.audio).map(c => c.audio.channels || 2)));
                plan.audio = { encodeAs: audioAs, channels, sampleRate: format === 'webm' ? 48000 : Math.round(firstAudio.audio.sampleRate) };
                steps.push(`re-encoding the audio${clips.some(c => !c.audio) ? ', silent where a video has none' : ''}`);
            }
            const seconds = clips.reduce((n, c) => n + c.seconds, 0);
            const text = `This will join ${clips.length} videos (${v.formatTime(seconds)} in all) in this order, ${steps.join(', ')}, save it as ${v.FORMATS[format].label}, and remove the metadata.${reasons.length ? ` Why: ${reasons.join('; ')}.` : ''}`;
            return { plan, button: 'Join Videos', text };
        },
        /** Settings that only matter for one choice show only with it. */
        _showChoices() {
            const t = this;
            const on = (el, show) => { el.closest('label').hidden = !show || !el.closest('label').dataset.tools.split(' ').includes(t._tool); };
            on(t._musicFile, t._soundtrack.value === 'replace');
            on(t._loopMusic, t._soundtrack.value === 'replace');
            on(t._targetMb, t._target.value === 'custom');
            on(t._smooth, parseFloat(t._speed.value) < 1);
            on(t._keepPitch, !t._source || !!t._source.audio);
            on(t._subFile, t._burnSource.value === 'file');
        },
        _showPlan() {
            const t = this;
            t._showChoices();
            if (!t._source && !t._gif && !(t._clips && t._clips.length)) return;
            if (t._tool === 'frames') {
                t._plan.textContent = 'Pick a moment with the slider or type its time, then save that frame, or a contact sheet of pictures from all through the video.';
                return;
            }
            const decided = t._decide();
            t._decided = decided;
            t._plan.textContent = decided.error || decided.text;
            t._convert.disabled = !!decided.error;
            if (decided.button) t._convert.textContent = decided.button;
        },
        /** Redraw the picture preview: the chosen frame (Frames), or the new picture's shape (Crop). */
        async _updatePreview() {
            const t = this;
            const crop = t._tool === 'crop', frames = t._tool === 'frames';
            t._previewBox.hidden = !(crop || frames) || !t._source || !t._source.video;
            if (t._previewBox.hidden) return;
            const v = V();
            const time = frames ? Math.round(parseFloat(t._frameTime.value) * 1e6) : Math.round(t._source.seconds * 5e5);
            // One preview at a time; the latest request wins.
            const ask = t._previewAsk = (t._previewAsk || 0) + 1;
            await t._previewBusy;
            if (ask !== t._previewAsk) return;
            t._previewBusy = (async () => {
                try {
                    if (!t._shot || t._shot.time !== time) {
                        const [shot] = await v.grabFrames(t._source, [time], { cancelled: () => ask !== t._previewAsk, progress() { }, notes: [] }, { maxSide: 960 });
                        t._shot = { time, canvas: shot.canvas, at: shot.time };
                    }
                    if (ask !== t._previewAsk) return;
                    const shot = t._shot.canvas;
                    let picture = shot;
                    if (crop) {
                        const g = t._geometry();
                        const s = shot.width / t._source.video.shownWidth;
                        const size = Math.min(1, 720 / Math.max(g.width, g.height));
                        picture = v.placer({ ...g, turn: 0, width: Math.max(2, Math.round(g.width * size)), height: Math.max(2, Math.round(g.height * size)), crop: { x: g.crop.x * s, y: g.crop.y * s, w: g.crop.w * s, h: g.crop.h * s } }, shot.width, shot.height)(shot);
                    }
                    const c = t._previewCanvas;
                    c.width = picture.width;
                    c.height = picture.height;
                    c.getContext('2d').drawImage(picture, 0, 0);
                    if (frames) t._frameClock.value = v.formatClock(t._shot.at / 1e6);
                } catch (ex) {
                    if (ask === t._previewAsk && ex !== v.cancelledError) t._setStatus(`${ex && ex.message ? ex.message : ex}`, 'danger');
                }
            })();
            await t._previewBusy;
        },
        async _work(label, task) {
            const t = this;
            if (t._busy) return;
            t._busy = true;
            const job = t._job();
            for (const b of [t._convert, t._saveFrame, t._makeSheet]) b.disabled = true;
            t._result.hidden = true;
            t._progressBox.hidden = false;
            t._progressTo(0, 1, label);
            t._setStatus('');
            const started = performance.now();
            try {
                const { blob, kind, ext, name } = await task(job);
                t._show(blob, kind, ext, name, performance.now() - started);
            } catch (ex) {
                t._setStatus(`${ex && ex.message ? ex.message : ex}`, ex === V().cancelledError ? 'info' : 'danger');
            } finally {
                t._busy = false;
                for (const b of [t._convert, t._saveFrame, t._makeSheet]) b.disabled = false;
                t._progressBox.hidden = true;
                if (t._decided && t._decided.error) t._convert.disabled = true;
            }
        },
        /** Make the new file with the chosen settings, then show it. */
        async convert() {
            const t = this;
            if ((!t._source && !t._gif && !(t._clips && t._clips.length)) || t._busy) return;
            const decided = t._decide();
            if (decided.error) return t._setStatus(decided.error, 'danger');
            const v = V();
            const { plan } = decided;
            const tool = t._tool;
            await t._work('', async job => {
                if (tool === 'merge') {
                    const blob = await v.mergeVideos(t._clips, plan, job);
                    return { blob, kind: 'video', ext: v.FORMATS[plan.format].ext };
                }
                if (tool === 'extract-subtitles') {
                    const cues = await Subs().fromTrack(t._source, plan.extract.track);
                    const vtt = plan.extract.format === 'vtt';
                    const blob = new Blob([vtt ? Subs().toVtt(cues) : Subs().toSrt(cues)], { type: vtt ? 'text/vtt' : 'application/x-subrip' });
                    job.notes.push(`${cues.length} subtitle${cues.length === 1 ? '' : 's'}.`);
                    return { blob, kind: 'text', ext: vtt ? 'vtt' : 'srt' };
                }
                if (plan.burn) {
                    const cues = plan.burn.file ? Subs().parse(await plan.burn.file.text()).cues : await Subs().fromTrack(t._source, plan.burn.track);
                    plan.video.overlay = (ctx, time, width, height) => Subs().draw(ctx, cues, time / 1e6, width, height, plan.burn.style);
                }
                if (tool === 'gif-to-video') {
                    const blob = await v.gifToVideo(t._gif, plan.gif, job);
                    return { blob, kind: 'video', ext: v.FORMATS[plan.format].ext };
                }
                if (tool === 'gif') {
                    const blob = await v.makeAnimation(t._source, plan.animation, job);
                    return { blob, kind: 'image', ext: plan.animation.format };
                }
                const source = t._source;
                if (plan.audio && plan.audio.music) plan.audio.replace = await v.decodeAudioFile(plan.audio.music, plan.audio.channels);
                let blob = await v.convert(source, plan, job);
                // A set size: made again, a little smaller each time, until it fits.
                for (let tries = 0; plan.bytes && blob.size > plan.bytes && tries < 2; tries++) {
                    const shrink = plan.bytes / blob.size * 0.94;
                    plan.video.bitrate *= shrink;
                    if (plan.audio && plan.audio.bitrate > 32000) plan.audio.bitrate = Math.max(32000, plan.audio.bitrate * shrink);
                    job.notes.length = 0;
                    blob = await v.convert(source, plan, job);
                }
                if (plan.bytes && blob.size > plan.bytes) job.notes.push(`It came out at ${v.formatBytes(blob.size)}, a little over the size asked for. Choose a smaller size to make it smaller still.`);
                return { blob, kind: plan.audioOnly ? 'audio' : 'video', ext: v.FORMATS[plan.format].ext };
            });
        },
        /** Save the frame showing at the chosen time, at full size. */
        async saveFrame() {
            const t = this;
            if (!t._source || t._busy) return;
            const v = V();
            const time = Math.round(parseFloat(t._frameTime.value) * 1e6);
            const type = t._imageType.value;
            await t._work('Saving the frame...', async job => {
                const [shot] = await v.grabFrames(t._source, [time], job);
                const blob = await v.canvasImage(shot.canvas, type);
                const clock = v.formatClock(shot.time / 1e6).replace(/[:.]/g, '-');
                return { blob, kind: 'image', ext: type.split('/')[1].replace('jpeg', 'jpg'), name: `${t._name.value || 'video'}-frame-${clock}` };
            });
        },
        /** A contact sheet of pictures from all through the video. */
        async makeSheet() {
            const t = this;
            if (!t._source || t._busy) return;
            const v = V();
            const [columns, rows] = t._sheet.value.split('x').map(n => parseInt(n));
            const type = t._imageType.value;
            await t._work('Making the contact sheet...', async job => {
                const canvas = await v.contactSheet(t._source, { columns, rows }, job);
                const blob = await v.canvasImage(canvas, type);
                return { blob, kind: 'image', ext: type.split('/')[1].replace('jpeg', 'jpg'), name: `${t._name.value || 'video'}-contact-sheet` };
            });
        },
        _show(blob, kind, ext, name, ms) {
            const t = this;
            const v = V();
            t.output = blob;
            t._outputExt = ext;
            t._outputName = name || '';
            if (t._outputUrl) URL.revokeObjectURL(t._outputUrl);
            t._outputUrl = URL.createObjectURL(blob);
            const image = kind === 'image', text = kind === 'text';
            t._image.hidden = !image;
            t._preview.hidden = image || text;
            t._outputText.hidden = !text;
            if (text) {
                blob.text().then(value => { t._outputText.textContent = value.length > 20000 ? `${value.slice(0, 20000)}\n…` : value; });
                t._preview.removeAttribute('src');
                t._image.removeAttribute('src');
            } else if (image) {
                t._image.src = t._outputUrl;
                t._preview.removeAttribute('src');
            } else {
                t._preview.src = t._outputUrl;
                t._image.removeAttribute('src');
            }
            const before = t._tool === 'merge' ? t._clips.reduce((n, c) => n + c.file.size, 0) : (t._source || t._gif).file.size;
            const change = blob.size <= before ? `${Math.round((1 - blob.size / before) * 100)}% smaller` : `${Math.round((blob.size / before - 1) * 100)}% larger`;
            const sizes = (image && t._tool === 'frames') || text ? `${v.formatBytes(blob.size)}.` : `${v.formatBytes(before)} → ${v.formatBytes(blob.size)} (${change}).`;
            t._resultText.textContent = [`Done in ${(ms / 1000).toFixed(1)} s. ${sizes}`, ...t._notes].join(' ');
            t._result.hidden = false;
            t.dispatchEvent(new CustomEvent('converted', { bubbles: true, detail: { size: blob.size, format: ext } }));
        },
        download() {
            const t = this;
            if (!t.output) return;
            const typed = `${t._outputName || t._name.value || ''}`.trim();
            const base = typed.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\.(mp4|mov|m4v|webm|mkv|m4a|wav|ts|mts|m2ts|gif|png|jpg|webp|srt|vtt)$/i, '') || 'video';
            const suffix = t._outputName ? '' : (t._tool === 'speed' ? (t._reverse.checked ? '-reversed' : `-${t._speed.value}x`) : SUFFIX[t._tool] || '');
            const link = webui.create('a', { href: t._outputUrl, download: `${base}${base.endsWith(suffix) ? '' : suffix}.${t._outputExt}` });
            document.body.appendChild(link);
            link.click();
            link.remove();
        },
        shadowTemplate: `
<div class="pick">
<label class="file-button"><span>Choose a Video</span><input class="video-file" type="file" accept="${ACCEPT}"></label>
<span class="file-name">MP4, MOV, M4V, WebM, MKV, or MPEG-TS. Or drop one here.</span>
</div>
<p class="status" role="status" hidden></p>
<div class="about" hidden>
<p class="summary"></p>
<div class="metadata-box">
<p class="note">Unnecessary metadata is always removed, such as location, camera and phone details, dates, titles, chapters, attached files, and data other apps add. The rotation and what playback needs are kept. The new file is marked as edited with ApTul (aptul.com).</p>
<p class="found">Found in this video:</p>
<ul class="metadata"></ul>
</div>
<ol class="clips" data-tools="merge"></ol>
<video class="source" controls preload="metadata" data-tools="trim gif" hidden></video>
<div class="preview-box" hidden><canvas class="preview" aria-label="Preview"></canvas></div>
<div class="settings">
<label data-tools="convert trim rotate crop speed audio compress gif-to-video merge burn-subtitles"><span>Format</span><select class="format"><optgroup label="Video"><option value="mp4">MP4</option><option value="mov">MOV</option><option value="webm">WebM</option><option value="mkv">MKV</option></optgroup><optgroup label="Audio only"><option value="m4a">M4A</option><option value="weba">WebM audio</option><option value="wav">WAV</option></optgroup></select></label>
<label data-tools="convert"><span>Resolution</span><select class="resolution"></select></label>
<label data-tools="convert"><span>Frame rate</span><select class="fps"></select></label>
<label data-tools="convert"><span>Audio</span><select class="audio"></select></label>
<label data-tools="trim gif"><span>Start</span><input class="start time" type="text" inputmode="decimal" spellcheck="false" value="0:00.0"></label>
<button type="button" class="use-start" data-tools="trim gif">Start at the player's time</button>
<label data-tools="trim gif"><span>End</span><input class="end time" type="text" inputmode="decimal" spellcheck="false" value="0:00.0"></label>
<button type="button" class="use-end" data-tools="trim gif">End at the player's time</button>
<label data-tools="trim"><span>Cut</span><select class="cut-mode"><option value="fast">Fast, no quality loss</option><option value="exact">Exact, re-encoded</option></select></label>
<label data-tools="rotate"><span>Turn</span><select class="turn"><option value="90">90° right</option><option value="180">180°</option><option value="270">90° left</option><option value="0">Don't turn</option></select></label>
<label data-tools="rotate"><span>Flip</span><select class="flip"><option value="none">Don't flip</option><option value="h">Left to right (mirror)</option><option value="v">Upside down</option></select></label>
<label data-tools="rotate"><span>How</span><select class="turn-method"><option value="lossless">Lossless: players turn it</option><option value="encode">Re-encode: turn the picture itself</option></select></label>
<label data-tools="frames" class="wide"><span>Time</span><input class="frame-time" type="range" min="0" max="1" step="0.01" value="0"></label>
<label data-tools="frames"><span>At</span><input class="frame-clock time" type="text" inputmode="decimal" spellcheck="false" value="0:00.0"></label>
<label data-tools="frames"><span>Image</span><select class="image-type"><option value="image/png">PNG</option><option value="image/jpeg">JPG</option><option value="image/webp">WebP</option></select></label>
<button type="button" class="save-frame" data-tools="frames">Save This Frame</button>
<label data-tools="frames"><span>Contact sheet</span><select class="sheet"><option value="3x3">3 × 3 pictures</option><option value="4x4" selected>4 × 4 pictures</option><option value="5x6">5 × 6 pictures</option><option value="6x8">6 × 8 pictures</option></select></label>
<button type="button" class="make-sheet" data-tools="frames">Make Contact Sheet</button>
<label data-tools="compress"><span>Make it under</span><select class="target"><option value="8">8 MB</option><option value="10" selected>10 MB (Discord)</option><option value="16">16 MB (WhatsApp)</option><option value="25">25 MB (email)</option><option value="50">50 MB</option><option value="100">100 MB</option><option value="custom">Another size</option></select></label>
<label data-tools="compress"><span>Size in MB</span><input class="target-mb" type="number" min="0.01" step="any" value="20"></label>
<label data-tools="gif"><span>Frames a second</span><select class="gif-fps"><option value="5">5</option><option value="10">10</option><option value="15" selected>15</option><option value="20">20</option><option value="25">25</option><option value="30">30</option></select></label>
<label data-tools="gif"><span>Size</span><select class="gif-width"></select></label>
<label data-tools="gif"><span>Save as</span><select class="gif-format"><option value="gif">GIF</option><option value="webp">Animated WebP (smaller)</option></select></label>
<label data-tools="gif-to-video"><span>Play the GIF</span><select class="loops"><option value="1">Once</option><option value="2">2 times</option><option value="3">3 times</option><option value="5">5 times</option><option value="10">10 times</option></select></label>
<label data-tools="gif-to-video"><span>Behind see-through parts</span><select class="background"><option value="#ffffff">White</option><option value="#000000">Black</option></select></label>
<label data-tools="crop"><span>Shape</span><select class="aspect"><option value="original">Original</option><option value="16:9">16:9 (widescreen)</option><option value="9:16" selected>9:16 (Shorts, Reels, TikTok)</option><option value="1:1">1:1 (square)</option><option value="4:5">4:5 (Instagram)</option><option value="4:3">4:3</option><option value="21:9">21:9 (cinema)</option></select></label>
<label data-tools="crop"><span>Fill</span><select class="fill"><option value="crop">Crop to fill the shape</option><option value="blur">Fit, over a blurred copy</option><option value="bars">Fit, with black bars</option></select></label>
<label data-tools="crop"><span>Zoom</span><input class="zoom" type="range" min="1" max="3" step="0.05" value="1"></label>
<label data-tools="crop"><span>Left to right</span><input class="pos-x" type="range" min="0" max="100" step="1" value="50"></label>
<label data-tools="crop"><span>Top to bottom</span><input class="pos-y" type="range" min="0" max="100" step="1" value="50"></label>
<label data-tools="speed"><span>Speed</span><select class="speed"><option value="0.25">0.25× (slow motion)</option><option value="0.5">0.5× (slow motion)</option><option value="0.75">0.75×</option><option value="1">1× (same speed)</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="2" selected>2×</option><option value="3">3×</option><option value="4">4×</option><option value="8">8× (time-lapse)</option><option value="16">16× (time-lapse)</option></select></label>
<label data-tools="speed" class="check"><input class="reverse" type="checkbox"><span>Play backwards</span></label>
<label data-tools="speed" class="check"><input class="keep-pitch" type="checkbox" checked><span>Keep the voice's pitch</span></label>
<label data-tools="speed" class="check"><input class="smooth" type="checkbox" checked><span>Smooth slow motion</span></label>
<label data-tools="extract-subtitles"><span>Subtitle track</span><select class="sub-track"></select></label>
<label data-tools="extract-subtitles"><span>Save as</span><select class="sub-format"><option value="srt">SRT (.srt)</option><option value="vtt">WebVTT (.vtt)</option></select></label>
<label data-tools="burn-subtitles"><span>Subtitles</span><select class="burn-source"><option value="file">From a subtitle file</option></select></label>
<label data-tools="burn-subtitles"><span>Subtitle file</span><input class="sub-file" type="file" accept=".srt,.vtt,.ass,.ssa,text/vtt,application/x-subrip"></label>
<label data-tools="burn-subtitles"><span>Size</span><select class="sub-size"><option value="small">Small</option><option value="medium" selected>Medium</option><option value="large">Large</option></select></label>
<label data-tools="burn-subtitles"><span>Place</span><select class="sub-place"><option value="bottom">Bottom</option><option value="top">Top</option></select></label>
<label data-tools="burn-subtitles"><span>Look</span><select class="sub-look"><option value="outline">White with a black edge</option><option value="box">White on a dark box</option></select></label>
<label data-tools="audio"><span>Soundtrack</span><select class="soundtrack"><option value="keep">Keep it</option><option value="replace">Replace it with a file</option><option value="remove">Remove it</option></select></label>
<label data-tools="audio"><span>New soundtrack</span><input class="music-file" type="file" accept="audio/*,.mp3,.m4a,.aac,.wav,.ogg,.oga,.opus,.flac,.weba"></label>
<label data-tools="audio" class="check"><input class="loop-music" type="checkbox" checked><span>Repeat it to fill the video</span></label>
<label data-tools="audio"><span>Loudness</span><select class="loudness"><option value="0">Leave it</option><option value="-14" selected>Even out to -14 LUFS (YouTube, Spotify)</option><option value="-16">Even out to -16 LUFS (podcasts)</option><option value="-23">Even out to -23 LUFS (broadcast)</option></select></label>
<label data-tools="audio"><span>Volume</span><select class="volume"><option value="-12">Down 12 dB</option><option value="-6">Down 6 dB</option><option value="-3">Down 3 dB</option><option value="0" selected>No change</option><option value="3">Up 3 dB</option><option value="6">Up 6 dB</option><option value="12">Up 12 dB</option></select></label>
</div>
<p class="plan" aria-live="polite"></p>
<div class="buttons" data-tools="convert trim rotate compress gif gif-to-video crop speed audio merge extract-subtitles burn-subtitles"><button type="button" class="convert">Remove Metadata</button></div>
<div class="progress" hidden>
<progress value="0" max="1"></progress>
<span class="progress-text" aria-live="polite"></span>
<button type="button" class="cancel">Cancel</button>
</div>
</div>
<div class="result" hidden>
<p class="result-text" aria-live="polite"></p>
<video class="output" controls preload="metadata"></video>
<img class="output" alt="The new picture" hidden>
<pre class="output-text" hidden></pre>
<div class="actions">
<label class="name-box"><span>File name</span><input class="name" type="text" spellcheck="false"></label>
<button type="button" class="download">Download</button>
</div>
</div>
<style type="text/css">
:host { display:flex; flex-direction:column; gap:var(--padding, 0.5rem); }
[hidden] { display:none !important; }
.pick { display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:1rem; padding:1.5rem; border:2px dashed color-mix(in srgb, currentColor 35%, transparent); border-radius:var(--corners, 3px); }
.pick[dragging] { border-color:var(--color-button, #0b78ce); background-color:color-mix(in srgb, var(--color-button, #0b78ce) 15%, transparent); }
button, .file-button { font:inherit; padding:0.45em 1.1em; border-radius:var(--corners, 3px); border:1px solid color-mix(in srgb, currentColor 30%, transparent); background-color:transparent; color:inherit; cursor:pointer; }
.file-button, button.convert, button.download, button.save-frame, button.make-sheet { position:relative; background-color:var(--color-button, #0b78ce); color:var(--color-button-offset, #fff); border-color:transparent; font-weight:bold; }
button:disabled { opacity:0.6; cursor:wait; }
.file-button input { position:absolute; inset:0; opacity:0; cursor:pointer; width:100%; }
button:focus-visible, select:focus-visible, input:focus-visible, .file-button:focus-within, video:focus-visible { outline:var(--focus-outline, 2px solid currentColor); outline-offset:var(--focus-offset, 2px); }
.status { margin:0; padding:var(--padding, 0.5rem); border-radius:var(--corners, 3px); background-color:var(--color-info); color:var(--color-info-offset); }
.status[data-theme=danger] { background-color:var(--color-danger); color:var(--color-danger-offset); }
.about, .result { display:flex; flex-direction:column; gap:var(--padding, 0.5rem); }
.summary { margin:0; font-weight:bold; }
.metadata-box { padding:var(--padding, 0.5rem) calc(var(--padding, 0.5rem) * 1.5); border-radius:var(--corners, 3px); background-color:color-mix(in srgb, currentColor 6%, transparent); }
.metadata-box p { margin:0.25em 0; }
.found { font-weight:bold; }
.metadata { margin:0.25em 0; padding-left:1.4em; }
.settings { display:flex; flex-wrap:wrap; align-items:end; gap:var(--padding, 0.5rem) calc(var(--padding, 0.5rem) * 2); }
label { display:flex; flex-direction:column; gap:0.2rem; font-size:0.95em; }
label > span { font-weight:bold; }
label.check { flex-direction:row; align-items:center; gap:0.4rem; }
label.check > span { font-weight:normal; }
label.wide { flex:1 1 100%; }
input[type=range] { width:100%; min-width:8rem; }
input.time { width:6.5rem; }
select, input[type=text], input[type=number] { font:inherit; color:inherit; background-color:color-mix(in srgb, currentColor 8%, transparent); border:1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius:var(--corners, 3px); padding:0.35em 0.5em; }
select option { color:#000; background-color:#fff; }
.plan { margin:0; }
.progress { display:flex; flex-wrap:wrap; align-items:center; gap:var(--padding, 0.5rem); }
progress { flex:1 1 16rem; height:1.2rem; }
video, img.output { width:100%; max-height:28rem; background-color:#000; border-radius:var(--corners, 3px); object-fit:contain; }
.preview-box { display:flex; justify-content:center; background-color:#000; border-radius:var(--corners, 3px); padding:var(--padding, 0.5rem); }
canvas.preview { max-width:100%; max-height:24rem; }
.result-text { margin:0; }
pre.output-text { margin:0; max-height:24rem; overflow:auto; padding:var(--padding, 0.5rem); border-radius:var(--corners, 3px); background-color:color-mix(in srgb, currentColor 6%, transparent); font-family:var(--font-family-mono, monospace); font-size:0.9em; white-space:pre-wrap; }
ol.clips { margin:0; padding-left:1.6em; display:flex; flex-direction:column; gap:0.3rem; }
ol.clips li { display:flex; flex-wrap:wrap; align-items:center; gap:0.3rem 0.6rem; }
.clip-name { font-weight:bold; }
.clip-facts { flex:1 1 12rem; opacity:0.85; }
ol.clips button { padding:0.15em 0.6em; }
.actions { display:flex; flex-wrap:wrap; align-items:end; gap:var(--padding, 0.5rem); }
.name-box { flex:0 1 18rem; }
/* The native look ignores the background on some systems, such as WebKitGTK, leaving light text on a light box. */
select { appearance:none; -webkit-appearance:none; cursor:pointer; background-image:linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%); background-position:right calc(0.5em + 5px) center, right 0.5em center; background-size:5px 5px; background-repeat:no-repeat; padding-right:calc(1em + 10px); }
select option, select optgroup { color:#000; background-color:#fff; }
</style>
`
    });
}

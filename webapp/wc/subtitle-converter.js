/*!
 * Ap Tul Subtitle Converter
 * Convert subtitles between SRT and WebVTT (and from ASS and SSA), and shift their timing.
 * Authored by Erik Gassler - Stoic Dreams
 * Copyright © 2026 Stoic Dreams - https://www.stoicdreams.com
 * Licensed under the MIT license - https://github.com/StoicDreams/MyFiCDN/blob/main/LICENSE
 */
"use strict"
{
    /*
     * <app-subtitle-converter></app-subtitle-converter>
     *
     * Subtitles are read from a chosen or dropped file, or pasted text, and written again as SRT or WebVTT as soon as
     * anything changes. Parsing is in subtitles.js (window.ApTulSubtitles).
     */
    const S = () => window.ApTulSubtitles;
    webui.define('app-subtitle-converter', {
        preload: 'app:subtitles',
        constructor() {
            const t = this;
            const q = selector => t.template.querySelector(selector);
            t._drop = q('.pick');
            t._file = q('input.subtitle-file');
            t._fileName = q('.file-name');
            t._input = q('textarea.input');
            t._format = q('select.format');
            t._shift = q('input.shift');
            t._status = q('.status');
            t._summary = q('.summary');
            t._output = q('textarea.output');
            t._name = q('input.name');
            t._download = q('button.download');
            t._file.addEventListener('change', ev => {
                ev.stopPropagation();
                if (t._file.files && t._file.files[0]) t.load(t._file.files[0]);
            });
            t._drop.addEventListener('dragover', ev => {
                if (!ev.dataTransfer || !ev.dataTransfer.types.includes('Files')) return;
                ev.preventDefault();
            });
            t._drop.addEventListener('drop', ev => {
                const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
                if (!file) return;
                ev.preventDefault();
                t.load(file);
            });
            for (const el of [t._input, t._format, t._shift]) {
                for (const type of ['input', 'change']) el.addEventListener(type, ev => {
                    ev.stopPropagation();
                    t.update();
                });
            }
            t._name.addEventListener('input', ev => ev.stopPropagation());
            t._download.addEventListener('click', () => t.download());
        },
        /** Read a subtitle file into the text box. */
        async load(file) {
            const t = this;
            t._fileName.textContent = file.name;
            t._input.value = await file.text();
            t._name.value = file.name.replace(/\.[^.]+$/, '') || 'subtitles';
            await t.update();
        },
        _setStatus(text) {
            this._status.textContent = text || '';
            this._status.hidden = !text;
        },
        /** Convert what is in the text box with the chosen format and shift. */
        async update() {
            const t = this;
            const text = t._input.value;
            t._output.value = '';
            t._summary.textContent = '';
            t._download.disabled = true;
            if (!text.trim()) return t._setStatus('');
            if (!S()) return t._setStatus('The subtitle tools did not load. Reload the page to try again.');
            try {
                const { format, cues } = S().parse(text);
                const seconds = parseFloat(t._shift.value) || 0;
                const moved = seconds ? S().shift(cues, seconds) : cues;
                const vtt = t._format.value === 'vtt';
                t._output.value = vtt ? S().toVtt(moved) : S().toSrt(moved);
                const from = { srt: 'SRT', vtt: 'WebVTT', ass: 'ASS or SSA' }[format];
                const span = moved.length ? `, from ${S().formatTime(moved[0].start, '.').replace(/^00:/, '')} to ${S().formatTime(moved[moved.length - 1].end, '.').replace(/^00:/, '')}` : '';
                t._summary.textContent = `${moved.length} subtitle${moved.length === 1 ? '' : 's'} read from ${from}${span}${seconds ? `, moved ${Math.abs(seconds)} s ${seconds > 0 ? 'later' : 'earlier'}` : ''}.`;
                t._download.disabled = !moved.length;
                t._setStatus(moved.length < cues.length ? `${cues.length - moved.length} subtitle${cues.length - moved.length === 1 ? ' was' : 's were'} moved before the start and left out.` : '');
            } catch (ex) {
                t._setStatus(`${ex && ex.message ? ex.message : ex}`);
            }
        },
        download() {
            const t = this;
            if (!t._output.value) return;
            const vtt = t._format.value === 'vtt';
            const base = `${t._name.value || ''}`.trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\.(srt|vtt|ass|ssa|txt)$/i, '') || 'subtitles';
            const url = URL.createObjectURL(new Blob([t._output.value], { type: vtt ? 'text/vtt' : 'application/x-subrip' }));
            const link = webui.create('a', { href: url, download: `${base}.${vtt ? 'vtt' : 'srt'}` });
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
        },
        shadowTemplate: `
<div class="pick">
<label class="file-button"><span>Choose Subtitles</span><input class="subtitle-file" type="file" accept=".srt,.vtt,.ass,.ssa,.txt,text/vtt,application/x-subrip"></label>
<span class="file-name">SRT, VTT, ASS, or SSA. Or drop one here, or paste them below.</span>
</div>
<label class="box"><span>Subtitles</span><textarea class="input" rows="8" spellcheck="false" placeholder="1&#10;00:00:01,000 --> 00:00:03,500&#10;Hello there."></textarea></label>
<div class="settings">
<label><span>Save as</span><select class="format"><option value="vtt">WebVTT (.vtt)</option><option value="srt">SRT (.srt)</option></select></label>
<label><span>Move by seconds</span><input class="shift" type="number" step="0.1" value="0"></label>
</div>
<p class="status" role="status" hidden></p>
<p class="summary" aria-live="polite"></p>
<label class="box"><span>Converted</span><textarea class="output" rows="8" spellcheck="false" readonly></textarea></label>
<div class="actions">
<label class="name-box"><span>File name</span><input class="name" type="text" spellcheck="false" value="subtitles"></label>
<button type="button" class="download" disabled>Download</button>
</div>
<style type="text/css">
:host { display:flex; flex-direction:column; gap:var(--padding, 0.5rem); }
[hidden] { display:none !important; }
.pick { display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:1rem; padding:1.5rem; border:2px dashed color-mix(in srgb, currentColor 35%, transparent); border-radius:var(--corners, 3px); }
button, .file-button { font:inherit; padding:0.45em 1.1em; border-radius:var(--corners, 3px); border:1px solid transparent; cursor:pointer; position:relative; background-color:var(--color-button, #0b78ce); color:var(--color-button-offset, #fff); font-weight:bold; }
button:disabled { opacity:0.6; cursor:default; }
.file-button input { position:absolute; inset:0; opacity:0; cursor:pointer; width:100%; }
button:focus-visible, select:focus-visible, input:focus-visible, textarea:focus-visible, .file-button:focus-within { outline:var(--focus-outline, 2px solid currentColor); outline-offset:var(--focus-offset, 2px); }
.status { margin:0; padding:var(--padding, 0.5rem); border-radius:var(--corners, 3px); background-color:var(--color-warning); color:var(--color-warning-offset); }
.summary { margin:0; font-weight:bold; }
label { display:flex; flex-direction:column; gap:0.2rem; font-size:0.95em; }
label > span { font-weight:bold; }
.settings, .actions { display:flex; flex-wrap:wrap; align-items:end; gap:var(--padding, 0.5rem) calc(var(--padding, 0.5rem) * 2); }
select, input[type=text], input[type=number], textarea { font:inherit; color:inherit; background-color:color-mix(in srgb, currentColor 8%, transparent); border:1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius:var(--corners, 3px); padding:0.35em 0.5em; }
textarea { font-family:var(--font-family-mono, monospace); font-size:0.9em; resize:vertical; }
select option { color:#000; background-color:#fff; }
.name-box { flex:0 1 18rem; }
/* The native look ignores the background on some systems, such as WebKitGTK, leaving light text on a light box. */
select { appearance:none; -webkit-appearance:none; cursor:pointer; background-image:linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%); background-position:right calc(0.5em + 5px) center, right 0.5em center; background-size:5px 5px; background-repeat:no-repeat; padding-right:calc(1em + 10px); }
select option, select optgroup { color:#000; background-color:#fff; }
</style>
`
    });
}

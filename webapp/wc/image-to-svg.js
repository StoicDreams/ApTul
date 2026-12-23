/*!
 * Ap Tul Image to SVG
 * Trace a PNG, JPG, WebP, or BMP image, such as a logo, into an SVG file, in the browser.
 * Authored by Erik Gassler - Stoic Dreams
 * Copyright © 2026 Stoic Dreams - https://www.stoicdreams.com
 * Licensed under the MIT license or the Apache License 2.0, at your option - https://github.com/StoicDreams/ApTul#license
 */
"use strict"
{
    /*
     * <app-image-to-svg></app-image-to-svg>
     *
     * The image is traced by image_to_svg in the Rust worker, which reduces it to flat colors, can remove a solid
     * background, and writes clean paths. The file never leaves the browser. Changing a setting traces it again.
     */
    const ACCEPT = '.png,.jpg,.jpeg,.webp,.bmp,image/png,image/jpeg,image/webp,image/bmp';
    const IMAGE = /\.(png|jpe?g|webp|bmp)$/i;

    /** A safe file name ending in .svg, from what the visitor typed or the original image's name. */
    function svgName(text) {
        const name = `${text || ''}`.trim().replace(/[\\/:*?"<>|\p{Cc}]+/gu, '-').replace(/\.svg$/i, '');
        return `${name || 'image'}.svg`;
    }

    /** Escape text for an SVG attribute or element. */
    const escapeXml = text => `${text}`.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

    /**
     * Give the SVG an accessible name and description. The name becomes aria-label with role="img", and a <title>,
     * which also shows as a tooltip. aria-label is used rather than aria-labelledby, because an id could clash when
     * the same SVG is placed in a page more than once.
     */
    function withLabel(svg, name, description) {
        name = `${name || ''}`.trim();
        description = `${description || ''}`.trim();
        if (!name && !description) return svg;
        const end = svg.indexOf('>');
        if (end < 0) return svg;
        const attributes = name ? ` role="img" aria-label="${escapeXml(name)}"` : '';
        const inside = `${name ? `<title>${escapeXml(name)}</title>\n` : ''}${description ? `<desc>${escapeXml(description)}</desc>\n` : ''}`;
        return `${svg.slice(0, end)}${attributes}>\n${inside}${svg.slice(end + 1).replace(/^\n/, '')}`;
    }

    const formatBytes = n => n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(2)} MB`;

    /** How the SVG's size compares with the original's, such as "64% smaller than the original". */
    function compareSizes(original, svg) {
        if (!original) return '';
        if (svg <= original) return `${Math.round((1 - svg / original) * 100)}% smaller than the original`;
        const times = svg / original;
        return times < 2 ? `${Math.round((times - 1) * 100)}% larger than the original` : `${times.toFixed(1)} times the original's size`;
    }

    webui.define('app-image-to-svg', {
        constructor() {
            const t = this;
            const q = selector => t.template.querySelector(selector);
            t._drop = q('app-file-drop');
            t._file = q('input[type=file]');
            t._fileName = q('.file-name');
            t._style = q('select.style');
            t._colors = q('select.colors');
            t._colorsBox = q('.colors-box');
            t._threshold = q('input.threshold');
            t._thresholdBox = q('.threshold-box');
            t._thresholdValue = q('.threshold-value');
            t._background = q('input.background');
            t._backgroundBox = q('.background-box');
            t._smooth = q('select.smooth');
            t._speckle = q('input.speckle');
            t._speckleValue = q('.speckle-value');
            t._status = q('.status');
            t._result = q('.result');
            t._original = q('img.original');
            t._preview = q('img.svg');
            t._panels = q('.panels');
            t._backdrops = [...t.template.querySelectorAll('.backdrops button')];
            t._details = q('.details');
            t._originalSize = q('.original-size');
            t._svgSize = q('.svg-size');
            t._swatches = q('.swatches');
            t._name = q('input.name');
            t._label = q('input.label');
            t._description = q('input.description');
            t._download = q('button.download');
            t._copy = q('button.copy');
            t._file.addEventListener('change', ev => {
                ev.stopPropagation();
                if (t._file.files?.[0]) t.loadFile(t._file.files[0]);
            });
            t._drop.addEventListener('change', ev => {
                // The file input's own change bubbles through the drop zone. Only handle real drops here.
                if (ev.target !== t._drop) return;
                const dropped = t._drop.value?.[0];
                if (dropped) t.setImage(dropped.name, dropped.type, new Uint8Array(dropped.content));
            });
            t._drop.addEventListener('rejected', () => t._setStatus('Drop a PNG, JPG, WebP, or BMP image.', 'danger'));
            for (const input of [t._style, t._colors, t._background, t._smooth]) {
                input.addEventListener('change', ev => {
                    ev.stopPropagation();
                    t._showSettings();
                    t.trace();
                });
            }
            for (const [input, label] of [[t._threshold, t._thresholdValue], [t._speckle, t._speckleValue]]) {
                input.addEventListener('input', ev => {
                    ev.stopPropagation();
                    label.textContent = input.value;
                    clearTimeout(t._timer);
                    t._timer = setTimeout(() => t.trace(), 250);
                });
                input.addEventListener('change', ev => ev.stopPropagation());
            }
            t._backdrops.forEach(button => { button.addEventListener('click', () => t.setBackdrop(button.dataset.backdrop)); });
            t._name.addEventListener('input', ev => ev.stopPropagation());
            for (const input of [t._label, t._description]) {
                input.addEventListener('input', ev => {
                    ev.stopPropagation();
                    t._showSvg();
                });
            }
            t._download.addEventListener('click', () => t.download());
            t._copy.addEventListener('click', () => t.copy());
        },
        connected() {
            const t = this;
            t._showSettings();
            t.setBackdrop('checker');
        },
        disconnected() {
            this._revoke();
        },
        _revoke() {
            const t = this;
            for (const url of [t._originalUrl, t._previewUrl]) if (url) URL.revokeObjectURL(url);
            t._originalUrl = t._previewUrl = null;
        },
        _setStatus(text, theme = 'info') {
            const t = this;
            t._status.textContent = text || '';
            t._status.dataset.theme = theme;
            t._status.hidden = !text;
        },
        /** Show only the settings that apply to the chosen style. */
        _showSettings() {
            const t = this;
            const bw = t._style.value === 'bw';
            t._colorsBox.hidden = bw;
            t._backgroundBox.hidden = bw;
            t._thresholdBox.hidden = !bw;
        },
        /** Show the result over a checkerboard, white, or a dark color, to check transparent areas. */
        setBackdrop(name) {
            const t = this;
            t._panels.dataset.backdrop = name;
            t._backdrops.forEach(button => { button.setAttribute('aria-pressed', button.dataset.backdrop === name ? 'true' : 'false'); });
        },
        options() {
            const t = this;
            return {
                mode: t._style.value === 'bw' ? 'bw' : 'color',
                colors: parseInt(t._colors.value, 10) || 0,
                removeBackground: t._background.checked,
                smooth: t._smooth.value !== 'straight',
                speckle: parseInt(t._speckle.value, 10) || 0,
                threshold: parseInt(t._threshold.value, 10) || 128,
            };
        },
        async loadFile(file) {
            const t = this;
            if (!IMAGE.test(file.name) && !/^image\/(png|jpeg|webp|bmp)$/.test(file.type)) {
                t._setStatus('Choose a PNG, JPG, WebP, or BMP image.', 'danger');
                return;
            }
            t.setImage(file.name, file.type, new Uint8Array(await file.arrayBuffer()));
        },
        /** Use an image's bytes, then trace it. */
        setImage(name, type, bytes) {
            const t = this;
            t._source = { name, type, bytes };
            t._fileName.textContent = name;
            t._originalSize.textContent = formatBytes(bytes.length);
            t._name.value = svgName(name.replace(/\.[^.]+$/, ''));
            if (t._originalUrl) URL.revokeObjectURL(t._originalUrl);
            t._originalUrl = URL.createObjectURL(new Blob([bytes], { type: type || 'image/png' }));
            t._original.src = t._originalUrl;
            t.trace();
        },
        /** Trace the image with the current settings. Later calls replace earlier ones that are still running. */
        async trace() {
            const t = this;
            if (!t._source) return;
            const run = t._run = (t._run || 0) + 1;
            t._setStatus('Tracing...');
            t._result.setAttribute('aria-busy', 'true');
            let result;
            try {
                result = JSON.parse(await webui.worker.image_to_svg(t._source.bytes, JSON.stringify(t.options())));
            } catch (ex) {
                if (run !== t._run) return;
                t._result.removeAttribute('aria-busy');
                t._setStatus(`${ex?.message ? ex.message : ex}`, 'danger');
                t._result.hidden = true;
                return;
            }
            if (run !== t._run) return;
            t._result.removeAttribute('aria-busy');
            t._setStatus('');
            t._traced = result;
            t._showSvg();
            t._swatches.replaceChildren(...result.colors.filter(c => /^#[0-9a-f]{6}$/i.test(c)).map(color => {
                const swatch = webui.create('span', { class: 'swatch', title: color, 'aria-label': color, role: 'img' });
                swatch.style.backgroundColor = color;
                return swatch;
            }));
            t._result.hidden = false;
            t.dispatchEvent(new CustomEvent('traced', { bubbles: true, detail: { paths: result.paths, colors: result.colors, background: result.background } }));
        },
        /** Show the traced SVG with its name and description, its size, and how it compares with the original. */
        _showSvg() {
            const t = this;
            const result = t._traced;
            if (!result) return;
            t.svg = withLabel(result.svg, t._label.value, t._description.value);
            if (t._previewUrl) URL.revokeObjectURL(t._previewUrl);
            // Shown as an image, so nothing in the SVG can run.
            t._previewUrl = URL.createObjectURL(new Blob([t.svg], { type: 'image/svg+xml' }));
            t._preview.src = t._previewUrl;
            const size = new Blob([t.svg]).size;
            t._svgSize.textContent = formatBytes(size);
            const notes = [compareSizes(t._source.bytes.length, size), `${result.paths} shape${result.paths === 1 ? '' : 's'}`, `${result.colors.length} color${result.colors.length === 1 ? '' : 's'}`];
            if (result.background) notes.push(`background ${result.background} removed`);
            t._details.textContent = notes.join(' · ');
        },
        download() {
            const t = this;
            if (!t.svg) return;
            const name = svgName(t._name.value);
            t._name.value = name;
            const url = URL.createObjectURL(new Blob([t.svg], { type: 'image/svg+xml' }));
            const link = webui.create('a', { href: url, download: name });
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        },
        async copy() {
            const t = this;
            if (!t.svg) return;
            try {
                await navigator.clipboard.writeText(t.svg);
                t._copy.textContent = 'Copied';
                clearTimeout(t._copyTimer);
                t._copyTimer = setTimeout(() => t._copy.textContent = 'Copy SVG Code', 1500);
            } catch (_) {
                t._setStatus('The SVG could not be copied. Use Download instead.', 'danger');
            }
        },
        shadowTemplate: `
<app-file-drop accept="${ACCEPT}" read="buffer" label="Drop an image to trace it">
<div class="pick">
<label class="file-button">Choose an Image<input type="file" accept="${ACCEPT}"></label>
<span class="file-name">PNG, JPG, WebP, or BMP. Or drop one here.</span>
</div>
</app-file-drop>
<div class="settings">
<label><span>Style</span><select class="style"><option value="color">Flat colors</option><option value="bw">Black and white</option></select></label>
<label class="colors-box"><span>Colors</span><select class="colors"><option value="0">Auto</option><option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="5">5</option><option value="6">6</option><option value="8">8</option><option value="10">10</option><option value="12">12</option><option value="16">16</option></select></label>
<label class="threshold-box" hidden><span>Darkness <output class="threshold-value">128</output></span><input class="threshold" type="range" min="10" max="245" value="128"></label>
<label><span>Edges</span><select class="smooth"><option value="smooth">Smooth curves</option><option value="straight">Straight lines</option></select></label>
<label><span>Skip specks <output class="speckle-value">4</output></span><input class="speckle" type="range" min="0" max="20" value="4"></label>
<label class="check background-box"><input class="background" type="checkbox" checked><span>Remove the background color</span></label>
</div>
<p class="status" role="status" hidden></p>
<div class="result" hidden>
<div class="backdrops" role="group" aria-label="Preview background">
<span>Preview on</span>
<button type="button" data-backdrop="checker" aria-pressed="true">Checkered</button>
<button type="button" data-backdrop="white" aria-pressed="false">White</button>
<button type="button" data-backdrop="dark" aria-pressed="false">Dark</button>
</div>
<div class="panels" data-backdrop="checker">
<figure><figcaption>Original <span class="size original-size"></span></figcaption><div class="frame"><img class="original" alt="The original image"></div></figure>
<figure><figcaption>SVG <span class="size svg-size"></span></figcaption><div class="frame"><img class="svg" alt="The traced SVG"></div></figure>
</div>
<p class="info"><span class="details" aria-live="polite"></span><span class="swatches"></span></p>
<div class="labels">
<label><span>Accessible name (optional)</span><input class="label" type="text" placeholder="For example: Acme logo" spellcheck="true"></label>
<label><span>Description (optional)</span><input class="description" type="text" placeholder="For example: A red diamond with the word Acme"></label>
<p class="hint">Screen readers announce the name, and browsers show it as a tooltip. Leave both empty for a decorative image.</p>
</div>
<div class="actions">
<label class="name-box"><span>File name</span><input class="name" type="text" value="image.svg" spellcheck="false"></label>
<button type="button" class="download">Download SVG</button>
<button type="button" class="copy">Copy SVG Code</button>
</div>
</div>
<style type="text/css">
:host { display:flex; flex-direction:column; gap:var(--padding, 0.5rem); }
[hidden] { display:none !important; }
.pick { display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:1rem; padding:1.5rem; border:2px dashed color-mix(in srgb, currentColor 35%, transparent); border-radius:var(--corners, 3px); }
button, .file-button { font:inherit; padding:0.45em 1.1em; border-radius:var(--corners, 3px); border:1px solid color-mix(in srgb, currentColor 30%, transparent); background-color:transparent; color:inherit; cursor:pointer; }
.file-button, button.download { position:relative; background-color:var(--color-button, #0b78ce); color:var(--color-button-offset, #fff); border-color:transparent; font-weight:bold; }
.file-button input { position:absolute; inset:0; opacity:0; cursor:pointer; width:100%; }
button[aria-pressed=true] { background-color:var(--color-button, #0b78ce); color:var(--color-button-offset, #fff); border-color:transparent; }
button:focus-visible, select:focus-visible, input:focus-visible, .file-button:focus-within { outline:var(--focus-outline, 2px solid currentColor); outline-offset:var(--focus-offset, 2px); }
.settings { display:flex; flex-wrap:wrap; align-items:end; gap:var(--padding, 0.5rem) calc(var(--padding, 0.5rem) * 2); padding:var(--padding, 0.5rem) calc(var(--padding, 0.5rem) * 1.5); border-radius:var(--corners, 3px); background-color:color-mix(in srgb, currentColor 6%, transparent); }
label { display:flex; flex-direction:column; gap:0.2rem; font-size:0.95em; }
label > span { font-weight:bold; }
label.check { flex-direction:row; align-items:center; gap:0.4rem; padding-bottom:0.4em; }
select, input[type=text] { font:inherit; color:inherit; background-color:color-mix(in srgb, currentColor 8%, transparent); border:1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius:var(--corners, 3px); padding:0.35em 0.5em; }
select option { color:#000; background-color:#fff; }
input[type=range] { width:10rem; }
.status { margin:0; padding:var(--padding, 0.5rem); border-radius:var(--corners, 3px); background-color:var(--color-info); color:var(--color-info-offset); }
.status[data-theme=danger] { background-color:var(--color-danger); color:var(--color-danger-offset); }
.result { display:flex; flex-direction:column; gap:var(--padding, 0.5rem); }
.result[aria-busy=true] .panels img.svg { opacity:0.5; }
.backdrops { display:flex; flex-wrap:wrap; align-items:center; gap:0.4rem; }
.panels { display:grid; grid-template-columns:repeat(auto-fit, minmax(16rem, 1fr)); gap:var(--padding, 0.5rem); }
figure { margin:0; display:flex; flex-direction:column; gap:0.25rem; }
figcaption { font-weight:bold; }
figcaption .size { font-weight:normal; opacity:0.85; margin-left:0.4rem; }
.frame { display:flex; align-items:center; justify-content:center; padding:1rem; min-height:12rem; border-radius:var(--corners, 3px); border:1px solid color-mix(in srgb, currentColor 25%, transparent); }
.panels[data-backdrop=checker] .frame { background-image:repeating-conic-gradient(#ccc 0 25%, #fff 0 50%); background-size:20px 20px; }
.panels[data-backdrop=white] .frame { background-color:#fff; }
.panels[data-backdrop=dark] .frame { background-color:#1e1e1e; }
.frame img { max-width:100%; max-height:24rem; object-fit:contain; }
.frame img.svg { width:100%; height:auto; max-width:min(100%, 32rem); }
.info { display:flex; flex-wrap:wrap; align-items:center; gap:0.75rem; margin:0; }
.swatches { display:flex; flex-wrap:wrap; gap:0.3rem; }
.swatch { width:1.4rem; height:1.4rem; border-radius:var(--corners, 3px); border:1px solid color-mix(in srgb, currentColor 40%, transparent); }
.actions { display:flex; flex-wrap:wrap; align-items:end; gap:var(--padding, 0.5rem); }
.name-box { flex:0 1 18rem; }
.labels { display:flex; flex-wrap:wrap; gap:var(--padding, 0.5rem); }
.labels label { flex:1 1 16rem; }
.labels input { font:inherit; color:inherit; background-color:color-mix(in srgb, currentColor 8%, transparent); border:1px solid color-mix(in srgb, currentColor 30%, transparent); border-radius:var(--corners, 3px); padding:0.35em 0.5em; }
.hint { flex-basis:100%; margin:0; font-size:0.9em; opacity:0.85; }
/* The native look ignores the background on some systems, such as WebKitGTK, leaving light text on a light box. */
select { appearance:none; -webkit-appearance:none; cursor:pointer; background-image:linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%); background-position:right calc(0.5em + 5px) center, right 0.5em center; background-size:5px 5px; background-repeat:no-repeat; padding-right:calc(1em + 10px); }
select option, select optgroup { color:#000; background-color:#fff; }
</style>
`
    });
}

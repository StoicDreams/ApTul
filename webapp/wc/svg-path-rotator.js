/*!
 * SVG Path Rotator
 * Rotates an SVG path around a specific point.
 * Authored by Erik Gassler - Stoic Dreams
 * Copyright © 2026 Stoic Dreams
 * Licensed under the MIT license
 */
"use strict"
{
    const SVG_NS = 'http://www.w3.org/2000/svg';
    function svgElement(name, attributes) {
        const el = document.createElementNS(SVG_NS, name);
        Object.entries(attributes).forEach(([key, value]) => { el.setAttribute(key, `${value}`); });
        return el;
    }
    /**
     * A titled preview of SVG paths with axes and the rotation center marked.
     * Paths come from visitor input, so they are only ever set as attribute values, never parsed as HTML.
     */
    function buildPreview(title, paths, stroke, opacity, cx, cy) {
        const column = webui.create('div');
        column.appendChild(webui.create('h4', { text: title, style: 'text-align:center;' }));
        const svg = svgElement('svg', {
            viewBox: '-200 -200 400 400',
            style: 'width:100%; height:300px; background:#f4f4f4; border:1px solid #ddd; border-radius:4px;',
        });
        svg.appendChild(svgElement('line', { x1: -200, y1: 0, x2: 200, y2: 0, stroke: '#ddd' }));
        svg.appendChild(svgElement('line', { x1: 0, y1: -200, x2: 0, y2: 200, stroke: '#ddd' }));
        paths.forEach(d => { svg.appendChild(svgElement('path', { d, fill: 'none', stroke, 'stroke-width': 2, opacity })); });
        svg.appendChild(svgElement('circle', { cx, cy, r: 3, fill: 'red' }));
        column.appendChild(svg);
        return column;
    }
    webui.define('app-svg-path-rotator', {
        preload: 'flex input-text input-message code button grid alert paper card',
        constructor() {
            const t = this;
            t.path = "M0 -70Q-7 -70 -7 -70Q-7 -60 -7 -60Q-7 -45 -7 -45Q-7 -35 -7 -35Q-7 -30 -7 -30Q0 -22 0 -22Q7 -30 7 -30Q7 -35 7 -35Q7 -45 7 -45Q7 -60 7 -60Q7 -70 7 -70z";
            t.cx = 0;
            t.cy = 0;
            t.angles = "0 45 90 135 180 225 270 315";
            t.precision = 0;
        },
        connected() {
            this.render();
        },
        render() {
            const t = this;
            t.innerHTML = '';
            const wrap = webui.create('webui-flex', { column: true, gap: 'var(--padding)' });
            t.appendChild(wrap);
            const card = webui.create('webui-paper', { elevation: 3, padding: true });
            wrap.appendChild(card);
            const formGrid = webui.create('webui-grid', { columns: '1fr', gap: 'var(--padding)' });
            card.appendChild(formGrid);
            const pathInput = webui.create('webui-input-message', {
                label: 'SVG Path Data',
                value: t.path,
                rows: 3,
                placeholder: 'e.g. M10 10 L50 50...'
            });
            pathInput.addEventListener('input', e => t.path = e.target.value);
            formGrid.appendChild(pathInput);
            const configGrid = webui.create('webui-flex', { wrap: true, align: 'end', gap: 'var(--padding)' });
            formGrid.appendChild(configGrid);
            const cxInput = webui.create('webui-input-text', {
                label: 'Center X',
                value: t.cx,
                type: 'number',
                compact: true,
                style: 'width:10ch;',
                min: -100,
                max: 100
            });
            cxInput.addEventListener('input', e => t.cx = parseFloat(e.target.value) || 0);
            configGrid.appendChild(cxInput);
            const cyInput = webui.create('webui-input-text', {
                label: 'Center Y',
                value: t.cy,
                type: 'number',
                compact: true,
                style: 'width:10ch;',
                min: -100,
                max: 100
            });
            cyInput.addEventListener('input', e => t.cy = parseFloat(e.target.value) || 0);
            configGrid.appendChild(cyInput);
            const precInput = webui.create('webui-input-text', {
                label: 'Precision',
                value: t.precision,
                type: 'number',
                compact: true,
                style: 'width:10ch;',
                min: 0,
                max: 10
            });
            precInput.addEventListener('input', e => t.precision = parseInt(e.target.value, 10) || 0);
            configGrid.appendChild(precInput);
            const anglesInput = webui.create('webui-input-text', {
                label: 'Angles (Space delimited degrees)',
                value: t.angles,
                compact: true,
                style: 'flex:1 1 30ch',
                placeholder: '0 90 180'
            });
            anglesInput.addEventListener('input', e => t.angles = e.target.value);
            configGrid.appendChild(anglesInput);
            const btnRow = webui.create('webui-flex', { justify: 'end' });
            const btn = webui.create('webui-button', { text: 'Calculate Paths', theme: 'primary' });
            btnRow.appendChild(btn);
            formGrid.appendChild(btnRow);
            const outputWrapper = webui.create('div');
            wrap.appendChild(outputWrapper);
            btn.addEventListener('click', async () => {
                outputWrapper.innerHTML = '';
                if (!t.path) {
                    outputWrapper.appendChild(webui.create('webui-alert', { theme: 'warning', text: 'Please enter a valid path string.', show: true }));
                    return;
                }
                try {
                    const result = await webui.worker.rotate_svg_path(t.path, t.cx, t.cy, t.angles, t.precision);
                    const previewGrid = webui.create('webui-grid', { columns: '1fr 1fr', gap: 'var(--padding)', style: 'margin-bottom: 20px;' });
                    outputWrapper.appendChild(previewGrid);
                    previewGrid.appendChild(buildPreview('Original', [t.path], 'black', 1, t.cx, t.cy));
                    previewGrid.appendChild(buildPreview('Result', result.split('\n'), 'blue', 0.7, t.cx, t.cy));
                    const codeBlock = webui.create('webui-code', {
                        language: 'text',
                        label: 'Rotated Paths (One per line)'
                    });
                    codeBlock.setValue(result);
                    outputWrapper.appendChild(codeBlock);
                } catch (err) {
                    console.error(err);
                    outputWrapper.appendChild(webui.create('webui-alert', { theme: 'danger', text: 'Error processing path. Please check your SVG syntax.', show: true }));
                }
            });
        }
    });
}
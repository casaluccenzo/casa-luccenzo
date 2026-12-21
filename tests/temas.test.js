// Pruebas del sistema de temas de color (js/temas.js, css/temas.css)
// y verificación matemática WCAG 2.1 (>= 4.5:1) de la paleta.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

// 1. Integración estática en css/main.css, sistema/index.html y sw.js
const mainCss = fs.readFileSync(path.join(root, 'css/main.css'), 'utf8');
assert.ok(mainCss.includes("@import url('temas.css?v=__APP_VERSION__');"), 'css/main.css debe importar temas.css');

const html = fs.readFileSync(path.join(root, 'sistema/index.html'), 'utf8');
const temasScriptIdx = html.indexOf('/js/temas.js?v=__APP_VERSION__');
const intlScriptIdx = html.indexOf('/js/intl-cache.js?v=__APP_VERSION__');
assert.ok(temasScriptIdx !== -1 && intlScriptIdx !== -1 && temasScriptIdx < intlScriptIdx, 'temas.js debe cargarse antes de intl-cache.js');

const btnTemaIdx = html.indexOf('id="btn-tema"');
const btnLockIdx = html.indexOf('id="btn-lock-user"');
assert.ok(btnTemaIdx !== -1 && btnLockIdx !== -1 && btnTemaIdx < btnLockIdx, '#btn-tema debe ir antes de #btn-lock-user');

// 2. Comportamiento de js/temas.js en sandbox VM
const temasSrc = fs.readFileSync(path.join(root, 'js/temas.js'), 'utf8');

function runTemas({ saved = null, elPuno = false } = {}) {
    const store = new Map();
    if (saved !== null) store.set('casa_lucenzo_tema', saved);
    const attrs = new Map();
    const classes = new Set();
    const listeners = {};
    const toasts = [];
    const btnListeners = {};
    const btn = {
        title: '',
        classList: {
            add: (c) => classes.add(c),
            contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => { btn[k] = v; },
        addEventListener: (ev, fn) => { btnListeners[ev] = fn; }
    };
    const document = {
        documentElement: {
            setAttribute: (k, v) => attrs.set(k, v),
            removeAttribute: (k) => attrs.delete(k),
            getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null)
        },
        addEventListener: (ev, fn) => { listeners[ev] = fn; },
        getElementById: (id) => (id === 'btn-tema' ? btn : null)
    };
    const window = {
        EL_PUNO_MODE: elPuno,
        UIManager: {
            showToast: (msg, icon) => toasts.push({ msg, icon })
        }
    };
    const localStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v))
    };
    vm.runInNewContext(temasSrc, { window, document, localStorage });
    const immediateTema = document.documentElement.getAttribute('data-tema');
    if (listeners.DOMContentLoaded) listeners.DOMContentLoaded();
    return {
        immediateTema,
        getTema: () => document.documentElement.getAttribute('data-tema'),
        getStored: () => (store.has('casa_lucenzo_tema') ? store.get('casa_lucenzo_tema') : null),
        click: () => btnListeners.click && btnListeners.click(),
        btn,
        classes,
        toasts
    };
}

// Sin localStorage: queda en original (sin data-tema)
const s1 = runTemas();
assert.strictEqual(s1.immediateTema, null);
assert.strictEqual(s1.getTema(), null);
assert.strictEqual(s1.classes.has('hidden'), false);
assert.ok(s1.btn.title.includes('Original'));

// Rotación completa: original -> oscuro -> claro -> claro-intenso -> original
s1.click();
assert.strictEqual(s1.getTema(), 'oscuro');
assert.strictEqual(s1.getStored(), 'oscuro');
s1.click();
assert.strictEqual(s1.getTema(), 'claro');
assert.strictEqual(s1.getStored(), 'claro');
s1.click();
assert.strictEqual(s1.getTema(), 'claro-intenso');
assert.strictEqual(s1.getStored(), 'claro-intenso');
s1.click();
assert.strictEqual(s1.getTema(), null);
assert.strictEqual(s1.getStored(), 'original');
assert.strictEqual(s1.toasts.length, 4);

// Recarga con tema guardado: se aplica de inmediato antes de DOMContentLoaded
const s2 = runTemas({ saved: 'claro' });
assert.strictEqual(s2.immediateTema, 'claro');
assert.strictEqual(s2.btn['aria-label'], 'Cambiar colores (ahora: Claro suave)');

// Valor desconocido en localStorage -> vuelve a original
const s3 = runTemas({ saved: 'inventado' });
assert.strictEqual(s3.immediateTema, null);

// El Puño: siempre original y botón oculto aunque haya tema guardado
const s4 = runTemas({ saved: 'claro', elPuno: true });
assert.strictEqual(s4.immediateTema, null);
assert.strictEqual(s4.getTema(), null);
assert.strictEqual(s4.classes.has('hidden'), true);

// 3. Verificación matemática WCAG 2.1 (>= 4.5:1) de la paleta
function hexToRgb(hex) {
    const clean = hex.replace('#', '');
    return [0, 2, 4].map(i => parseInt(clean.slice(i, i + 2), 16) / 255);
}
function luminance(hex) {
    const [r, g, b] = hexToRgb(hex).map(c => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(fg, bg) {
    const l1 = luminance(fg);
    const l2 = luminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const pairs = [
    // Oscuro
    ['oscuro texto sobre fondo', '#F7F1E3', '#0B1B3D'],
    ['oscuro texto sobre tarjeta', '#F7F1E3', '#17305F'],
    ['oscuro muted sobre fondo', '#B7C3D9', '#0B1B3D'],
    ['oscuro muted sobre tarjeta', '#B7C3D9', '#17305F'],
    ['oscuro precio sobre fondo', '#FFCB47', '#0B1B3D'],
    ['oscuro precio sobre tarjeta', '#FFCB47', '#17305F'],
    ['oscuro botón dorado', '#0B1B3D', '#FFCB47'],
    ['oscuro botón cobrar', '#0B1B3D', '#5FE3A4'],
    ['oscuro verde sobre fondo', '#5FE3A4', '#0B1B3D'],
    ['oscuro rojo sobre fondo', '#FF9C8C', '#0B1B3D'],
    ['oscuro pasteles título', '#FFA766', '#56301F'],
    ['oscuro bebidas título', '#5CC3FF', '#0F4468'],
    ['oscuro otros título', '#BD9CFF', '#41307A'],
    ['oscuro pasteles texto', '#F7F1E3', '#56301F'],
    ['oscuro bebidas texto', '#F7F1E3', '#0F4468'],
    ['oscuro otros texto', '#F7F1E3', '#41307A'],
    // Claro suave
    ['claro texto sobre fondo', '#14284B', '#FBF6EC'],
    ['claro texto sobre tarjeta', '#14284B', '#FFFFFF'],
    ['claro muted sobre fondo', '#4F5B75', '#FBF6EC'],
    ['claro muted sobre tarjeta', '#4F5B75', '#FFFFFF'],
    ['claro precio sobre fondo', '#7A5810', '#FBF6EC'],
    ['claro precio sobre tarjeta', '#7A5810', '#FFFFFF'],
    ['claro botón dorado', '#14284B', '#E0B954'],
    ['claro botón cobrar', '#FFFFFF', '#1C6446'],
    ['claro verde sobre fondo', '#1C6446', '#FBF6EC'],
    ['claro rojo sobre fondo', '#A3362B', '#FBF6EC'],
    ['claro pasteles título', '#9A4A12', '#FCE6D4'],
    ['claro bebidas título', '#145A85', '#DDECF8'],
    ['claro otros título', '#5E3FA0', '#EAE2F6'],
    ['claro pasteles texto', '#14284B', '#FCE6D4'],
    ['claro bebidas texto', '#14284B', '#DDECF8'],
    ['claro otros texto', '#14284B', '#EAE2F6'],
    // Claro intenso
    ['claro-intenso texto sobre fondo', '#0F2557', '#FFF4DC'],
    ['claro-intenso texto sobre tarjeta', '#0F2557', '#FFFFFF'],
    ['claro-intenso muted sobre fondo', '#3F4C6B', '#FFF4DC'],
    ['claro-intenso muted sobre tarjeta', '#3F4C6B', '#FFFFFF'],
    ['claro-intenso precio sobre fondo', '#6B4700', '#FFF4DC'],
    ['claro-intenso precio sobre tarjeta', '#6B4700', '#FFFFFF'],
    ['claro-intenso botón dorado', '#0F2557', '#F5B921'],
    ['claro-intenso botón cobrar', '#FFFFFF', '#0B5C3B'],
    ['claro-intenso verde sobre fondo', '#0B5C3B', '#FFF4DC'],
    ['claro-intenso rojo sobre fondo', '#A3241A', '#FFF4DC'],
    ['claro-intenso pasteles título', '#8A3D08', '#FFCFA3'],
    ['claro-intenso bebidas título', '#0E4C74', '#B5DFFB'],
    ['claro-intenso otros título', '#51318F', '#D9C6FA'],
    ['claro-intenso pasteles texto', '#0F2557', '#FFCFA3'],
    ['claro-intenso bebidas texto', '#0F2557', '#B5DFFB'],
    ['claro-intenso otros texto', '#0F2557', '#D9C6FA']
];

const below = [];
for (const [label, fg, bg] of pairs) {
    const ratio = contrast(fg, bg);
    if (ratio < 4.5) below.push(`${label}: ${ratio.toFixed(2)} (${fg} sobre ${bg})`);
}
assert.deepStrictEqual(below, [], `Contraste WCAG < 4.5 detectado:\n${below.join('\n')}`);

console.log(`temas.test.js: OK (${pairs.length} pares WCAG >= 4.5:1)`);

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { injectVersion } = require('../scripts/inject-version');
const { minifyCss } = require('../scripts/minify-css');
const { minifyJs } = require('../scripts/minify-js');
const { resolveHtmlPartialsFile } = require('../scripts/html-partials');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'iv-'));
fs.mkdirSync(path.join(tmp, 'sistema'), { recursive: true });
fs.mkdirSync(path.join(tmp, 'img'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'sw.js'), "const APP_VERSION = '__APP_VERSION__';\n");
fs.writeFileSync(path.join(tmp, 'sistema', 'index.html'),
  '<link href="/css/main.css?v=__APP_VERSION__">\n' +
  '<script src="/js/app.js?v=__APP_VERSION__"></script>\n' +
  '<span>v__APP_VERSION__</span>\n');
// un binario que NO debe tocarse
fs.writeFileSync(path.join(tmp, 'img', 'logo.jpg'), Buffer.from([0xff, 0xd8, 0xff]));

injectVersion(tmp, '1.2.3');

const sw = fs.readFileSync(path.join(tmp, 'sw.js'), 'utf8');
const html = fs.readFileSync(path.join(tmp, 'sistema', 'index.html'), 'utf8');

assert.strictEqual(sw, "const APP_VERSION = '1.2.3';\n", 'sw.js version not injected');
assert.ok(html.includes('main.css?v=1.2.3'), 'css ?v= not injected');
assert.ok(html.includes('app.js?v=1.2.3'), 'js ?v= not injected');
assert.ok(html.includes('<span>v1.2.3</span>'), 'footer token not injected');
assert.ok(!html.includes('__APP_VERSION__'), 'token still present in html');
assert.deepStrictEqual(
  [...fs.readFileSync(path.join(tmp, 'img', 'logo.jpg'))],
  [0xff, 0xd8, 0xff],
  'binary file was modified'
);

fs.rmSync(tmp, { recursive: true, force: true });

// Verificar que minifyCss compacta sin romper calc(), strings ni selectores :hover
const cssSample = `
/* comentario de prueba */
.parent :hover {
    width: calc(100% - 16px);
    content: "/* no borrar */  espacios";
    background: url('data:image/svg+xml;utf8,<svg></svg>');
}
`;
const cssMin = minifyCss(cssSample);
assert.ok(!cssMin.includes('comentario de prueba'), 'minifyCss must strip comments');
assert.ok(cssMin.includes('.parent :hover{'), 'minifyCss must preserve descendant pseudo-class space');
assert.ok(cssMin.includes('calc(100% - 16px)'), 'minifyCss must preserve spaces inside calc()');
assert.ok(cssMin.includes('"/* no borrar */  espacios"'), 'minifyCss must preserve quoted strings');
assert.ok(cssMin.includes("url('data:image/svg+xml;utf8,<svg></svg>')"), 'minifyCss must preserve data URI strings');
assert.ok(cssMin.length < cssSample.length, 'minifyCss must reduce size');

// Verificar que minifyJs reduce tamaño preservando identificadores globales, strings y sintaxis moderna
const jsSample = `
// comentario de prueba
function renderGlobalDemo(orderItem) {
    const label = orderItem?.name ?? 'Sin nombre';
    const url = "https://www.casalucenzo.com/?a=1&b=2";
    return \`\${label} -> \${url}\`;
}
`;
const jsMin = minifyJs(jsSample, 'demo.js');
assert.ok(!jsMin.includes('comentario de prueba'), 'minifyJs must strip comments');
assert.ok(jsMin.includes('function renderGlobalDemo(orderItem)'), 'minifyJs must preserve global identifiers');
assert.ok(jsMin.includes('https://www.casalucenzo.com/?a=1&b=2'), 'minifyJs must preserve URLs');
assert.ok(jsMin.includes('?.') && jsMin.includes('??'), 'minifyJs must preserve modern ES2020 syntax');
assert.ok(jsMin.length < jsSample.length, 'minifyJs must reduce size');

// Verificar que el partial del panel admin se resuelve correctamente sin dejar directivas crudas
const composedSistema = resolveHtmlPartialsFile(path.join(__dirname, '..', 'sistema', 'index.html'));
assert.ok(composedSistema.includes('id="view-admin-dashboard"'), 'composed sistema/index.html must include #view-admin-dashboard');
assert.ok(!composedSistema.includes('<!-- @include'), 'composed sistema/index.html must not leave @include directives');

console.log('build.test.js: OK');

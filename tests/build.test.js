const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { injectVersion } = require('../scripts/inject-version');
const { minifyCss } = require('../scripts/minify-css');
const { minifyJs } = require('../scripts/minify-js');
const { bundleSistemaAssets } = require('../scripts/bundle-assets');
const { verifyBuild } = require('../scripts/verify-build');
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

// Verificar bundleSistemaAssets (CSS + JS con hash por contenido y precache SW)
const bTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-bundle-'));
fs.mkdirSync(path.join(bTmp, 'css'), { recursive: true });
fs.mkdirSync(path.join(bTmp, 'js'), { recursive: true });
fs.mkdirSync(path.join(bTmp, 'sistema'), { recursive: true });
fs.writeFileSync(path.join(bTmp, 'css', 'variables.css'), ':root { --gold: #c9a24a; }\n');
fs.writeFileSync(path.join(bTmp, 'css', 'layout.css'), 'body { margin: 0; }\n');
fs.writeFileSync(path.join(bTmp, 'css', 'components.css'), '.btn { color: var(--gold); }\n');
fs.writeFileSync(path.join(bTmp, 'css', 'main.css'),
    "@import url('variables.css?v=9.9.9');\n@import url('layout.css?v=9.9.9');\n@import url('components.css?v=9.9.9');\n");
fs.writeFileSync(path.join(bTmp, 'js', 'server-clock.js'), 'window.__clockTest = 1;\n');
const demoScripts = ['server-clock.js'];
for (let i = 1; i <= 10; i++) {
    const name = `mod-${i}.js`;
    demoScripts.push(name);
    fs.writeFileSync(path.join(bTmp, 'js', name), `function demoMod${i}() { return ${i}; }\n`);
}
fs.writeFileSync(
    path.join(bTmp, 'sistema', 'index.html'),
    '<!DOCTYPE html><html><head>\n' +
    '    <link rel="stylesheet" href="/css/main.css?v=9.9.9">\n' +
    demoScripts.map(f => `    <script src="/js/${f}?v=9.9.9"></script>`).join('\n') +
    '\n</head><body></body></html>\n'
);
fs.writeFileSync(
    path.join(bTmp, 'sw.js'),
    `const APP_VERSION = '9.9.9';\n` +
    `const SCRIPTS = [\n${demoScripts.map(f => `  '${f}'`).join(',\n')}\n].map(file => \`/js/\${file}?v=\${APP_VERSION}\`);\n` +
    `const ASSETS_TO_CACHE = [\n` +
    `  '/sistema/',\n` +
    `  \`/css/main.css?v=\${APP_VERSION}\`,\n` +
    `  \`/css/variables.css?v=\${APP_VERSION}\`,\n` +
    `  \`/css/layout.css?v=\${APP_VERSION}\`,\n` +
    `  \`/css/components.css?v=\${APP_VERSION}\`,\n` +
    `  ...SCRIPTS\n];\n`
);
const bRes = bundleSistemaAssets(bTmp, '9.9.9');
assert.match(bRes.cssBundleFile, /^main\.[0-9a-f]{8}\.css$/);
assert.match(bRes.jsBundleFile, /^pos\.bundle\.[0-9a-f]{8}\.js$/);
assert.strictEqual(bRes.bundledScriptsCount, 10);
const bCss = fs.readFileSync(path.join(bTmp, 'css', bRes.cssBundleFile), 'utf8');
assert.ok(!bCss.includes('@import'), 'bundled CSS must inline all @import rules');
assert.ok(bCss.includes('--gold') && bCss.includes('.btn{color:var(--gold)}'), 'bundled CSS must contain all 3 stylesheets');
const bJs = fs.readFileSync(path.join(bTmp, 'js', bRes.jsBundleFile), 'utf8');
assert.ok(bJs.includes('demoMod1') && bJs.includes('demoMod10'), 'bundled JS must contain all post-CDN scripts');
const bHtml = fs.readFileSync(path.join(bTmp, 'sistema', 'index.html'), 'utf8');
assert.ok(bHtml.includes(`/css/${bRes.cssBundleFile}?v=9.9.9`), 'HTML must reference hashed CSS');
assert.strictEqual((bHtml.match(/<script src="\/js\//g) || []).length, 2, 'HTML must keep only 2 local JS tags');
assert.ok(bHtml.includes('/js/server-clock.js?v=9.9.9') && bHtml.includes(`/js/${bRes.jsBundleFile}?v=9.9.9`));
const bSw = fs.readFileSync(path.join(bTmp, 'sw.js'), 'utf8');
assert.ok(bSw.includes(`'${bRes.jsBundleFile}'`) && bSw.includes(`'server-clock.js'`), 'sw.js must precache server-clock + hashed JS bundle');
assert.ok(bSw.includes(`/css/${bRes.cssBundleFile}?v=\${APP_VERSION}`), 'sw.js must precache hashed CSS bundle');
assert.ok(!bSw.includes('/css/variables.css') && !bSw.includes('/css/layout.css') && !bSw.includes('/css/components.css'), 'sw.js must drop separate CSS precache entries');
fs.rmSync(bTmp, { recursive: true, force: true });

// Determinismo de hash entre CRLF (Windows) y LF (Linux/Vercel)
function makeBundleFixture(eol) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-eol-'));
    fs.mkdirSync(path.join(dir, 'css'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'js'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'sistema'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'css', 'variables.css'), `:root { --g: 1; }${eol}.el-puno-menu-banner { display: flex; }${eol}`);
    fs.writeFileSync(path.join(dir, 'css', 'main.css'), `@import url('variables.css?v=1.0.0');${eol}`);
    fs.writeFileSync(path.join(dir, 'js', 'server-clock.js'), `window.__clk = 1;${eol}`);
    const scripts = ['server-clock.js'];
    for (let i = 1; i <= 10; i++) {
        const f = `m-${i}.js`;
        scripts.push(f);
        fs.writeFileSync(path.join(dir, 'js', f), `function fn${i}() {${eol}  return ${i};${eol}}${eol}`);
    }
    fs.writeFileSync(
        path.join(dir, 'sistema', 'index.html'),
        `<link rel="stylesheet" href="/css/main.css?v=1.0.0">${eol}` +
        scripts.map(f => `<script src="/js/${f}?v=1.0.0"></script>`).join(eol) + eol
    );
    fs.writeFileSync(
        path.join(dir, 'sw.js'),
        `const APP_VERSION = '1.0.0';${eol}` +
        `const SCRIPTS = [${eol}${scripts.map(f => `  '${f}'`).join(',' + eol)}${eol}].map(file => \`/js/\${file}?v=\${APP_VERSION}\`);${eol}` +
        `const ASSETS_TO_CACHE = [${eol}  \`/css/main.css?v=\${APP_VERSION}\`,${eol}  \`/css/variables.css?v=\${APP_VERSION}\`,${eol}  \`/css/layout.css?v=\${APP_VERSION}\`,${eol}  \`/css/components.css?v=\${APP_VERSION}\`,${eol}  ...SCRIPTS${eol}];${eol}`
    );
    const res = bundleSistemaAssets(dir, '1.0.0');
    fs.rmSync(dir, { recursive: true, force: true });
    return res;
}
const lfRes = makeBundleFixture('\n');
const crlfRes = makeBundleFixture('\r\n');
assert.strictEqual(lfRes.cssBundleFile, crlfRes.cssBundleFile, 'CSS hash must match between LF and CRLF');
assert.strictEqual(lfRes.jsBundleFile, crlfRes.jsBundleFile, 'JS hash must match between LF and CRLF');

// Verificar headers immutable en vercel.json para los bundles con hash
const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
for (const src of ['/js/pos.bundle.(.*).js', '/css/main.(.*).css']) {
    assert.ok(
        vercel.headers.some(h => h.source === src && h.headers.some(kv => kv.key === 'Cache-Control' && kv.value.includes('immutable'))),
        `vercel.json must set Cache-Control immutable for ${src}`
    );
}

// Verificar que verifyBuild valida una build válida y rechaza parciales, tokens o SRI faltante
const vTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-vbuild-'));
fs.mkdirSync(path.join(vTmp, 'css'), { recursive: true });
fs.mkdirSync(path.join(vTmp, 'js'), { recursive: true });
fs.mkdirSync(path.join(vTmp, 'sistema'), { recursive: true });
fs.mkdirSync(path.join(vTmp, 'factura'), { recursive: true });
const sri = (n) => Array(n).fill('<script integrity="sha384-abc"></script>').join('');
fs.writeFileSync(path.join(vTmp, 'css', 'main.12345678.css'), 'body{margin:0}.el-puno-menu-banner{display:flex}');
fs.writeFileSync(path.join(vTmp, 'js', 'server-clock.js'), 'window.__c=1;');
fs.writeFileSync(path.join(vTmp, 'js', 'pos.bundle.abcdef12.js'), 'window.__b=1;');
fs.writeFileSync(path.join(vTmp, 'sistema', 'index.html'),
    '<link rel="stylesheet" href="/css/main.12345678.css?v=2.0.0">' +
    '<script src="/js/server-clock.js?v=2.0.0"></script>' +
    '<script src="/js/pos.bundle.abcdef12.js?v=2.0.0"></script>' +
    '<section id="view-admin-dashboard"></section>' + sri(4));
fs.writeFileSync(path.join(vTmp, 'index.html'), sri(1));
fs.writeFileSync(path.join(vTmp, 'pedido.html'), sri(1));
fs.writeFileSync(path.join(vTmp, 'factura', 'index.html'), sri(2));
fs.writeFileSync(path.join(vTmp, 'sistema', 'centro-control.html'), sri(2));
fs.writeFileSync(path.join(vTmp, 'sw.js'),
    "const APP_VERSION='2.0.0';const ASSETS=['/css/main.12345678.css','server-clock.js','pos.bundle.abcdef12.js'];");
const vOk = verifyBuild(vTmp, '2.0.0');
assert.strictEqual(vOk.cssBundle, 'main.12345678.css');
assert.strictEqual(vOk.jsBundle, 'pos.bundle.abcdef12.js');
assert.throws(() => verifyBuild(vTmp, '9.9.9'), /versión|server-clock/i, 'verifyBuild debe fallar con versión distinta');
fs.writeFileSync(path.join(vTmp, 'pedido.html'), '__APP_VERSION__' + sri(1));
assert.throws(() => verifyBuild(vTmp, '2.0.0'), /__APP_VERSION__/i, 'verifyBuild debe rechazar __APP_VERSION__ en pedido.html');
fs.writeFileSync(path.join(vTmp, 'pedido.html'), '<html></html>');
assert.throws(() => verifyBuild(vTmp, '2.0.0'), /sha384/i, 'verifyBuild debe rechazar pedido.html sin SRI');
fs.writeFileSync(path.join(vTmp, 'pedido.html'), sri(1));
fs.mkdirSync(path.join(vTmp, 'sistema', 'partials'));
assert.throws(() => verifyBuild(vTmp, '2.0.0'), /partials/i, 'verifyBuild debe rechazar www/sistema/partials');
fs.rmSync(vTmp, { recursive: true, force: true });

console.log('build.test.js: OK');

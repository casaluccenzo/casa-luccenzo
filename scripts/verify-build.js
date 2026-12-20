// @ts-check
// Puerta de verificación automática sobre la carpeta construida (`www/`).
// Se corre en CI después de `npm run build` y localmente con `npm run verify:build`.
// Detecta parciales sin resolver, bundles rotos, hashes faltantes o versiones desfasadas.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/**
 * Valida los artefactos generados en `wwwDir` contra `expectedVersion`.
 * Lanza Error descriptivo si algún invariante falla.
 * @param {string} wwwDir
 * @param {string} expectedVersion
 * @returns {{ cssBundle: string, jsBundle: string, version: string }}
 */
function verifyBuild(wwwDir, expectedVersion) {
    const abs = path.resolve(wwwDir);
    const read = (rel) => {
        const p = path.join(abs, rel);
        if (!fs.existsSync(p)) throw new Error(`verifyBuild: falta archivo requerido ${rel}`);
        return fs.readFileSync(p, 'utf8');
    };

    if (fs.existsSync(path.join(abs, 'sistema', 'partials'))) {
        throw new Error('verifyBuild: www/sistema/partials no debe publicarse tras el build');
    }

    const html = read('sistema/index.html');
    if (!html.includes('id="view-admin-dashboard"')) {
        throw new Error('verifyBuild: sistema/index.html no incluye #view-admin-dashboard compuesto');
    }
    if (html.includes('<!-- @include')) {
        throw new Error('verifyBuild: sistema/index.html contiene directivas @include sin resolver');
    }
    if (html.includes('__APP_VERSION__')) {
        throw new Error('verifyBuild: sistema/index.html aún contiene el placeholder __APP_VERSION__');
    }

    const jsMatches = [...html.matchAll(/<script src="\/js\/([^"?]+)\?v=([^"]+)"><\/script>/g)];
    if (jsMatches.length !== 2) {
        throw new Error(`verifyBuild: se esperaban exactamente 2 <script src="/js/..."> locales (hallados: ${jsMatches.length})`);
    }
    if (jsMatches[0][1] !== 'server-clock.js' || jsMatches[0][2] !== expectedVersion) {
        throw new Error(`verifyBuild: primer script debe ser server-clock.js?v=${expectedVersion} (hallado: ${jsMatches[0][1]}?v=${jsMatches[0][2]})`);
    }
    const jsBundle = jsMatches[1][1];
    if (!/^pos\.bundle\.[0-9a-f]{8}\.js$/.test(jsBundle) || jsMatches[1][2] !== expectedVersion) {
        throw new Error(`verifyBuild: segundo script debe ser pos.bundle.<hash>.js?v=${expectedVersion} (hallado: ${jsBundle}?v=${jsMatches[1][2]})`);
    }

    const cssMatches = [...html.matchAll(/<link rel="stylesheet" href="\/css\/([^"?]+)\?v=([^"]+)">/g)];
    if (cssMatches.length !== 1) {
        throw new Error(`verifyBuild: se esperaba exactamente 1 <link rel="stylesheet" href="/css/..."> local (hallados: ${cssMatches.length})`);
    }
    const cssBundle = cssMatches[0][1];
    if (!/^main\.[0-9a-f]{8}\.css$/.test(cssBundle) || cssMatches[0][2] !== expectedVersion) {
        throw new Error(`verifyBuild: CSS principal debe ser main.<hash>.css?v=${expectedVersion} (hallado: ${cssBundle}?v=${cssMatches[0][2]})`);
    }

    const cssContent = read(`css/${cssBundle}`);
    if (cssContent.includes('@import')) {
        throw new Error(`verifyBuild: css/${cssBundle} aún contiene @import sin inlinear`);
    }
    if (!cssContent.includes('el-puno-menu-banner')) {
        throw new Error(`verifyBuild: css/${cssBundle} no incluye estilos de el-puno.css`);
    }

    const sriChecks = [
        ['sistema/index.html', html, 4],
        ['index.html', read('index.html'), 1],
        ['pedido.html', read('pedido.html'), 1],
        ['factura/index.html', read('factura/index.html'), 2],
        ['sistema/centro-control.html', read('sistema/centro-control.html'), 2]
    ];
    for (const [rel, content, minSri] of sriChecks) {
        if (String(content).includes('__APP_VERSION__')) {
            throw new Error(`verifyBuild: ${rel} aún contiene el placeholder __APP_VERSION__`);
        }
        const sriCount = (String(content).match(/integrity="sha384-/g) || []).length;
        if (sriCount < Number(minSri)) {
            throw new Error(`verifyBuild: ${rel} requiere >= ${minSri} integrity="sha384-" (hallados: ${sriCount})`);
        }
    }

    const clockContent = read('js/server-clock.js');
    new vm.Script(clockContent, { filename: 'js/server-clock.js' });

    const bundleContent = read(`js/${jsBundle}`);
    new vm.Script(bundleContent, { filename: `js/${jsBundle}` });

    const swContent = read('sw.js');
    new vm.Script(swContent, { filename: 'sw.js' });
    if (swContent.includes('__APP_VERSION__') || !swContent.includes(expectedVersion)) {
        throw new Error(`verifyBuild: sw.js no tiene la versión esperada ${expectedVersion}`);
    }
    if (!swContent.includes(jsBundle) || !swContent.includes(cssBundle) || !swContent.includes('server-clock.js')) {
        throw new Error('verifyBuild: sw.js no precachea server-clock.js + bundles con hash esperados');
    }

    return { cssBundle, jsBundle, version: expectedVersion };
}

if (require.main === module) {
    const root = path.resolve(__dirname, '..');
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const res = verifyBuild(path.join(root, 'www'), pkg.version);
    console.log(`✅ verify-build OK (v${res.version}): ${res.cssBundle} + ${res.jsBundle}`);
}

module.exports = { verifyBuild };

// @ts-check
// Empaquetado CSS + JS con hash por contenido para /sistema/ en scripts/build.js.
// Reduce el arranque local de 56 requests (4 CSS en cascada + 52 JS) a 3 requests
// (main.<hash>.css, server-clock.js y pos.bundle.<hash>.js) y encoge el precache
// de www/sw.js sin tocar los scripts fuente ni romper `npm run dev`.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { minifyCss } = require('./minify-css');
const { minifyJs } = require('./minify-js');

/**
 * Calcula un hash SHA-256 corto (8 hex) del contenido en UTF-8.
 * @param {string} content
 * @returns {string}
 */
function shortHash(content) {
    return crypto.createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 8);
}

/**
 * Genera `www/css/main.<hash>.css` y `www/js/pos.bundle.<hash>.js`, reescribe
 * las referencias en `www/sistema/index.html` y actualiza el precache de `www/sw.js`.
 * @param {string} destDir
 * @param {string} appVersion
 * @returns {{ cssBundleFile: string, jsBundleFile: string, cssBytes: number, jsBytes: number, bundledScriptsCount: number }}
 */
function bundleSistemaAssets(destDir, appVersion) {
    const cssDir = path.resolve(destDir, 'css');
    const jsDir = path.resolve(destDir, 'js');
    const sistemaIndexPath = path.resolve(destDir, 'sistema', 'index.html');
    const swPath = path.resolve(destDir, 'sw.js');

    if (!fs.existsSync(sistemaIndexPath)) {
        throw new Error(`bundleSistemaAssets: no existe ${sistemaIndexPath}`);
    }
    if (!fs.existsSync(swPath)) {
        throw new Error(`bundleSistemaAssets: no existe ${swPath}`);
    }

    let html = fs.readFileSync(sistemaIndexPath, 'utf8');
    let sw = fs.readFileSync(swPath, 'utf8');

    // --- Paso A: Bundle CSS (inlining de @import de css/main.css) ---
    const mainCssPath = path.join(cssDir, 'main.css');
    if (!fs.existsSync(mainCssPath)) {
        throw new Error(`bundleSistemaAssets: no existe ${mainCssPath}`);
    }
    const rawMainCss = fs.readFileSync(mainCssPath, 'utf8');
    const importRe = /@import\s+url\(\s*['"]?([^'")?]+)(?:\?[^'")]*)?['"]?\s*\)\s*;/g;
    const inlinedCss = rawMainCss.replace(importRe, (_match, relCss) => {
        const targetCss = path.resolve(cssDir, relCss);
        const relCheck = path.relative(cssDir, targetCss);
        if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
            throw new Error(`@import CSS fuera de css/: ${relCss}`);
        }
        if (!fs.existsSync(targetCss)) {
            throw new Error(`CSS importado no encontrado: ${relCss}`);
        }
        return fs.readFileSync(targetCss, 'utf8') + '\n';
    });

    const minCss = minifyCss(inlinedCss.replace(/\r\n/g, '\n')).replace(/\r\n/g, '\n');
    const cssHash = shortHash(minCss);
    const cssBundleFile = `main.${cssHash}.css`;
    fs.writeFileSync(path.join(cssDir, cssBundleFile), minCss, 'utf8');

    const mainCssRef = `/css/main.css?v=${appVersion}`;
    if (!html.includes(mainCssRef)) {
        throw new Error(`bundleSistemaAssets: no se encontró "${mainCssRef}" en ${sistemaIndexPath}`);
    }
    html = html.replace(mainCssRef, `/css/${cssBundleFile}?v=${appVersion}`);

    // --- Paso B: Bundle JS (concatena todos los scripts locales post-CDN en orden) ---
    const escVer = appVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const scriptTagRe = new RegExp(`^([ \\t]*)<script src="/js/([^"?]+)\\?v=${escVer}"></script>[ \\t]*\\r?$`, 'gm');
    const foundScripts = [];
    let m;
    while ((m = scriptTagRe.exec(html)) !== null) {
        foundScripts.push({
            fullMatch: m[0],
            indent: m[1],
            rel: m[2]
        });
    }

    if (foundScripts.length < 11) {
        throw new Error(`bundleSistemaAssets: se esperaban >= 11 scripts locales en sistema/index.html (hallados: ${foundScripts.length})`);
    }
    if (foundScripts[0].rel !== 'server-clock.js') {
        throw new Error(`bundleSistemaAssets: el primer script local debe ser server-clock.js (hallado: ${foundScripts[0].rel})`);
    }

    const postCdnScripts = foundScripts.slice(1);
    const combinedParts = [];
    for (const s of postCdnScripts) {
        const scriptPath = path.resolve(jsDir, s.rel);
        const relCheck = path.relative(jsDir, scriptPath);
        if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
            throw new Error(`Script JS fuera de js/: ${s.rel}`);
        }
        if (!fs.existsSync(scriptPath)) {
            throw new Error(`Script JS no encontrado para bundling: ${s.rel}`);
        }
        combinedParts.push(`// === ${s.rel} ===\n` + fs.readFileSync(scriptPath, 'utf8').replace(/\r\n/g, '\n'));
    }

    const combinedJs = combinedParts.join('\n;\n');
    const minifiedJs = minifyJs(combinedJs, 'pos.bundle.js').replace(/\r\n/g, '\n');
    // Verifica que la concatenación + minificación no produzca colisiones ni SyntaxError.
    new vm.Script(minifiedJs, { filename: 'pos.bundle.js' });

    const jsHash = shortHash(minifiedJs);
    const jsBundleFile = `pos.bundle.${jsHash}.js`;
    fs.writeFileSync(path.join(jsDir, jsBundleFile), minifiedJs, 'utf8');

    const bundleTag = `${postCdnScripts[0].indent}<script src="/js/${jsBundleFile}?v=${appVersion}"></script>`;
    const firstTagIdx = html.indexOf(postCdnScripts[0].fullMatch);
    if (firstTagIdx === -1) {
        throw new Error('bundleSistemaAssets: no se pudo ubicar el primer <script> post-CDN');
    }
    html = html.slice(0, firstTagIdx) + bundleTag + html.slice(firstTagIdx + postCdnScripts[0].fullMatch.length);
    for (let i = 1; i < postCdnScripts.length; i++) {
        const lineRe = new RegExp(`\\r?\\n?${postCdnScripts[i].fullMatch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
        html = html.replace(lineRe, '');
    }

    fs.writeFileSync(sistemaIndexPath, html, 'utf8');

    // --- Paso C: Actualizar precache en www/sw.js ---
    const scriptsArrayRe = /const SCRIPTS = \[[\s\S]*?\]\.map\(file => `\/js\/\$\{file\}\?v=\$\{APP_VERSION\}`\);/;
    if (!scriptsArrayRe.test(sw)) {
        throw new Error('bundleSistemaAssets: no se encontró el bloque `const SCRIPTS = [...]` en www/sw.js');
    }
    sw = sw.replace(
        scriptsArrayRe,
        `const SCRIPTS = [\n  'server-clock.js',\n  '${jsBundleFile}'\n].map(file => \`/js/\${file}?v=\${APP_VERSION}\`);`
    );

    const cssCacheRe = /`\/css\/main\.css\?v=\$\{APP_VERSION\}`,[\r\n]+\s*`\/css\/variables\.css\?v=\$\{APP_VERSION\}`,[\r\n]+\s*`\/css\/layout\.css\?v=\$\{APP_VERSION\}`,[\r\n]+\s*`\/css\/components\.css\?v=\$\{APP_VERSION\}`,/;
    if (!cssCacheRe.test(sw)) {
        throw new Error('bundleSistemaAssets: no se encontraron las 4 entradas CSS en ASSETS_TO_CACHE de www/sw.js');
    }
    sw = sw.replace(cssCacheRe, `\`/css/${cssBundleFile}?v=\${APP_VERSION}\`,`);

    fs.writeFileSync(swPath, sw, 'utf8');

    return {
        cssBundleFile,
        jsBundleFile,
        cssBytes: Buffer.byteLength(minCss, 'utf8'),
        jsBytes: Buffer.byteLength(minifiedJs, 'utf8'),
        bundledScriptsCount: postCdnScripts.length
    };
}

module.exports = { bundleSistemaAssets };

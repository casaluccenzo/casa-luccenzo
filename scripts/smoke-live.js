// @ts-check
// Smoke test en vivo contra producción (`npm run smoke`).
// Verifica versión de Service Worker, /sistema/, /admin, /centro-control
// y que los bundles CSS/JS con hash respondan HTTP 200 con caché immutable.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_BASE = 'https://www.casalucenzo.com';

async function fetchText(url) {
    const resp = await fetch(url, { headers: { 'Cache-Control': 'no-cache' } });
    const text = await resp.text();
    return { status: resp.status, headers: resp.headers, text };
}

/**
 * Ejecuta las comprobaciones en vivo sobre `baseUrl` para `expectedVersion`.
 * @param {string} baseUrl
 * @param {string} expectedVersion
 */
async function runSmoke(baseUrl, expectedVersion) {
    const base = baseUrl.replace(/\/+$/, '');
    const escVer = expectedVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const checks = [];

    const sw = await fetchText(`${base}/sw.js`);
    if (sw.status !== 200) throw new Error(`/sw.js HTTP ${sw.status}`);
    if (!sw.text.includes(expectedVersion)) throw new Error(`/sw.js no contiene versión ${expectedVersion}`);
    checks.push(`sw.js v${expectedVersion}`);

    for (const route of ['/sistema/', '/admin']) {
        const page = await fetchText(`${base}${route}`);
        if (page.status !== 200) throw new Error(`${route} HTTP ${page.status}`);
        if (!page.text.includes('id="view-admin-dashboard"')) throw new Error(`${route} sin #view-admin-dashboard`);
        if (page.text.includes('<!-- @include')) throw new Error(`${route} tiene @include sin resolver`);
        const cssMatch = page.text.match(new RegExp(`/css/main\\.[0-9a-f]{8}\\.css\\?v=${escVer}`));
        const jsMatch = page.text.match(new RegExp(`/js/pos\\.bundle\\.[0-9a-f]{8}\\.js\\?v=${escVer}`));
        if (!cssMatch) throw new Error(`${route} sin referencia a main.<hash>.css?v=${expectedVersion}`);
        if (!jsMatch) throw new Error(`${route} sin referencia a pos.bundle.<hash>.js?v=${expectedVersion}`);

        if (route === '/sistema/') {
            for (const [label, rel] of [['CSS bundle', cssMatch[0]], ['JS bundle', jsMatch[0]]]) {
                const asset = await fetchText(`${base}${rel}`);
                if (asset.status !== 200) throw new Error(`${label} ${rel} HTTP ${asset.status}`);
                const cc = asset.headers.get('cache-control') || '';
                if (!cc.includes('immutable')) throw new Error(`${label} ${rel} sin Cache-Control immutable (recibido: ${cc})`);
                checks.push(`${label} OK (${rel})`);
            }
        }
        checks.push(`${route} HTTP 200`);
    }

    const ccPage = await fetchText(`${base}/centro-control`);
    if (ccPage.status !== 200) throw new Error(`/centro-control HTTP ${ccPage.status}`);
    checks.push('/centro-control HTTP 200');

    return checks;
}

if (require.main === module) {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
    const baseUrl = process.argv[2] || process.env.SMOKE_URL || DEFAULT_BASE;
    runSmoke(baseUrl, pkg.version)
        .then(lines => {
            console.log(`✅ smoke-live OK (${baseUrl}, v${pkg.version}):`);
            for (const l of lines) console.log('  - ' + l);
        })
        .catch(err => {
            console.error(`❌ smoke-live FAIL: ${err.message}`);
            process.exit(1);
        });
}

module.exports = { runSmoke };

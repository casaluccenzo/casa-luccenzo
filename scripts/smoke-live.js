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

    const rootPage = await fetchText(`${base}/`);
    if (rootPage.status !== 200) throw new Error(`/ HTTP ${rootPage.status}`);
    checks.push('/ HTTP 200');

    const pedidoPage = await fetchText(`${base}/pedido.html`);
    if (pedidoPage.status !== 200) throw new Error(`/pedido.html HTTP ${pedidoPage.status}`);
    if (!pedidoPage.text.includes('integrity="sha384-')) throw new Error('/pedido.html sin SRI integrity="sha384-"');
    if (!pedidoPage.text.includes('formatOrderTotal')) throw new Error('/pedido.html sin formatOrderTotal');
    checks.push('/pedido.html HTTP 200 (SRI + total Bs)');

    const facturaPage = await fetchText(`${base}/factura/`);
    if (facturaPage.status !== 200) throw new Error(`/factura/ HTTP ${facturaPage.status}`);
    checks.push('/factura/ HTTP 200');

    const elPunoPage = await fetchText(`${base}/el-puno/`);
    if (elPunoPage.status !== 200) throw new Error(`/el-puno/ HTTP ${elPunoPage.status}`);
    if (!elPunoPage.text.includes('EL_PUNO_MODE')) throw new Error('/el-puno/ sin EL_PUNO_MODE');
    checks.push('/el-puno/ HTTP 200 (EL_PUNO_MODE)');

    const wifiPage = await fetchText(`${base}/wifi/`);
    if (wifiPage.status !== 200) throw new Error(`/wifi/ HTTP ${wifiPage.status}`);
    if (!wifiPage.text.includes('btn-copy-wifi')) throw new Error('/wifi/ sin btn-copy-wifi');
    checks.push('/wifi/ HTTP 200 (copiar clave)');

    const horaResp = await fetchText(`${base}/api/hora`);
    if (horaResp.status !== 200) throw new Error(`/api/hora HTTP ${horaResp.status}`);
    const horaCc = horaResp.headers.get('cache-control') || '';
    if (!horaCc.includes('no-store')) throw new Error(`/api/hora sin Cache-Control no-store (recibido: ${horaCc})`);
    const horaJson = JSON.parse(horaResp.text);
    if (typeof horaJson.now !== 'number' || horaJson.now <= 1700000000000) {
        throw new Error(`/api/hora devolvió now inválido: ${horaResp.text}`);
    }
    checks.push('/api/hora HTTP 200 (no-store)');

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

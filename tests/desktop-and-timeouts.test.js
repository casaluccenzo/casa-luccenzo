// Pruebas de ruteo seguro / enlaces externos en Electron (desktop/routes.js)
// y timeouts de fetch en lib/bot-shared.js.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { resolveAppFilePath, isSafeExternalUrl } = require('../desktop/routes');
const { fetchWithTimeout, sendTelegramMessage, SupabaseRest } = require('../lib/bot-shared');

(async () => {
    const wwwDir = path.resolve(__dirname, '..', 'www-fixture');
    const relOf = (p) => (p ? path.relative(wwwDir, p).replace(/\\/g, '/') : null);

    // 1. resolveAppFilePath: rutas válidas y virtuales
    assert.strictEqual(relOf(resolveAppFilePath(wwwDir, '/')), 'sistema/index.html');
    assert.strictEqual(relOf(resolveAppFilePath(wwwDir, '')), 'sistema/index.html');
    assert.strictEqual(relOf(resolveAppFilePath(wwwDir, '/sistema/')), 'sistema/index.html');
    assert.strictEqual(relOf(resolveAppFilePath(wwwDir, '/admin')), 'sistema/index.html');
    assert.strictEqual(relOf(resolveAppFilePath(wwwDir, '/admin/')), 'sistema/index.html');
    assert.strictEqual(relOf(resolveAppFilePath(wwwDir, '/centro-control')), 'sistema/centro-control.html');
    assert.strictEqual(relOf(resolveAppFilePath(wwwDir, '/centro-control/')), 'sistema/centro-control.html');
    assert.strictEqual(relOf(resolveAppFilePath(wwwDir, '/el-puno/')), 'sistema/index.html');
    assert.strictEqual(relOf(resolveAppFilePath(wwwDir, '/factura/')), 'factura/index.html');
    assert.strictEqual(relOf(resolveAppFilePath(wwwDir, '/wifi/')), 'wifi/index.html');
    assert.strictEqual(relOf(resolveAppFilePath(wwwDir, '/js/pos.bundle.abc12345.js')), 'js/pos.bundle.abc12345.js');

    // 2. resolveAppFilePath: bloqueos de traversal, bytes nulos y URIs inválidas
    assert.strictEqual(resolveAppFilePath(wwwDir, '/../../etc/passwd'), null);
    assert.strictEqual(resolveAppFilePath(wwwDir, '/%2e%2e/package.json'), null);
    assert.strictEqual(resolveAppFilePath(wwwDir, '/sistema/%00index.html'), null);
    assert.strictEqual(resolveAppFilePath(wwwDir, '/%E0%A4%A'), null);

    // 3. isSafeExternalUrl
    assert.strictEqual(isSafeExternalUrl('https://docs.google.com/spreadsheets/d/123'), true);
    assert.strictEqual(isSafeExternalUrl('http://localhost:4173/sistema/'), true);
    assert.strictEqual(isSafeExternalUrl('file:///C:/Windows/System32/cmd.exe'), false);
    assert.strictEqual(isSafeExternalUrl('javascript:alert(1)'), false);
    assert.strictEqual(isSafeExternalUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.strictEqual(isSafeExternalUrl(''), false);

    // 4. Verificación estática de desktop/main.js y empaquetado desktop/package.json
    const mainJs = fs.readFileSync(path.join(__dirname, '..', 'desktop/main.js'), 'utf8');
    assert.ok(mainJs.includes('resolveAppFilePath'));
    assert.ok(mainJs.includes('setWindowOpenHandler'));
    assert.ok(mainJs.includes('shell.openExternal'));
    assert.ok(mainJs.includes('will-navigate'));

    const rootPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const desktopPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'desktop/package.json'), 'utf8'));
    assert.strictEqual(desktopPkg.version, rootPkg.version, 'desktop/package.json debe coincidir en versión con package.json');
    const buildFiles = desktopPkg.build && desktopPkg.build.files;
    assert.ok(Array.isArray(buildFiles), 'desktop/package.json build.files debe ser un arreglo');
    assert.ok(buildFiles.includes('routes.js'), 'desktop/package.json build.files debe incluir routes.js');

    const localRequireRe = /require\(\s*['"]\.\/([^'"]+)['"]\s*\)/g;
    for (const file of buildFiles) {
        if (!file.endsWith('.js')) continue;
        const src = fs.readFileSync(path.join(__dirname, '..', 'desktop', file), 'utf8');
        let match;
        while ((match = localRequireRe.exec(src)) !== null) {
            let target = match[1];
            if (!target.endsWith('.js') && !target.endsWith('.json')) target += '.js';
            assert.ok(buildFiles.includes(target), `${file} requiere ./${match[1]}, pero ${target} falta en desktop/package.json build.files`);
        }
    }

    // 5. fetchWithTimeout, sendTelegramMessage y SupabaseRest.rawGet
    const prevFetch = global.fetch;
    const prevToken = process.env.TELEGRAM_BOT_TOKEN;
    try {
        let seenSignal = null;
        global.fetch = async (_url, opts = {}) => {
            seenSignal = opts.signal || null;
            return { ok: true, status: 200, json: async () => [] };
        };
        await fetchWithTimeout('https://example.com', { method: 'GET' }, 5000);
        assert.ok(seenSignal && typeof seenSignal.aborted === 'boolean', 'fetchWithTimeout debe adjuntar AbortSignal');

        // Simular TimeoutError en sendTelegramMessage y SupabaseRest.rawGet
        process.env.TELEGRAM_BOT_TOKEN = '123:test';
        global.fetch = async () => {
            const err = new Error('The operation timed out.');
            err.name = 'TimeoutError';
            throw err;
        };
        const sent = await sendTelegramMessage('12345', 'prueba timeout');
        assert.strictEqual(sent, false, 'sendTelegramMessage debe devolver false si hay TimeoutError');

        const db = new SupabaseRest('https://test.supabase.co', 'svc-key');
        const rows = await db.rawGet('products?select=id');
        assert.strictEqual(rows, null, 'SupabaseRest.rawGet debe devolver null si hay TimeoutError');
    } finally {
        global.fetch = prevFetch;
        if (prevToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
        else process.env.TELEGRAM_BOT_TOKEN = prevToken;
    }

    console.log('desktop-and-timeouts.test.js: OK');
})().catch(err => {
    console.error(err);
    process.exit(1);
});

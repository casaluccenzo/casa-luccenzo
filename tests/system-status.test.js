const assert = require('assert');
const handler = require('../api/system-status');

function mockReqRes(method = 'GET', headers = {}) {
    const req = { method, headers };
    let statusCode = 200;
    let body = null;
    const res = {
        setHeader() {},
        status(c) { statusCode = c; return this; },
        json(d) { body = d; return this; },
        end() { return this; },
        getStatus() { return statusCode; },
        getBody() { return body; }
    };
    return { req, res };
}

(async () => {
    const prevEnv = { ...process.env };
    const prevFetch = global.fetch;

    process.env.SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon_public_key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'SUPER_SECRET_SERVICE_KEY_123';
    process.env.TELEGRAM_BOT_TOKEN = '999:SUPER_SECRET_TG_TOKEN';
    process.env.TELEGRAM_BOT_ENABLED = 'true';
    process.env.TELEGRAM_WEBHOOK_SECRET = 'SUPER_SECRET_WEBHOOK';
    process.env.TELEGRAM_ADMIN_ID = '5206242073';
    process.env.GEMINI_API_KEY = 'SUPER_SECRET_GEMINI_KEY';
    process.env.CRON_SECRET = 'SUPER_SECRET_CRON';
    process.env.PEDIDOS_ONLINE_ENABLED = 'true';
    process.env.SALES_MONITOR_ENABLED = 'true';
    process.env.VERCEL_ENV = 'production';
    process.env.VERCEL_REGION = 'iad1';
    process.env.VERCEL_GIT_COMMIT_SHA = 'a78c6bc190dc0ccdc1c479a3a87344400a78a4f8';
    process.env.VERCEL_GIT_COMMIT_REF = 'main';

    try {
        // 1. Método no permitido -> 405
        const r405 = mockReqRes('POST');
        await handler(r405.req, r405.res);
        assert.strictEqual(r405.res.getStatus(), 405, 'POST must return 405');

        // 2. Sin Authorization -> 401
        const r401 = mockReqRes('GET');
        await handler(r401.req, r401.res);
        assert.strictEqual(r401.res.getStatus(), 401, 'Missing token must return 401');

        // 3. Usuario rol venta -> 401
        global.fetch = async (url) => {
            if (url.includes('/auth/v1/user')) return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'u-venta' }) };
            if (url.includes('/rest/v1/profiles')) return { ok: true, status: 200, text: async () => JSON.stringify([{ role: 'venta', active: true }]) };
            return { ok: true, status: 200, text: async () => '[]' };
        };
        const rVenta = mockReqRes('GET', { authorization: 'Bearer tok-venta' });
        await handler(rVenta.req, rVenta.res);
        assert.strictEqual(rVenta.res.getStatus(), 401, 'Non-admin role must be rejected with 401');

        // 4. Usuario admin -> 200 con resumen en vivo y CERO secretos filtrados
        global.fetch = async (url) => {
            if (url.includes('/auth/v1/user')) return { ok: true, status: 200, text: async () => JSON.stringify({ id: 'u-admin', email: 'admin@test.com' }) };
            if (url.includes('/rest/v1/profiles')) return { ok: true, status: 200, text: async () => JSON.stringify([{ role: 'admin', active: true }]) };
            if (url.includes('/rest/v1/products')) return { ok: true, status: 200, text: async () => JSON.stringify([
                { id: 'malta', name: 'Malta', category: 'bebidas', stock: -10, cost: 400, cost_usd: 0.48, hidden: false },
                { id: 'cafe', name: 'Café', category: 'bebidas', stock: 5, cost: 0, cost_usd: null, hidden: false },
                { id: 'oculto', name: 'Viejo', category: 'dulces', stock: -5, cost: 0, cost_usd: null, hidden: true }
            ]), json: async () => [
                { id: 'malta', name: 'Malta', category: 'bebidas', stock: -10, cost: 400, cost_usd: 0.48, hidden: false },
                { id: 'cafe', name: 'Café', category: 'bebidas', stock: 5, cost: 0, cost_usd: null, hidden: false },
                { id: 'oculto', name: 'Viejo', category: 'dulces', stock: -5, cost: 0, cost_usd: null, hidden: true }
            ] };
            if (url.includes('/rest/v1/ingredients')) return { ok: true, status: 200, json: async () => [{ id: 'molida', name: 'Carne molida', stock: 0, unit: 'kg', count_pending: true }] };
            if (url.includes('/rest/v1/sales')) return { ok: true, status: 200, json: async () => [{ price: 2.5 }, { price: 1.1 }] };
            if (url.includes('/rest/v1/invoices')) return { ok: true, status: 200, json: async () => [{ number: 1, status: 'emitida', total_usd: 3.6 }] };
            if (url.includes('/rest/v1/sale_price_alerts')) {
                assert.ok(url.includes('select=sale_uuid') && url.includes('reviewed_at=is.null'), `Consulta de alertas debe filtrar sale_uuid sin revisar: ${url}`);
                assert.ok(!url.includes('select=id'), `No debe pedir select=id en sale_price_alerts: ${url}`);
                return { ok: true, status: 200, json: async () => [{ sale_uuid: 's-alert-1' }] };
            }
            if (url.includes('api.github.com')) return { ok: true, status: 200, text: async () => JSON.stringify({ sha: 'a78c6bc190dc0ccdc1c479a3a87344400a78a4f8', commit: { message: 'Último commit\ndetalle', committer: { date: '2026-12-17T16:00:00Z' } } }) };
            if (url.includes('/getMe')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { username: 'CasaLucenzo_Bot', first_name: 'CasaLucenzoBot' } }) };
            if (url.includes('/getWebhookInfo')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { url: 'https://www.casalucenzo.com/api/telegram-webhook', pending_update_count: 0 } }) };
            return { ok: true, status: 200, text: async () => '[]', json: async () => [] };
        };

        const rAdmin = mockReqRes('GET', { authorization: 'Bearer tok-admin' });
        await handler(rAdmin.req, rAdmin.res);
        assert.strictEqual(rAdmin.res.getStatus(), 200, 'Admin must receive HTTP 200');
        const data = rAdmin.res.getBody();
        assert.strictEqual(data.ok, true);
        assert.strictEqual(data.supabase.ok, true);
        assert.strictEqual(data.supabase.negativeStockCount, 1, 'Hidden products must not count as negative stock');
        assert.strictEqual(data.supabase.zeroCostCount, 1);
        assert.strictEqual(data.supabase.todaySalesUsd, 3.6);
        assert.strictEqual(data.supabase.pendingKitchenCount, 1);
        assert.strictEqual(data.supabase.priceAlertsCount, 1);
        assert.strictEqual(data.github.inSync, true);
        assert.strictEqual(data.telegram.ok, true);
        assert.strictEqual(data.telegram.username, '@CasaLucenzo_Bot');
        assert.strictEqual(data.flags.pedidosOnlineEnabled, true);

        const serialized = JSON.stringify(data);
        for (const secret of ['SUPER_SECRET_SERVICE_KEY_123', 'SUPER_SECRET_TG_TOKEN', 'SUPER_SECRET_WEBHOOK', 'SUPER_SECRET_GEMINI_KEY', 'SUPER_SECRET_CRON']) {
            assert.ok(!serialized.includes(secret), `Secret leaked in response: ${secret}`);
        }

        // Regresión: SupabaseManager expone getCurrentSession (no getSession)
        const fs = require('node:fs');
        const path = require('node:path');
        for (const rel of ['js/app/admin.js', 'js/centro-control-page.js']) {
            const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
            assert.ok(!src.includes('SupabaseManager.getSession'), `${rel} no debe llamar a SupabaseManager.getSession (usar getCurrentSession)`);
            assert.ok(src.includes('SupabaseManager.getCurrentSession'), `${rel} debe usar SupabaseManager.getCurrentSession`);
        }

        // Regresión: api/gemini.js cambia automáticamente de modelo cuando uno responde 503
        const geminiHandler = require('../api/gemini');
        const geminiCalls = [];
        global.fetch = async (url) => {
            const u = String(url);
            if (u.includes('/auth/v1/user')) return { ok: true, status: 200, json: async () => ({ id: 'uid-admin' }) };
            if (u.includes('/rest/v1/profiles')) return { ok: true, status: 200, json: async () => ([{ role: 'admin' }]) };
            if (u.includes('generativelanguage.googleapis.com')) {
                geminiCalls.push(u);
                if (geminiCalls.length === 1) {
                    return { ok: false, status: 503, text: async () => '{"error":{"code":503,"status":"UNAVAILABLE"}}' };
                }
                return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Sí, te leo perfecto.' }] } }] }) };
            }
            return { ok: false, status: 404, text: async () => '' };
        };
        const rGem = {
            req: { method: 'POST', headers: { authorization: 'Bearer tok-admin' }, body: { prompt: 'me lees ?' } },
            res: mockReqRes('POST').res
        };
        await geminiHandler(rGem.req, rGem.res);
        assert.strictEqual(rGem.res.getStatus(), 200, 'api/gemini debe recuperar ante 503 usando modelo de respaldo');
        assert.strictEqual(geminiCalls.length, 2, 'Debe haber intentado un segundo modelo tras el 503');
        assert.strictEqual(rGem.res.getBody().text, 'Sí, te leo perfecto.');

        console.log('system-status.test.js: OK');
    } finally {
        process.env = prevEnv;
        global.fetch = prevFetch;
    }
})();

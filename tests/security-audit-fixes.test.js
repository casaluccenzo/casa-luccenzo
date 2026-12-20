const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');

const rentabilidadHandler = require('../api/rentabilidad-pdf');
const cierrePdfHandler = require('../api/cierre-pdf');
const geminiHandler = require('../api/gemini');
const notifyPedidoHandler = require('../api/notify-pedido');
const salesMonitorHandler = require('../api/sales-monitor');
const systemStatusHandler = require('../api/system-status');
const { handleIncomingMessage, fetchHistoricalDailySummary } = require('../lib/bot-shared');

function mockReqRes({ method = 'GET', headers = {}, body = undefined, query = {} } = {}) {
    const req = { method, headers, body, query, socket: { remoteAddress: '127.0.0.1' } };
    let statusCode = 200;
    let payload = null;
    const resHeaders = {};
    const res = {
        setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
        status(c) { statusCode = c; return this; },
        json(d) { payload = d; return this; },
        send(d) { payload = d; return this; },
        redirect(code, url) { statusCode = code; payload = { redirect: url }; return this; },
        end() { return this; },
        getStatus() { return statusCode; },
        getBody() { return payload; },
        getHeader(k) { return resHeaders[k.toLowerCase()]; }
    };
    return { req, res };
}

function makeAuthFetch(role, active = true, extraHandler = null) {
    return async (url, opts) => {
        const u = String(url);
        if (u.includes('/auth/v1/user')) {
            return { ok: true, status: 200, json: async () => ({ id: 'uid-test', email: 'test@casalucenzo.com' }) };
        }
        if (u.includes('/rest/v1/profiles')) {
            return { ok: true, status: 200, json: async () => ([{ role, active }]) };
        }
        if (extraHandler) return extraHandler(u, opts);
        return { ok: true, status: 200, json: async () => [] };
    };
}

(async () => {
    const prevEnv = { ...process.env };
    const prevFetch = global.fetch;

    process.env.SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon_public_key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service_role_test_key';
    process.env.GEMINI_API_KEY = 'gemini_secret_test_key';
    process.env.CRON_SECRET = 'cron_secret_test_key';
    process.env.PEDIDOS_ONLINE_ENABLED = 'true';
    process.env.SALES_MONITOR_ENABLED = 'true';
    process.env.TELEGRAM_BOT_TOKEN = '123:test_token';
    process.env.TELEGRAM_ADMIN_ID = '999888777';

    try {
        // 1. api/rentabilidad-pdf.js: auth obligatoria (solo admin)
        const sampleRent = {
            label: 'Diciembre 2026',
            rate: 100,
            totals: { ventasBs: 1000, costoBs: 400, gananciaBs: 600, ventasCount: 2, sinCosto: 0 },
            categorias: [],
            dias: [],
            repartos: []
        };
        const rentNoAuth = mockReqRes({ method: 'POST', body: sampleRent });
        await rentabilidadHandler(rentNoAuth.req, rentNoAuth.res);
        assert.strictEqual(rentNoAuth.res.getStatus(), 401, 'rentabilidad-pdf sin token debe devolver 401');

        global.fetch = makeAuthFetch('venta', true);
        const rentVenta = mockReqRes({
            method: 'POST',
            headers: { authorization: 'Bearer tok-venta' },
            body: sampleRent
        });
        await rentabilidadHandler(rentVenta.req, rentVenta.res);
        assert.strictEqual(rentVenta.res.getStatus(), 401, 'rentabilidad-pdf con rol venta debe devolver 401');

        global.fetch = makeAuthFetch('admin', true);
        const rentAdmin = mockReqRes({
            method: 'POST',
            headers: { authorization: 'Bearer tok-admin' },
            body: sampleRent
        });
        await rentabilidadHandler(rentAdmin.req, rentAdmin.res);
        assert.strictEqual(rentAdmin.res.getStatus(), 200, 'rentabilidad-pdf con admin debe devolver 200');
        assert.strictEqual(rentAdmin.res.getHeader('content-type'), 'application/pdf', 'rentabilidad-pdf debe devolver PDF');

        // 2. api/cierre-pdf.js: POST exige sesión admin o venta
        const cierreNoAuth = mockReqRes({ method: 'POST', body: { fecha: '2026-12-18' } });
        await cierrePdfHandler(cierreNoAuth.req, cierreNoAuth.res);
        assert.strictEqual(cierreNoAuth.res.getStatus(), 401, 'cierre-pdf POST sin token debe devolver 401');

        global.fetch = makeAuthFetch('cocina', true);
        const cierreCocina = mockReqRes({
            method: 'POST',
            headers: { authorization: 'Bearer tok-cocina' },
            body: { fecha: '2026-12-18' }
        });
        await cierrePdfHandler(cierreCocina.req, cierreCocina.res);
        assert.strictEqual(cierreCocina.res.getStatus(), 401, 'cierre-pdf POST con rol cocina debe devolver 401');

        // 3. api/gemini.js: rechaza admin desactivado y usa header x-goog-api-key (sin ?key= en URL)
        global.fetch = makeAuthFetch('admin', false);
        const gemInactive = mockReqRes({
            method: 'POST',
            headers: { authorization: 'Bearer tok-admin-off' },
            body: { prompt: 'hola' }
        });
        await geminiHandler(gemInactive.req, gemInactive.res);
        assert.strictEqual(gemInactive.res.getStatus(), 401, 'api/gemini debe rechazar admin con active: false');

        let capturedGemUrl = '';
        let capturedGemHeaders = null;
        global.fetch = makeAuthFetch('admin', true, async (u, opts) => {
            if (u.includes('generativelanguage.googleapis.com')) {
                capturedGemUrl = u;
                capturedGemHeaders = opts && opts.headers;
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] })
                };
            }
            return { ok: false, status: 404, text: async () => '' };
        });
        const gemOk = mockReqRes({
            method: 'POST',
            headers: { authorization: 'Bearer tok-admin' },
            body: { prompt: 'resumen' }
        });
        await geminiHandler(gemOk.req, gemOk.res);
        assert.strictEqual(gemOk.res.getStatus(), 200, 'api/gemini debe responder 200 con admin activo');
        assert.ok(!capturedGemUrl.includes('?key='), 'api/gemini no debe enviar API key en la URL');
        assert.strictEqual(capturedGemHeaders['x-goog-api-key'], 'gemini_secret_test_key', 'api/gemini debe enviar x-goog-api-key en header');

        // 4. api/notify-pedido.js: verifica existencia en pedidos_online y escapa Markdown de Telegram
        let sentTelegramText = '';
        let telegramCalled = false;
        const pedidoPayload = {
            customer_name: '[click](https://evil.test) *falso*',
            customer_phone: '0412_1234567',
            payment_method: 'Pago Móvil',
            delivery_method: 'delivery',
            delivery_address: 'Calle `1` [centro]',
            delivery_reference: 'Cerca_del_parque',
            total: 5,
            items: [{ name: 'Pastel *Queso*', qty: 2, price: 2.5 }]
        };
        global.fetch = async (url) => {
            const u = String(url);
            if (u.includes('/rest/v1/pedidos_online')) {
                return { ok: true, status: 200, json: async () => [] };
            }
            if (u.includes('api.telegram.org')) {
                telegramCalled = true;
                return { ok: true, status: 200, json: async () => ({ ok: true }) };
            }
            return { ok: true, status: 200, json: async () => ({}) };
        };
        const pedidoFakeMock = mockReqRes({ method: 'POST', body: pedidoPayload });
        await notifyPedidoHandler(pedidoFakeMock.req, pedidoFakeMock.res);
        assert.strictEqual(pedidoFakeMock.res.getStatus(), 403, 'notify-pedido debe rechazar con 403 si el pedido no existe en BD');
        assert.strictEqual(telegramCalled, false, 'notify-pedido no debe enviar alerta si el pedido no existe en BD');

        global.fetch = async (url, opts) => {
            const u = String(url);
            if (u.includes('/rest/v1/pedidos_online')) {
                return { ok: true, status: 200, json: async () => [{ id: 'ped-1', total: 5, created_at: new Date().toISOString() }] };
            }
            if (u.includes('api.telegram.org')) {
                const payload = JSON.parse(opts.body);
                sentTelegramText = payload.text;
                return { ok: true, status: 200, json: async () => ({ ok: true }) };
            }
            return { ok: true, status: 200, json: async () => ({}) };
        };
        const pedidoMock = mockReqRes({
            method: 'POST',
            body: pedidoPayload
        });
        await notifyPedidoHandler(pedidoMock.req, pedidoMock.res);
        assert.strictEqual(pedidoMock.res.getStatus(), 200, 'notify-pedido debe responder 200');
        assert.ok(sentTelegramText.includes('\\[click\\](https://evil.test) \\*falso\\*'), 'notify-pedido debe escapar enlaces y negritas del nombre');
        assert.ok(sentTelegramText.includes('0412\\_1234567'), 'notify-pedido debe escapar guiones bajos del teléfono');
        assert.ok(sentTelegramText.includes('Pastel \\*Queso\\*'), 'notify-pedido debe escapar Markdown en nombres de ítems');

        // 5. api/sales-monitor.js: consulta excluye ventas anuladas (voided_at=is.null)
        const queriedUrls = [];
        global.fetch = async (url) => {
            const u = String(url);
            queriedUrls.push(u);
            if (u.includes('api.telegram.org')) return { ok: true, status: 200, json: async () => ({ ok: true }) };
            return { ok: true, status: 200, json: async () => [] };
        };
        const smMock = mockReqRes({
            method: 'GET',
            headers: { authorization: 'Bearer cron_secret_test_key' }
        });
        await salesMonitorHandler(smMock.req, smMock.res);
        assert.strictEqual(smMock.res.getStatus(), 200, 'sales-monitor debe responder 200 con CRON_SECRET válido');
        const salesQuery = queriedUrls.find(u => u.includes('/rest/v1/sales?'));
        assert.ok(salesQuery && salesQuery.includes('voided_at=is.null'), 'sales-monitor debe filtrar voided_at=is.null');

        // 6. lib/bot-shared.js: product_name vacío no muta stock; activity_logs usa actor_name y role; histórico separa VES/USD
        const makeMockDb = () => {
            const calls = { post: [], rawGetAll: [] };
            return {
                calls,
                async get(table) {
                    if (table === 'products') return [{ id: 'p1', name: 'Pastel de Queso', category: 'pastelitos', stock: 10 }];
                    return [];
                },
                async rawGet() { return []; },
                async rawGetAll(q) {
                    calls.rawGetAll.push(q);
                    if (q.startsWith('sales?')) {
                        return [{ timestamp: '2026-12-18T15:00:00.000Z', price: 10 }];
                    }
                    if (q.startsWith('expenses?')) {
                        return [
                            { timestamp: '2026-12-18T16:00:00.000Z', amount: 2, currency: 'USD' },
                            { timestamp: '2026-12-18T17:00:00.000Z', amount: 500, currency: 'VES' }
                        ];
                    }
                    return [];
                },
                async post(table, data) { calls.post.push({ table, data }); return true; },
                async patch() { return true; }
            };
        };

        const dbEmpty = makeMockDb();
        global.fetch = async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                candidates: [{
                    content: {
                        parts: [{ text: JSON.stringify({ intent: 'add_stock', target_product_id: null, product_name: '', quantity: 50, reply_text: '' }) }]
                    }
                }]
            })
        });
        await handleIncomingMessage({
            db: dbEmpty,
            conversationKey: 'tg:1',
            senderName: 'Gustavo',
            messageText: 'carga 50',
            authLevel: 'admin',
            channelLabel: 'Telegram'
        });
        assert.strictEqual(dbEmpty.calls.post.filter(c => c.table === 'stock_movements').length, 0, 'bot-shared no debe mutar stock si product_name está vacío');

        const dbLog = makeMockDb();
        global.fetch = async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                candidates: [{
                    content: {
                        parts: [{ text: JSON.stringify({ intent: 'add_stock', target_product_id: 'p1', product_name: 'Pastel de Queso', quantity: 5, reply_text: 'Listo' }) }]
                    }
                }]
            })
        });
        await handleIncomingMessage({
            db: dbLog,
            conversationKey: 'tg:1',
            senderName: 'Gustavo',
            messageText: 'carga 5 queso',
            authLevel: 'admin',
            channelLabel: 'Telegram'
        });
        const actLogs = dbLog.calls.post.filter(c => c.table === 'activity_logs');
        assert.strictEqual(actLogs.length, 1, 'bot-shared debe registrar en activity_logs');
        assert.strictEqual(actLogs[0].data.actor_name, 'Telegram (Gustavo)', 'activity_logs debe usar actor_name');
        assert.strictEqual(actLogs[0].data.role, 'admin', 'activity_logs debe incluir role');
        assert.strictEqual(actLogs[0].data.user_name, undefined, 'activity_logs no debe enviar user_name');

        const dbHist = makeMockDb();
        const histText = await fetchHistoricalDailySummary(dbHist, 7);
        assert.ok(dbHist.calls.rawGetAll.some(q => q.startsWith('sales?') && q.includes('voided_at=is.null')), 'fetchHistoricalDailySummary debe filtrar voided_at=is.null');
        assert.ok(histText.includes('Gastos $2.00 + Bs.500.00'), 'fetchHistoricalDailySummary debe separar gastos en USD y VES');
        assert.ok(histText.includes('Neto $8.00'), 'fetchHistoricalDailySummary no debe restar Bs como si fueran USD');

        // 7. Comprobaciones estáticas de regresión
        const rootDir = path.resolve(__dirname, '..');
        const swSrc = fs.readFileSync(path.join(rootDir, 'sw.js'), 'utf8');
        assert.ok(swSrc.includes('rates.dolarvzla.com') && swSrc.includes('ve.dolarapi.com'), 'sw.js debe excluir URLs de tasa BCV');

        const supaSrc = fs.readFileSync(path.join(rootDir, 'js/supabase.js'), 'utf8');
        assert.ok(!supaSrc.includes("table: 'users'"), 'js/supabase.js no debe suscribirse a la tabla inexistente users');
        assert.ok(supaSrc.includes('removeChannel'), 'js/supabase.js debe limpiar el canal previo con removeChannel');

        const repSrc = fs.readFileSync(path.join(rootDir, 'js/ui/reportes-pdf.js'), 'utf8');
        assert.ok(!repSrc.includes("url('img/logo-192.png')"), 'js/ui/reportes-pdf.js debe usar ruta absoluta /img/logo-192.png');

        // 8. api/system-status.js: sin SUPABASE_SERVICE_ROLE_KEY no cae a anon key ni devuelve ok: true falso
        const prevServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        delete process.env.SUPABASE_SERVICE_ROLE_KEY;
        try {
            global.fetch = makeAuthFetch('admin', true);
            const ssNoKey = mockReqRes({
                method: 'GET',
                headers: { authorization: 'Bearer tok-admin' }
            });
            await systemStatusHandler(ssNoKey.req, ssNoKey.res);
            assert.strictEqual(ssNoKey.res.getStatus(), 200, 'system-status responde 200 con reporte explícito de configuración faltante');
            const ssBody = ssNoKey.res.getBody();
            assert.strictEqual(ssBody.supabase.configured, false, 'system-status no debe caer silenciosamente a anon key');
            assert.strictEqual(ssBody.supabase.ok, false, 'system-status debe marcar supabase.ok=false si falta service key');
        } finally {
            process.env.SUPABASE_SERVICE_ROLE_KEY = prevServiceKey;
        }

        // 9. Comprobaciones estáticas del segundo bloque de limpieza
        const initSrc = fs.readFileSync(path.join(rootDir, 'js/app/init.js'), 'utf8');
        assert.ok(initSrc.includes("document.visibilityState === 'visible' && navigator.onLine !== false"), 'init.js debe limitar reg.update() a pestaña visible y con red');
        assert.ok((initSrc.match(/if \(refreshing\) return;/g) || []).length >= 3, 'init.js debe proteger reg.waiting, controllerchange e installingWorker con refreshing');

        const cobroSrc = fs.readFileSync(path.join(rootDir, 'js/ui/cobro-facturas.js'), 'utf8');
        assert.ok(cobroSrc.includes('cleanupInvoiceFit'), 'cobro-facturas.js debe limpiar listeners anteriores al re-renderizar showInvoice');

        const buildSrc = fs.readFileSync(path.join(rootDir, 'scripts/build.js'), 'utf8');
        assert.ok(buildSrc.includes("path.join('factura', 'index.html')") && buildSrc.includes("path.join('wifi', 'index.html')"), 'build.js debe aplicar branding BRAND a factura y wifi');

        for (const deadFile of ['js/exchange-rate.js', 'js/export.js', 'js/pin-management.js']) {
            assert.ok(!fs.existsSync(path.join(rootDir, deadFile)), `${deadFile} debe haber sido eliminado`);
        }

        // 10. api/cierre-pdf.js: GET exige firma HMAC válida o sesión admin/venta
        const cierreGetNoAuth = mockReqRes({ method: 'GET', query: { fecha: '2026-12-18' } });
        await cierrePdfHandler(cierreGetNoAuth.req, cierreGetNoAuth.res);
        assert.strictEqual(cierreGetNoAuth.res.getStatus(), 401, 'cierre-pdf GET sin sig ni token debe devolver 401');

        const cierreGetBadSig = mockReqRes({ method: 'GET', query: { fecha: '2026-12-18', sig: 'deadbeef' } });
        await cierrePdfHandler(cierreGetBadSig.req, cierreGetBadSig.res);
        assert.strictEqual(cierreGetBadSig.res.getStatus(), 401, 'cierre-pdf GET con sig inválida debe devolver 401');

        const cierreSignNoAuth = mockReqRes({ method: 'GET', query: { fecha: '2026-12-18', sign: '1' } });
        await cierrePdfHandler(cierreSignNoAuth.req, cierreSignNoAuth.res);
        assert.strictEqual(cierreSignNoAuth.res.getStatus(), 401, 'cierre-pdf sign=1 sin token debe devolver 401');

        global.fetch = makeAuthFetch('cocina', true);
        const cierreSignCocina = mockReqRes({
            method: 'GET',
            headers: { authorization: 'Bearer tok-cocina' },
            query: { fecha: '2026-12-18', sign: '1' }
        });
        await cierrePdfHandler(cierreSignCocina.req, cierreSignCocina.res);
        assert.strictEqual(cierreSignCocina.res.getStatus(), 401, 'cierre-pdf sign=1 con rol cocina debe devolver 401');

        global.fetch = makeAuthFetch('admin', true);
        const cierreSignAdmin = mockReqRes({
            method: 'GET',
            headers: { authorization: 'Bearer tok-admin' },
            query: { fecha: '2026-12-18', sign: '1' }
        });
        await cierrePdfHandler(cierreSignAdmin.req, cierreSignAdmin.res);
        assert.strictEqual(cierreSignAdmin.res.getStatus(), 200, 'cierre-pdf sign=1 con rol admin debe devolver 200');
        const signBody = cierreSignAdmin.res.getBody();
        assert.match(signBody.sig, /^[0-9a-f]{32}$/, 'cierre-pdf debe devolver sig HMAC de 32 caracteres hex');
        assert.ok(signBody.url.includes(`&sig=${signBody.sig}`), 'cierre-pdf sign=1 debe incluir &sig= en url');

        global.fetch = async (url) => {
            const u = String(url);
            if (u.includes('/rest/v1/day_reports')) {
                return { ok: true, status: 200, json: async () => [{ storage_path: '2026/12/2026-12-18.pdf', generated_at: '2026-12-19T00:00:00Z', trigger: 'cierre' }] };
            }
            if (u.includes('/storage/v1/object/sign/')) {
                return { ok: true, status: 200, json: async () => ({ signedURL: '/object/sign/cierres/2026/12/2026-12-18.pdf?token=abc' }) };
            }
            return { ok: true, status: 200, json: async () => [] };
        };
        const cierreGetSignedOk = mockReqRes({ method: 'GET', query: { fecha: '2026-12-18', sig: signBody.sig } });
        await cierrePdfHandler(cierreGetSignedOk.req, cierreGetSignedOk.res);
        assert.strictEqual(cierreGetSignedOk.res.getStatus(), 302, 'cierre-pdf GET con sig válida debe redirigir 302 a Storage');
        assert.ok(cierreGetSignedOk.res.getBody().redirect.includes('token=abc'), 'cierre-pdf GET debe redirigir a la URL firmada de Storage');

        const cierreGetOtherDate = mockReqRes({ method: 'GET', query: { fecha: '2026-12-17', sig: signBody.sig } });
        await cierrePdfHandler(cierreGetOtherDate.req, cierreGetOtherDate.res);
        assert.strictEqual(cierreGetOtherDate.res.getStatus(), 401, 'sig no debe ser válida para otra fecha');

        const cierreGetOtherShift = mockReqRes({ method: 'GET', query: { fecha: '2026-12-18', turno: 'manana', sig: signBody.sig } });
        await cierrePdfHandler(cierreGetOtherShift.req, cierreGetOtherShift.res);
        assert.strictEqual(cierreGetOtherShift.res.getStatus(), 401, 'sig de día completo no debe ser válida para turno=manana');

        // 11. Migración 071_security_hardening.sql
        const mig071Path = path.join(rootDir, 'supabase/migrations/071_security_hardening.sql');
        assert.ok(fs.existsSync(mig071Path), 'Debe existir supabase/migrations/071_security_hardening.sql');
        const mig071 = fs.readFileSync(mig071Path, 'utf8');
        assert.ok(mig071.includes("IN ('admin', 'venta')"), '071 debe restringir day_reports_read a admin y venta');
        assert.ok(mig071.includes('REVOKE ALL ON public.products FROM anon'), '071 debe revocar todos los privilegios a anon en products');
        assert.ok(mig071.includes('GRANT UPDATE ON public.customers TO authenticated'), '071 debe habilitar UPDATE en customers');
        assert.ok(mig071.includes('idx_debts_location_customer'), '071 debe crear índice idx_debts_location_customer');

        // 12. SRI SHA-384 en CDNs principales y páginas públicas
        const sistemaHtml = fs.readFileSync(path.join(rootDir, 'sistema/index.html'), 'utf8');
        const ccHtml = fs.readFileSync(path.join(rootDir, 'sistema/centro-control.html'), 'utf8');
        const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
        const pedidoHtml = fs.readFileSync(path.join(rootDir, 'pedido.html'), 'utf8');
        const facturaHtml = fs.readFileSync(path.join(rootDir, 'factura/index.html'), 'utf8');
        assert.strictEqual((sistemaHtml.match(/integrity="sha384-/g) || []).length, 4, 'sistema/index.html debe incluir SRI en sus 4 CDNs');
        assert.strictEqual((ccHtml.match(/integrity="sha384-/g) || []).length, 2, 'sistema/centro-control.html debe incluir SRI en sus 2 CDNs');
        assert.strictEqual((indexHtml.match(/integrity="sha384-/g) || []).length, 1, 'index.html debe incluir SRI en Supabase CDN');
        assert.strictEqual((pedidoHtml.match(/integrity="sha384-/g) || []).length, 1, 'pedido.html debe incluir SRI en Supabase CDN');
        assert.strictEqual((facturaHtml.match(/integrity="sha384-/g) || []).length, 2, 'factura/index.html debe incluir SRI en sus 2 CDNs');

        // 13. Dedup de secretsMatch en telegram-webhook, Cache-Control en /api y UX/seguridad en wifi/index.html
        const tgWebhookJs = fs.readFileSync(path.join(rootDir, 'api/telegram-webhook.js'), 'utf8');
        assert.ok(tgWebhookJs.includes("require('../lib/api-auth')") && !tgWebhookJs.includes('function secretsMatch('), 'telegram-webhook.js debe reusar secretsMatch de lib/api-auth');
        const vercelCfg = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
        assert.ok(
            vercelCfg.headers.some(h => h.source === '/api/(.*)' && h.headers.some(kv => kv.key === 'Cache-Control' && kv.value.includes('no-store'))),
            'vercel.json debe fijar Cache-Control: no-store para /api/(.*)'
        );
        const wifiHtml = fs.readFileSync(path.join(rootDir, 'wifi/index.html'), 'utf8');
        assert.ok(wifiHtml.includes('id="btn-copy-wifi"'), 'wifi/index.html debe incluir #btn-copy-wifi');
        assert.ok(!/rel="noopener"/.test(wifiHtml), 'wifi/index.html debe usar rel="noopener noreferrer"');

        console.log('security-audit-fixes.test.js: OK');
    } finally {
        process.env = prevEnv;
        global.fetch = prevFetch;
    }
})();

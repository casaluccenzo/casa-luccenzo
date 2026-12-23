// Pruebas del Centinela 24/7 (lib/watchdog.js y auth de api/watchdog.js).
const assert = require('node:assert');
const { evaluateWatchdogReport, shouldNotifyWatchdog, formatWatchdogTelegramMessage } = require('../lib/watchdog');
const watchdogHandler = require('../api/watchdog');

(async () => {
    // 1. Reporte 100% sano
    const healthy = evaluateWatchdogReport({
        endpoints: [
            { label: 'Casa Lucenzo /sistema/', ok: true, status: 200 },
            { label: 'El Puño /el-puno/', ok: true, status: 200 }
        ],
        supabase: { ok: true, latencyMs: 180, priceAlertsCount: 0, negativeStock: [], negativeIngredients: [] },
        telegram: { configured: true, webhookOk: true, pendingUpdates: 0, lastError: null },
        backup: { checked: true, conclusion: 'success', ageHours: 6 },
        version: '1.0.157'
    });
    assert.strictEqual(healthy.ok, true);
    assert.strictEqual(healthy.severity, 'ok');
    assert.strictEqual(healthy.issues.length, 0);
    const dailyMsg = formatWatchdogTelegramMessage(healthy, { kind: 'daily' });
    assert.ok(dailyMsg.includes('✅') && dailyMsg.includes('v1.0.157') && dailyMsg.includes('180ms'));

    // 2. Fallo crítico (endpoint caído + respaldo fallido)
    const critical = evaluateWatchdogReport({
        endpoints: [
            { label: 'Casa Lucenzo /sistema/', ok: false, status: 502, detail: 'HTTP 502' }
        ],
        supabase: { ok: true, latencyMs: 220, priceAlertsCount: 0, negativeStock: [], negativeIngredients: [] },
        backup: { checked: true, conclusion: 'failure', ageHours: 4 },
        version: '1.0.157'
    });
    assert.strictEqual(critical.ok, false);
    assert.strictEqual(critical.severity, 'critical');
    const critMsg = formatWatchdogTelegramMessage(critical, { kind: 'alert' });
    assert.ok(critMsg.includes('🚨') && critMsg.includes('🔴') && critMsg.includes('HTTP 502') && critMsg.includes('failure'));

    // 3. Advertencias (alertas de precio, stock negativo, latencia alta)
    const warn = evaluateWatchdogReport({
        endpoints: [{ label: 'Casa Lucenzo /sistema/', ok: true, status: 200 }],
        supabase: {
            ok: true,
            latencyMs: 3600,
            priceAlertsCount: 2,
            negativeStock: [{ name: 'Pastelito Queso', stock: -3 }],
            negativeIngredients: [{ name: 'Harina', stock: -1 }]
        },
        telegram: { configured: true, webhookOk: true, pendingUpdates: 8 },
        backup: { checked: true, conclusion: 'success', ageHours: 36 },
        version: '1.0.157'
    });
    assert.strictEqual(warn.ok, false);
    assert.strictEqual(warn.severity, 'warning');
    assert.strictEqual(warn.issues.length, 6);
    const warnMsg = formatWatchdogTelegramMessage(warn, { kind: 'alert' });
    assert.ok(warnMsg.includes('⚠️') && warnMsg.includes('🟡') && warnMsg.includes('Pastelito Queso'));

    const warnDailyMsg = formatWatchdogTelegramMessage(warn, { kind: 'daily' });
    assert.ok(warnDailyMsg.includes('Pulso diario matutino'));

    // 3b. Política anti-spam: stock negativo solo notifica en pulso diario
    const stockOnly = evaluateWatchdogReport({
        endpoints: [{ label: 'Casa Lucenzo /sistema/', ok: true, status: 200 }],
        supabase: {
            ok: true,
            latencyMs: 250,
            priceAlertsCount: 0,
            negativeStock: [{ name: 'Café Negro Grande', stock: -16 }],
            negativeIngredients: []
        },
        telegram: { configured: true, webhookOk: true, pendingUpdates: 0 },
        backup: { checked: true, conclusion: 'success', ageHours: 10 },
        version: '1.0.158'
    });
    assert.strictEqual(stockOnly.ok, false);
    assert.strictEqual(shouldNotifyWatchdog(stockOnly, { reportMode: 'alert' }), false);
    assert.strictEqual(shouldNotifyWatchdog(stockOnly, { reportMode: 'always' }), true);

    const stockPlusPrice = evaluateWatchdogReport({
        endpoints: [{ label: 'Casa Lucenzo /sistema/', ok: true, status: 200 }],
        supabase: {
            ok: true,
            latencyMs: 250,
            priceAlertsCount: 1,
            negativeStock: [{ name: 'Café Negro Grande', stock: -16 }],
            negativeIngredients: []
        },
        version: '1.0.158'
    });
    assert.strictEqual(shouldNotifyWatchdog(stockPlusPrice, { reportMode: 'alert' }), true);
    assert.strictEqual(shouldNotifyWatchdog(critical, { reportMode: 'alert' }), true);
    assert.strictEqual(shouldNotifyWatchdog(healthy, { reportMode: 'alert' }), false);
    assert.strictEqual(shouldNotifyWatchdog(healthy, { reportMode: 'always' }), true);

    // 4. Auth de api/watchdog.js (401 sin header o secreto incorrecto)
    const makeRes = () => {
        const res = {
            statusCode: 0,
            headers: {},
            body: null,
            setHeader(k, v) { this.headers[k] = v; },
            status(code) { this.statusCode = code; return this; },
            json(payload) { this.body = payload; return this; }
        };
        return res;
    };
    const prevWatchdog = process.env.WATCHDOG_SECRET;
    const prevCron = process.env.CRON_SECRET;
    try {
        process.env.WATCHDOG_SECRET = 'secreto-prueba-123';
        process.env.CRON_SECRET = 'cron-prueba-456';

        const r1 = makeRes();
        await watchdogHandler({ headers: {}, query: {} }, r1);
        assert.strictEqual(r1.statusCode, 401);

        const r2 = makeRes();
        await watchdogHandler({ headers: { authorization: 'Bearer incorrecto' }, query: {} }, r2);
        assert.strictEqual(r2.statusCode, 401);
    } finally {
        if (prevWatchdog === undefined) delete process.env.WATCHDOG_SECRET;
        else process.env.WATCHDOG_SECRET = prevWatchdog;
        if (prevCron === undefined) delete process.env.CRON_SECRET;
        else process.env.CRON_SECRET = prevCron;
    }

    console.log('watchdog.test.js: OK');
})().catch(err => {
    console.error(err);
    process.exit(1);
});

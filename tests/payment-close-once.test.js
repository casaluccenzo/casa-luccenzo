// Pruebas de regresión: cobrar siempre debe cerrar la cuenta a la primera
// (discrepancia Z vs +00:00 en timestamps, INSERT tardío de Realtime,
// renombre en vuelo con pendingMutations y 23505 en writeSalesToServer).
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadVentasAndDatos({ initialSales = [], pendingMutations = [], upsertOk = true } = {}) {
    const saved = [];
    const upserts = [];
    const toasts = [];
    const timers = [];
    const sandbox = {
        console,
        setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
        clearTimeout: () => {},
        Date,
        Map,
        Set,
        Promise,
        Number,
        String,
        Array,
        JSON,
        parseFloat,
        isNaN,
        Math,
        salesLog: initialSales.map(s => ({ ...s })),
        expenses: [],
        products: [],
        debts: [],
        adminStatsSales: [],
        pnlCache: {},
        lastCloseTime: null,
        currentRole: 'local',
        bcvRate: 732.48,
        Combos: null,
        triggerHaptic: () => {},
        renderAllViews: () => {},
        scheduleRealtimeSalesRender: () => {},
        autoIssueInvoice: async () => {},
        parseUTCTimestamp: (ts) => new Date(ts),
        document: { getElementById: () => null },
        window: {}
    };
    sandbox.window = sandbox;
    sandbox.StorageManager = {
        saveSalesLog: (list) => saved.push(list.map(s => ({ ...s }))),
        loadSalesLog: () => sandbox.salesLog,
        loadPendingMutations: () => pendingMutations
    };
    sandbox.UIManager = {
        showToast: (msg) => toasts.push(msg)
    };
    sandbox.SupabaseManager = {
        isConfigured: () => true,
        upsertSales: async (sales) => { upserts.push(sales); return upsertOk; },
        normalizeSaleTimestamp: (ts) => {
            if (typeof ts !== 'string' || !ts) return ts;
            if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,3}0*)?(?:Z|\+00(?::?00)?)$/.test(ts)) {
                const d = new Date(ts.replace(' ', 'T').replace(/\+00(?::?00)?$/, 'Z'));
                if (!isNaN(d.getTime())) return d.toISOString();
            }
            return ts;
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'js/app/ventas.js'), 'utf8'), sandbox, { filename: 'js/app/ventas.js' });
    vm.runInContext(fs.readFileSync(path.join(root, 'js/app/datos.js'), 'utf8'), sandbox, { filename: 'js/app/datos.js' });
    sandbox.renderAllViews = () => {};
    sandbox.scheduleRealtimeSalesRender = () => {};
    sandbox.autoIssueInvoice = async () => {};
    return { sandbox, saved, upserts, toasts, timers };
}

(async () => {
    // 1. normalizeSaleTimestamp en js/supabase.js (via VM extracción de función)
    const supaSrc = fs.readFileSync(path.join(root, 'js/supabase.js'), 'utf8');
    const normMatch = supaSrc.match(/function normalizeSaleTimestamp\(ts\) \{[\s\S]*?\n\}/);
    assert.ok(normMatch, 'Debe existir normalizeSaleTimestamp en js/supabase.js');
    const normCtx = { Date, isNaN };
    vm.runInNewContext(normMatch[0], normCtx);
    assert.strictEqual(normCtx.normalizeSaleTimestamp('2026-12-23T11:09:41.12+00:00'), '2026-12-23T11:09:41.120Z');
    assert.strictEqual(normCtx.normalizeSaleTimestamp('2026-12-23T11:09:41.123+00'), '2026-12-23T11:09:41.123Z');
    assert.strictEqual(normCtx.normalizeSaleTimestamp('2026-12-23T11:09:41.123456+00:00'), '2026-12-23T11:09:41.123456+00:00');

    // 2. Escenario exacto: modal abierto con Z, Realtime cambió salesLog a +00:00
    const tsZ = '2026-12-23T11:09:41.123Z';
    const tsPg = '2026-12-23T11:09:41.123+00:00';
    const env = loadVentasAndDatos({
        initialSales: [{
            uuid: 'u-1',
            productId: 'p-1',
            name: 'Pastelito Mechada [Cliente]',
            price: 1.5,
            timestamp: tsPg
        }]
    });
    await env.sandbox.markTransactionAsPaid(tsZ, 'Pago Móvil', 'Cliente', '');
    assert.strictEqual(env.sandbox.salesLog[0].name, 'Pastelito Mechada [Cliente] (Pagado - Pago Móvil)');
    assert.strictEqual(env.sandbox.salesLog[0].payment_method, 'Pago Móvil');
    assert.strictEqual(env.upserts.length, 1, 'Debe enviar upsertSales al servidor en el primer cobro');
    assert.strictEqual(env.timers.length, 1, 'Debe mantener ventana de gracia de 15s en inFlightSaleRenames');
    assert.strictEqual(env.timers[0].ms, 15000);

    // 3. Realtime INSERT tardío sin (Pagado ...) NO debe revertir la cuenta cobrada
    await env.sandbox.handleRealtimeDbUpdate('sales', {
        eventType: 'INSERT',
        new: {
            uuid: 'u-1',
            product_id: 'p-1',
            name: 'Pastelito Mechada [Cliente]',
            price: 1.5,
            timestamp: tsPg
        }
    });
    assert.strictEqual(env.sandbox.salesLog[0].name, 'Pastelito Mechada [Cliente] (Pagado - Pago Móvil)');
    assert.strictEqual(env.sandbox.salesLog[0].payment_method, 'Pago Móvil');

    // 4. applyInFlightSaleRenames reaplica tanto inFlightSaleRenames como pendingMutations
    const env2 = loadVentasAndDatos({
        pendingMutations: [{
            id: 'upsert:u-2',
            kind: 'upsert_sale',
            payload: { uuid: 'u-2', name: 'Jugo [Ana] (Pagado - Efectivo Bs.)', payment_method: 'Efectivo Bs.' }
        }]
    });
    const merged = env2.sandbox.applyInFlightSaleRenames([
        { uuid: 'u-2', name: 'Jugo [Ana]', price: 2 }
    ]);
    assert.strictEqual(merged[0].name, 'Jugo [Ana] (Pagado - Efectivo Bs.)');
    assert.strictEqual(merged[0].payment_method, 'Efectivo Bs.');

    // 5. writeSalesToServer actualiza name/payment_method si insert choca con 23505 en venta ya cobrada
    const writeMatch = supaSrc.match(/async function writeSalesToServer\(sales\) \{[\s\S]*?\n\}/);
    const dupMatch = supaSrc.match(/function isDuplicateKeyError\(e\) \{[\s\S]*?\n\}/);
    const payloadMatch = supaSrc.match(/function salePayload\(sale\) \{[\s\S]*?\n\}/);
    assert.ok(writeMatch && dupMatch && payloadMatch);
    const updates = [];
    const writeCtx = {
        window: { bcvRate: 732.48 },
        client: {
            from: () => ({
                insert: async () => ({ error: { code: '23505', message: 'duplicate key value' } }),
                update: (patch) => ({
                    eq: async (col, val) => { updates.push({ patch, col, val }); return { error: null }; }
                })
            })
        }
    };
    vm.runInNewContext(`${payloadMatch[0]}\n${dupMatch[0]}\n${writeMatch[0]}`, writeCtx);
    const confirmed = await writeCtx.writeSalesToServer([{
        uuid: 'u-3',
        productId: 'p-1',
        name: 'Pastelito Queso [Luis] (Pagado - Pago Móvil)',
        price: 1.5,
        timestamp: tsZ,
        payment_method: 'Pago Móvil'
    }]);
    assert.deepStrictEqual(Array.from(confirmed), ['u-3']);
    assert.strictEqual(updates.length, 1, 'Debe hacer update de name/payment_method tras 23505');
    assert.strictEqual(updates[0].patch.payment_method, 'Pago Móvil');

    console.log('payment-close-once.test.js: OK');
})().catch(err => {
    console.error(err);
    process.exit(1);
});

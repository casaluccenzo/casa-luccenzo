// Cola persistente de mutaciones offline: renombrar/cobrar cuentas existentes,
// anular ventas y registrar movimientos de stock cuando falla la red.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const store = {};
const localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; },
    key: i => Object.keys(store)[i],
    get length() { return Object.keys(store).length; }
};

const server = {
    down: false,
    sales: new Map(),
    movements: new Map()
};

const fakeClient = {
    from: (table) => ({
        insert: async (payload) => {
            if (server.down) return { error: { message: 'Failed to fetch' } };
            const list = Array.isArray(payload) ? payload : [payload];
            if (table === 'stock_movements') {
                for (const row of list) {
                    if (server.movements.has(row.id)) {
                        return { error: { code: '23505', message: 'duplicate key' } };
                    }
                    server.movements.set(row.id, row);
                }
                return { error: null };
            }
            for (const row of list) {
                if (server.sales.has(row.uuid)) {
                    return { error: { code: '23505', message: 'duplicate key' } };
                }
                server.sales.set(row.uuid, { ...row });
            }
            return { error: null };
        },
        upsert: async (payload) => {
            if (server.down) return { error: { message: 'Failed to fetch' } };
            const list = Array.isArray(payload) ? payload : [payload];
            for (const row of list) {
                const prev = server.sales.get(row.uuid) || {};
                server.sales.set(row.uuid, { ...prev, ...row });
            }
            return { error: null };
        },
        update: (patch) => ({
            eq: async (col, val) => {
                if (server.down) return { error: { message: 'Failed to fetch' } };
                if (table === 'sales' && col === 'uuid') {
                    const prev = server.sales.get(val) || { uuid: val };
                    server.sales.set(val, { ...prev, ...patch });
                }
                return { error: null };
            }
        })
    })
};

const window = {
    location: { port: '', search: '', hash: '', hostname: 'www.casalucenzo.com' },
    supabase: { createClient: () => fakeClient },
    UIManager: { showToast: () => {} },
    bcvRate: 100
};
const context = vm.createContext({
    window,
    localStorage,
    console: { ...console, log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    crypto: globalThis.crypto
});
context.globalThis = context;

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
vm.runInContext(read('js/storage.js'), context, { filename: 'storage.js' });
vm.runInContext(read('js/supabase.js'), context, { filename: 'supabase.js' });
vm.runInContext('client = window.supabase.createClient("u", "k");', context);

const SM = window.SupabaseManager;
const ST = window.StorageManager;

(async () => {
    // Sembrar ventas existentes en el servidor
    server.sales.set('s1', { uuid: 's1', product_id: 'pollo', name: 'Pastel de Pollo [Ana]', price: 2.5, timestamp: '2026-12-19T12:00:00Z' });
    server.sales.set('s2', { uuid: 's2', product_id: 'queso', name: 'Pastel de Queso [Luis]', price: 2.5, timestamp: '2026-12-19T12:05:00Z' });

    // 1. upsertSales sin red encola y conserva el nombre más reciente
    server.down = true;
    const ok1 = await SM.upsertSales([{ uuid: 's1', productId: 'pollo', name: 'Pastel de Pollo [Ana] (Pagado - Efectivo $)', price: 2.5, timestamp: '2026-12-19T12:00:00Z' }]);
    const ok2 = await SM.upsertSales([{ uuid: 's1', productId: 'pollo', name: 'Pastel de Pollo [Ana] (Pagado - Pago Móvil)', price: 2.5, timestamp: '2026-12-19T12:00:00Z', payment_method: 'Pago Móvil' }]);
    assert.strictEqual(ok1, false);
    assert.strictEqual(ok2, false);
    assert.strictEqual(ST.loadPendingMutations().filter(m => m.kind === 'upsert_sale').length, 1, 'upsertSales debe deduplicar por uuid');
    assert.ok(ST.loadPendingMutations()[0].payload.name.includes('Pago Móvil'), 'debe conservar el nombre más reciente');

    // 2. voidSale sin red descarta upsert_sale previo del mismo uuid
    const okUpS2 = await SM.upsertSales([{ uuid: 's2', productId: 'queso', name: 'Pastel de Queso [Luis] (Pagado - Efectivo $)', price: 2.5, timestamp: '2026-12-19T12:05:00Z' }]);
    assert.strictEqual(okUpS2, false);
    const okVoidS2 = await SM.voidSale('s2', 'Deshecha offline');
    assert.strictEqual(okVoidS2, false);
    const opsAfterVoid = ST.loadPendingMutations();
    assert.strictEqual(opsAfterVoid.some(m => m.id === 'upsert:s2'), false, 'void_sale debe descartar upsert_sale previo del mismo uuid');
    assert.strictEqual(opsAfterVoid.some(m => m.id === 'void:s2'), true, 'void_sale debe quedar encolado');

    // Si llega un upsert_sale tardío para s2 ya anulada, se ignora
    await SM.upsertSales([{ uuid: 's2', productId: 'queso', name: 'Tardío', price: 2.5, timestamp: '2026-12-19T12:05:00Z' }]);
    assert.strictEqual(ST.loadPendingMutations().some(m => m.id === 'upsert:s2'), false, 'upsert_sale no debe pisar un void_sale pendiente');

    // 3. insertStockMovement sin red encola el movimiento
    const okSm = await SM.insertStockMovement({ productId: 'pollo', delta: 1, type: 'sale_return', sourceUuid: 's2', deviceId: 'dev-1' });
    assert.strictEqual(okSm, false);
    assert.strictEqual(ST.loadPendingMutations().filter(m => m.kind === 'stock_movement').length, 1);

    // 4. Al volver la red, flushPendingSales() también vacía pending_mutations
    server.down = false;
    await SM.flushPendingSales();
    assert.strictEqual(ST.loadPendingMutations().length, 0, 'la cola de mutaciones debe quedar vacía');
    assert.ok(server.sales.get('s1').name.includes('Pago Móvil'), 'el renombrado offline debe aplicarse en el servidor');
    assert.strictEqual(server.sales.get('s1').payment_method, 'Pago Móvil', 'payment_method debe conservarse y subirse al reconectar');
    assert.ok(server.sales.get('s2').voided_at, 'la anulación offline debe marcar voided_at en el servidor');
    assert.strictEqual(server.sales.get('s2').void_reason, 'Deshecha offline');
    assert.strictEqual(server.movements.size, 1, 'el movimiento de stock offline debe guardarse en el servidor');

    // 5. Duplicado 23505 en stock_movement pendiente se limpia de la cola sin error
    const existingMov = Array.from(server.movements.values())[0];
    ST.addPendingMutations({ id: `sm:${existingMov.id}`, kind: 'stock_movement', payload: existingMov, createdAt: existingMov.created_at });
    const resDup = await SM.flushPendingMutations();
    assert.strictEqual(resDup.sent, 1);
    assert.strictEqual(resDup.remaining, 0);
    assert.strictEqual(ST.loadPendingMutations().length, 0);
    assert.strictEqual(server.movements.size, 1, 'no debe duplicar el movimiento de stock');

    console.log('offline-mutations.test.js: OK');
})().catch(e => {
    console.error(e);
    process.exit(1);
});

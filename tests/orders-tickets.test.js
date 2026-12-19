// Tabla cabecera public.orders (migración 074): APIs fetchOrders y
// fetchOrdersSummary en js/supabase.js + comprobaciones estáticas de seguridad.
const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('vm');

const store = {};
const localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
};

let lastRpc = null;
let shouldFail = false;

const sampleOrder = {
    id: 'ord-1',
    sale_timestamp: '2026-12-19T12:00:00Z',
    status: 'paid',
    payment_method: 'Pago Móvil',
    items_count: 3,
    subtotal_usd: '7.5',
    discount_usd: '0',
    total_usd: '7.5',
    total_bs: '750.00',
    bcv_rate: '100'
};

const fakeClient = {
    from: () => {
        const builder = {
            select() { return builder; },
            order() { return builder; },
            gte() { return builder; },
            lt() { return builder; },
            range: async () => (shouldFail ? { data: null, error: new Error('db down') } : { data: [sampleOrder], error: null })
        };
        return builder;
    },
    rpc: async (fn, params) => {
        lastRpc = { fn, params };
        if (shouldFail) return { data: null, error: new Error('rpc down') };
        return {
            data: { orders_count: 10, paid_count: 9, open_count: 1, voided_count: 0, total_usd: 74.7, avg_ticket_usd: 7.47 },
            error: null
        };
    }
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

(async () => {
    // 1. fetchOrders convierte montos numéricos correctamente
    const orders = await SM.fetchOrders('2026-12-01T00:00:00Z', '2026-12-31T23:59:59Z');
    assert.strictEqual(orders.length, 1);
    assert.strictEqual(orders[0].total_usd, 7.5);
    assert.strictEqual(orders[0].total_bs, 750);
    assert.strictEqual(orders[0].bcv_rate, 100);

    // 2. fetchOrdersSummary llama cl_orders_summary con rango
    const summary = await SM.fetchOrdersSummary('2026-12-01T00:00:00Z', '2026-12-31T23:59:59Z');
    assert.strictEqual(lastRpc.fn, 'cl_orders_summary');
    assert.strictEqual(summary.avg_ticket_usd, 7.47);

    // 3. Manejo seguro de errores
    shouldFail = true;
    assert.deepStrictEqual(JSON.stringify(await SM.fetchOrders()), '[]');
    assert.strictEqual(await SM.fetchOrdersSummary(), null);

    // 4. Comprobaciones estáticas de migración 074_orders_tickets.sql
    const mig = read('supabase/migrations/074_orders_tickets.sql');
    assert.ok(mig.includes('ENABLE ROW LEVEL SECURITY'), '074 debe habilitar RLS en orders');
    assert.ok(mig.includes('(SELECT auth.uid())'), '074 debe usar (SELECT auth.uid()) en RLS');
    assert.ok(mig.includes('EXCEPTION WHEN OTHERS'), '074 debe atrapar errores en triggers');
    assert.ok(mig.includes("SET search_path = ''"), '074 debe fijar search_path vacío');
    assert.ok(mig.includes('cl_orders_summary'), '074 debe definir RPC cl_orders_summary');
    assert.ok(mig.includes('trg_sales_ensure_order'), '074 debe crear trg_sales_ensure_order');
    assert.ok(mig.includes('trg_sales_sync_order'), '074 debe crear trg_sales_sync_order');
    assert.ok(mig.includes('idx_orders_location_ts'), '074 debe crear idx_orders_location_ts');

    console.log('orders-tickets.test.js: OK');
})().catch(e => {
    console.error(e);
    process.exit(1);
});

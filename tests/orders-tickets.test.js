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
let lastRangeArgs = null;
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
            range: async (from, to) => {
                lastRangeArgs = { from, to };
                return shouldFail ? { data: null, error: new Error('db down') } : { data: [sampleOrder], error: null };
            }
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

    // 1b. fetchOrders con limit usa una sola página (0..limit-1)
    lastRangeArgs = null;
    const limited = await SM.fetchOrders('2026-12-01T00:00:00Z', null, 25);
    assert.strictEqual(limited.length, 1);
    assert.deepStrictEqual(lastRangeArgs, { from: 0, to: 24 });

    // 2. fetchOrdersSummary llama cl_orders_summary con rango
    const summary = await SM.fetchOrdersSummary('2026-12-01T00:00:00Z', '2026-12-31T23:59:59Z');
    assert.strictEqual(lastRpc.fn, 'cl_orders_summary');
    assert.strictEqual(summary.avg_ticket_usd, 7.47);

    // 3. Manejo seguro de errores
    shouldFail = true;
    assert.deepStrictEqual(JSON.stringify(await SM.fetchOrders()), '[]');
    assert.deepStrictEqual(JSON.stringify(await SM.fetchOrders(null, null, 10)), '[]');
    assert.strictEqual(await SM.fetchOrdersSummary(), null);

    // 4. AnalyticsManager: summarizeOrdersFromSales y normalizeOrdersSummary
    const { AnalyticsManager } = require('../js/analytics.js');
    const localSales = [
        { order_id: 'o1', timestamp: '2026-12-19T12:00:00Z', name: 'Pollo', price: 2, bcv_rate: 100, payment_method: 'Pago Móvil' },
        { order_id: 'o1', timestamp: '2026-12-19T12:00:00Z', name: 'Malta', price: 1, bcv_rate: 100, payment_method: 'Pago Móvil' },
        { order_id: 'o2', timestamp: '2026-12-19T13:00:00Z', name: 'Queso [Mesa 1]', price: 5, bcv_rate: 100 },
        { order_id: 'o3', timestamp: '2026-12-19T14:00:00Z', name: 'Carne (Pagado - Efectivo $)', price: 3, bcv_rate: 100, voided_at: '2026-12-19T14:05:00Z' },
        { order_id: 'o4', timestamp: '2026-12-19T15:00:00Z', name: 'Jamón (Pendiente)', price: 4, bcv_rate: 100 }
    ];
    const localSum = AnalyticsManager.summarizeOrdersFromSales(localSales);
    assert.strictEqual(localSum.source, 'local');
    assert.strictEqual(localSum.orders_count, 4);
    assert.strictEqual(localSum.paid_count, 2); // Pago Móvil + Deuda / Crédito
    assert.strictEqual(localSum.open_count, 1);
    assert.strictEqual(localSum.voided_count, 1);
    assert.strictEqual(localSum.total_usd, 12);
    assert.strictEqual(localSum.total_bs, 1200);
    assert.strictEqual(localSum.avg_ticket_usd, 4);
    assert.strictEqual(localSum.by_payment_method[0].method, 'Sin cobrar');
    assert.strictEqual(localSum.by_payment_method[0].total_usd, 5);

    const remoteNorm = AnalyticsManager.normalizeOrdersSummary({
        orders_count: '10',
        paid_count: '8',
        open_count: '1',
        voided_count: '1',
        total_usd: '90.5',
        total_bs: '9050',
        avg_ticket_usd: '10.06',
        avg_ticket_bs: '1005.56',
        by_payment_method: [
            { method: 'Efectivo $', orders_count: '2', total_usd: '20', total_bs: '2000' },
            { method: 'Pago Móvil', orders_count: '6', total_usd: '70.5', total_bs: '7050' }
        ]
    }, localSales);
    assert.strictEqual(remoteNorm.source, 'orders');
    assert.strictEqual(remoteNorm.avg_ticket_usd, 10.06);
    assert.strictEqual(remoteNorm.by_payment_method[0].method, 'Pago Móvil');

    const fallbackNorm = AnalyticsManager.normalizeOrdersSummary(null, localSales);
    assert.strictEqual(fallbackNorm.source, 'local');
    assert.strictEqual(fallbackNorm.avg_ticket_usd, 4);

    // 5. renderSalesAnalytics en mock ligero de DOM + escape XSS
    const containerEl = {
        innerHTML: '',
        querySelector: () => null
    };
    const uiWindow = {
        AnalyticsManager,
        ClientesFrecuentes: { rifKey: () => null, parseSaleClient: () => null },
        RecipeCalculator: null,
        AbortSignal: globalThis.AbortSignal
    };
    const uiCtx = vm.createContext({
        window: uiWindow,
        document: { getElementById: id => (id === 'admin-analytics-container' ? containerEl : null) },
        console,
        Date,
        Math,
        Number,
        String,
        Array,
        Object,
        JSON,
        Map,
        Set
    });
    vm.runInContext(read('js/analytics.js'), uiCtx, { filename: 'analytics.js' });
    vm.runInContext(read('js/ui/shared.js'), uiCtx, { filename: 'shared.js' });
    vm.runInContext(read('js/ui/estadisticas.js'), uiCtx, { filename: 'estadisticas.js' });
    uiCtx.renderSalesAnalytics(
        localSales.filter(s => !s.voided_at),
        [{ id: 'p1', name: 'Pollo', category: 'pastelitos', stock: 10 }],
        new Date().getDay(),
        'Hoy',
        {
            ordersSummary: {
                orders_count: 3,
                paid_count: 2,
                open_count: 1,
                voided_count: 0,
                total_usd: 12,
                total_bs: 1200,
                avg_ticket_usd: 4,
                avg_ticket_bs: 400,
                by_payment_method: [
                    { method: 'Pago Móvil', orders_count: 2, total_usd: 8, total_bs: 800 },
                    { method: '<script>alert(1)</script>', orders_count: 1, total_usd: 4, total_bs: 400 }
                ]
            },
            recentOrders: [
                { sale_timestamp: '2026-12-19T12:00:00Z', status: 'paid', payment_method: '<script>alert(2)</script>', items_count: 2, total_usd: 3, total_bs: 300 }
            ]
        }
    );
    assert.ok(containerEl.innerHTML.includes('Ticket promedio'), 'Debe mostrar KPI Ticket promedio');
    assert.ok(containerEl.innerHTML.includes('Métodos de pago (por tickets)'), 'Debe mostrar tarjeta de métodos por ticket');
    assert.ok(containerEl.innerHTML.includes('Últimos 1 tickets del período'), 'Debe mostrar desplegable de últimos tickets');
    assert.ok(!containerEl.innerHTML.includes('<script>alert(1)</script>'), 'Debe escapar XSS en métodos de pago');
    assert.ok(!containerEl.innerHTML.includes('<script>alert(2)</script>'), 'Debe escapar XSS en tabla de tickets');
    assert.ok(containerEl.innerHTML.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(containerEl.innerHTML.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));

    // 6. Comprobaciones estáticas de migración 074_orders_tickets.sql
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

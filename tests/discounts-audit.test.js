// Registro formal de descuentos y cortesías (migración 076):
// helpers de Combos, APIs de SupabaseManager, render en Análisis y escape XSS.
const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('vm');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// 1. Helpers en js/combos.js
const combos = require('../js/combos.js');
assert.strictEqual(combos.DISCOUNT.productId, 'descuento');
assert.strictEqual(combos.isDiscountSale({ productId: 'descuento', price: -1.5 }), true);
assert.strictEqual(combos.isDiscountSale({ product_id: 'descuento', price: -2 }), true);
assert.strictEqual(combos.isDiscountSale({ productId: 'mechada', price: 1.5 }), false);
assert.strictEqual(combos.discountUsdOf([
    { productId: 'mechada', price: 5, quantity: 1 },
    { productId: 'descuento', price: -1.5, quantity: 1 }
]), 1.5);
assert.strictEqual(combos.formatDiscountName('cortesia', 'Cliente [VIP]'), 'Cortesía: Cliente VIP');
assert.strictEqual(combos.formatDiscountName('descuento', 'Promo'), 'Descuento: Promo');

// 2. SupabaseManager: insertSaleDiscount & fetchDiscountsSummary
let inserted = null;
let lastRpc = null;
let shouldFail = false;
const store = {};
const fakeClient = {
    from: () => ({
        insert: async (payload) => {
            inserted = payload;
            return shouldFail ? { error: new Error('db down') } : { error: null };
        }
    }),
    rpc: async (fn, params) => {
        lastRpc = { fn, params };
        return shouldFail
            ? { data: null, error: new Error('rpc down') }
            : { data: { count: 1, total_usd: 1.5, recent: [] }, error: null };
    }
};
const win = {
    location: { port: '', search: '', hash: '', hostname: 'www.casalucenzo.com' },
    supabase: { createClient: () => fakeClient },
    UIManager: { showToast: () => {} },
    bcvRate: 100
};
const ctx = vm.createContext({
    window: win,
    localStorage: {
        getItem: k => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
        removeItem: k => { delete store[k]; }
    },
    console: { ...console, log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    crypto: globalThis.crypto
});
ctx.globalThis = ctx;
vm.runInContext(read('js/storage.js'), ctx, { filename: 'storage.js' });
vm.runInContext(read('js/supabase.js'), ctx, { filename: 'supabase.js' });
vm.runInContext('client = window.supabase.createClient("u", "k");', ctx);

const SM = win.SupabaseManager;

(async () => {
    const ok = await SM.insertSaleDiscount({
        sale_timestamp: '2026-12-19T12:00:00Z',
        kind: 'cortesia',
        amount_usd: 2.5,
        amount_bs: 250,
        bcv_rate: 100,
        reason: 'Cliente frecuente',
        client_name: 'Ana',
        authorized_by: 'Gustavo',
        actor_role: 'admin'
    });
    assert.strictEqual(ok, true);
    assert.strictEqual(inserted.kind, 'cortesia');
    assert.strictEqual(inserted.amount_usd, 2.5);
    assert.strictEqual(inserted.authorized_by, 'Gustavo');

    const sum = await SM.fetchDiscountsSummary('2026-12-01T00:00:00Z', null);
    assert.strictEqual(lastRpc.fn, 'cl_discounts_summary');
    assert.strictEqual(sum.total_usd, 1.5);

    shouldFail = true;
    assert.strictEqual(await SM.insertSaleDiscount({ amount_usd: 1 }), false);
    assert.strictEqual(await SM.fetchDiscountsSummary(), null);

    // 3. renderSalesAnalytics muestra descuentos y escapa XSS
    const containerEl = { innerHTML: '', querySelector: () => null };
    const uiWindow = {
        ClientesFrecuentes: { rifKey: () => null, parseSaleClient: () => null },
        RecipeCalculator: null,
        AbortSignal: globalThis.AbortSignal
    };
    const uiCtx = vm.createContext({
        window: uiWindow,
        document: { getElementById: id => (id === 'admin-analytics-container' ? containerEl : null) },
        console, Date, Math, Number, String, Array, Object, JSON, Map, Set
    });
    vm.runInContext(read('js/analytics.js'), uiCtx, { filename: 'analytics.js' });
    vm.runInContext(read('js/ui/shared.js'), uiCtx, { filename: 'shared.js' });
    vm.runInContext(read('js/ui/estadisticas.js'), uiCtx, { filename: 'estadisticas.js' });
    uiCtx.renderSalesAnalytics(
        [{ productId: 'mechada', name: 'Mechada', price: 5, timestamp: '2026-12-19T12:00:00Z', bcv_rate: 100 }],
        [{ id: 'mechada', name: 'Mechada', category: 'pastelitos', stock: 10 }],
        new Date().getDay(),
        'Hoy',
        {
            discountsSummary: {
                count: 1,
                total_usd: 1.5,
                recent: [{
                    sale_timestamp: '2026-12-19T12:00:00Z',
                    kind: 'descuento',
                    amount_usd: 1.5,
                    amount_bs: 150,
                    reason: '<script>alert(1)</script>',
                    authorized_by: '<b>Admin</b>',
                    client_name: 'Ana'
                }]
            }
        }
    );
    assert.ok(containerEl.innerHTML.includes('Descuentos y cortesías del período (1 · -$1.50)'));
    assert.ok(!containerEl.innerHTML.includes('<script>alert(1)</script>'));
    assert.ok(containerEl.innerHTML.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(containerEl.innerHTML.includes('&lt;b&gt;Admin&lt;/b&gt;'));

    // 4. Comprobaciones estáticas de migración 076
    const mig = read('supabase/migrations/076_discounts_audit.sql');
    assert.ok(mig.includes('ENABLE ROW LEVEL SECURITY'));
    assert.ok(mig.includes('(SELECT auth.uid())'));
    assert.ok(mig.includes('EXCEPTION WHEN OTHERS'));
    assert.ok(mig.includes("SET search_path = ''"));
    assert.ok(mig.includes('cl_discounts_summary'));
    assert.ok(mig.includes("p_product_id = 'descuento'"));
    assert.ok(mig.includes('discount_usd = v_discount'));

    console.log('discounts-audit.test.js: OK');
})().catch(e => {
    console.error(e);
    process.exit(1);
});

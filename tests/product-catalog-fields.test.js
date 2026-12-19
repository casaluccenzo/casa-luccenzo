// Ficha de producto (migración 075): SKU, image_url sanitizada, tax_exempt,
// fallback retrocompatible en upsertProduct y búsqueda por SKU en Ctrl+K.
const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('vm');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const upsertCalls = [];
let failMissingColOnce = false;
const store = {};

const fakeClient = {
    from: () => ({
        upsert: async (payload) => {
            upsertCalls.push({ ...payload });
            if (failMissingColOnce) {
                failMissingColOnce = false;
                return { error: { code: 'PGRST204', message: "Could not find the 'sku' column of 'products' in the schema cache" } };
            }
            return { error: null };
        }
    }),
    storage: {
        from: () => ({
            upload: async () => ({ error: null }),
            getPublicUrl: (p) => ({ data: { publicUrl: `https://example.supabase.co/storage/v1/object/public/product-images/${p}` } })
        })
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
    // 1. sanitizeImageUrl
    assert.strictEqual(SM.sanitizeImageUrl('https://cdn.example.com/foto.jpg'), 'https://cdn.example.com/foto.jpg');
    assert.strictEqual(SM.sanitizeImageUrl('/img/logo-512.png'), '/img/logo-512.png');
    assert.strictEqual(SM.sanitizeImageUrl('http://localhost:4173/img/a.png'), 'http://localhost:4173/img/a.png');
    assert.strictEqual(SM.sanitizeImageUrl('javascript:alert(1)'), null);
    assert.strictEqual(SM.sanitizeImageUrl('data:text/html,<script>alert(1)</script>'), null);
    assert.strictEqual(SM.sanitizeImageUrl('https://bad.com/a b.jpg'), null);
    assert.strictEqual(SM.sanitizeImageUrl('   '), null);

    // 2. upsertProduct envía sku, image_url, tax_exempt
    await SM.upsertProduct({
        id: 'p1', name: 'Mechada', stock: 10, min: 2, max: 20, unit: 'unid.',
        price: 1.5, cost: 50, category: 'pastelitos',
        sku: '  PAS-MEC-01  ', image_url: 'https://cdn.example.com/mechada.jpg', tax_exempt: true
    });
    assert.strictEqual(upsertCalls[0].sku, 'PAS-MEC-01');
    assert.strictEqual(upsertCalls[0].image_url, 'https://cdn.example.com/mechada.jpg');
    assert.strictEqual(upsertCalls[0].tax_exempt, true);

    // 3. Fallback retrocompatible si la migración 075 aún no existe (PGRST204)
    upsertCalls.length = 0;
    failMissingColOnce = true;
    await SM.upsertProduct({
        id: 'p2', name: 'Queso', stock: 5, min: 1, max: 10, unit: 'unid.',
        price: 1.5, cost: 50, category: 'pastelitos',
        sku: 'PAS-QUE-01', image_url: 'https://cdn.example.com/queso.jpg', tax_exempt: false
    });
    assert.strictEqual(upsertCalls.length, 2, 'Debe reintentar sin columnas nuevas ante PGRST204');
    assert.ok('sku' in upsertCalls[0]);
    assert.ok(!('sku' in upsertCalls[1]) && !('image_url' in upsertCalls[1]) && !('tax_exempt' in upsertCalls[1]));

    // 4. uploadProductImage devuelve URL pública sanitizada
    const up = await SM.uploadProductImage('Pastel Mechada!', { type: 'image/webp' });
    assert.strictEqual(up.ok, true);
    assert.ok(up.url.includes('product-images/products/pastel_mechada_-'));
    assert.ok(up.url.endsWith('.webp'));

    // 5. Combos.isIvaExemptSale respeta tax_exempt / taxExempt
    const combos = require('../js/combos.js');
    assert.strictEqual(combos.isIvaExemptSale({ productId: 'algo', taxExempt: true }), true);
    assert.strictEqual(combos.isIvaExemptSale({ productId: 'algo', tax_exempt: true }), true);
    assert.strictEqual(combos.isIvaExemptSale({ productId: 'exento_cat' }, [{ id: 'exento_cat', tax_exempt: true }]), true);
    assert.strictEqual(combos.isIvaExemptSale({ productId: 'normal' }, [{ id: 'normal', tax_exempt: false }]), false);
    assert.strictEqual(combos.ivaExemptUsdOf([
        { productId: 'a', price: 2, quantity: 1, taxExempt: true },
        { productId: 'b', price: 3, quantity: 1 }
    ]), 2);

    // 6. Búsqueda por SKU en Ctrl+K (buildQuickMenuEntries / filterQuickMenuEntries)
    const navCtx = vm.createContext({
        window: { Combos: { isHiddenFromSale: () => false, fixedBs: () => 0 } },
        document: { getElementById: () => null },
        console, Date, Math, Number, String, Array, Object, Set
    });
    vm.runInContext(read('js/ui/navegacion.js'), navCtx, { filename: 'navegacion.js' });
    const entries = navCtx.buildQuickMenuEntries({
        role: 'local',
        products: [{ id: 'p1', name: 'Empanada de Queso', category: 'empanadas', price: 1.5, stock: 5, sku: '759123456' }],
        bcvRate: 100
    });
    const found = navCtx.filterQuickMenuEntries(entries, '759123456');
    assert.strictEqual(found.length, 1);
    assert.strictEqual(found[0].id, 'prod:p1');
    assert.ok(found[0].subtitle.includes('SKU: 759123456'));

    // 7. Comprobaciones estáticas de migración 075, sistema/index.html y pedido.html
    const mig = read('supabase/migrations/075_product_catalog_fields.sql');
    assert.ok(mig.includes('idx_products_location_sku_unique'));
    assert.ok(mig.includes('product-images'));
    assert.ok(mig.includes('(SELECT auth.uid())'));
    assert.ok(!/GRANT\s+(ALL|INSERT|UPDATE|DELETE)\s+ON\s+public\.products\s+TO\s+anon/i.test(mig), 'No otorgar escritura a anon en products');

    const html = read('sistema/index.html');
    ['edit-prod-sku', 'edit-prod-tax-exempt', 'edit-prod-image-url', 'btn-edit-prod-upload-photo'].forEach(id => {
        assert.ok(html.includes(`id="${id}"`), `Falta #${id} en sistema/index.html`);
    });

    const pedido = read('pedido.html');
    assert.ok(pedido.includes('image_url') && pedido.includes('pc-img'), 'pedido.html debe soportar fotos con fallback');

    console.log('product-catalog-fields.test.js: OK');
})().catch(e => {
    console.error(e);
    process.exit(1);
});

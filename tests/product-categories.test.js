// Categorías editables en DB (migración 077): Storage, Supabase y UI dinámica.
const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('vm');
const { resolveHtmlPartialsFile } = require('../scripts/html-partials');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const store = {};
let lastUpsert = null;
let lastDeleted = null;
let shouldFail = false;

const fakeClient = {
    from: () => ({
        select() { return this; },
        order() {
            this._orders = (this._orders || 0) + 1;
            if (this._orders >= 2) {
                return Promise.resolve(
                    shouldFail
                        ? { data: null, error: new Error('db down') }
                        : { data: [{ slug: 'jugos', name: 'Jugos Naturales', icon: '🧃', sort_order: 15, active: true }], error: null }
                );
            }
            return this;
        },
        upsert: async (payload) => {
            lastUpsert = payload;
            return shouldFail ? { error: new Error('db down') } : { error: null };
        },
        delete: () => ({
            eq: async (_col, val) => {
                lastDeleted = val;
                return shouldFail ? { error: new Error('db down') } : { error: null };
            }
        })
    })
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

const St = win.StorageManager;
const Sup = win.SupabaseManager;

(async () => {
    // 1. Storage helpers
    assert.strictEqual(St.slugifyCategory('Jugos & Café!'), 'jugos_cafe');
    const defaults = St.loadCategories();
    assert.strictEqual(defaults.length, 5);
    St.saveCategories([
        ...defaults,
        { slug: 'jugos', name: 'Jugos', icon: '🧃', sort_order: 15, active: true }
    ]);
    const saved = St.loadCategories();
    assert.strictEqual(saved.length, 6);
    assert.strictEqual(saved[1].slug, 'jugos', 'Debe respetar sort_order');

    // 2. Supabase helpers
    const fetched = await Sup.fetchProductCategories();
    assert.strictEqual(fetched.length, 1);
    assert.strictEqual(fetched[0].slug, 'jugos');
    assert.strictEqual(await Sup.upsertProductCategory({ slug: 'Jugos', name: 'Jugos Naturales', icon: '🧃', sort_order: 15 }), true);
    assert.strictEqual(lastUpsert.slug, 'jugos');
    assert.strictEqual(await Sup.deleteProductCategory('jugos'), true);
    assert.strictEqual(lastDeleted, 'jugos');

    shouldFail = true;
    assert.strictEqual(await Sup.fetchProductCategories(), null);
    assert.strictEqual(await Sup.upsertProductCategory({ slug: 'x', name: 'X' }), false);
    assert.strictEqual(await Sup.deleteProductCategory('x'), false);

    // 3. UI: getCatalogCategories y renderCategoryFilterBar con categoría personalizada
    const pills = [];
    const barEl = {
        set innerHTML(v) { if (v === '') pills.length = 0; },
        appendChild(el) { pills.push(el); }
    };
    const navCtx = vm.createContext({
        window: {
            productCategories: [
                { slug: 'pastelitos', name: 'Pastelitos', sort_order: 10, active: true },
                { slug: 'jugos', name: 'Jugos Naturales', sort_order: 20, active: true }
            ],
            Combos: { isHiddenFromSale: () => false, staffBsPrice: () => 0 }
        },
        document: {
            getElementById: id => (id === 'category-filter-container' ? barEl : null),
            createElement: () => ({ className: '', innerText: '', addEventListener() {} })
        },
        console, Date, Math, Number, String, Array, Object, Set
    });
    vm.runInContext(read('js/ui/navegacion.js'), navCtx, { filename: 'navegacion.js' });
    assert.strictEqual(navCtx.getCatalogCategories().length, 2);
    navCtx.renderCategoryFilterBar('todos', () => {}, [{ id: 'j1', category: 'jugos' }]);
    assert.deepStrictEqual(pills.map(p => p.innerText), ['Todo', 'Jugos Naturales']);

    // 4. Comprobaciones estáticas de migración 077 y sistema/index.html
    const mig = read('supabase/migrations/077_product_categories.sql');
    assert.ok(mig.includes('ENABLE ROW LEVEL SECURITY'));
    assert.ok(mig.includes('(SELECT auth.uid())'));
    assert.ok(mig.includes('ON CONFLICT (location_id, slug) DO NOTHING'));
    assert.ok(mig.includes('GRANT SELECT ON public.product_categories TO anon;'));
    assert.ok(!/GRANT\s+(ALL|INSERT|UPDATE|DELETE)\s+ON\s+public\.product_categories\s+TO\s+anon/i.test(mig));

    const html = resolveHtmlPartialsFile(path.join(__dirname, '..', 'sistema/index.html'));
    assert.ok(html.includes('id="admin-categories-manager"'));
    assert.ok(html.includes('id="add-category-form"'));

    console.log('product-categories.test.js: OK');
})().catch(e => {
    console.error(e);
    process.exit(1);
});

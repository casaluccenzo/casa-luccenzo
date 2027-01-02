// "Nuevo Producto" puede quedar con precio fijo en bolívares (pedido de
// Gustavo, 2/1/2027), igual que los pasteles: products.price_bs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Combos = require('../js/combos');

const code = fs.readFileSync(path.join(__dirname, '../js/app/productos.js'), 'utf8');

function load({ rate = 950, elPuno = false, products = [] } = {}) {
    const values = {
        'new-name': 'Jugo de Mora', 'new-max': '10', 'new-min': '2', 'new-unit': 'unid.', 'new-price': '1.50',
        'new-cost': '0', 'new-category': 'bebidas', 'new-price-mode': 'usd', 'new-price-bs-fixed': ''
    };
    const els = {};
    const el = id => els[id] || (els[id] = {
        value: values[id] ?? '', style: {}, textContent: '', field: new Set(),
        closest() { const f = this.field; return { classList: { toggle: (c, on) => (on ? f.add(c) : f.delete(c)) } }; },
        reset() { Object.keys(values).forEach(k => { el(k).value = values[k]; }); }
    });
    const out = { saved: [], alerts: [], logs: [] };
    const ctx = vm.createContext({
        bcvRate: rate, products, activeCategory: 'todos', searchQuery: '', document: { getElementById: el },
        triggerHaptic() {}, adjustStock() {}, recordStockMovement() {},
        alert: m => out.alerts.push(m), logActivity: (_, m) => out.logs.push(m),
        window: {
            EL_PUNO_MODE: elPuno, bcvRate: rate, AnalyticsManager: { productCostBs: () => 0 },
            StorageManager: { saveProducts() {} },
            SupabaseManager: { isConfigured: () => true, upsertProduct: p => { out.saved.push(p); } },
            UIManager: { renderSettingsProducts() {}, renderLocal() {}, showToast() {} }
        }
    });
    vm.runInContext(code, ctx);
    return { ctx, el, out, add: () => ctx.addNewProduct({ preventDefault() {} }) };
}

// En dólares: como siempre, sin precio fijo.
{
    const t = load();
    t.ctx.updateNewPriceMode();
    assert.ok(t.el('new-price-bs-fixed').field.has('hidden') && t.el('new-price-bs-fixed').disabled);
    t.add();
    assert.equal(t.out.saved[0].price, 1.5);
    assert.equal(t.out.saved[0].price_bs, undefined);
}

// Fijo en Bs: guarda price_bs y la referencia en $ a dos decimales.
{
    const t = load();
    t.el('new-price-mode').value = 'bs';
    t.el('new-price-bs-fixed').value = '2300';
    t.ctx.updateNewPriceMode();
    assert.ok(t.el('new-price').field.has('hidden') && t.el('new-price').disabled);
    assert.ok(!t.el('new-price-bs-fixed').field.has('hidden') && t.el('new-price-bs-fixed').required);
    assert.match(t.el('new-price-bs-fixed-hint').textContent, /2\.300,00.*\$2\.42/);
    t.add();
    const p = t.out.saved[0];
    assert.equal(p.price_bs, 2300);
    assert.equal(p.price, 2.42);
    assert.equal(Combos.fixedBsPrice(p), 2300);
    assert.match(t.out.logs[0], /Bs\. 2300\.00 fijo/);
    // Al guardar, el formulario vuelve a dólares.
    assert.ok(!t.el('new-price').disabled && t.el('new-price-bs-fixed').disabled);
}

// Fijo sin monto: no crea nada.
{
    const t = load();
    t.el('new-price-mode').value = 'bs';
    t.add();
    assert.equal(t.out.saved.length, 0);
    assert.equal(t.out.alerts.length, 1);
}

// El Puño: el precio escrito ya es en Bs, sin opción que elegir.
{
    const t = load({ rate: 1, elPuno: true });
    t.el('new-price').value = '1000';
    t.add();
    assert.equal(t.out.saved[0].price_bs, 1000);
    assert.equal(t.out.saved[0].price, 1000);
}

console.log('✅ Nuevo producto con precio fijo en Bs: OK');

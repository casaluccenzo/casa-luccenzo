// Regresión Sentry JAVASCRIPT-6:
// TypeError: Cannot read properties of undefined (reading 'match') en renderSalesHistory
// cuando una venta parcial/dañada sin `name` llegaba por Realtime o quedaba en localStorage.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function makeElement(tag = 'div') {
    const el = {
        tagName: tag.toUpperCase(),
        innerHTML: '',
        textContent: '',
        className: '',
        dataset: {},
        children: [],
        style: {},
        appendChild(child) { this.children.push(child); return child; },
        querySelector() { return { addEventListener() {} }; },
        querySelectorAll() { return []; },
        addEventListener() {}
    };
    return el;
}

const historyList = makeElement('div');
const nowIso = new Date().toISOString();
const mixedSales = [
    null,
    {},
    { uuid: 'bad-1', name: undefined, price: 2, timestamp: nowIso },
    { uuid: 'bad-2', name: null, price: 1 },
    { uuid: 'bad-3', name: '   ', price: 3, timestamp: nowIso },
    { uuid: 'ok-1', productId: 1, name: 'Empanada [Juan] (Pagado - Pago Móvil)', price: 2.5, timestamp: nowIso }
];

const ctx = {
    window: {
        bcvRate: 732.48,
        StorageManager: { loadLastCloseTime: () => null },
        handleEditSale: null
    },
    document: {
        getElementById: (id) => (id === 'history-list' ? historyList : null),
        createElement: (tag) => makeElement(tag)
    },
    parseUTCTimestamp: (ts) => (ts ? new Date(ts) : new Date()),
    escapeHtml: (s) => String(s),
    fmtBs: (n) => Number(n).toFixed(2),
    console
};

vm.runInNewContext(fs.readFileSync(path.join(root, 'js/ui/finanzas.js'), 'utf8'), ctx, { filename: 'js/ui/finanzas.js' });
vm.runInNewContext(fs.readFileSync(path.join(root, 'js/ui/mesas-clientes.js'), 'utf8'), ctx, { filename: 'js/ui/mesas-clientes.js' });

// 1. renderSalesHistory no debe lanzar TypeError y debe pintar solo la venta válida
assert.doesNotThrow(() => ctx.renderSalesHistory(mixedSales, () => {}, () => {}));
assert.strictEqual(historyList.children.length, 1, 'renderSalesHistory debe ignorar filas rotas y pintar solo la válida');
assert.ok(historyList.children[0].innerHTML.includes('Empanada'), 'La venta válida debe mostrarse');
assert.ok(historyList.children[0].innerHTML.includes('Juan'), 'El cliente de la venta válida debe mostrarse');

// 2. groupSalesByClientAccounts no debe lanzar TypeError y debe agrupar solo la venta válida
let groups;
assert.doesNotThrow(() => { groups = ctx.groupSalesByClientAccounts(mixedSales); });
assert.strictEqual(groups.length, 1, 'groupSalesByClientAccounts debe ignorar filas rotas');
assert.strictEqual(groups[0].clientName, 'Juan');
assert.strictEqual(groups[0].paymentMethod, 'Pago Móvil');
assert.strictEqual(groups[0].total, 2.5);

// 3. Verificaciones estáticas en js/app/datos.js y js/supabase.js
const datosSrc = fs.readFileSync(path.join(root, 'js/app/datos.js'), 'utf8');
assert.ok(
    datosSrc.includes('salesLog = sanitizeDataIntegrity(window.StorageManager.loadSalesLog());'),
    'loadAllDataFromLocalStorage debe sanitizar salesLog'
);
assert.ok(
    datosSrc.includes('if (!newRow || !newRow.uuid || !safeName)'),
    'handleRealtimeDbUpdate debe ignorar filas sales sin uuid o name válido'
);
const supaSrc = fs.readFileSync(path.join(root, 'js/supabase.js'), 'utf8');
assert.ok(
    supaSrc.includes("const name = typeof s.name === 'string' ? s.name : (typeof s.product_name === 'string' ? s.product_name : '');"),
    'mapSaleRow debe normalizar name'
);

console.log('sales-history-guard.test.js: OK');

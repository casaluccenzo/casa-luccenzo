// Tasa EUR BCV, buscador rápido del menú (Ctrl+K) y avisos claros de permiso por rol.
const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('vm');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// 1. Storage: saveBcvPreferences conserva bcvEurRate si no se pasa el 3er argumento
const store = {};
const storageCtx = vm.createContext({
    window: {},
    localStorage: {
        getItem: k => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
        removeItem: k => { delete store[k]; }
    },
    console,
    JSON,
    Date,
    Math,
    Number,
    parseFloat
});
vm.runInContext(read('js/storage.js'), storageCtx, { filename: 'storage.js' });
const SM = storageCtx.window.StorageManager;

SM.saveBcvPreferences(947.4, true, 1011.45);
let prefs = SM.loadBcvPreferences();
assert.strictEqual(prefs.bcvRate, 947.4);
assert.strictEqual(prefs.bcvEurRate, 1011.45);

// Llamada heredada de 2 argumentos no debe borrar bcvEurRate
SM.saveBcvPreferences(950.1, false);
prefs = SM.loadBcvPreferences();
assert.strictEqual(prefs.bcvRate, 950.1);
assert.strictEqual(prefs.useAutoBcv, false);
assert.strictEqual(prefs.bcvEurRate, 1011.45);

// 2. checkViewAccess, buildQuickMenuEntries, filterQuickMenuEntries
const navCtx = vm.createContext({
    window: {
        Combos: {
            isHiddenFromSale: p => p.category === 'oculto',
            fixedBs: () => 0
        }
    },
    document: { getElementById: () => null },
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Set
});
vm.runInContext(read('js/ui/navegacion.js'), navCtx, { filename: 'navegacion.js' });

// Admin: acceso total
assert.strictEqual(navCtx.checkViewAccess('admin', 'admin-dashboard').allowed, true);
assert.strictEqual(navCtx.checkViewAccess('admin', 'cocina').allowed, true);
assert.strictEqual(navCtx.checkViewAccess('admin', 'local').allowed, true);

// Local: sin acceso a admin ni cocina
const localAdmin = navCtx.checkViewAccess('local', 'admin-dashboard');
assert.strictEqual(localAdmin.allowed, false);
assert.ok(localAdmin.reason.includes('Administrador'));
assert.strictEqual(navCtx.checkViewAccess('local', 'admin-tab-btn-rent').allowed, false);
const localCocina = navCtx.checkViewAccess('local', 'cocina');
assert.strictEqual(localCocina.allowed, false);
assert.ok(localCocina.reason.includes('Cocina'));
assert.strictEqual(navCtx.checkViewAccess('local', 'local').allowed, true);
assert.strictEqual(navCtx.checkViewAccess('local', 'cambio').allowed, true);

// Cocina: solo cocina
assert.strictEqual(navCtx.checkViewAccess('cocina', 'cocina').allowed, true);
const cocinaLocal = navCtx.checkViewAccess('cocina', 'local');
assert.strictEqual(cocinaLocal.allowed, false);
assert.ok(cocinaLocal.reason.includes('Cocina'));

const sampleProducts = [
    { id: 'p1', name: 'Pastel de Mechada', category: 'pastelitos', price: 1.5, stock: 12 },
    { id: 'p2', name: 'Malta Fría', category: 'bebidas', price: 1.0, stock: 8 },
    { id: 'p3', name: 'Oculto', category: 'oculto', price: 2.0, stock: 5 },
    { id: 'p4', name: 'Escondido', category: 'pastelitos', price: 2.0, stock: 5, hidden: true }
];

const adminEntries = navCtx.buildQuickMenuEntries({ role: 'admin', products: sampleProducts, bcvRate: 100 });
assert.ok(adminEntries.some(e => e.id === 'tab:admin-tab-btn-analytics'), 'Admin ve pestañas de admin');
assert.ok(adminEntries.some(e => e.id === 'prod:p1'), 'Admin ve productos vendibles');
assert.ok(!adminEntries.some(e => e.id === 'prod:p3'), 'Excluye categoría oculta');
assert.ok(!adminEntries.some(e => e.id === 'prod:p4'), 'Excluye productos con hidden=true');

// Búsqueda insensible a tildes
const ticketMatch = navCtx.filterQuickMenuEntries(adminEntries, 'analisis tickets');
assert.ok(ticketMatch.some(e => e.id === 'tab:admin-tab-btn-analytics'), 'Encuentra Análisis sin tilde');

const localEntries = navCtx.buildQuickMenuEntries({ role: 'local', products: sampleProducts, bcvRate: 100 });
assert.ok(!localEntries.some(e => e.kind === 'admin-tab'), 'Local no lista pestañas internas de admin');
const lockedCocina = localEntries.find(e => e.id === 'view:cocina');
assert.strictEqual(lockedCocina.locked, true);
assert.ok(lockedCocina.lockReason.length > 0);
assert.strictEqual(localEntries[localEntries.length - 1].locked, true, 'Bloqueadas van al final');

// 3. renderQuickConversionTable con y sin EUR
const makeContainer = () => {
    const nodes = [];
    return {
        nodes,
        set innerHTML(v) { if (v === '') nodes.length = 0; },
        appendChild(el) { nodes.push(el); }
    };
};
const convContainer = makeContainer();
const resCtx = vm.createContext({
    window: { bcvRate: 100, bcvEurRate: 0 },
    document: {
        getElementById: id => (id === 'conversion-quick-table' ? convContainer : null),
        createElement: () => ({ style: {}, className: '', innerHTML: '', textContent: '' })
    },
    console,
    Number
});
vm.runInContext(read('js/ui/resumen.js'), resCtx, { filename: 'resumen.js' });

resCtx.renderQuickConversionTable();
assert.strictEqual(convContainer.nodes.length, 7, 'Sin EUR: solo 7 filas USD');

resCtx.window.bcvEurRate = 110.5;
resCtx.renderQuickConversionTable();
assert.strictEqual(convContainer.nodes.length, 13, 'Con EUR: 7 filas USD + encabezado + 5 filas EUR');
assert.ok(convContainer.nodes.some(n => String(n.textContent).includes('110.50')));

// 4. Comprobaciones estáticas en sistema/index.html
const html = read('sistema/index.html');
assert.ok(html.includes('id="header-eur-badge"'), 'Debe incluir #header-eur-badge');
assert.ok(html.includes('id="btn-quick-menu"'), 'Debe incluir #btn-quick-menu');
assert.ok(html.includes('id="calc-eur"'), 'Debe incluir #calc-eur');
assert.ok(html.includes('id="quick-menu-modal"'), 'Debe incluir #quick-menu-modal');

console.log('quick-menu-eur.test.js: OK');

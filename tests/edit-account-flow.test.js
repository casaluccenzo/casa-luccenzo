// Pruebas de regresión: "Modificar" una cuenta no debe mandar a COBRAR ni
// volver a pedir el método de pago (ni nombre/cédula) si ya estaban puestos.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function makeStorage() {
    const m = new Map();
    return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => { m.set(k, String(v)); },
        removeItem: (k) => { m.delete(k); }
    };
}

function load({ sales, cart = [], products = [] }) {
    const calls = { prompt: 0, paid: [], corregir: [], void: 0, invoice: 0, toasts: [] };
    const sandbox = {
        console, setTimeout, clearTimeout, Date, Map, Set, Promise, Number, String, Array, JSON,
        Object, parseFloat, isNaN, Math, Error, RegExp, Boolean,
        crypto: { randomUUID: () => 'new-' + Math.random().toString(36).slice(2) },
        salesLog: sales.map(s => ({ ...s })),
        expenses: [], products, debts: [], currentCart: cart,
        activeCategory: 'todos', searchQuery: '', currentRole: 'local', bcvRate: 700,
        HABITUAL_CLIENT_KEY: 'habitual',
        Combos: null,
        triggerHaptic: () => {}, logActivity: () => {},
        renderAllViews: () => {}, readHabitualClient: () => null,
        recordStockMovement: () => {}, warnIfOversold: () => {},
        cartKeyOf: i => i.combo ? `${i.productId}|${i.combo}` : i.productId,
        blockedWithoutBsPrice: () => false, saleUsdPrice: p => p.price, ingredients: [], preferences: {},
        handleAddToCart: () => {}, handleRemoveFromCart: () => {}, handleClearCart: () => {},
        handleUndoSale: () => {}, adjustStock: () => {},
        rememberPendingSaleWrite: () => {},
        loadAndRenderAdminStats: () => {},
        localStorage: makeStorage(),
        sessionStorage: makeStorage(),
        document: { getElementById: () => null, addEventListener: () => {} },
        navigator: { onLine: true },
        confirm: () => true,
        alert: () => {}
    };
    sandbox.window = sandbox;
    sandbox.StorageManager = {
        saveSalesLog: () => {}, saveProducts: () => {}, loadPendingMutations: () => [],
        addDeletedSalesUuids: () => {}
    };
    sandbox.AnalyticsManager = { productCostBs: () => 0 };
    sandbox.UIManager = {
        showToast: (m) => calls.toasts.push(m),
        promptClientData: async () => { calls.prompt++; return { name: 'X', rif: '' }; },
        renderActiveCart: () => {}, renderLocal: () => {}, renderCashRegister: () => {},
        renderSalesHistory: () => {}, renderClientesView: () => {}, renderStats: () => {},
        switchView: () => {}
    };
    sandbox.SupabaseManager = {
        isConfigured: () => true,
        flushPendingSales: async () => ({ remaining: 0 }),
        corregirCuenta: async (ts, old, rows) => { calls.corregir.push(rows); return true; },
        voidSalesByTimestamp: async () => { calls.void++; return true; },
        insertSales: async () => true,
        fetchInvoiceForSale: async () => null
    };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'js/app/ventas.js'), 'utf8'), sandbox, { filename: 'ventas.js' });
    vm.runInContext(fs.readFileSync(path.join(root, 'js/app/carrito.js'), 'utf8'), sandbox, { filename: 'carrito.js' });
    sandbox.markTransactionAsPaid = (ts) => { calls.paid.push(ts); };
    sandbox.autoIssueInvoice = async () => { calls.invoice++; };
    return { sandbox, calls };
}

const TS = '2026-12-24T12:00:00.000Z';
const paidSales = [
    { uuid: 'a', productId: 'p1', name: 'Pollo [Ana] (Pagado - Pago Móvil)', price: 2, timestamp: TS, payment_method: 'Pago Móvil' },
    { uuid: 'b', productId: 'p1', name: 'Pollo [Ana] (Pagado - Pago Móvil)', price: 2, timestamp: TS, payment_method: 'Pago Móvil' }
];
const openSales = [
    { uuid: 'c', productId: 'p1', name: 'Pollo [Ana]', price: 2, timestamp: TS }
];

(async () => {
    // 1. Cuenta cobrada: guardar conserva el método y no pide nada.
    {
        const { sandbox, calls } = load({ sales: paidSales });
        await sandbox.handleEditSale(TS);
        assert.strictEqual(sandbox.sessionStorage.getItem('casa_lucenzo_editing_payment_method'), 'Pago Móvil');
        await sandbox.handleCheckoutCart({ saveEdit: true });
        assert.strictEqual(calls.prompt, 0, 'No debe pedir nombre/cédula al guardar');
        assert.strictEqual(calls.paid.length, 0, 'No debe abrir el método de pago');
        assert.strictEqual(calls.corregir.length, 1);
        calls.corregir[0].forEach(r => {
            assert.ok(/\(Pagado - Pago Móvil\)$/.test(r.name), r.name);
            assert.strictEqual(r.payment_method, 'Pago Móvil');
        });
        assert.strictEqual(calls.invoice, 1, 'Reemite la factura de la cuenta cobrada');
        assert.strictEqual(sandbox.sessionStorage.getItem('casa_lucenzo_editing_payment_method'), null);
    }

    // 2. Cuenta abierta: guardar no cobra ni pregunta.
    {
        const { sandbox, calls } = load({ sales: openSales });
        await sandbox.handleEditSale(TS);
        assert.strictEqual(sandbox.sessionStorage.getItem('casa_lucenzo_editing_payment_method'), null);
        await sandbox.handleCheckoutCart({ saveEdit: true });
        assert.strictEqual(calls.prompt, 0);
        assert.strictEqual(calls.paid.length, 0);
        assert.ok(!/\(Pagado/.test(calls.corregir[0][0].name));
    }

    // 3. Guardar y cambiar método de pago: filas sin "(Pagado" y abre el cobro.
    {
        const { sandbox, calls } = load({ sales: paidSales });
        await sandbox.handleEditSale(TS);
        await sandbox.handleCheckoutCart({ payAfterSave: true });
        assert.strictEqual(calls.prompt, 0);
        assert.ok(calls.corregir[0].every(r => !/\(Pagado/.test(r.name) && !r.payment_method));
        assert.strictEqual(calls.paid.length, 1);
    }

    // 4. Cancelar: restaura la cuenta y no toca el servidor.
    {
        const { sandbox, calls } = load({ sales: paidSales });
        await sandbox.handleEditSale(TS);
        assert.strictEqual(sandbox.salesLog.length, 0);
        await sandbox.handleCancelEditSale();
        assert.strictEqual(sandbox.salesLog.length, 2);
        assert.strictEqual(calls.corregir.length, 0);
        assert.strictEqual(calls.void, 0);
        ['sales', 'timestamp', 'client_name', 'payment_method'].forEach(k =>
            assert.strictEqual(sandbox.sessionStorage.getItem('casa_lucenzo_editing_' + k), null));
        assert.strictEqual(sandbox.currentCart.length, 0);
    }

    // 5. (31/12/2026) Quitar todo de una cuenta en modificación no la deja
    // "colgada": el último producto no se puede quitar y la cuenta sigue ahí.
    const newProducts = () => [
        { id: 'p1', name: 'Pollo', stock: 5, max: 20, min: 0, price: 2, category: 'pastelitos' },
        { id: 'p2', name: 'Mechada', stock: 5, max: 20, min: 0, price: 2, category: 'pastelitos' }
    ];
    {
        const { sandbox, calls } = load({ sales: paidSales, products: newProducts() });
        await sandbox.handleEditSale(TS);
        sandbox.handleRemoveFromCart('p1');
        sandbox.handleRemoveFromCart('p1');
        assert.strictEqual(sandbox.currentCart.length, 1, 'El último producto no se quita');
        assert.strictEqual(sandbox.currentCart[0].quantity, 1);
        assert.strictEqual(sandbox.products[0].stock, 6, 'Solo vuelve al stock el que sí se quitó');
        assert.ok(calls.toasts.some(t => /no puede quedar vacía/.test(t)));
        sandbox.handleCartQtyChange('p1', 0);
        assert.strictEqual(sandbox.currentCart.length, 1, 'Tampoco escribiendo cantidad 0');
        // Cambiar de sabor sí se puede: primero el nuevo, luego se quita el viejo.
        sandbox.handleAddToCart('p2');
        sandbox.handleRemoveFromCart('p1');
        assert.strictEqual(sandbox.currentCart.map(i => i.productId).join(), 'p2');
        await sandbox.handleCancelEditSale();
        assert.strictEqual(sandbox.products.map(p => p.stock).join(), '5,5', 'Cancelar deja el stock como estaba');
    }

    // 6. Modificación colgada con el carrito vacío (p. ej. de una versión
    // anterior): la venta siguiente es una cuenta NUEVA y la vieja queda igual.
    // Se prueba por cada camino que marca productos.
    for (const add of [
        sb => sb.handleAddToCart('p2'),
        sb => sb.adjustStock('p2', -1),
        sb => sb.handleCartQtyChange('p2', 1)
    ]) {
        const { sandbox, calls } = load({ sales: paidSales, products: newProducts() });
        let inserted = [];
        sandbox.SupabaseManager.insertSales = async rows => { inserted = rows; return true; };
        await sandbox.handleEditSale(TS);
        sandbox.currentCart.length = 0;
        add(sandbox);
        assert.strictEqual(sandbox.sessionStorage.getItem('casa_lucenzo_editing_timestamp'), null);
        await sandbox.handleCheckoutCart();
        assert.strictEqual(calls.corregir.length, 0, 'No debe reemplazar la cuenta anterior');
        assert.strictEqual(calls.prompt, 1, 'Pide los datos del cliente nuevo');
        assert.strictEqual(inserted.length, 1);
        assert.notStrictEqual(inserted[0].timestamp, TS);
        assert.strictEqual(sandbox.salesLog.filter(s => s.timestamp === TS).length, 2, 'La cuenta anterior sigue completa');
        assert.ok(/\[X\]$/.test(inserted[0].name), inserted[0].name);
    }

    // 7. Una venta normal (sin modificar) sí se puede vaciar.
    {
        const { sandbox } = load({ sales: [], products: newProducts() });
        sandbox.handleAddToCart('p1');
        sandbox.handleRemoveFromCart('p1');
        assert.strictEqual(sandbox.currentCart.length, 0);
    }

    // 9. Se cierra Chrome a mitad de "Modificar": al volver se retoma la
    // modificación y guardar corrige la cuenta, no crea una segunda.
    {
        const a = load({ sales: paidSales, products: newProducts() });
        await a.sandbox.handleEditSale(TS);
        const b = load({ sales: paidSales, products: newProducts(), cart: JSON.parse(a.sandbox.localStorage.getItem('casa_lucenzo_current_cart')) });
        b.sandbox.localStorage = a.sandbox.localStorage; // sessionStorage nueva
        assert.strictEqual(b.sandbox.restoreEditBackup(), true);
        await b.sandbox.handleCheckoutCart({ saveEdit: true });
        assert.strictEqual(b.calls.corregir.length, 1);
        assert.strictEqual(new Set(b.sandbox.salesLog.map(s => s.timestamp)).size, 1, 'Una sola cuenta');
        assert.strictEqual(b.sandbox.salesLog.length, 2);
        assert.strictEqual(b.sandbox.localStorage.getItem('casa_lucenzo_editing_backup'), null);
    }

    // 10. Marcar mientras se guarda: se pide esperar, no se pierde en silencio.
    {
        const { sandbox, calls } = load({ sales: paidSales, products: newProducts() });
        await sandbox.handleEditSale(TS);
        let finish = () => {};
        sandbox.SupabaseManager.corregirCuenta = () => new Promise(r => { finish = () => r(true); });
        const saving = sandbox.handleCheckoutCart({ saveEdit: true });
        await new Promise(r => setTimeout(r, 5));
        sandbox.adjustStock('p2', -1);
        assert.strictEqual(sandbox.products[1].stock, 5, 'No descuenta stock de algo que se perdería');
        assert.ok(calls.toasts.some(t => /Se están guardando/.test(t)));
        finish();
        await saving;
        sandbox.adjustStock('p2', -1);
        assert.strictEqual(sandbox.currentCart.length, 1, 'Después de guardar se puede marcar');
    }

    // 11. El servidor guardó la corrección pero se perdió la respuesta.
    {
        const { sandbox, calls } = load({ sales: paidSales, products: newProducts() });
        await sandbox.handleEditSale(TS);
        let live = ['a', 'b'];
        sandbox.SupabaseManager.corregirCuenta = async (ts, old, rows) => { calls.corregir.push(old); live = rows.map(r => r.uuid); return null; };
        sandbox.SupabaseManager.fetchLiveSaleUuids = async () => live;
        await sandbox.handleCheckoutCart({ saveEdit: true });
        assert.strictEqual(sandbox.currentCart.length, 0, 'Se da por guardada');
        assert.strictEqual(sandbox.salesLog.map(s => s.uuid).join(), live.join());

        // Y si tampoco hay internet para preguntar, Cancelar más tarde deja la
        // versión que sí está en el servidor.
        const c = load({ sales: paidSales, products: newProducts() });
        await c.sandbox.handleEditSale(TS);
        c.sandbox.handleAddToCart('p2');
        let server = null;
        let rowsSaved = [];
        c.sandbox.SupabaseManager.corregirCuenta = async (ts, old, rows) => { rowsSaved = rows.map(r => r.uuid); return null; };
        c.sandbox.SupabaseManager.fetchLiveSaleUuids = async () => server;
        await c.sandbox.handleCheckoutCart({ saveEdit: true });
        assert.strictEqual(c.sandbox.currentCart.length, 2, 'Sigue abierta');
        server = rowsSaved;
        await c.sandbox.handleCancelEditSale();
        assert.strictEqual(c.sandbox.salesLog.map(s => s.uuid).join(), rowsSaved.join());
        assert.strictEqual(c.sandbox.products[1].stock, 4, 'El stock queda como la cuenta guardada');
    }

    // 12. Vaciar en "Modificar" avisa que anula una cuenta ya cobrada.
    {
        const { sandbox, calls } = load({ sales: paidSales, products: newProducts() });
        await sandbox.handleEditSale(TS);
        let asked = '';
        sandbox.confirm = m => { asked = m; return false; };
        await sandbox.handleClearCart();
        assert.ok(/ANULAR/.test(asked) && /COBRADA/.test(asked), asked);
        assert.strictEqual(calls.void, 0);
        assert.strictEqual(sandbox.currentCart.length, 1);
    }

    // 13. Abrir otra cuenta con productos en la caja los devuelve al stock, y
    // si era otra modificación, esa cuenta queda como estaba.
    {
        const { sandbox } = load({ sales: paidSales, products: newProducts() });
        sandbox.handleAddToCart('p2');
        await sandbox.handleEditSale(TS);
        assert.strictEqual(sandbox.products.map(p => p.stock).join(), '5,5');
        assert.strictEqual(sandbox.currentCart.map(i => i.productId).join(), 'p1');

        const other = { uuid: 'z', productId: 'p2', name: 'Mechada [Luis]', price: 2, timestamp: '2026-12-24T13:00:00.000Z' };
        const e = load({ sales: [...paidSales, other], products: newProducts() });
        await e.sandbox.handleEditSale(TS);
        await e.sandbox.handleEditSale(other.timestamp);
        assert.strictEqual(e.sandbox.salesLog.map(s => s.uuid).join(), 'a,b');
        assert.strictEqual(e.sandbox.sessionStorage.getItem('casa_lucenzo_editing_client_name'), 'Luis');
        assert.strictEqual(e.sandbox.products.map(p => p.stock).join(), '5,5');
    }

    // 8. La interfaz muestra GUARDAR CAMBIOS al modificar.
    const ui = fs.readFileSync(path.join(root, 'js/ui/carrito.js'), 'utf8');
    assert.ok(ui.includes('GUARDAR CAMBIOS') && ui.includes('handleCancelEditSale'));

    console.log('edit-account-flow.test.js: OK');
})().catch(err => { console.error(err); process.exit(1); });

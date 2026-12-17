// Cuentas simultáneas: prueba la lógica real de carrito y ventas con un
// almacenamiento de dispositivo y Supabase simulados; nunca usa producción.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const storage = (map = new Map()) => ({
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
});
function setup(local = storage(), session = storage(), opts = {}) {
    const movements = [], receipts = [], toasts = [], inserted = [];
    const ctx = {
        console, crypto: { randomUUID }, navigator: { onLine: true }, localStorage: local, sessionStorage: session,
        prompt: () => 'Ana', confirm: () => true,
        window: {
            Combos: require('../js/combos'),
            UIManager: new Proxy({ promptClientData: async name => ({ name, rif: '' }), showToast: m => toasts.push(m) }, { get: (target, key) => target[key] || (() => {}) }),
            StorageManager: { saveProducts() {}, saveSalesLog() {} },
            SupabaseManager: { isConfigured: () => !!opts.remote, insertSales: async rows => { inserted.push(...rows); return true; },
                flushPendingSales: async () => ({ remaining: 0 }), corregirCuenta: async () => true, voidSalesByTimestamp: async () => true },
            AnalyticsManager: { productCostBs: () => 0 },
            AudioManager: { playAlertSound() {} }
        },
        movements, receipts, inserted, toasts
    };
    vm.createContext(ctx);
    const run = code => vm.runInContext(code, ctx);
    run(`
        let products = [
            { id:'pollo', name:'Pollo', stock: 2, initial_stock: 2, max: 2, min: 0, price: 1 },
            { id:'queso', name:'Queso', stock: 5, initial_stock: 5, max: 5, min: 0, price: 2 }
        ];
        let currentCart = [], salesLog = [], expenses = [], ingredients = [];
        let activeCategory = 'todos', searchQuery = '', currentRole = 'local', bcvRate = 100;
        let preferences = { sound: false }, Combos = window.Combos, myDeviceId = 'test-caja';
        function triggerHaptic() {}
        function saleUsdPrice(p) { return p.price; }
        function cartKeyOf(i) { return i.combo ? i.productId + '|' + i.combo : i.productId; }
        function recordStockMovement(p, delta, type, source) { movements.push({product: p.id, delta, type, source}); }
        function handleUndoSale() {} function handleEditSale() {} function logActivity() {}
        function markTransactionAsPaid(ts) { receipts.push(ts); }
        function rememberPendingSaleWrite() {}
        function loadAndRenderAdminStats() {}
    `);
    run(fs.readFileSync(path.join(__dirname, '../js/app/carrito.js'), 'utf8'));
    run('restoreOpenSales()');
    return { ctx, run, local, session, movements, receipts, toasts, inserted };
}
(async () => {
    const a = setup();
    const { run, ctx, movements, local } = a;
    const first = run('activeOpenSaleId');
    run('handleAddToCart("pollo"); renameOpenSale()');
    assert.equal(run('activeOpenSale().clientName'), 'Ana');
    assert.equal(run('products[0].stock'), 1);
    run('startOpenSale()');
    const second = run('activeOpenSaleId');
    assert.notEqual(second, first);
    ctx.prompt = () => 'Carlos';
    run('renameOpenSale(); handleAddToCart("pollo"); handleAddToCart("pollo")');
    assert.equal(run('currentCart[0].quantity'), 1, 'no asignar el producto reservado a otra cuenta');
    assert.equal(run('products[0].stock'), 0);
    assert.equal(movements.length, 2);
    run(`switchOpenSale("${first}")`);
    assert.equal(run('currentCart[0].quantity'), 1);
    assert.equal(run('products[0].stock'), 0, 'cambiar no devuelve ni descuenta stock');
    assert.equal(movements.length, 2);
    assert.equal(run('warnPendingOpenSales()'), true);
    assert.equal(run('pendingOpenSales().length'), 2);
    // Restaurar después de recargar: las listas y los nombres no se mezclan.
    const b = setup(local);
    assert.equal(b.run('activeOpenSaleId'), first);
    assert.equal(b.run('openSales.length'), 2);
    assert.equal(b.run('openSales[1].clientName'), 'Carlos');
    assert.equal(b.movements.length, 0, 'la restauración no descuenta');
    // El cobro cancelado no elimina ninguna cuenta.
    ctx.window.UIManager.promptClientData = async () => null;
    await run('handleQuickCheckout()');
    assert.equal(run('openSales.length'), 2);
    // Mientras el diálogo está abierto no se permite cambiar ni mutar.
    let resolveClient;
    ctx.window.UIManager.promptClientData = () => new Promise(resolve => { resolveClient = resolve; });
    const checkout = run('handleQuickCheckout()');
    assert.equal(run(`switchOpenSale("${second}")`), false);
    run('handleAddToCart("queso")');
    assert.equal(run('currentCart.length'), 1);
    resolveClient({ name: 'Ana', rif: '' });
    await checkout;
    assert.equal(run('salesLog.length'), 1);
    assert.equal(run('salesLog[0].name'), 'Pollo [Ana]');
    assert.equal(a.receipts.length, 1);
    assert.equal(a.receipts[0], run('salesLog[0].timestamp'));
    assert.equal(run('openSales.length'), 1);
    assert.equal(run('activeOpenSaleId'), second);
    assert.equal(run('currentCart[0].quantity'), 1);
    assert.equal(movements.length, 2, 'cobrar no vuelve a descontar');
    ctx.confirm = () => false;
    await run('handleClearCart()');
    assert.equal(run('currentCart.length'), 1);
    ctx.confirm = () => true;
    await run('handleClearCart()');
    assert.equal(run('products[0].stock'), 1);
    assert.equal(movements.at(-1).delta, 1);
    assert.equal(movements.at(-1).source, second);
    assert.equal(run('salesLog.length'), 1);
    assert.equal(run('warnPendingOpenSales()'), false);

    // Migración del carrito único anterior, incluso una corrección en curso.
    const oldLocal = storage(), oldSession = storage();
    oldLocal.setItem('casa_lucenzo_current_cart', JSON.stringify([{ productId: 'pollo', name: 'Pollo', price: 1, quantity: 2 }]));
    oldSession.setItem('casa_lucenzo_editing_client_name', 'Cliente anterior');
    oldSession.setItem('casa_lucenzo_editing_timestamp', '2026-12-17T10:00:00Z');
    oldSession.setItem('casa_lucenzo_editing_sales', JSON.stringify([{ uuid: 'prev' }]));
    const old = setup(oldLocal, oldSession, { remote: true });
    assert.equal(old.run('currentCart[0].quantity'), 2);
    assert.equal(old.run('activeOpenSale().editingSales[0].uuid'), 'prev');
    assert.equal(oldLocal.getItem('casa_lucenzo_current_cart'), null);
    assert.equal(old.movements.length, 0);
    old.ctx.window.SupabaseManager.voidSalesByTimestamp = async () => false;
    // Con la factura ya anulada, la única salida sin cobrar es anular la cuenta.
    old.run('activeOpenSale().invoiceVoided = true');
    await old.run('handleClearCart()');
    assert.equal(old.run('currentCart[0].quantity'), 2, 'anulación fallida conserva la cuenta y el stock');
    assert.equal(old.movements.length, 0);
    assert.equal(old.run('pendingOpenSales().length'), 1);

    // Los productos extra y el delivery son independientes y no tocan vitrina.
    const extra = setup();
    extra.run('addCartExtra({name:"Jugo",unitUsd:2,qty:1}); setCartDelivery(2)');
    assert.equal(extra.run('currentCart.length'), 2);
    assert.equal(extra.movements.length, 0);
    extra.run('startOpenSale()');
    assert.equal(extra.run('currentCart.length'), 0);
    assert.equal(extra.run('openSales[0].items.length'), 2);

    // La reserva y su devolución sobreviven a una caída de red, y el reintento
    // utiliza el mismo id de Postgres en vez de generar otro descuento.
    const offline = setup(storage(), storage(), { remote: true });
    const requests = [];
    offline.ctx.window.SupabaseManager.getClient = () => ({ from: () => ({ upsert: async move => {
        requests.push({ ...move });
        return { error: 'offline de prueba' };
    } }) });
    offline.run('handleAddToCart("pollo")');
    assert.equal(await offline.run('flushOpenSaleMovements()'), 1);
    const moveId = offline.run('pendingOpenSaleMovements[0].id');
    assert.equal(requests[0].id, moveId);
    const restored = setup(offline.local, storage(), { remote: true });
    assert.equal(restored.run('pendingOpenSaleMovements[0].id'), moveId);
    restored.ctx.window.SupabaseManager.getClient = () => ({ from: () => ({ upsert: async () => ({error: 'offline'}) }) });
    restored.ctx.navigator.onLine = false;
    await restored.run('handleClearCart()');
    assert.equal(restored.run('pendingOpenSaleMovements.length'), 2);
    assert.equal(restored.run('pendingOpenSaleMovements[1].delta'), 1);
    restored.ctx.window.SupabaseManager.getClient = () => ({ from: () => ({ upsert: async move => { requests.push({ ...move }); return { error: null }; } }) });
    restored.ctx.navigator.onLine = true;
    assert.equal(await restored.run('flushOpenSaleMovements()'), 0);
    assert.equal(requests[1].id, moveId);
    assert.equal(requests[2].delta, 1);
    assert.equal(setup(restored.local).run('pendingOpenSaleMovements.length'), 0);

    // Descartar cambios de una corrección: la cuenta original queda intacta
    // (no se anula) y solo vuelve a la vitrina la diferencia agregada.
    const edit = setup(storage(), storage(), { remote: true });
    let voided = 0;
    edit.ctx.window.SupabaseManager.voidSalesByTimestamp = async () => { voided++; return true; };
    edit.run(`
        salesLog = [
            { timestamp: '2026-12-17T11:00:00Z', productId: 'queso', name: 'Queso [Luis] (Pagado - Efectivo)', price: 2 },
            { timestamp: '2026-12-17T11:00:00Z', productId: 'queso', name: 'Queso [Luis] (Pagado - Efectivo)', price: 2 }
        ];
        products[1].stock = 3;
        const fix = newOpenSale('Luis', true);
        fix.items = [{ productId: 'queso', name: 'Queso', price: 2, quantity: 2 }];
        fix.editingTimestamp = '2026-12-17T11:00:00Z';
        fix.editingSales = salesLog.slice();
        openSales.push(fix); selectOpenSale(fix);
        handleAddToCart('queso');
    `);
    assert.equal(edit.run('products[1].stock'), 2);
    let asked = '';
    edit.ctx.confirm = q => { asked = q; return true; };
    await edit.run('handleClearCart()');
    assert.match(asked, /NO se anula/);
    assert.equal(voided, 0, 'descartar cambios no anula la cuenta original');
    assert.equal(edit.run('salesLog.length'), 2, 'la cuenta original sigue en el historial');
    assert.equal(edit.run('products[1].stock'), 3, 'solo vuelve la unidad agregada en la corrección');
    assert.equal(edit.movements.at(-1).delta, 1);
    assert.equal(edit.movements.at(-1).type, 'sale_return');
    assert.equal(edit.run('openSales.some(s => s.editingTimestamp)'), false);

    // Un movimiento que el servidor rechaza siempre no traba la cola: los demás
    // se envían y, tras varios rechazos, se aparta y queda anotado.
    const poison = setup(storage(), storage(), { remote: true });
    const sent = [];
    poison.ctx.window.SupabaseManager.getClient = () => ({ from: () => ({ upsert: async move => {
        if (move.product_id === 'pollo') return { error: { code: '23503', message: 'violates foreign key constraint' } };
        sent.push(move.id); return { error: null };
    } }) });
    poison.run('handleAddToCart("pollo"); handleAddToCart("queso")');
    await poison.run('flushOpenSaleMovements()'); // el envío que ya estaba en curso
    assert.equal(await poison.run('flushOpenSaleMovements()'), 1, 'el queso sale aunque el pollo falle');
    assert.equal(sent.length, 1);
    for (let i = 0; i < 2; i++) await poison.run('flushOpenSaleMovements()');
    assert.equal(poison.run('pendingOpenSaleMovements.length'), 1);
    assert.equal(await poison.run('flushOpenSaleMovements()'), 0, 'al quinto rechazo se aparta');
    const apartados = JSON.parse(poison.local.getItem('casa_lucenzo_open_sales_discarded_movements'));
    assert.equal(apartados.length, 1);
    assert.equal(apartados[0].productId, 'pollo');
    assert.ok(poison.toasts.some(t => /no aceptó/.test(t)));

    // Sin internet los movimientos NO se apartan solos (se reintentan), pero el
    // cierre ofrece una salida manual con confirmación.
    const stuck = setup(storage(), storage(), { remote: true });
    stuck.ctx.window.SupabaseManager.getClient = () => ({ from: () => ({ upsert: async () => { throw new TypeError('Failed to fetch'); } }) });
    stuck.run('handleAddToCart("pollo")');
    for (let i = 0; i < 8; i++) await stuck.run('flushOpenSaleMovements()');
    assert.equal(stuck.run('pendingOpenSaleMovements.length'), 1, 'un corte de red no descarta nada');
    stuck.ctx.confirm = () => false;
    assert.equal(stuck.run('resolvePendingOpenSaleMovementsForClose()'), false);
    assert.equal(stuck.run('pendingOpenSaleMovements.length'), 1);
    stuck.ctx.confirm = () => true;
    assert.equal(stuck.run('resolvePendingOpenSaleMovementsForClose()'), true);
    assert.equal(stuck.run('pendingOpenSaleMovements.length'), 0);
    console.log('open-sales.test.js OK');
})().catch(error => { console.error(error); process.exit(1); });

// Cierre de jornada sin conexión: si el servidor no guarda el cierre, la caja
// NO se pone en cero en este equipo (antes el error se tragaba y decía
// "Jornada cerrada"; al volver, la caja reabría con las ventas de ayer).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function makeContext(upsertResult) {
    const calls = { toasts: [], saveLastClose: 0, clearSales: 0, dayCloses: 0 };
    const ctx = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: (fn) => fn(),
        Promise,
        Error,
        confirm: () => true,
        document: { getElementById: () => ({ dataset: {}, parentElement: {} }) },
        window: {
            location: { protocol: 'http:' },
            SupabaseManager: {
                isConfigured: () => true,
                fetchCloseInvoiceRows: async () => [],
                flushPendingSales: async () => ({ remaining: 0 }),
                cerrarCaja: async () => {
                    if (!upsertResult) return null;
                    calls.dayCloses++;
                    return new Date().toISOString();
                },
                resetPastelitoCapacity: () => {}
            },
            StorageManager: {
                saveLastCloseTime: () => { calls.saveLastClose++; },
                clearSalesLog: () => { calls.clearSales++; },
                clearExpenses: () => {},
                clearConsumedReplenishmentUuids: () => {},
                getProductCategory: () => 'pastelitos'
            },
            UIManager: new Proxy({}, { get: (_, k) => k === 'showToast' ? (m) => calls.toasts.push(m) : () => {} })
        }
    };
    vm.createContext(ctx);
    vm.runInContext(`
        var salesLog = [{ name: 'Pollo [Ana] (Pagado - Biopago)', price: 1.5 }];
        var expenses = [];
        var products = [];
        var myDeviceId = 'test';
        var currentReportData = { tenderReview: () => ({ p_rows: [], p_ack: false }) };
        var useAutoBcv = true, currentRole = 'local', activeCategory = 'todos', searchQuery = '';
        function fetchBcvRate() { return Promise.resolve(); }
        function adjustStock() {} function handleUndoSale() {} function deleteExpense() {}
        function handleEditSale() {} function markTransactionAsPaid() {} function loadAndRenderAdminStats() {}
    `, ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/app/cierre.js'), 'utf8'), ctx);
    return { ctx, calls };
}

(async () => {
    // Sin conexión: no se cierra.
    {
        const { ctx, calls } = makeContext(false);
        const closed = await vm.runInContext('closeDayAndResetLogs()', ctx);
        assert.strictEqual(closed, false, 'debe avisar que NO cerró');
        assert.strictEqual(calls.saveLastClose, 0, 'no mueve el corte local');
        assert.strictEqual(calls.clearSales, 0, 'no borra las ventas del equipo');
        assert.strictEqual(vm.runInContext('salesLog.length', ctx), 1, 'la caja sigue con sus ventas');
        assert.strictEqual(calls.dayCloses, 0);
        assert.ok(calls.toasts.some(t => /No se pudo cerrar la jornada/.test(t)), calls.toasts.join(' | '));
        assert.ok(!calls.toasts.some(t => /Jornada cerrada/.test(t)));
    }
    {
        const { ctx, calls } = makeContext(true);
        ctx.window.SupabaseManager.flushPendingSales = async () => ({ remaining: 1 });
        assert.strictEqual(await vm.runInContext('closeDayAndResetLogs()', ctx), false);
        assert.strictEqual(calls.dayCloses, 0);
        assert.strictEqual(calls.clearSales, 0);
    }
    // Con conexión: cierra como siempre.
    {
        const { ctx, calls } = makeContext(true);
        const closed = await vm.runInContext('closeDayAndResetLogs()', ctx);
        assert.strictEqual(closed, true);
        assert.strictEqual(calls.saveLastClose, 1);
        assert.strictEqual(calls.clearSales, 1);
        assert.strictEqual(calls.dayCloses, 1);
        assert.strictEqual(vm.runInContext('salesLog.length', ctx), 0);
    }
    // La revisión usa la misma clasificación de cuentas que la emisión real.
    {
        const { ctx, calls } = makeContext(true);
        const nodes = {};
        ctx.document.getElementById = id => (nodes[id] ||= { dataset: {}, parentElement: {} });
        ctx.Combos = ctx.window.Combos = require('../js/combos');
        ctx.window.InvoiceRenderer = { CONSUMIDOR_FINAL: { name: 'CF', rif: 'V00000' } };
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/app/ventas.js'), 'utf8'), ctx);
        const row = { uuid: 'uno', product_id: 'pollo', price: '2.50', timestamp: '2026-12-01T19:00:00Z',
            name: 'Pollo [Mesa] (Pagado - Punto de Venta)', invoice_sales: [] };
        const link = status => [{ invoice_id: 'a', invoices: { status } }];
        const billed = { ...row, invoice_sales: link('emitida') };
        const count = rows => ctx.paidWithoutInvoice(rows).length;
        assert.strictEqual(count([billed]), 0);
        assert.strictEqual(count([{ ...row, invoice_sales: link('anulada') }]), 1);
        assert.strictEqual(count([billed, { ...row, uuid: 'dos' }]), 1);
        for (const product_id of ['abono', 'delivery', 'papelon_con_limon']) {
            assert.strictEqual(count([{ ...row, product_id }]), 0);
        }
        for (const name of ['Pollo [Mesa]', 'Pollo · Consumo personal [Mesa] (Pagado)', 'Pollo [Ajuste Inventario] (Pagado)']) {
            assert.strictEqual(count([{ ...row, name }]), 0);
        }
        assert.strictEqual(count([{ ...row, voided_at: row.timestamp }]), 0);
        let rows = [row, { ...row, uuid: 'dos' }, { ...row, product_id: 'delivery' }];
        const manager = ctx.window.SupabaseManager;
        manager.fetchCloseInvoiceRows = async () => rows;
        await ctx.checkCloseInvoices(false);
        assert.match(nodes['close-invoice-message'].textContent, /1 · US\$ 5\.00/);
        assert.strictEqual(await ctx.closeDayAndResetLogs(), false);
        assert.strictEqual(calls.clearSales, 0);
        nodes['close-invoice-ack'].checked = true;
        rows = [row];
        assert.strictEqual(await ctx.closeDayAndResetLogs(), false, 'cambió la lista');
        assert.strictEqual(nodes['close-invoice-ack'].checked, false);
        manager.fetchCloseInvoiceRows = async () => { throw Error('offline'); };
        assert.strictEqual(await ctx.closeDayAndResetLogs(), false);
        assert.strictEqual(calls.dayCloses, 0);
        manager.fetchCloseInvoiceRows = async () => rows;
        await ctx.checkCloseInvoices(false);
        nodes['close-invoice-ack'].checked = true;
        assert.strictEqual(await ctx.closeDayAndResetLogs(), true);
        assert.strictEqual(calls.dayCloses, 1);
    }
    {
        const { ctx, calls } = makeContext(true);
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/ui/cobro-facturas.js'), 'utf8'), ctx);
        const ref = '000123456';
        assert.strictEqual(ctx.mobileReceipt(ref, '12,10', true, null).bs, 12.10);
        assert.throws(() => ctx.mobileReceipt(ref, '0', true, null));
        assert.strictEqual(ctx.mobileReceipt(ref, '9200,00', true, 9200).reference, ref);
        for (const bad of ['', '123', '12345a', '000000', '1'.repeat(25)]) {
            assert.throws(() => ctx.mobileReceipt(bad, '9200', true, 9200));
        }
        assert.throws(() => ctx.mobileReceipt(ref, '9200.01', true, 9200));
        assert.throws(() => ctx.mobileReceipt(ref, '9200', false, 9200));
        const rows = [{ method: 'Pago Móvil', expected: 9200, currency: 'Bs', missing: [] },
            { method: 'Efectivo $', expected: 5.2, currency: 'USD', missing: [] }];
        assert.strictEqual(ctx.validateTenders(rows, ['9200', '5,20']).difference, false);
        assert.strictEqual(ctx.validateTenders(rows, ['9199', '6.20']).difference, true);
        const skipped = ctx.validateTenders(rows, ['', ' ']);
        assert.strictEqual(skipped.difference, false);
        assert.ok(skipped.payments.every(p => p.actual === null));
        assert.strictEqual(ctx.validateTenders(rows, ['', '5.20']).difference, false);
        assert.strictEqual(ctx.validateTenders(rows, ['0', '']).difference, true);
        for (const bad of ['-5', '8.123', '1e2', '1.000,50']) {
            assert.throws(() => ctx.validateTenders(rows, ['9200', bad]));
        }
        rows[0].missing.push('2026-11-28T23:19:17Z');
        assert.strictEqual(ctx.validateTenders(rows, ['9200', '5.20']).difference, false);
        assert.strictEqual(ctx.validateTenders(rows, ['9199', '5.20']).difference, true);
        rows[0].mismatches = 1;
        assert.strictEqual(ctx.validateTenders(rows, ['9200', '5.20']).difference, true);
        ctx.currentReportData.tenderReview = () => { throw Error('Falta el cuadre'); };
        assert.strictEqual(await ctx.closeDayAndResetLogs(), false);
        assert.strictEqual(calls.dayCloses, 0);
        assert.strictEqual(calls.clearSales, 0);
    }
    console.log('day-close-offline.test.js OK');
})().catch(e => { console.error(e); process.exit(1); });

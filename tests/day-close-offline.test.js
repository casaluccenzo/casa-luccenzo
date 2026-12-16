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
        window: {
            location: { protocol: 'http:' },
            SupabaseManager: {
                isConfigured: () => true,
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
    console.log('day-close-offline.test.js OK');
})().catch(e => { console.error(e); process.exit(1); });

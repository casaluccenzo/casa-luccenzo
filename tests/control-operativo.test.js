const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { aggregateRentabilidad, metaCobertura } = require('../js/analytics');

const events = [];
let ok = false;
const ctx = vm.createContext({
    window: {
        SupabaseManager: { isConfigured: () => true, operacionCaja: async () => ok ? '2026-01-01T10:00:00Z' : null,
            updatePedidoStatus: async () => ok },
        StorageManager: { saveDebts() {}, saveSalesLog() {} },
        UIManager: { showToast: m => events.push(m), renderDebts() {}, renderCashRegister() {},
            renderSalesHistory() {}, renderPedidosOnline() {}, updatePedidosBadge() {} }
    },
    pedidosOnline: [{ id: 'p', status: 'pendiente', total: 5 }],
    debts: [{ uuid: 'd', amount: 5, clientName: 'Prueba' }],
    salesLog: [], expenses: [], crypto: { randomUUID: () => 'pago' },
    myDeviceId: 'prueba', currentRole: 'local', bcvRate: 100, prompt: () => '2,50',
    logActivity() {}, triggerHaptic() {}, handleUndoSale() {}
});
vm.runInContext(fs.readFileSync(__dirname + '/../js/app/fiados-pedidos.js', 'utf8'), ctx);
(async () => {
    assert.equal(ctx.cantidadLocal('2,50'), 2.5);
    assert.equal(ctx.cantidadLocal('1.125', 4), 1.125);
    for (const v of ['2,5x', '3,2.1', '1.005', '1e2', '']) assert.ok(Number.isNaN(ctx.cantidadLocal(v)));
    await ctx.settleDebtPayment('d');
    await ctx.handleConfirmPedido('p');
    assert.equal(ctx.salesLog.length, 0);
    assert.equal(ctx.debts[0].amount, 5);
    assert.equal(ctx.pedidosOnline[0].status, 'pendiente');
    assert.ok(events.every(m => m.includes('sin confirmar')));
    ok = true;
    await ctx.settleDebtPayment('d');
    await ctx.handleConfirmPedido('p');
    assert.equal(ctx.salesLog[0].price, 2.5);
    assert.equal(ctx.debts[0].amount, 2.5);
    assert.equal(ctx.pedidosOnline[0].status, 'confirmado');
    const sales = ['a','b','c','delivery','abono','extra'].map((productId,i) =>
        ({ productId, price: 1, cost_at_sale: i === 0 ? 20 : 0, bcv_rate: 100, timestamp: '2026-01-01T12:00:00Z' }));
    const r = aggregateRentabilidad(sales, [{id:'b',cost:10}], {soloConCosto:true});
    assert.deepEqual(r.cobertura, { realesBs:100, estimadasBs:100, pendientesBs:200, totalBs:400 });
    assert.equal(r.totals.ventasBs, 200);
    assert.equal(metaCobertura(r, 100), null);
    const informe = { totals: { ventasBs:100, gananciaBs:40, gastosBs:10 } };
    assert.deepEqual(metaCobertura(informe, 50), {metaBs:150, faltanteBs:50});
    assert.deepEqual(metaCobertura(informe, 10), {metaBs:50, faltanteBs:0});
    informe.totals.gananciaBs = 0;
    assert.equal(metaCobertura(informe, 50), null);
    console.log('Control operativo OK');
})().catch(e => { console.error(e); process.exitCode = 1; });

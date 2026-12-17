const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { aggregateRentabilidad, metaCobertura } = require('../js/analytics');

{
    const fields = { id: 'demo', price: '2', cost: '50', 'price-bs-fixed': '', margin: { style: {} } };
    const demo = { id: 'demo', cost: 50 };
    const preview = vm.createContext({
        window: { AnalyticsManager: require('../js/analytics') }, bcvRate: 100, products: [demo],
        document: { getElementById: id => id.endsWith('-margin') ? fields.margin : { value: fields[id.replace(/^(edit-prod|new)-/, '')] } }
    });
    vm.runInContext(fs.readFileSync(__dirname + '/../js/app/productos.js', 'utf8'), preview);
    const read = (prefix = 'edit-prod') => {
        preview.previewProductMargin(prefix);
        return fields.margin.textContent;
    };
    assert.match(read('new'), /75,00 %/);
    fields['price-bs-fixed'] = '40';
    assert.match(read(), /-25,00 %/);
    demo.cost_usd = 0.3;
    assert.match(read(), /\(25,00 %\).*USD/);
    fields.cost = '40';
    assert.match(read(), /\(0,00 %\)/);
    fields.cost = '';
    assert.match(read(), /Falta el costo/);
    preview.bcvRate = 0;
    fields['price-bs-fixed'] = '';
    assert.match(read(), /pendiente de tasa/);
}

{
    const C = require('../js/combos');
    assert.ok(C.matchesName('Café con Leche', ' leche  CAFE '));
    assert.ok(!C.matchesName('Café negro', 'cafe leche'));
    const choices = [2200, 2400].map(price_bs => ({ category: 'pastelitos', price_bs }));
    const combo = C.COMBOS.find(c => c.id === 'pana');
    const monday = new Date('2026-12-15T03:59:59Z');
    const tuesday = new Date('2026-12-15T04:00:00Z');
    assert.deepEqual(C.comboPreview(combo, choices, monday), { min: 5000, max: 5400, promo: false });
    assert.deepEqual(C.comboPreview(combo, choices, tuesday), { min: 4600, max: 4600, promo: true });
    choices[0].price_bs = 1800;
    assert.equal(C.comboPreview(combo, choices, tuesday).min, 4200);
    choices[1].price_bs = null;
    assert.deepEqual(C.comboPreview(combo, choices, tuesday), { promo: false });
    const recipes = { window: {} };
    vm.runInNewContext(fs.readFileSync(__dirname + '/../js/recipes.js', 'utf8'), recipes);
    const R = recipes.window.RecipeCalculator;
    const plan = [{ id: 'ricota', stock: 1, max: 3 }, { id: 'nuevo', stock: 0, max: 4 }, { id: 'otro', stock: 2, max: 2 }];
    assert.deepEqual(R.missingRecipes(plan), [plan[1]]);
    assert.equal(R.consumoGramos('ricota', 2).tocineta, 20);
    assert.equal(R.calculateIngredients([{ id: 'pollo', stock: 0, max: 201 }]).find(i => i.name === 'Margarina').amount, 1.005);
    const box = { style: {} };
    const admin = { window: { Combos: C }, document: { getElementById: () => box } };
    vm.runInNewContext(fs.readFileSync(__dirname + '/../js/ui/ajustes.js', 'utf8'), admin);
    admin.renderPromoPreview([{ category: 'pastelitos', price_bs: 2200 }, { name: combo.drink }]);
    assert.match(box.textContent, /Combo Pana · Bs/);
    assert.match(box.textContent, /Falta bebida/);
    assert.equal(R.calculateIngredients(plan).find(i => i.name === 'Harina de Trigo').amount, 100);
}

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
    {
        const ing = { id: 'molida', name: 'Molida', stock: 0, count_pending: true };
        const pantry = vm.createContext({
            ingredients: [ing], prompt: () => '0', confirm: () => true,
            window: {
                SupabaseManager: { operacionCaja: async () => null },
                StorageManager: { saveIngredients() {} },
                UIManager: { showToast() {}, renderIngredientsPantry() {} }
            }
        });
        vm.runInContext(fs.readFileSync(__dirname + '/../js/app/fiados-pedidos.js', 'utf8'), pantry);
        await pantry.addIngredientStock('molida', true);
        assert.equal(ing.count_pending, true);
        pantry.window.SupabaseManager.operacionCaja = async (fn, args) => {
            assert.equal(fn, 'cl_first_ingredient_count');
            return args.p_weight;
        };
        await pantry.addIngredientStock('molida', true);
        assert.equal(ing.count_pending, false);
        assert.equal(ing.stock, 0);
        pantry.prompt = () => '5';
        await pantry.addIngredientStock('molida', true);
        assert.equal(ing.stock, 0);
    }
    assert.equal(ctx.cantidadLocal('2,50'), 2.5);
    const similar = [{ clientName: 'José Díaz', uuid: 'a' }, { clientName: 'JOSÉ DÍAZ', uuid: 'b' }];
    assert.equal(ctx.matchingDebts(' José   Díaz ', similar).length, 2);
    assert.equal(ctx.matchingDebts('José Díaz Norte', similar).length, 0);
    assert.equal(ctx.matchingDebts('Jose Díaz', similar).length, 0);
    {
        const fields = {
            'debt-client-name': { value: 'José Díaz' }, 'debt-amount': { value: '2' },
            'debt-desc': { value: '' }, 'add-debt-form': { reset() {} },
            'debt-existing': { value: '', parentElement: {}, replaceChildren() {}, add() {} }
        };
        const saved = [];
        const fixture = vm.createContext({
            document: { getElementById: id => fields[id] }, triggerHaptic() {},
            debts: similar.map(d => ({ ...d, amount: 3, originalAmount: 5 })),
            window: {
                Option: function () {}, StorageManager: { saveDebts() {} },
                UIManager: { showToast() {}, renderDebts() {} },
                SupabaseManager: { isConfigured: () => true, upsertDebt: async d => saved.push(d) }
            }
        });
        vm.runInContext(fs.readFileSync(__dirname + '/../js/app/fiados-pedidos.js', 'utf8'), fixture);
        await fixture.addDebt({ preventDefault() {} });
        assert.equal(saved.length, 0);
        fields['debt-existing'].value = 'b';
        await fixture.addDebt({ preventDefault() {} });
        assert.equal(saved.length, 1);
        assert.equal(saved[0].uuid, 'b');
        assert.equal(saved[0].amount, 5);
        assert.equal(saved[0].originalAmount, 7);
        assert.equal(fixture.debts.find(d => d.uuid === 'a').amount, 3);
        fields['credit-document'] = { value: 'v-1234567' };
        fields['credit-phone'] = { value: '0412 000 0000' };
        fields['debt-existing'].value = '__new';
        fixture.crypto = { randomUUID: () => 'nueva' };
        let contact;
        fixture.window.SupabaseManager.upsertDebt = async (debt, old, profile) => {
            assert.equal(old, undefined);
            contact = profile;
            return 'duplicate';
        };
        await fixture.addDebt({ preventDefault() {} });
        assert.equal(contact.document, 'V1234567');
        assert.equal(contact.phone, '04120000000');
        assert.equal(fixture.debts.length, 2);
        fixture.window.SupabaseManager.upsertDebt = async debt => {
            debt.customer_id = 'ficha';
            return true;
        };
        await fixture.addDebt({ preventDefault() {} });
        assert.equal(fixture.debts.length, 3);
        const created = fixture.debts.find(d => d.uuid === 'nueva');
        assert.equal(created.customer_id, 'ficha');
        assert.equal(created.amount, 2);
        assert.ok(!JSON.stringify(created).includes('04120000000'));
    }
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
    const output = {};
    const campos = { 'cost-financial-results-container': output, 'cost-calc-product-select': { value: 'x' },
        'cost-calc-sell-price': { dataset: {} } };
    const calc = vm.createContext({ document: { getElementById: id => campos[id] },
        window: { bcvRate: 100, AnalyticsManager: require('../js/analytics') } });
    vm.runInContext(fs.readFileSync(__dirname + '/../js/ui/costos-usuarios.js', 'utf8'), calc);
    calc.renderCostFinancialResults([{id:'x', price: 5, price_bs: 200, cost_usd: 3}], []);
    assert.match(output.innerHTML, /-50%/);
    assert.match(output.innerHTML, /-1\.00/);
    calc.renderCostFinancialResults([{id:'x', price: 2, cost: 100}], []);
    assert.match(output.innerHTML, /50%/);
    calc.renderCostFinancialResults([{id:'x', price: 2}], []);
    assert.match(output.textContent, /Falta el costo/);
    const recetas = vm.createContext({window:{}});
    vm.runInContext(fs.readFileSync(__dirname + '/../js/recipes.js', 'utf8'), recetas);
    const gramos = recetas.window.RecipeCalculator.consumoGramos;
    assert.equal(gramos('pollo', 1).harina / 1000, 0.05);
    assert.equal(gramos('pollo', 25).pollo / 1000, 0.75);
    assert.equal(gramos('tocineta', 10).queso, 150);
    assert.equal(gramos('mechada', 20).harina, 1000);
    const indicadores = require('../js/analytics').indicadoresDireccion([
        {productId:'a', price:1, cost_at_sale:120, bcv_rate:100, timestamp:'2026-01-01T13:00:00Z'},
        {productId:'b', price:2, timestamp:'2026-01-01T13:00:00Z'},
        {productId:'abono',price:50}, {productId:'delivery',price:10}, {price:30,voided_at:'2026-01-02'}
    ]);
    assert.equal(indicadores.cuentas, 1);
    assert.equal(indicadores.pico, 9);
    assert.equal(indicadores.ticket, 3);
    assert.equal(indicadores.negativas, 1);
    assert.equal(indicadores.pendientes, 2);
    assert.equal(indicadores.bruto.toFixed(2), '-0.20');
    const { fidelizacion, alertasOperacion } = require('../js/analytics');
    const directorio = require('../js/clientes-frecuentes');
    const visitas = ['2026-01-02T03:30:00Z','2026-01-02T03:58:00Z','2026-01-02T04:10:00Z']
        .map(timestamp => ({timestamp, name:'Pollo [Prueba - V-12345]'}));
    assert.equal(fidelizacion(visitas.slice(0,2), directorio).recurrentes, 0);
    assert.deepEqual(fidelizacion([...visitas,{name:'Sin identificar'}, {name:'[Test - V-00000]'}], directorio),
        {identificados:1, recurrentes:1});
    const avisos = alertasOperacion(indicadores,[{name:'Prueba',stock:-3},{name:'Oculto',stock:-5,hidden:true}]);
    assert.equal(avisos.length,4);
    assert.ok(!avisos.join('').includes('Oculto'));
    console.log('Control operativo OK');
})().catch(e => { console.error(e); process.exitCode = 1; });

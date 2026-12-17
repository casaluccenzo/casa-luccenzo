// Vuelta de la v1.0.103 (pestañas) a la caja de una sola cuenta: lo que quedó
// guardado en el equipo pasa al carrito único sin perder stock.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const storage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
const local = storage(), session = storage();
const sent = [];
const ctx = {
    console, crypto: { randomUUID }, navigator: { onLine: true }, localStorage: local, sessionStorage: session,
    window: { SupabaseManager: { isConfigured: () => true, getClient: () => ({ from: () => ({ upsert: async row => { sent.push(row); return { error: null }; } }) }) } }
};
vm.createContext(ctx);
vm.runInContext('let myDeviceId = "caja-1";', ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/app/carrito.js'), 'utf8'), ctx);

local.setItem('casa_lucenzo_open_sales_v1', JSON.stringify({
    activeId: 'b', nextNumber: 4,
    sales: [
        { id: 'a', number: 1, clientName: 'Ana', items: [{ productId: 'pollo', name: 'Pollo', price: 1.5, quantity: 2 }, { productId: 'delivery', name: 'Delivery', price: 2, quantity: 1, combo: 'delivery' }] },
        { id: 'b', number: 2, clientName: 'Mesa 2', items: [{ productId: 'queso', name: 'Queso', price: 1.2, quantity: 1 }] },
        { id: 'c', number: 3, clientName: '', items: [] }
    ],
    movements: [{ id: 'm1', productId: 'queso', delta: -1, type: 'sale', sourceUuid: 'b', deviceId: 'caja-1', createdAt: '2026-12-17T13:40:00Z' }]
}));

(async () => {
    const r = vm.runInContext('rescueV103OpenSales()', ctx);
    assert.equal(r.kept, 'Mesa 2', 'la cuenta seleccionada vuelve al carrito');
    assert.equal(JSON.stringify(r.cancelled), JSON.stringify(['Ana (3 art.)']));
    assert.equal(JSON.parse(local.getItem('casa_lucenzo_current_cart'))[0].productId, 'queso');
    assert.equal(session.getItem('casa_lucenzo_editing_client_name'), 'Mesa 2');
    assert.equal(local.getItem('casa_lucenzo_open_sales_v1'), null);
    const pending = JSON.parse(local.getItem('casa_lucenzo_v103_pending_moves'));
    assert.equal(pending.length, 2, 'el pendiente viejo + la devolución del pollo (el delivery no tiene vitrina)');
    assert.deepEqual(pending.map(m => [m.productId, m.delta, m.type]), [['queso', -1, 'sale'], ['pollo', 2, 'sale_return']]);
    assert.equal(await vm.runInContext('flushV103PendingMoves()', ctx), 0);
    assert.equal(sent[0].id, 'm1', 'se reenvía con el mismo id');
    assert.equal(local.getItem('casa_lucenzo_v103_pending_moves'), null);
    assert.equal(vm.runInContext('rescueV103OpenSales()', ctx), null, 'sin datos viejos no hace nada');
    console.log('v103-rescue.test.js OK');
})().catch(e => { console.error(e); process.exit(1); });

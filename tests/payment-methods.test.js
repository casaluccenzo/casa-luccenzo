// Métodos de pago del PDF de cierre y del panel de Estadísticas
// (js/ui/shared.js groupSalesByPaymentMethod).
const assert = require('assert');
const { groupSalesByPaymentMethod, paymentMethodOfSale } = require('../js/ui/shared.js');

const T1 = '2026-12-09T12:00:00.000Z';
const T2 = '2026-12-09T13:00:00.000Z';
const sales = [
    { name: 'Pollo [Ana - V-1] (Pagado - Transferencia)', price: 1.5, timestamp: T1 },
    { name: 'Malta [Ana - V-1] (Pagado - Transferencia)', price: 1, timestamp: T1 },
    { name: 'Carne [Luis] (Pagado - Biopago)', price: 1.5, timestamp: T2 },
    { name: 'Queso [Eva] (Pagado - Efectivo $)', price: 1.5, timestamp: 'a' },
    { name: 'Queso [Eva] (Pagado - Pago Móvil)', price: 1.5, timestamp: 'b' },
    { name: 'Queso [Mesa 2]', price: 1.5, timestamp: 'c' },
    { productId: 'abono', name: 'Abono: Pedro', price: 5, timestamp: 'd' },
    { name: 'Queso [Raro] (Pagado - Zelle)', price: 2, timestamp: 'e' },
    { name: 'Queso [Viejo] (Pagado)', price: 1, timestamp: 'f' }
];

const { rows, total } = groupSalesByPaymentMethod(sales);
const by = k => rows.find(r => r.key === k);

assert.strictEqual(by('Transferencia').amount, 2.5);
assert.strictEqual(by('Transferencia').count, 1, 'una cuenta, dos productos');
assert.strictEqual(by('Transferencia').items, 2);
assert.strictEqual(by('Biopago').amount, 1.5);
assert.strictEqual(by('Efectivo $').amount, 1.5, 'Transferencia/Biopago/abiertas ya no caen en Efectivo $');
assert.strictEqual(by('Pago Móvil').amount, 1.5);
assert.strictEqual(by('__open').amount, 1.5);
assert.strictEqual(by('__abono').amount, 5);
assert.strictEqual(by('Zelle').amount, 2, 'método desconocido: fila propia');
assert.strictEqual(by('__unspecified').amount, 1);
assert.strictEqual(total, 1.5 + 1 + 1.5 + 1.5 + 1.5 + 1.5 + 5 + 2 + 1);
// Los 6 métodos de la caja siempre salen, aunque estén en cero.
assert.ok(by('Punto de Venta') && by('Punto de Venta').amount === 0);
assert.ok(by('Efectivo Bs.'));
// Orden: los 6 de la caja primero, cuentas abiertas al final.
assert.deepStrictEqual(rows.slice(0, 6).map(r => r.key), ['Punto de Venta', 'Pago Móvil', 'Transferencia', 'Biopago', 'Efectivo $', 'Efectivo Bs.']);
assert.strictEqual(rows[rows.length - 1].key, '__open');
assert.strictEqual(paymentMethodOfSale({ name: 'X [Y] (Pagado - Punto de Venta)' }).key, 'Punto de Venta');
// payment_method explícito (migración 072) tiene prioridad sobre el regex en name
assert.strictEqual(paymentMethodOfSale({ name: 'X [Y] (Pagado - Efectivo $)', payment_method: 'Pago Móvil' }).key, 'Pago Móvil');
assert.strictEqual(paymentMethodOfSale({ name: 'X [Y]', payment_method: 'Deuda / Crédito' }).key, 'Deuda / Crédito');
assert.strictEqual(paymentMethodOfSale({ name: 'X [Y]', payment_method: 'Zelle' }).key, 'Zelle');
// abono conserva su regla especial aunque traiga payment_method
assert.strictEqual(paymentMethodOfSale({ productId: 'abono', name: 'Abono: Pedro', payment_method: 'Pago Móvil' }).key, '__abono');
assert.strictEqual(groupSalesByPaymentMethod([]).total, 0);

console.log('payment-methods.test.js OK');

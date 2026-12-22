// El Puño vende solo en bolívares (pedido de Gustavo 22/12/2026): tasa
// interna 1, precio fijo en Bs tal cual, sin dólares ni céntimos. Casa
// Lucenzo sigue con su tasa BCV y su precio en dólares.
const assert = require('assert');

let toasts = [];
global.window = {
    addEventListener: () => {},
    location: { reload: () => {} },
    UIManager: { showToast: (msg) => toasts.push(msg) },
    SupabaseManager: { isConfigured: () => false }
};
global.document = { addEventListener: () => {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
global.sessionStorage = global.localStorage;
if (typeof global.navigator === 'undefined') global.navigator = { onLine: true };
const app = require('../js/app');
const { bsLabel, saleBsAmount, isBsOnly } = require('../js/ui/shared.js');

const pastel = { id: 'pastelito', name: 'Pastelito', price: 2.86, price_bs: 2000 };
const pepsi = { id: 'pepsi', name: 'Pepsi', price: 1.43, price_bs: null };

// --- Casa Lucenzo (sin EL_PUNO_MODE): igual que siempre ---
global.window.EL_PUNO_MODE = false;
assert.strictEqual(isBsOnly(), false);
assert.strictEqual(app.brandRate(741.36), 741.36, 'Casa Lucenzo usa la tasa BCV');
assert.strictEqual((app.saleUsdPrice(pastel, 741.36) * 741.36).toFixed(2), '2000.00', 'Casa Lucenzo: Bs 2.000 fijo a la tasa del día');
assert.strictEqual(app.saleUsdPrice(pepsi, 741.36), 1.43, 'Casa Lucenzo: sin precio fijo cobra en dólares');
assert.strictEqual(app.blockedWithoutBsPrice(pepsi), false, 'Casa Lucenzo vende sin precio fijo en Bs');

// --- El Puño ---
global.window.EL_PUNO_MODE = true;
assert.strictEqual(isBsOnly(), true);
assert.strictEqual(app.brandRate(741.36), 1, 'El Puño: tasa interna 1');
assert.strictEqual(app.saleUsdPrice(pastel, 1), 2000, 'El Puño: la venta se guarda con el precio en Bs tal cual');
assert.strictEqual(app.saleUsdPrice(pastel, 741.36), 2000, 'El Puño: nunca se divide por la tasa');
assert.strictEqual(app.saleUsdPrice(pepsi, 1), 0, 'El Puño: sin precio fijo en Bs no hay precio (no se pasa desde $)');
toasts = [];
assert.strictEqual(app.blockedWithoutBsPrice(pepsi), true, 'El Puño: producto sin precio en Bs no se vende');
assert.ok(/no tiene precio en Bs/.test(toasts[0] || ''), 'El Puño: avisa por qué no se vende');
assert.strictEqual(app.blockedWithoutBsPrice(pastel), false, 'El Puño: con precio en Bs se vende');

// La cuenta suma Bs exactos aunque la tasa BCV cambie con la cuenta abierta.
const cuenta = [pastel, pastel, { price_bs: 1100 }, { price_bs: 1200 }].map(p => app.saleUsdPrice(p, app.brandRate(741.36)));
assert.strictEqual(cuenta.reduce((a, b) => a + b, 0) * app.brandRate(799.9), 6300, 'El Puño: 2.000 + 2.000 + 1.100 + 1.200 = Bs 6.300 exactos');

// Montos en pantalla: sin ",00" y sin dólares.
assert.strictEqual(bsLabel(2000), 'Bs 2.000');
assert.strictEqual(bsLabel(6300), 'Bs 6.300');
assert.strictEqual(bsLabel(1127.19), 'Bs 1.127,19', 'solo si de verdad trae céntimos');
assert.strictEqual(bsLabel(-500), '-Bs 500');
assert.strictEqual(bsLabel(0), 'Bs 0');

// Ventas guardadas: cada una con su propia tasa (las de antes del cambio traen la tasa BCV).
global.window.bcvRate = 1;
assert.strictEqual(saleBsAmount({ price: 2000, bcvRate: 1 }), 2000);
assert.strictEqual(saleBsAmount({ price: 2.5, bcv_rate: 800 }), 2000, 'venta vieja: $ × su propia tasa');
assert.strictEqual(saleBsAmount({ price: 1100 }), 1100, 'sin tasa guardada usa la de hoy');

console.log('✅ el-puno-bolivares: El Puño en Bs redondos, Casa Lucenzo igual');

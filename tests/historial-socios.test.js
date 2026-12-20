// Rescate de PRs #96 (IVA marcado al abrir), #75 (Pedido habitual Maploca)
// y #123 (Historial CSV para planilla de socios en Google Sheets).
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { buildHistorial, toCsv, methodBucket } = require('../lib/historial-socios');
const historialHandler = require('../api/historial-socios');
const Combos = require('../js/combos');

function mockReqRes({ method = 'GET', query = {} } = {}) {
    const req = { method, query, headers: {} };
    let statusCode = 200;
    let payload = null;
    const resHeaders = {};
    const res = {
        setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
        status(c) { statusCode = c; return this; },
        json(d) { payload = d; return this; },
        send(d) { payload = d; return this; },
        getStatus() { return statusCode; },
        getBody() { return payload; },
        getHeader(k) { return resHeaders[k.toLowerCase()]; }
    };
    return { req, res };
}

(async () => {
    const prevEnv = { ...process.env };
    const prevFetch = global.fetch;

    try {
        // 1. lib/historial-socios.js: payment_method (072) + fallback nombre + zona Caracas
        assert.strictEqual(methodBucket({ payment_method: 'punto_venta', name: 'X' }), 'punto');
        assert.strictEqual(methodBucket({ payment_method: 'pago_movil', name: 'X' }), 'pago_movil');
        assert.strictEqual(methodBucket({ payment_method: 'efectivo_usd', name: 'X (Pagado - Pago Móvil)' }), 'otros');
        assert.strictEqual(methodBucket({ payment_method: null, name: 'Pollo [Ana] (Pagado - Punto de Venta)' }), 'punto');
        assert.strictEqual(methodBucket({ payment_method: null, name: 'Pollo [Ana] (Pagado - Pago Móvil)' }), 'pago_movil');

        const products = {
            pollo: { category: 'pastelitos', cost: 1000 },
            malta: { category: 'bebidas', cost: 0 }
        };
        const R = 900;
        const s = (product_id, name, price, ts, extra = {}) => ({
            product_id, name, price, timestamp: ts, bcv_rate: R, ...extra
        });
        const sales = [
            s('pollo', 'Pollo [Ana] (Pagado - Punto de Venta)', 2, '2026-11-25T14:00:00Z', { cost_at_sale: 1000, payment_method: 'punto_venta' }),
            s('pollo', 'Pollo [Ana] (Pagado - Pago Móvil)', 2, '2026-11-25T15:00:00Z'),
            s('malta', 'Malta [Luis] (Pagado - Efectivo)', 1, '2026-11-25T16:00:00Z', { payment_method: 'efectivo_usd' }),
            s('delivery', 'Delivery (Pagado - Pago Móvil)', 3, '2026-11-25T16:00:00Z'),
            s('pollo', 'Pollo [Eva]', 2, '2026-11-26T03:30:00Z', { payment_method: 'pago_movil' }), // 23:30 del 25 en Caracas
            s('pollo', 'Pollo [Hoy]', 2, '2026-11-27T15:00:00Z', { payment_method: 'pago_movil' })  // hoy: fuera
        ];
        const rows = buildHistorial(sales, products, { hoy: '2026-11-27' });
        assert.strictEqual(rows.length, 1, 'Solo el 25 (hoy fuera, delivery fuera)');
        const d = rows[0];
        assert.deepStrictEqual(
            [d.fecha, d.punto, d.pagoMovil, d.otros, d.pastelitos, d.ventasPast, d.costoPast],
            ['2026-11-25', 1800, 3600, 900, 3, 5400, 3000]
        );
        assert.strictEqual(
            toCsv(rows).split('\n')[1],
            '2026-11-25,1800,3600,900,90000,3,5400,3000'
        );

        // 2. api/historial-socios.js: 405, 500 sin clave, 401 clave mala, 200 CSV
        const postReq = mockReqRes({ method: 'POST' });
        await historialHandler(postReq.req, postReq.res);
        assert.strictEqual(postReq.res.getStatus(), 405);

        delete process.env.HISTORIAL_SOCIOS_KEY;
        const noEnv = mockReqRes({ method: 'GET', query: { key: 'abc' } });
        await historialHandler(noEnv.req, noEnv.res);
        assert.strictEqual(noEnv.res.getStatus(), 500);

        process.env.HISTORIAL_SOCIOS_KEY = 'clave-socios-secreta';
        process.env.SUPABASE_URL = 'https://test.supabase.co';
        process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';

        const badKey = mockReqRes({ method: 'GET', query: { key: 'otra' } });
        await historialHandler(badKey.req, badKey.res);
        assert.strictEqual(badKey.res.getStatus(), 401);

        global.fetch = async (url) => {
            const u = String(url);
            if (u.includes('/rest/v1/sales')) return { ok: true, status: 200, json: async () => sales };
            if (u.includes('/rest/v1/products')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => [
                        { id: 'pollo', category: 'pastelitos', cost: 1000 },
                        { id: 'malta', category: 'bebidas', cost: 0 }
                    ]
                };
            }
            return { ok: true, status: 200, json: async () => [] };
        };
        const okRes = mockReqRes({ method: 'GET', query: { key: 'clave-socios-secreta' } });
        await historialHandler(okRes.req, okRes.res);
        assert.strictEqual(okRes.res.getStatus(), 200);
        assert.ok(String(okRes.res.getHeader('content-type')).includes('text/csv'));
        assert.strictEqual(okRes.res.getHeader('cache-control'), 'no-store');
        assert.ok(String(okRes.res.getBody()).startsWith('fecha,punto,pago_movil,otros,dolar_x100,pastelitos,ventas_pastelitos,costo_pastelitos\n'));

        // 3. Verificaciones estáticas de #75 (Maploca), #96 (IVA marcado por defecto) y #123 (botón Sheet)
        const root = path.join(__dirname, '..');
        assert.ok(Array.isArray(Combos.HABITUALES), 'Combos.HABITUALES debe existir');
        const maploca = Combos.HABITUALES.find(h => h.id === 'maploca');
        assert.ok(maploca, 'Combos.HABITUALES debe incluir maploca');
        assert.deepStrictEqual(
            [maploca.name, maploca.rif, maploca.pasteles, maploca.drinkId],
            ['Maploca', 'J-000244995', 3, 'malta']
        );

        const uiCarrito = fs.readFileSync(path.join(root, 'js/ui/carrito.js'), 'utf8');
        assert.ok(uiCarrito.includes('function renderHabitualesBar(') && uiCarrito.includes('function openHabitualPicker('));
        const appCarrito = fs.readFileSync(path.join(root, 'js/app/carrito.js'), 'utf8');
        assert.ok(appCarrito.includes('window.addHabitualToCart = addHabitualToCart;'));

        const cobroJs = fs.readFileSync(path.join(root, 'js/ui/cobro-facturas.js'), 'utf8');
        assert.ok(cobroJs.includes('id="toggle-pos-iva" style="cursor: pointer;" checked'));
        assert.ok(cobroJs.includes('id="pos-iva-rows" style="display: block;"'));

        const adminHtml = fs.readFileSync(path.join(root, 'sistema/partials/admin-dashboard.html'), 'utf8');
        assert.ok(adminHtml.includes('id="btn-rent-sheet"'));

        console.log('historial-socios.test.js: OK');
    } finally {
        process.env = prevEnv;
        global.fetch = prevFetch;
    }
})().catch(err => {
    console.error(err);
    process.exit(1);
});

// Pruebas de api/hora.js, api/keepalive.js, api/daily-restock.js, js/el-puno.js
// y cableado estático del editor inline de recetas en #edit-product-modal.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const horaHandler = require('../api/hora');
const keepaliveHandler = require('../api/keepalive');
const dailyRestockHandler = require('../api/daily-restock');

function mockReqRes({ method = 'GET', headers = {} } = {}) {
    const req = { method, headers };
    let statusCode = 200;
    let payload = null;
    let ended = false;
    const resHeaders = {};
    const res = {
        setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
        status(c) { statusCode = c; return this; },
        json(d) { payload = d; return this; },
        end() { ended = true; return this; },
        getStatus() { return statusCode; },
        getBody() { return payload; },
        getHeader(k) { return resHeaders[k.toLowerCase()]; },
        isEnded() { return ended; }
    };
    return { req, res };
}

function runElPunoSandbox({ elPunoMode, appBrand, role, products }) {
    const appended = [];
    let bannerNode = null;
    const viewEl = {
        prepend(node) { bannerNode = node; appended.push(node); }
    };
    const originalRenderLocal = () => 'rendered';
    const windowObj = {
        EL_PUNO_MODE: elPunoMode,
        APP_BRAND: appBrand,
        UIManager: {
            renderLocal: originalRenderLocal,
            showToast: () => {}
        },
        SupabaseManager: { isConfigured: () => false },
        StorageManager: { saveProducts: () => {} }
    };
    const docObj = {
        getElementById(id) {
            if (id === 'view-local') return viewEl;
            if (id === 'el-puno-menu-banner') return bannerNode;
            return null;
        },
        createElement() {
            return {
                id: '',
                className: '',
                innerHTML: '',
                querySelector() { return { addEventListener() {} }; },
                remove() { bannerNode = null; }
            };
        }
    };
    const ctx = vm.createContext({
        window: windowObj,
        document: docObj,
        console,
        products,
        currentRole: role,
        bcvRate: 40,
        adjustStock: () => {},
        activeCategory: 'todos',
        searchQuery: '',
        logActivity: () => {},
        confirm: () => false
    });
    const code = fs.readFileSync(path.join(__dirname, '..', 'js/el-puno.js'), 'utf8');
    vm.runInContext(code, ctx, { filename: 'js/el-puno.js' });
    return {
        windowObj,
        originalRenderLocal,
        getBanner: () => bannerNode,
        getAppendedCount: () => appended.length
    };
}

(async () => {
    const prevEnv = { ...process.env };
    const prevFetch = global.fetch;

    try {
        // 1. api/hora.js
        const horaOpt = mockReqRes({ method: 'OPTIONS' });
        horaHandler(horaOpt.req, horaOpt.res);
        assert.strictEqual(horaOpt.res.getStatus(), 204);
        assert.ok(horaOpt.res.isEnded());
        assert.strictEqual(horaOpt.res.getHeader('access-control-allow-origin'), '*');
        assert.ok(String(horaOpt.res.getHeader('cache-control')).includes('no-store'));

        const horaGet = mockReqRes({ method: 'GET' });
        horaHandler(horaGet.req, horaGet.res);
        assert.strictEqual(horaGet.res.getStatus(), 200);
        assert.strictEqual(typeof horaGet.res.getBody().now, 'number');

        // 2. api/keepalive.js
        process.env.CRON_SECRET = 'cron-test-secret';
        process.env.SUPABASE_URL = 'https://test.supabase.co';
        process.env.SUPABASE_ANON_KEY = 'anon-test-key';
        process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test-key';
        delete process.env.TELEGRAM_BOT_TOKEN;

        const kaNoAuth = mockReqRes({ method: 'GET' });
        await keepaliveHandler(kaNoAuth.req, kaNoAuth.res);
        assert.strictEqual(kaNoAuth.res.getStatus(), 401);

        const kaBadAuth = mockReqRes({ method: 'GET', headers: { authorization: 'Bearer wrong' } });
        await keepaliveHandler(kaBadAuth.req, kaBadAuth.res);
        assert.strictEqual(kaBadAuth.res.getStatus(), 401);

        global.fetch = async () => ({ ok: true, status: 200, json: async () => [{ id: 1 }] });
        const kaOk = mockReqRes({ method: 'GET', headers: { authorization: 'Bearer cron-test-secret' } });
        await keepaliveHandler(kaOk.req, kaOk.res);
        assert.strictEqual(kaOk.res.getStatus(), 200);
        assert.strictEqual(kaOk.res.getBody().ok, true);
        assert.ok(kaOk.res.getBody().pinged_at);

        global.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
        const kaFail = mockReqRes({ method: 'GET', headers: { authorization: 'Bearer cron-test-secret' } });
        await keepaliveHandler(kaFail.req, kaFail.res);
        assert.strictEqual(kaFail.res.getStatus(), 502);

        // 3. api/daily-restock.js
        const drNoAuth = mockReqRes({ method: 'GET' });
        await dailyRestockHandler(drNoAuth.req, drNoAuth.res);
        assert.strictEqual(drNoAuth.res.getStatus(), 401);

        const callsNoSales = [];
        global.fetch = async (url, opts = {}) => {
            callsNoSales.push({ url: String(url), method: opts.method || 'GET' });
            if (String(url).includes('/rest/v1/app_config')) {
                return { ok: true, status: 200, json: async () => [{ id: 1, last_close_time: '2026-12-19T06:00:00Z' }] };
            }
            if (String(url).includes('/rest/v1/sales')) {
                return { ok: true, status: 200, json: async () => [] };
            }
            return { ok: true, status: 200, json: async () => [] };
        };
        const drEmpty = mockReqRes({ method: 'GET', headers: { authorization: 'Bearer cron-test-secret' } });
        await dailyRestockHandler(drEmpty.req, drEmpty.res);
        assert.strictEqual(drEmpty.res.getStatus(), 200);
        assert.strictEqual(drEmpty.res.getBody().recarga_automatica, false);
        assert.strictEqual(drEmpty.res.getBody().caja.cerrada, false);
        assert.ok(!callsNoSales.some(c => c.url.includes('stock_movements') && c.method === 'POST'));

        const callsWithSales = [];
        global.fetch = async (url, opts = {}) => {
            callsWithSales.push({ url: String(url), method: opts.method || 'GET' });
            if (String(url).includes('/rest/v1/app_config') && (opts.method || 'GET') === 'GET') {
                return { ok: true, status: 200, json: async () => [{ id: 1, last_close_time: '2026-12-19T06:00:00Z' }] };
            }
            if (String(url).includes('/rest/v1/app_config') && opts.method === 'PATCH') {
                return { ok: true, status: 204, text: async () => '' };
            }
            if (String(url).includes('/rest/v1/sales')) {
                return { ok: true, status: 200, json: async () => [{ price: 2.5 }, { price: 1.5 }] };
            }
            return { ok: true, status: 200, json: async () => [] };
        };
        const drClose = mockReqRes({ method: 'GET', headers: { authorization: 'Bearer cron-test-secret' } });
        await dailyRestockHandler(drClose.req, drClose.res);
        assert.strictEqual(drClose.res.getStatus(), 200);
        assert.strictEqual(drClose.res.getBody().caja.cerrada, true);
        assert.strictEqual(drClose.res.getBody().caja.ventas, 2);
        assert.strictEqual(drClose.res.getBody().caja.total, 4);
        assert.ok(callsWithSales.some(c => c.url.includes('/rest/v1/app_config') && c.method === 'PATCH'));
        assert.ok(!callsWithSales.some(c => c.url.includes('stock_movements') && c.method === 'POST'));

        // 4. js/el-puno.js en sandbox vm
        const off = runElPunoSandbox({
            elPunoMode: false,
            appBrand: 'el-puno-guayanes',
            role: 'admin',
            products: []
        });
        assert.strictEqual(off.windowObj.UIManager.renderLocal, off.originalRenderLocal, 'Sin EL_PUNO_MODE no debe envolver renderLocal');
        assert.strictEqual(off.getAppendedCount(), 0);

        const onDiff = runElPunoSandbox({
            elPunoMode: true,
            appBrand: 'el-puno-guayanes',
            role: 'admin',
            products: [{ id: 'otro', name: 'Otro', price_bs: 500, hidden: false }]
        });
        assert.notStrictEqual(onDiff.windowObj.UIManager.renderLocal, onDiff.originalRenderLocal, 'Con EL_PUNO_MODE debe envolver renderLocal');
        assert.strictEqual(onDiff.windowObj.UIManager.renderLocal(), 'rendered');
        assert.ok(onDiff.getBanner() && onDiff.getBanner().id === 'el-puno-menu-banner', 'Debe insertar banner si el menú difiere');

        const exactElPunoMenu = [
            { id: 'pastelito', name: 'Pastelito', price_bs: 2000, hidden: false },
            { id: 'malta', name: 'Malta Retornable', price_bs: 1000, hidden: false },
            { id: 'malta_desechable', name: 'Malta Desechable', price_bs: 1100, hidden: false },
            { id: 'papelon_con_limon', name: 'Papelón con limón', price_bs: 1000, hidden: false },
            { id: 'pepsi', name: 'Pepsi', price_bs: 1000, hidden: false }
        ];
        const onExact = runElPunoSandbox({
            elPunoMode: true,
            appBrand: 'el-puno-guayanes',
            role: 'admin',
            products: exactElPunoMenu
        });
        assert.strictEqual(onExact.windowObj.UIManager.renderLocal(), 'rendered');
        assert.strictEqual(onExact.getBanner(), null, 'No debe mostrar banner cuando los 5 productos exactos ya están');

        // 5. Verificación estática del editor inline de recetas en #edit-product-modal
        const root = path.join(__dirname, '..');
        const sistemaHtml = fs.readFileSync(path.join(root, 'sistema/index.html'), 'utf8');
        const productosJs = fs.readFileSync(path.join(root, 'js/app/productos.js'), 'utf8');
        const adminJs = fs.readFileSync(path.join(root, 'js/app/admin.js'), 'utf8');
        assert.ok(sistemaHtml.includes('id="edit-prod-recipes-box"'));
        assert.ok(sistemaHtml.includes('id="btn-add-prod-recipe"'));
        assert.ok(productosJs.includes('async function renderEditProductRecipes('));
        assert.ok(adminJs.includes('upsertProductRecipe') && adminJs.includes('deleteProductRecipe'));

        console.log('api-and-elpuno.test.js: OK');
    } finally {
        process.env = prevEnv;
        global.fetch = prevFetch;
    }
})().catch(err => {
    console.error(err);
    process.exit(1);
});

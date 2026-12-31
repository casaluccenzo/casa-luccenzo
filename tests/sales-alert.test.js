// Pruebas de la alerta de ventas (lib/sales-alert.js y su atención en api/watchdog.js).
const assert = require('node:assert');
const { evaluateSalesAlerts, formatSalesAlertMessage } = require('../lib/sales-alert');

const DAY = '2026-12-31';
const at = (hhmm, day = DAY) => new Date(`${day}T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00-04:00`).toISOString();
const move = (hhmm, n, day = DAY, device = 'caja-1') => ({ product_id: 'p1', delta: -n, type: n > 0 ? 'sale' : 'sale_return', device_id: device, created_at: at(hhmm, day) });
const sell = (hhmm, n, day = DAY, voided = null) => Array.from({ length: n }, () => ({ product_id: 'p1', timestamp: at(hhmm, day), voided_at: voided }));
const beat = (hhmm, id = 'caja-1', day = DAY) => ({ device_id: id, device_name: 'PC Windows (Chrome)', last_active_at: at(hhmm, day) });
const run = (hhmm, { movements = [], sales = [], sessions = [] }) =>
    evaluateSalesAlerts({ now: new Date(at(hhmm)), pastelIds: ['p1'], movements, sales, sessions });
const keys = alerts => alerts.map(a => a.key);

// Un día real (31-dic-2026, pasteles por hora): cuadra y no avisa a ninguna hora.
const REAL_MOVES = [['0803', 2], ['0822', 2], ['0824', 1], ['0854', 4], ['0906', 3], ['0910', 2], ['0917', 4], ['0929', 2], ['0947', 4], ['0952', 1], ['0954', -2], ['1005', 2], ['1008', 6], ['1044', 2], ['1055', 4], ['1058', 2], ['1103', 2], ['1126', 7], ['1135', 2], ['1140', 1], ['1141', 1], ['1308', 9]];
const REAL_SALES = [['0803', 2], ['0829', 3], ['0905', 4], ['0910', 3], ['0911', 2], ['0919', 4], ['0929', 2], ['0958', 3], ['1005', 2], ['1008', 6], ['1045', 2], ['1057', 4], ['1058', 2], ['1104', 2], ['1126', 7], ['1135', 2], ['1141', 2], ['1309', 9]];
const real = {
    movements: REAL_MOVES.map(([t, n]) => move(t, n)),
    sales: REAL_SALES.flatMap(([t, n]) => sell(t, n)).concat(sell('1057', 4, DAY, at('1100')))
};
for (const t of ['0859', '1000', '1159', '1230', '2159']) {
    const upTo = new Date(at(t)).getTime();
    const past = {
        movements: real.movements.filter(m => new Date(m.created_at).getTime() < upTo),
        sales: real.sales.filter(s => new Date(s.timestamp).getTime() < upTo)
    };
    assert.deepStrictEqual(run(t, past), [], `sin avisos a las ${t}`);
}

// Pasteles marcados que nunca se vendieron: espera 45 min y luego avisa.
const lost = { movements: [move('0800', 3), move('0900', 2)], sales: sell('0801', 3) };
assert.deepStrictEqual(run('0930', lost), []);
assert.deepStrictEqual(keys(run('0950', lost)), [`cuadre:${DAY}:2`]);
assert.ok(run('0950', lost)[0].detail.includes('2 pasteles marcados'));

// Aunque la caja siga vendiendo, la diferencia se ve (la caja nunca vuelve a cuadrar).
const busy = { movements: [...lost.movements, move('0940', 4)], sales: [...lost.sales, ...sell('0941', 4)] };
assert.deepStrictEqual(keys(run('0950', busy)), [`cuadre:${DAY}:2`]);

// Cuenta repetida: vendidos de más.
const dup = run('1000', { movements: [move('0800', 3)], sales: sell('0801', 6) });
assert.deepStrictEqual(keys(dup), [`cuadre:${DAY}:-3`]);
assert.ok(dup[0].detail.includes('vendidos de más'));

// Anular hoy una cuenta de ayer no descuadra ninguno de los dos días.
const voidedLater = {
    movements: [move('1900', 4, '2026-12-30'), move('0845', -4)],
    sales: sell('1901', 4, '2026-12-30', at('0845'))
};
assert.deepStrictEqual(run('1000', voidedLater), []);

// Lo que quedó mal ayer se avisa hoy, aunque hoy la tienda esté cerrada.
assert.deepStrictEqual(
    keys(run('0810', { movements: [move('1900', 4, '2026-12-30')], sales: sell('1901', 3, '2026-12-30') })),
    ['cuadre:2026-12-30:1']
);

// Tienda cerrada todo el día: silencio, con o sin sesión vieja abierta.
for (const t of ['0830', '1059', '1159', '1230', '1859', '2230']) {
    assert.deepStrictEqual(run(t, {}), []);
    assert.deepStrictEqual(run(t, { movements: [move('1900', 1, '2026-12-30')], sales: sell('1901', 1, '2026-12-30'), sessions: [beat('2100', 'caja-1', '2026-12-30')] }), []);
}

// Caja sin conexión en plena mañana.
const morning = { movements: [move('0900', 2)], sales: sell('0901', 2) };
assert.deepStrictEqual(run('0925', { ...morning, sessions: [beat('0905')] }), []);
const cut = run('1000', { ...morning, sessions: [beat('0905')] });
assert.strictEqual(cut.length, 1);
assert.ok(cut[0].key.startsWith('pulso:') && cut[0].detail.includes('9:05 am'));
// Sesión cerrada (sin fila), mediodía, turno de la tarde sin abrir, u otra caja vendiendo: no avisa.
assert.deepStrictEqual(run('1000', { ...morning, sessions: [] }), []);
assert.deepStrictEqual(run('1230', { ...morning, sessions: [beat('1155')] }), []);
assert.deepStrictEqual(run('1845', { ...morning, sessions: [beat('1244')] }), []);
assert.deepStrictEqual(run('1000', {
    movements: [...morning.movements, move('0950', 1, DAY, 'caja-2')], sales: [...morning.sales, ...sell('0951', 1)], sessions: [beat('0905')]
}), []);

// Conectada sin ventas: tras 150 min, o si a las 10:30 no ha llegado ninguna.
assert.deepStrictEqual(run('1100', { ...morning, sessions: [beat('1059')] }), []);
assert.ok(run('1140', { ...morning, sessions: [beat('1139')] })[0].key.startsWith('silencio:'));
const lastWeek = { movements: [move('1900', 1, '2026-12-30')], sales: sell('1901', 1, '2026-12-30') };
assert.deepStrictEqual(run('1000', { ...lastWeek, sessions: [beat('0959')] }), []);
assert.deepStrictEqual(keys(run('1045', { ...lastWeek, sessions: [beat('1044')] })), [`silencio:${DAY}:nada`]);
// Un celular del admin conectado no cuenta como caja abierta.
assert.deepStrictEqual(run('1045', { ...lastWeek, sessions: [beat('1044', 'celular')] }), []);

(async () => {
    const env = { ...process.env };
    const realFetch = global.fetch;
    const realError = console.error;
    try {
        Object.assign(process.env, {
            CRON_SECRET: 'cron-prueba', SUPABASE_URL: 'https://db.example', SUPABASE_SERVICE_ROLE_KEY: 'k',
            TELEGRAM_BOT_TOKEN: 't', TELEGRAM_ADMIN_ID: '1'
        });
        const handler = require('../api/watchdog');
        const logs = [];
        const sent = [];
        let telegramOk = true;
        let salesOk = true;
        // Descuadre de ayer: no depende de la hora en que corra la prueba.
        const yesterdayNoon = new Date(Date.now() - 24 * 3600 * 1000);
        yesterdayNoon.setUTCHours(16, 0, 0, 0);
        const json = (data, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => data, text: async () => '' });
        global.fetch = /** @type {any} */ (async (url, opts = {}) => {
            const u = String(url);
            if (u.includes('api.telegram.org')) { if (telegramOk) sent.push(JSON.parse(opts.body).text); return json({}, telegramOk); }
            if (u.includes('/activity_logs')) {
                if (opts.method === 'POST') { logs.push(JSON.parse(opts.body)); return json({}); }
                return json(logs);
            }
            if (u.includes('/products')) return json([{ id: 'p1' }]);
            if (u.includes('/stock_movements')) return json([{ product_id: 'p1', delta: -2, type: 'sale', device_id: 'caja-1', created_at: yesterdayNoon.toISOString() }]);
            if (u.includes('/sales')) return json([], salesOk);
            if (u.includes('/active_sessions')) return json([]);
            throw new Error('URL inesperada ' + u);
        });
        const call = async (query = {}, authorization = 'Bearer cron-prueba') => {
            const res = { code: 0, body: null, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
            await handler({ headers: { authorization, 'x-vercel-cron-schedule': '0 12 * * *' }, query }, res);
            return res;
        };
        console.error = () => {};

        assert.strictEqual((await call({}, 'Bearer otro')).code, 401);
        // Sin poder leer las ventas no inventa un descuadre.
        salesOk = false;
        assert.strictEqual((await call()).code, 502);
        assert.strictEqual(sent.length, 0);
        salesOk = true;
        // Revisión de prueba: no avisa ni anota.
        assert.strictEqual((await call({ notify: 'false' })).body.new, 1);
        assert.strictEqual(sent.length + logs.length, 0);
        // Telegram caído: no se anota, para reintentar.
        telegramOk = false;
        assert.strictEqual((await call()).code, 502);
        assert.strictEqual(logs.length, 0);
        telegramOk = true;
        assert.strictEqual((await call()).body.notified, 1);
        assert.strictEqual(logs.length, 1);
        // El mismo aviso no se repite.
        assert.strictEqual((await call()).body.new, 0);
        assert.strictEqual(sent.length, 1);
        assert.ok(sent[0].includes('Ayer no cuadró') && !sent[0].includes('[cuadre'));
    } finally {
        global.fetch = realFetch;
        console.error = realError;
        process.env = env;
    }

    // vercel.json: Hobby exige que cada cron corra una sola vez al día.
    const crons = require('../vercel.json').crons.filter(c => c.path === '/api/watchdog');
    assert.strictEqual(new Set(crons.map(c => c.schedule)).size, 11);
    crons.forEach(c => assert.match(c.schedule, /^\d+ \d+ \* \* \*$/));
    // Con más de 12 funciones el despliegue falla en Vercel Hobby.
    assert.ok(require('node:fs').readdirSync(require('node:path').join(__dirname, '../api')).length <= 12);
    assert.ok(formatSalesAlertMessage(cut).startsWith('⚠️'));
    console.log('sales-alert.test.js: OK');
})().catch(err => {
    console.error(err);
    process.exit(1);
});

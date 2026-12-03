// js/server-clock.js: corrige new Date()/Date.now() con la hora del servidor.
// Caso real (02/12/2026): equipo adelantado 4 horas.
const assert = require('assert');
const path = require('path');

const RealDate = Date;
const H4 = 4 * 3600 * 1000;

function montar({ guardado = null, servidorMenos = 0, yaRecargo = false } = {}) {
    const store = {};
    if (guardado !== null) store.cl_desfase_reloj_ms = String(guardado);
    const sess = yaRecargo ? { cl_desfase_recargado: '1' } : {};
    const recargas = [];
    const elementos = {};
    const intervalos = [];
    const ls = (o) => ({
        getItem: k => (k in o ? o[k] : null),
        setItem: (k, v) => { o[k] = String(v); },
        removeItem: k => { delete o[k]; }
    });
    const body = { appendChild: el => { elementos[el.id] = el; } };
    const win = {
        Date: RealDate,
        localStorage: ls(store),
        sessionStorage: ls(sess),
        location: { protocol: 'https:', hostname: 'www.casalucenzo.com', origin: 'https://www.casalucenzo.com', reload: () => recargas.push(1) },
        performance: { now: () => 0 },
        fetch: async () => ({ ok: true, json: async () => ({ now: RealDate.now() - servidorMenos }) })
    };
    const doc = {
        body,
        getElementById: id => elementos[id] || null,
        createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, remove() {} }),
        addEventListener() {}
    };
    Object.assign(global, {
        window: win, document: doc, localStorage: win.localStorage, sessionStorage: win.sessionStorage,
        fetch: win.fetch, setInterval: (f) => { intervalos.push(f); return 0; }
    });
    delete require.cache[path.join(__dirname, '../js/server-clock.js')];
    require('../js/server-clock.js');
    return { win, store, recargas, elementos };
}

(async () => {
    // 1. Corrección guardada se aplica al arrancar, sin esperar la red.
    let m = montar({ guardado: -H4, servidorMenos: H4 });
    const D = m.win.Date;
    assert.ok(Math.abs(D.now() - (RealDate.now() - H4)) < 1000, 'Date.now() corregido');
    assert.ok(Math.abs(new D().getTime() - (RealDate.now() - H4)) < 1000, 'new Date() corregido');
    assert.strictEqual(new D(0).getTime(), 0, 'new Date(valor) no cambia');
    assert.strictEqual(new D(2026, 11, 2).getDate(), 2, 'new Date(año, mes, día) no cambia');
    assert.ok(new D() instanceof RealDate, 'instanceof Date');
    assert.strictEqual(typeof D(), 'string', 'Date() sin new devuelve texto');
    assert.strictEqual(D.parse, RealDate.parse);
    await m.win.ServerClock.sincronizar();
    assert.strictEqual(m.recargas.length, 0, 'sin cambio: no recarga');
    assert.ok(m.elementos['aviso-reloj'], 'muestra aviso mientras haya desfase');

    // 2. Primera vez: mide -4 h, guarda y recarga una vez.
    m = montar({ servidorMenos: H4 });
    await new Promise(r => setTimeout(r, 20));
    assert.ok(Math.abs(Number(m.store.cl_desfase_reloj_ms) + H4) < 2000, 'guarda el desfase medido');
    assert.strictEqual(m.recargas.length, 1, 'recarga para recalcular el día');

    // 3. Ya recargó en esta sesión: no vuelve a recargar, pide recargar con aviso.
    m = montar({ servidorMenos: H4, yaRecargo: true });
    await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(m.recargas.length, 0, 'no entra en bucle');
    assert.ok(Math.abs(m.win.ServerClock.desfaseMs + H4) < 2000);

    // 4. Reloj bien (diferencia < 1 min): sin corrección.
    m = montar({ servidorMenos: 20 * 1000 });
    await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(m.win.ServerClock.desfaseMs, 0);
    assert.strictEqual(m.recargas.length, 0);

    // 5. Arreglaron el reloj: la corrección guardada se quita.
    m = montar({ guardado: -H4, servidorMenos: 0 });
    await m.win.ServerClock.sincronizar();
    assert.strictEqual(m.win.ServerClock.desfaseMs, 0);
    assert.strictEqual(m.store.cl_desfase_reloj_ms, '0');

    console.log('server-clock.test.js: OK');
})().catch(e => { console.error(e); process.exit(1); });

// @ts-check
/**
 * Reloj corregido con la hora del servidor.
 *
 * Por qué: todo el POS calcula "hoy" con new Date() / Date.now(), es decir,
 * con el reloj del equipo. El 02/12/2026 una caja tenía Windows adelantado
 * 4 horas: a las 20:54 el sistema creía que era el 03/12 y no mostraba la
 * producción ni las ventas del día. Hay más de 60 usos de new Date() en la
 * app, así que en vez de cambiarlos uno por uno se corrige Date una sola vez,
 * aquí, antes de que cargue cualquier otro script.
 *
 * Cómo:
 *  1. Al arrancar se aplica la diferencia guardada de la última medición
 *     (localStorage), así funciona también sin internet.
 *  2. Se pide /api/hora y se mide la diferencia real (compensando la demora
 *     de la red). Solo se corrige si pasa de 1 minuto; diferencias menores
 *     se ignoran.
 *  3. Si la diferencia cambió al arrancar, se recarga la página una vez para
 *     que todo se calcule con la fecha correcta. Si cambia con la app abierta
 *     (por ejemplo, alguien arregla el reloj de Windows), se ajusta al momento
 *     y se pide recargar con un aviso.
 *  4. Mientras haya corrección se muestra un aviso para arreglar la hora del
 *     equipo; esto es un parche, la hora de Windows debe estar bien.
 *
 * Solo cambia new Date() sin argumentos y Date.now(). new Date(valor),
 * Date.parse, Date.UTC y todo lo demás quedan igual.
 */
(function () {
    'use strict';
    if (typeof window === 'undefined' || window.ServerClock) return;

    const RealDate = window.Date;
    const realNow = RealDate.now.bind(RealDate);
    const CLAVE = 'cl_desfase_reloj_ms';
    const CLAVE_RECARGA = 'cl_desfase_recargado';
    const UMBRAL_MS = 60 * 1000;          // menos de 1 min: no se corrige
    const MAX_DEMORA_MS = 8000;           // medición con red muy lenta: se descarta
    const REVISAR_CADA_MS = 15 * 60 * 1000;
    const URL_PROD = 'https://www.casalucenzo.com/api/hora';

    let desfase = 0;
    try {
        const guardado = Number(localStorage.getItem(CLAVE));
        if (Number.isFinite(guardado) && Math.abs(guardado) >= UMBRAL_MS) desfase = guardado;
    } catch (_) { /* sin localStorage: sin corrección hasta medir */ }

    // --- Date corregido ---------------------------------------------------
    function FixedDate(...args) {
        if (!new.target) return new RealDate(realNow() + desfase).toString();
        const d = args.length === 0 ? new RealDate(realNow() + desfase) : new (/** @type {any} */ (RealDate))(...args);
        if (new.target !== FixedDate) Object.setPrototypeOf(d, new.target.prototype);
        return d;
    }
    FixedDate.prototype = RealDate.prototype;
    FixedDate.now = () => realNow() + desfase;
    FixedDate.parse = RealDate.parse;
    FixedDate.UTC = RealDate.UTC;
    Object.defineProperty(FixedDate, 'name', { value: 'Date' });
    window.Date = /** @type {any} */ (FixedDate);

    // --- Aviso en pantalla -------------------------------------------------
    function textoDesfase(ms) {
        const min = Math.round(Math.abs(ms) / 60000);
        const h = Math.floor(min / 60);
        const m = min % 60;
        const cuanto = h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
        // desfase > 0: el servidor va por delante, o sea el equipo está atrasado.
        return `${ms > 0 ? 'atrasado' : 'adelantado'} ${cuanto}`;
    }

    function pintarAviso(pedirRecarga) {
        if (!document.body) {
            document.addEventListener('DOMContentLoaded', () => pintarAviso(pedirRecarga), { once: true });
            return;
        }
        let el = document.getElementById('aviso-reloj');
        if (!desfase && !pedirRecarga) { if (el) el.remove(); return; }
        if (!el) {
            el = document.createElement('div');
            el.id = 'aviso-reloj';
            el.setAttribute('role', 'alert');
            el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;' +
                'background:#b45309;color:#fff;font:600 14px/1.35 system-ui,sans-serif;' +
                'padding:8px 14px;text-align:center;box-shadow:0 -2px 8px rgba(0,0,0,.3)';
            document.body.appendChild(el);
        }
        const msg = desfase
            ? `⚠️ El reloj de este equipo está ${textoDesfase(desfase)}. El sistema usa la hora correcta, pero corrige la fecha y hora de Windows (activa "Establecer la hora automáticamente").`
            : '✅ La hora del equipo ya está bien.';
        el.textContent = msg;
        if (pedirRecarga) {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = 'Recargar ahora';
            b.style.cssText = 'margin-left:8px;padding:3px 10px;border-radius:6px;border:0;' +
                'background:#fff;color:#b45309;font-weight:700;cursor:pointer';
            b.onclick = () => window.location.reload();
            el.appendChild(b);
        }
    }

    // --- Medición -------------------------------------------------------------
    function urlHora() {
        const http = /^https?:$/.test(window.location.protocol);
        const local = /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);
        return (http && !local ? window.location.origin + '/api/hora' : URL_PROD) + '?t=' + realNow();
    }

    let midiendo = null;
    function sincronizar({ alArrancar = false } = {}) {
        if (midiendo) return midiendo;
        midiendo = (async () => {
            const t0 = realNow();
            const r = await fetch(urlHora(), { cache: 'no-store' });
            const t1 = realNow();
            if (!r.ok || t1 - t0 > MAX_DEMORA_MS) return;
            const { now } = await r.json();
            if (!Number.isFinite(now)) return;
            const medido = now - (t0 + t1) / 2;
            const nuevo = Math.abs(medido) >= UMBRAL_MS ? Math.round(medido) : 0;
            try { localStorage.setItem(CLAVE, String(nuevo)); } catch (_) { /* sin almacenamiento */ }

            const cambio = Math.abs(nuevo - desfase) >= UMBRAL_MS;
            desfase = nuevo;
            if (!cambio) {
                try { sessionStorage.removeItem(CLAVE_RECARGA); } catch (_) { /* nada */ }
                pintarAviso(false);
                return;
            }

            if (alArrancar) {
                // Una sola recarga por sesión, para no entrar en bucle.
                let yaRecargo = false;
                try { yaRecargo = sessionStorage.getItem(CLAVE_RECARGA) === '1'; } catch (_) { /* nada */ }
                if (!yaRecargo) {
                    try { sessionStorage.setItem(CLAVE_RECARGA, '1'); } catch (_) { /* nada */ }
                    window.location.reload();
                    return;
                }
            }
            pintarAviso(true);
        })().catch(() => { /* sin internet: se queda la corrección guardada */ })
            .finally(() => { midiendo = null; });
        return midiendo;
    }

    pintarAviso(false);
    sincronizar({ alArrancar: true });
    setInterval(sincronizar, REVISAR_CADA_MS);

    // Si el reloj del equipo salta (alguien lo cambia con la app abierta),
    // medir de nuevo enseguida en vez de esperar 15 minutos.
    let ultReal = realNow();
    let ultMono = window.performance.now();
    setInterval(() => {
        const r = realNow();
        const m = window.performance.now();
        if (Math.abs((r - ultReal) - (m - ultMono)) > UMBRAL_MS) sincronizar();
        ultReal = r;
        ultMono = m;
    }, 30 * 1000);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') sincronizar();
    });

    window.ServerClock = {
        get desfaseMs() { return desfase; },
        sincronizar,
        RealDate
    };
})();

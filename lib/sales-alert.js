// @ts-check
// Alerta de ventas de Casa Lucenzo (lógica pura, sin red):
// 1) "cuadre": pasteles marcados en la caja contra pasteles vendidos.
// 2) "pulso": una caja que vendió hoy perdió la conexión sin cerrar sesión.
// 3) "silencio": la caja está conectada pero no llega ninguna venta.
// Todo sale de lo que la caja ya guarda: stock_movements, sales y
// active_sessions (latido cada 45 s; la fila se borra al cerrar sesión).
const { caracasDate, dayRangeUtc } = require('./day-report');

const MIN = 60 * 1000;
/** Un descuadre cuenta solo si se mantuvo todo este rato: antes puede ser una cuenta abierta. */
const CUADRE_GRACE_MIN = 45;
/** Sin latido durante este rato = caja sin conexión. */
const PULSE_LOST_MIN = 30;
/** Con latido más reciente que esto = caja conectada. */
const PULSE_ALIVE_MIN = 10;
/** Mayor hueco normal de una mañana de diciembre 2026: 134 min. */
const SILENCE_MIN = 150;
/** Horas (min del día, Caracas) en que la tienda suele estar abierta; fuera de ellas solo se revisa el cuadre. */
const OPEN_WINDOWS = [[7 * 60 + 30, 12 * 60], [18 * 60, 20 * 60 + 30]];
/** Hora a partir de la cual extraña que la caja siga conectada sin ninguna venta. */
const FIRST_SALE_MIN = 10 * 60 + 30;

const ms = iso => new Date(iso).getTime();

/** Minutos desde medianoche en Caracas (UTC-4 fijo). */
function caracasMinutes(date) {
    return (date.getUTCHours() * 60 + date.getUTCMinutes() - 240 + 1440) % 1440;
}

/** '1:09 pm' en hora de Caracas. */
function caracasClock(date) {
    const m = caracasMinutes(date);
    const h = Math.floor(m / 60);
    return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/**
 * Diferencia marcados - vendidos entre `from` y `to`. Con `graceMin`, devuelve
 * solo la parte que se mantuvo durante todo ese rato hasta `to` (0 si en algún
 * momento cuadró o cambió de signo). Una venta anulada resta en el momento en
 * que se anula, igual que la devolución al stock, aunque sea de otro día.
 * @param {{ movements: any[], sales: any[], pastelIds: Set<string>, from: number, to: number, graceMin?: number }} input
 */
function pastelDifference({ movements, sales, pastelIds, from, to, graceMin = 0 }) {
    /** @type {Array<{ t: number, d: number }>} */
    const events = [];
    let marked = 0;
    let sold = 0;
    const inRange = t => t >= from && t < to;
    for (const m of movements) {
        if (!pastelIds.has(m.product_id) || (m.type !== 'sale' && m.type !== 'sale_return')) continue;
        const t = ms(m.created_at);
        const n = -Number(m.delta) || 0;
        if (inRange(t)) { events.push({ t, d: n }); marked += n; }
    }
    for (const s of sales) {
        if (!pastelIds.has(s.product_id)) continue;
        const t = ms(s.timestamp);
        if (inRange(t)) { events.push({ t, d: -1 }); sold += 1; }
        const v = s.voided_at ? ms(s.voided_at) : NaN;
        if (inRange(v)) { events.push({ t: v, d: 1 }); sold -= 1; }
    }
    events.sort((a, b) => a.t - b.t);

    const windowStart = to - graceMin * MIN;
    let running = 0;
    let i = 0;
    while (i < events.length && events[i].t <= windowStart) running += events[i++].d;
    let steady = running;
    while (i < events.length) {
        const t = events[i].t;
        while (i < events.length && events[i].t === t) running += events[i++].d;
        if (Math.sign(running) !== Math.sign(steady)) steady = 0;
        else if (Math.abs(running) < Math.abs(steady)) steady = running;
    }
    return { diff: graceMin > 0 ? steady : running, marked, sold };
}

function cuadreText(diff, marked, sold, when) {
    const n = Math.abs(diff);
    const uds = n === 1 ? '1 pastel' : `${n} pasteles`;
    return diff > 0
        ? `${when} hay ${uds} marcados en la caja que no aparecen como vendidos (marcados ${marked}, vendidos ${sold}). Puede ser una cuenta abierta sin registrar o ventas que la caja no ha enviado.`
        : `${when} hay ${uds} vendidos de más frente a lo marcado en la caja (marcados ${marked}, vendidos ${sold}). Puede ser una cuenta repetida o mal modificada.`;
}

/**
 * @param {{
 *   now: Date,
 *   pastelIds: Iterable<string>,
 *   movements: any[],
 *   sales: any[],
 *   sessions: any[]
 * }} input  movements: últimos 7 días; sales: desde ayer (por fecha de venta o de anulación)
 * @returns {Array<{ key: string, title: string, detail: string }>}
 */
function evaluateSalesAlerts({ now, pastelIds, movements, sales, sessions }) {
    const alerts = [];
    const ids = new Set(pastelIds);
    const nowMs = now.getTime();
    const today = caracasDate(now);
    const yesterday = caracasDate(new Date(nowMs - 24 * 60 * MIN));
    const todayFrom = ms(dayRangeUtc(today).from);
    const yesterdayFrom = ms(dayRangeUtc(yesterday).from);

    const y = pastelDifference({ movements, sales, pastelIds: ids, from: yesterdayFrom, to: todayFrom });
    if (y.diff) {
        alerts.push({ key: `cuadre:${yesterday}:${y.diff}`, title: 'Ayer no cuadró', detail: cuadreText(y.diff, y.marked, y.sold, 'De ayer') });
    }
    const t = pastelDifference({ movements, sales, pastelIds: ids, from: todayFrom, to: nowMs, graceMin: CUADRE_GRACE_MIN });
    if (t.diff) {
        alerts.push({ key: `cuadre:${today}:${t.diff}`, title: 'Las ventas no cuadran', detail: cuadreText(t.diff, t.marked, t.sold, 'Hoy') });
    }

    const minutes = caracasMinutes(now);
    const openWindow = OPEN_WINDOWS.find(([a, b]) => minutes >= a && minutes <= b);
    if (!openWindow) return alerts;

    const todayTimes = [];
    /** @type {Set<string>} */ const soldToday = new Set();
    /** Última caja que vendió (en 7 días): solo su latido dice si la tienda está conectada. */
    let register = { id: '', at: 0 };
    for (const m of movements) {
        if (m.type !== 'sale' && m.type !== 'sale_return') continue;
        const at = ms(m.created_at);
        if (m.device_id && at <= nowMs && at > register.at) register = { id: m.device_id, at };
        if (at < todayFrom || at > nowMs) continue;
        todayTimes.push(at);
        if (m.device_id) soldToday.add(m.device_id);
    }
    for (const s of sales) {
        const at = ms(s.timestamp);
        if (at >= todayFrom && at <= nowMs) todayTimes.push(at);
    }
    const last = todayTimes.length ? Math.max(...todayTimes) : null;

    for (const s of sessions) {
        const beat = ms(s.last_active_at);
        if (!soldToday.has(s.device_id) || nowMs - beat < PULSE_LOST_MIN * MIN || beat < todayFrom) continue;
        // Si llegó algo después del último latido, la tienda sigue vendiendo desde otro equipo.
        if (last !== null && last > beat + PULSE_ALIVE_MIN * MIN) continue;
        // Cerrada al mediodía sin salir del sistema: el latido quedó en el turno anterior.
        if (caracasMinutes(new Date(beat)) < openWindow[0]) continue;
        alerts.push({
            key: `pulso:${String(s.device_id).slice(-6)}:${new Date(beat).toISOString()}`,
            title: 'La caja dejó de enviar',
            detail: `La caja (${s.device_name || 'equipo'}) perdió la conexión a las ${caracasClock(new Date(beat))} sin cerrar sesión. Si la tienda sigue abierta, revisa el internet y no borres los datos del navegador: las ventas sin enviar están en ese equipo. Si ya cerraron, ignora este aviso.`
        });
    }

    const registerSession = sessions.find(s => s.device_id === register.id);
    const connected = !!registerSession && nowMs - ms(registerSession.last_active_at) <= PULSE_ALIVE_MIN * MIN;
    if (!connected) return alerts;

    if (last === null) {
        if (minutes >= FIRST_SALE_MIN) {
            alerts.push({
                key: `silencio:${today}:nada`,
                title: 'Hoy no ha llegado ninguna venta',
                detail: 'La caja está conectada, pero hoy no ha llegado ninguna venta. Si la tienda está abierta, revisa que las ventas se estén guardando.'
            });
        }
    } else {
        const quietSince = Math.max(last, todayFrom + openWindow[0] * MIN);
        if (nowMs - quietSince >= SILENCE_MIN * MIN) {
            alerts.push({
                key: `silencio:${today}:${new Date(last).toISOString()}`,
                title: 'No están llegando ventas',
                detail: `La caja está conectada, pero la última venta llegó a las ${caracasClock(new Date(last))}. Si han vendido después, revisa la caja.`
            });
        }
    }
    return alerts;
}

/** @param {Array<{ title: string, detail: string }>} alerts */
function formatSalesAlertMessage(alerts) {
    return [
        '⚠️ *Alerta de ventas - Casa Lucenzo*',
        '',
        ...alerts.map(a => `🔴 *${a.title}*: ${a.detail}`)
    ].join('\n');
}

module.exports = { evaluateSalesAlerts, formatSalesAlertMessage, pastelDifference, caracasClock };

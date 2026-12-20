// @ts-check
// Historial diario para la planilla de socios (Google Sheets).
// Pura: recibe filas de la base y devuelve una fila por día de Caracas. No escribe nada.
// Caracas = UTC-4 todo el año. Se mantiene separada de lib/day-report para no cargar
// pdfkit en la función serverless que solo devuelve CSV.

/**
 * Fecha YYYY-MM-DD en horario de Caracas (UTC-4).
 * @param {Date} [d]
 * @returns {string}
 */
const caracasDate = (d = new Date()) => new Date(d.getTime() - 4 * 3600 * 1000).toISOString().slice(0, 10);

/**
 * Extrae el método de pago normalizado priorizando `sales.payment_method` (migración 072)
 * y usando como respaldo el sufijo "(Pagado - ...)" del nombre para ventas antiguas.
 * @param {{ payment_method?: string | null, name?: string | null }} sale
 * @returns {'punto' | 'pago_movil' | 'otros'}
 */
function methodBucket(sale) {
    const pm = String(sale && sale.payment_method ? sale.payment_method : '').trim().toLowerCase();
    if (pm === 'punto_venta' || pm === 'punto de venta') return 'punto';
    if (pm === 'pago_movil' || pm === 'pago móvil' || pm === 'pago movil') return 'pago_movil';
    if (pm) return 'otros';

    const m = /\(Pagado - ([^)]+)\)\s*$/.exec(String((sale && sale.name) || ''));
    const legacy = m ? m[1].trim().toLowerCase() : '';
    if (legacy === 'punto de venta' || legacy === 'punto_venta') return 'punto';
    if (legacy === 'pago móvil' || legacy === 'pago movil' || legacy === 'pago_movil') return 'pago_movil';
    return 'otros';
}

/** @param {unknown} v */
const NUM = v => { const n = parseFloat(String(v)); return Number.isFinite(n) ? n : 0; };

/**
 * Agrupa ventas activas por día de Caracas (excluyendo delivery y el día en curso).
 * @param {Array<Record<string, any>>} sales
 * @param {Record<string, { category?: string, cost?: unknown }>} products
 * @param {{ hoy?: string }} [opts]
 * @returns {Array<{ fecha: string, punto: number, pagoMovil: number, otros: number, dolar: number, pastelitos: number, ventasPast: number, costoPast: number }>}
 */
function buildHistorial(sales, products, opts = {}) {
    /** @type {Map<string, { fecha: string, punto: number, pagoMovil: number, otros: number, rates: number[], pastelitos: number, ventasPast: number, costoPast: number }>} */
    const days = new Map();
    for (const s of sales || []) {
        if (!s || !s.timestamp || s.product_id === 'delivery') continue;
        const fecha = caracasDate(new Date(s.timestamp));
        if (opts.hoy && fecha >= opts.hoy) continue;
        let d = days.get(fecha);
        if (!d) {
            d = { fecha, punto: 0, pagoMovil: 0, otros: 0, rates: [], pastelitos: 0, ventasPast: 0, costoPast: 0 };
            days.set(fecha, d);
        }
        const rate = NUM(s.bcv_rate);
        const bs = NUM(s.price) * rate;
        if (rate > 0) d.rates.push(rate);

        const bucket = methodBucket(s);
        if (bucket === 'punto') d.punto += bs;
        else if (bucket === 'pago_movil') d.pagoMovil += bs;
        else d.otros += bs;

        const p = (products && products[s.product_id]) || {};
        if (p.category === 'pastelitos') {
            d.pastelitos += 1;
            d.ventasPast += bs;
            d.costoPast += s.cost_at_sale != null ? NUM(s.cost_at_sale) : NUM(p.cost);
        }
    }
    return [...days.values()]
        .sort((a, b) => a.fecha.localeCompare(b.fecha))
        .map(d => ({
            fecha: d.fecha,
            punto: Math.round(d.punto),
            pagoMovil: Math.round(d.pagoMovil),
            otros: Math.round(d.otros),
            dolar: d.rates.length ? d.rates.reduce((a, b) => a + b, 0) / d.rates.length : 0,
            pastelitos: d.pastelitos,
            ventasPast: Math.round(d.ventasPast),
            costoPast: Math.round(d.costoPast)
        }));
}

/**
 * CSV para IMPORTDATA en Google Sheets. El dólar va como entero (×100) para evitar
 * problemas de separador decimal según idioma de la hoja; la planilla divide entre 100.
 * @param {Array<{ fecha: string, punto: number, pagoMovil: number, otros: number, dolar: number, pastelitos: number, ventasPast: number, costoPast: number }>} rows
 * @returns {string}
 */
function toCsv(rows) {
    const head = 'fecha,punto,pago_movil,otros,dolar_x100,pastelitos,ventas_pastelitos,costo_pastelitos';
    return [
        head,
        ...(rows || []).map(r => [
            r.fecha, r.punto, r.pagoMovil, r.otros, Math.round(r.dolar * 100), r.pastelitos, r.ventasPast, r.costoPast
        ].join(','))
    ].join('\n') + '\n';
}

module.exports = { buildHistorial, toCsv, caracasDate, methodBucket };

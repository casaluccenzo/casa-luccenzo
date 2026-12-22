// @ts-check
/**
 * Casa Lucenzo UI - Shared UI Utilities & Controls
 * Extracted from ui.js for modular architecture.
 *
 * sistema/index.html loads this file first, so everything it publishes on
 * `window` is available to every other js/ module.
 *
 * Note: showToast lives in js/ui/ajustes.js, not here. This file used to carry a second
 * implementation that rendered into a `#toast-container` element the page never
 * had, so it silently did nothing and was shadowed by js/ui/ajustes.js at load time.
 */

/**
 * Safely escapes HTML special characters to prevent XSS injection
 * @param {string} str Input string
 * @returns {string} Escaped HTML string
 */
function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/**
 * Métodos de pago que ofrece la caja ("Seleccionar Método de Pago",
 * js/ui/cobro-facturas.js). El método queda escrito en el nombre de la venta:
 * "Pollo [Ana - V-1] (Pagado - Transferencia)".
 *
 * Antes el PDF de cierre y el panel de métodos de pago solo conocían 5
 * métodos y TODO lo demás (Transferencia, Biopago, cuentas abiertas, abonos)
 * caía en "Efectivo Divisas ($)". Ahora cada cosa va a su fila.
 */
const PAYMENT_METHOD_ROWS = [
    { key: 'Punto de Venta', label: 'Punto de Venta (Bs.)', icon: '💳', cssClass: 'fill-card' },
    { key: 'Pago Móvil', label: 'Pago Móvil (Bs.)', icon: '📱', cssClass: 'fill-pm' },
    { key: 'Transferencia', label: 'Transferencia (Bs.)', icon: '🏦', cssClass: 'fill-transfer' },
    { key: 'Biopago', label: 'Biopago (Bs.)', icon: '👆', cssClass: 'fill-bio' },
    { key: 'Efectivo $', label: 'Efectivo Divisas ($)', icon: '💵', cssClass: 'fill-usd' },
    { key: 'Efectivo Bs.', label: 'Efectivo Bolívares (Bs.)', icon: '💵', cssClass: 'fill-ves' }
];
const PAYMENT_METHOD_SPECIAL = {
    abono: { key: '__abono', label: 'Abonos de fiados (sin método anotado)', icon: '🤝', cssClass: 'fill-other' },
    deuda: { key: 'Deuda / Crédito', label: 'Cuentas por Cobrar (Créditos)', icon: '🤝', cssClass: 'fill-other' },
    open: { key: '__open', label: 'Sin cobrar (cuentas abiertas)', icon: '⏳', cssClass: 'fill-open' },
    unspecified: { key: '__unspecified', label: 'Pagado (sin método anotado)', icon: '❔', cssClass: 'fill-other' }
};

/** Método de pago de una venta, como fila del resumen (ver PAYMENT_METHOD_ROWS). */
function paymentMethodOfSale(sale) {
    if (!sale) return PAYMENT_METHOD_SPECIAL.open;
    if (sale.productId === 'abono' || sale.product_id === 'abono') return PAYMENT_METHOD_SPECIAL.abono;
    const pm = typeof sale.payment_method === 'string' ? sale.payment_method.trim() : '';
    if (pm) {
        if (pm === 'Deuda / Crédito') return PAYMENT_METHOD_SPECIAL.deuda;
        const known = PAYMENT_METHOD_ROWS.find(r => r.key === pm);
        if (known) return known;
        return { key: pm, label: pm, icon: '•', cssClass: 'fill-other' };
    }
    const name = String(sale.name || '');
    const paid = name.match(/\(Pagado(?: - (.*?))?\)/);
    if (paid) {
        const method = (paid[1] || '').trim();
        if (!method) return PAYMENT_METHOD_SPECIAL.unspecified;
        const known = PAYMENT_METHOD_ROWS.find(r => r.key === method);
        if (known) return known;
        // Un método que la caja no ofrece hoy (o uno viejo): fila propia con
        // su nombre, nunca sumado a otro método.
        return { key: method, label: method, icon: '•', cssClass: 'fill-other' };
    }
    if (name.includes('(Pendiente)')) return PAYMENT_METHOD_SPECIAL.deuda;
    return PAYMENT_METHOD_SPECIAL.open;
}

/**
 * Agrupa ventas por método de pago. Devuelve las filas en orden fijo: los 6
 * métodos de la caja (aunque estén en cero) y después, solo si tienen algo,
 * otros métodos, abonos, créditos y cuentas sin cobrar.
 * count = cuentas (cobros) distintas; items = unidades; amount = $.
 */
function groupSalesByPaymentMethod(sales) {
    const byKey = new Map();
    PAYMENT_METHOD_ROWS.forEach(r => byKey.set(r.key, { ...r, count: 0, items: 0, amount: 0, _accounts: new Set() }));
    (sales || []).forEach(s => {
        const m = paymentMethodOfSale(s);
        if (!byKey.has(m.key)) byKey.set(m.key, { ...m, count: 0, items: 0, amount: 0, _accounts: new Set() });
        const row = byKey.get(m.key);
        row.items += 1;
        row.amount += parseFloat(s && s.price) || 0;
        row._accounts.add((s && (s.timestamp || s.uuid)) || row.items);
    });
    const order = [...PAYMENT_METHOD_ROWS.map(r => r.key)];
    const extras = [...byKey.keys()].filter(k => !order.includes(k) && !k.startsWith('__') && k !== 'Deuda / Crédito');
    order.push(...extras, '__unspecified', '__abono', 'Deuda / Crédito', '__open');
    const rows = [];
    order.forEach(k => {
        const r = byKey.get(k);
        if (!r) return;
        r.count = r._accounts.size;
        delete r._accounts;
        r.amount = Math.round(r.amount * 100) / 100;
        rows.push(r);
    });
    const total = Math.round(rows.reduce((sum, r) => sum + r.amount, 0) * 100) / 100;
    return { rows, total };
}


// ================= TARJETAS DE LA PANTALLA DE VENTA (v1.0.84) =================
// Solo cómo se ve el nombre y el precio en la caja (modo simple). No cambia
// el nombre guardado ni lo que se cobra.

/**
 * Variantes que se confunden al vender rápido (Malta Retornable vs
 * Desechable, Café vs Café Grande). Cada una sale del nombre como etiqueta.
 */
const VARIANT_TAGS = [
    { kind: 'retornable', re: /\bretornables?\b/i, label: 'Retornable' },
    { kind: 'desechable', re: /\bdesechables?\b/i, label: 'Desechable' },
    { kind: 'grande', re: /\bgrandes?\b/i, label: 'Grande' },
    { kind: 'chica', re: /(^|\s)(chicas?|peque\u00f1[ao]s?)(?=\s|$)/i, label: 'Chica' },
    { kind: 'size', re: /\b(\d+(?:[.,]\d+)?)\s?(ml|cc|lts?|l|oz)\b/i, label: null }
];

/**
 * "Pepsi Botella Retornable 350 ml" → { base: 'Pepsi Botella',
 * tags: [{kind:'retornable',label:'Retornable'}, {kind:'size',label:'350 ml'}] }.
 * Si quitar las etiquetas deja el nombre vacío, el nombre queda entero.
 * @param {string} name
 * @returns {{base: string, tags: Array<{kind: string, label: string}>}}
 */
function productNameParts(name) {
    const full = String(name || '').trim();
    let base = full;
    const tags = [];
    VARIANT_TAGS.forEach(t => {
        const m = base.match(t.re);
        if (!m) return;
        const label = t.label || (m[1] + ' ' + m[2].toLowerCase().replace(/^lts?$/, 'L').replace(/^l$/, 'L'));
        tags.push({ kind: t.kind, label });
        base = base.replace(t.re, ' ');
    });
    base = base.replace(/\s+/g, ' ').replace(/\s+(con|de|y)$/i, '').trim();
    if (!base) return { base: full, tags: [] };
    return { base, tags };
}

/**
 * Precio en Bs partido para la etiqueta grande: 1127.19 → { whole: '1.127',
 * cents: ',19' }; 2300 → { whole: '2.300', cents: '' }. Los céntimos se ven
 * chicos, pero se muestran: es lo que se cobra.
 * @param {number} n
 * @returns {{whole: string, cents: string}}
 */
function bsPriceParts(n) {
    const v = Math.round((Number(n) || 0) * 100) / 100;
    const whole = Math.trunc(v);
    const c = Math.round(Math.abs(v - whole) * 100);
    const wholeTxt = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return { whole: wholeTxt, cents: c > 0 ? ',' + String(c).padStart(2, '0') : '' };
}

/**
 * EL PUÑO (página /el-puno/) vende y muestra todo en bolívares: sin dólares
 * y sin ",00". Casa Lucenzo sigue con sus montos en $ y Bs.
 * @returns {boolean}
 */
function isBsOnly() {
    return typeof window !== 'undefined' && !!window.EL_PUNO_MODE;
}

/**
 * Monto en bolívares para El Puño: "Bs 2.000" (redondo, sin céntimos);
 * solo si de verdad trae céntimos sale "Bs 1.127,19".
 * @param {number} n
 * @returns {string}
 */
function bsLabel(n) {
    const v = Math.round((Number(n) || 0) * 100) / 100;
    const whole = Math.abs(v - Math.round(v)) < 0.005;
    const txt = Math.abs(v).toLocaleString('es-VE', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
    return (v < 0 ? '-' : '') + 'Bs ' + txt;
}

/**
 * Monto en Bs de una venta guardada, con la tasa con que se guardó (en
 * El Puño es 1: el precio ya está en Bs). Sin tasa guardada usa la de hoy.
 * @param {any} sale
 * @returns {number}
 */
function saleBsAmount(sale) {
    const saved = parseFloat(sale && (sale.bcvRate || sale.bcv_rate));
    const rate = saved > 0 ? saved : ((typeof window !== 'undefined' && Number(window.bcvRate)) || 1);
    return (Number(sale && sale.price) || 0) * rate;
}

if (typeof window !== 'undefined') {
    window.saleBsAmount = saleBsAmount;
    window.isBsOnly = isBsOnly;
    window.bsLabel = bsLabel;
    window.escapeHtml = escapeHtml;
    window.PAYMENT_METHOD_ROWS = PAYMENT_METHOD_ROWS;
    window.paymentMethodOfSale = paymentMethodOfSale;
    window.groupSalesByPaymentMethod = groupSalesByPaymentMethod;
    window.productNameParts = productNameParts;
    window.bsPriceParts = bsPriceParts;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { escapeHtml, PAYMENT_METHOD_ROWS, paymentMethodOfSale, groupSalesByPaymentMethod, productNameParts, bsPriceParts, isBsOnly, bsLabel, saleBsAmount };
}

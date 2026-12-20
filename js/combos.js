// @ts-check
// Precios en Bs fijos: promo del pastel por día de la semana y combos.
// Lo usan la caja (sistema/index.html) y el menú web (index.html, pedido.html),
// así que no depende de nada más. La promo solo aplica a productos que ya
// tienen precio fijo en Bs (products.price_bs, que pone Gustavo a mano).
(function (/** @type {any} */ root) {
    // Martes y miércoles el pastel cuesta Bs 2.000, pero SOLO dentro de un
    // combo. El pastel suelto se cobra siempre a su precio fijo (Bs 2.200).
    const PROMO = { category: 'pastelitos', days: [2, 3], priceBs: 2000, label: 'martes y miércoles' };

    // Cada combo: pasteles del sabor que elija el cliente + una bebida. El
    // pastel se cobra a su precio fijo del día y la bebida a `drinkBs`, así
    // que el combo suma `priceBs` en un día normal (en días de promo, menos).
    // `category`: de dónde salen los pasteles (por defecto 'pastelitos').
    // `pastelBs`: precio fijo de cada pastel dentro del combo; con él el combo
    // cuesta siempre `priceBs`, todos los días y sin la promo.
    // `productId`: el combo lleva siempre ese producto, sin elegir sabores
    // (un clic y va a la cuenta).
    const COMBOS = [
        { id: 'clasico', name: 'Combo Clásico', pasteles: 1, drink: 'Malta Retornable', drinkBs: 800, priceBs: 3000 },
        { id: 'mananero', name: 'Combo Mañanero', pasteles: 1, drink: 'Café negro', drinkBs: 500, priceBs: 2700 },
        { id: 'pana', name: 'Combo Pana', pasteles: 2, drink: 'Malta Retornable', drinkBs: 600, priceBs: 5000 },
        { id: 'mini', name: 'Combo Mini', pasteles: 6, category: 'minis', productId: 'pastelito_mini', unit: 'minis', pastelBs: 750, drink: 'Coca-Cola desechable 355ml', drinkBs: 900, priceBs: 5400 }
    ];

    // Consumo del personal: el pastel al costo exacto (products.cost, en Bs),
    // sin IVA ni recargo. La venta lleva " · Consumo personal" en el nombre
    // para que reportes, cierre y desglose de IVA la separen de las ventas.
    const STAFF = { category: 'pastelitos', label: 'Consumo personal' };

    // Delivery: lo que cobra el motorizado, monto libre en $ que pone la caja
    // (2, 2.5, 3, 3.5...). Va FUERA de IVA y de la factura talonario: no
    // entra en la base imponible ni se desglosa IVA sobre él. En la base es
    // una fila de `sales` con product_id 'delivery' (no es un producto, no
    // toca vitrina ni products.price). `maxUsd`: tope contra un dedo de más.
    const DELIVERY = { productId: 'delivery', name: 'Delivery', label: 'Delivery (fuera de IVA)', quickUsd: [2, 2.5, 3, 3.5], maxUsd: 50 };

    // Producto extra: algo que no está en el sistema (un jugo o una bebida que
    // se compra en el local de al lado para el cliente). La caja pone nombre,
    // precio (en Bs o $), cantidad y, si quiere, lo que le costó. Es venta del
    // local: lleva IVA incluido y va en la factura talonario como cualquier
    // producto. En la base es una fila de `sales` por unidad con product_id
    // 'extra' y el nombre escrito; no toca vitrina, stock ni products.price.
    // El costo (si se puso) queda en cost_at_sale para Rentabilidad.
    const EXTRA = { productId: 'extra', label: 'Productos extra', maxNameLen: 40, maxUsd: 50, maxBs: 50000, maxQty: 50 };

    // Categorías que ya no se venden (dulces desde el 27/10/2026, empanadas
    // desde el 31/10/2026, minis y tostones desde el 03/11/2026): no salen en la Vitrina, la cocina, las alertas de
    // stock ni el menú web. Los productos
    // y sus ventas viejas quedan en la base, así que cierres e informes siguen
    // sumando igual. `keepInPos`: productos de esa categoría que la caja sigue
    // cobrando (por ellos la pestaña sigue en la Vitrina de la caja, pero no en
    // el menú web). Porción de Tres Leches desde el 15/11/2026, Bs 4.100 fijo,
    // y Porción de Torta desde el 16/11/2026, Bs 1.000 fijo (products.price_bs). Para volver a vender la categoría, sacarla de `categories`.
    const HIDDEN = { categories: ['dulces', 'empanadas', 'minis'], keepInPos: ['caja_chica', 'caja_grande', 'porcion_tres_leches', 'porcion_de_torta'],
        // Combos ocultos desde el 03/11/2026 (se estudian otras opciones): no salen en
        // la barra de la caja ni en el menú web. COMBOS y las ventas viejas quedan
        // intactos. Para volver a ofrecerlos, poner `combos: false`.
        combos: true };

    // Pedido habitual de clientes fijos: un toque en la Vitrina pone sus
    // pasteles (elige los sabores del día) y su bebida en la cuenta, cada uno
    // a su precio NORMAL de venta suelta (no es combo, no cambia precios), y
    // deja el nombre y la cédula/RIF listos para cobrar.
    // `drinkId`: products.id de la bebida.
    const HABITUALES = [
        { id: 'maploca', name: 'Maploca', rif: 'J-000244995', pasteles: 3, drinkId: 'malta' }
    ];

    // Papelón con limón desde el 19/11/2026: se cobra a Bs 1.200 fijo
    // (products.price_bs, sin variar con la tasa) y va FUERA de IVA: no entra
    // en la base imponible ni en la factura talonario, igual que el delivery.
    // A diferencia del delivery es un producto normal: descuenta vitrina,
    // cuenta como bebida en cierre, PDF y Rentabilidad.
    // `since`: las ventas anteriores (cobradas con IVA incluido) no cambian en
    // los reportes viejos; desde el 20/11/2026 (00:00 Caracas) van sin IVA.
    const IVA_EXEMPT = { productIds: ['papelon_con_limon'], label: 'fuera de IVA', since: '2026-11-20T04:00:00Z' };

    // Productos que la caja muestra de primeros en su pestaña (el resto sigue
    // en orden alfabético). El papelón va arriba del Agua de Manzana.
    const POS_FIRST = ['papelon_con_limon'];

    const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

    /** Día de la semana en Caracas (0 = domingo), sin importar la zona del dispositivo. */
    function caracasWeekday(date) {
        const d = date || new Date();
        try {
            const wd = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Caracas', weekday: 'short' }).format(d);
            if (wd in WEEKDAYS) return WEEKDAYS[wd];
        } catch (e) { /* Intl sin zonas horarias: cae a UTC-4 fijo */ }
        return new Date(d.getTime() - 4 * 3600 * 1000).getUTCDay();
    }

    function isPromoDay(date) {
        return PROMO.days.includes(caracasWeekday(date));
    }

    /** Precio fijo en Bs del producto suelto (products.price_bs), o 0 si no tiene. Sin promo. */
    function fixedBsPrice(product) {
        const bs = parseFloat(product && product.price_bs);
        return bs > 0 ? bs : 0;
    }

    /** Categoría de la que salen los pasteles del combo. */
    function comboCategory(combo) {
        return (combo && combo.category) || 'pastelitos';
    }

    /** Productos que pueden ir en el combo: el fijo (`productId`) o los de su categoría. */
    function comboProducts(combo, products) {
        return (products || []).filter(p => combo && combo.productId
            ? p.id === combo.productId
            : p.category === comboCategory(combo));
    }

    /** Precio en Bs del pastel dentro de un combo hoy: con la promo si toca, o 0. */
    function comboPastelBsPrice(product, date, combo) {
        if (combo && combo.pastelBs > 0) return combo.pastelBs;
        const bs = fixedBsPrice(product);
        if (!(bs > 0)) return 0;
        if (product.category === PROMO.category && isPromoDay(date) && PROMO.priceBs < bs) return PROMO.priceBs;
        return bs;
    }

    /** Busca la bebida del combo por nombre, sin importar mayúsculas ni tildes. */
    function norm(s) {
        return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
    }
    function matchesName(name, search) {
        const text = norm(name);
        return norm(search).split(/\s+/).every(word => text.includes(word));
    }

    function comboPreview(combo, products, date = new Date()) {
        const choices = comboProducts(combo, products);
        const prices = choices.map(p => comboPastelBsPrice(p, date, combo));
        const promo = !combo.pastelBs && choices.some((p, i) => prices[i] > 0 && prices[i] < fixedBsPrice(p));
        if (!prices.length || prices.includes(0)) return { promo };
        const totals = prices.map(price => price * combo.pasteles + combo.drinkBs);
        return { promo, min: Math.min(...totals), max: Math.max(...totals) };
    }

    function findDrink(combo, products) {
        return (products || []).find(p => norm(p.name) === norm(combo.drink)) || null;
    }

    /** Precio del combo en Bs hoy: pasteles al precio de combo del día + bebida. */
    function comboBsToday(combo, pastelProduct, date) {
        const pastelBs = comboPastelBsPrice(pastelProduct, date, combo) || 0;
        return pastelBs * combo.pasteles + combo.drinkBs;
    }

    /** Precio en Bs para el personal: el costo, o 0 si el producto no aplica o no tiene costo. */
    function staffBsPrice(product) {
        const cost = parseFloat(product && product.cost);
        if (!(cost > 0) || product.category !== STAFF.category) return 0;
        return Math.round(cost * 100) / 100;
    }

    /** Combos que se ofrecen hoy (ninguno mientras HIDDEN.combos sea true). */
    function visibleCombos() {
        return HIDDEN.combos ? [] : COMBOS;
    }

    /** ¿La categoría está oculta? (el menú web la oculta entera) */
    function isHiddenCategory(category) {
        return HIDDEN.categories.includes(category);
    }

    /**
     * ¿El producto ya no se vende en la caja? Dos formas de ocultarlo:
     * - products.hidden = true: Gustavo lo oculta él mismo desde "Editar
     *   producto" (migración 057, desde el 09/12/2026). Manda sobre keepInPos.
     * - su categoría está en HIDDEN.categories (y no está en keepInPos).
     * Ocultar no borra nada: el producto y sus ventas viejas siguen en la base.
     */
    function isHiddenFromSale(product) {
        if (!product) return false;
        if (product.hidden === true) return true;
        return isHiddenCategory(product.category) && !HIDDEN.keepInPos.includes(product.id);
    }

    /** ¿Lo oculta el menú web? (su categoría entera, o él mismo con products.hidden) */
    function isHiddenOnWeb(product) {
        return !!product && (product.hidden === true || isHiddenCategory(product.category));
    }

    /** ¿Esta venta (por su nombre) es consumo del personal? */
    function isStaffSale(sale) {
        const name = typeof sale === 'string' ? sale : (sale && sale.name);
        return String(name || '').includes(` · ${STAFF.label}`);
    }

    /** ¿Esta venta (o línea de cuenta, o su nombre) es el cargo de delivery? */
    function isDeliverySale(sale) {
        if (sale && typeof sale === 'object') {
            const id = sale.productId || sale.product_id;
            if (id) return id === DELIVERY.productId;
        }
        const name = typeof sale === 'string' ? sale : (sale && sale.name);
        return new RegExp(`^${DELIVERY.name}(\\s*\\[|\\s*$)`).test(String(name || '').trim());
    }

    /** Monto de delivery escrito por la caja ("2,5", "$3", "3.50") en $, o null si no sirve. 0 = quitarlo. */
    function parseDeliveryUsd(text) {
        const clean = String(text == null ? '' : text).replace(/[$\s]/g, '').replace(',', '.');
        if (clean === '') return 0;
        if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
        const n = Math.round(parseFloat(clean) * 100) / 100;
        if (!(n >= 0) || n > DELIVERY.maxUsd) return null;
        return n;
    }

    /** Parte de una cuenta (líneas con price y quantity) que es delivery, en $. */
    function deliveryUsdOf(items) {
        return (items || []).reduce((sum, it) => sum + (isDeliverySale(it) ? (parseFloat(it.price) || 0) * (it.quantity || 1) : 0), 0);
    }

    /** ¿Esta venta (o línea de cuenta) es un producto extra (comprado afuera)? */
    function isExtraSale(sale) {
        if (!sale || typeof sale !== 'object') return false;
        return (sale.productId || sale.product_id) === EXTRA.productId;
    }

    /**
     * Nombre de un producto extra tal como lo escribe la caja, limpio: sin
     * corchetes ni paréntesis (el nombre de la venta lleva "[cliente]" y
     * "(Pagado - ...)") ni el "·" de combos/personal. '' si no sirve.
     */
    function cleanExtraName(text) {
        return String(text == null ? '' : text)
            .replace(/[[\](){}·<>]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, EXTRA.maxNameLen)
            .trim();
    }

    /** Monto escrito ("1.500", "1500,50", "$2,5") como número, o null si no sirve. 0 = vacío. */
    function parseAmount(text, currency) {
        let clean = String(text == null ? '' : text).replace(/[$\s]|bs\.?/gi, '');
        if (clean === '') return 0;
        if (currency === 'bs') {
            // En Bs se escribe "1.500" o "1.500,50": el punto es de miles.
            if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(clean)) clean = clean.replace(/\./g, '');
        }
        clean = clean.replace(',', '.');
        if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
        const n = Math.round(parseFloat(clean) * 100) / 100;
        const max = currency === 'bs' ? EXTRA.maxBs : EXTRA.maxUsd;
        if (!(n >= 0) || n > max) return null;
        return n;
    }

    /** Parte de una cuenta (líneas con price y quantity) que es producto extra, en $. */
    function extraUsdOf(items) {
        return (items || []).reduce((sum, it) => sum + (isExtraSale(it) ? (parseFloat(it.price) || 0) * (it.quantity || 1) : 0), 0);
    }

    /** ¿Esta venta (o línea de cuenta) es de un producto fuera de IVA (tax_exempt o papelón)? */
    function isIvaExemptSale(sale, catalog) {
        if (!sale || typeof sale !== 'object') return false;
        if (sale.tax_exempt === true || sale.taxExempt === true) return true;
        const id = sale.productId || sale.product_id;
        if (!id) return false;
        const list = Array.isArray(catalog) ? catalog : (Array.isArray(root.products) ? root.products : null);
        if (list) {
            const prod = list.find(p => p && p.id === id);
            if (prod && prod.tax_exempt === true) return true;
        }
        if (!IVA_EXEMPT.productIds.includes(id)) return false;
        const ts = sale.timestamp ? new Date(sale.timestamp).getTime() : NaN;
        return isNaN(ts) || ts >= new Date(IVA_EXEMPT.since).getTime();
    }

    /** Parte de una cuenta (líneas con price y quantity) que va fuera de IVA por producto, en $. */
    function ivaExemptUsdOf(items) {
        return (items || []).reduce((sum, it) => sum + (isIvaExemptSale(it) ? (parseFloat(it.price) || 0) * (it.quantity || 1) : 0), 0);
    }

    /** Los productos en el orden de la caja: primero los de POS_FIRST, el resto como venía. */
    function posOrder(products) {
        const list = (products || []).slice();
        const rank = (p) => { const i = POS_FIRST.indexOf(p && p.id); return i < 0 ? POS_FIRST.length : i; };
        return list.map((p, i) => [p, i]).sort((a, b) => (rank(a[0]) - rank(b[0])) || (a[1] - b[1])).map(x => x[0]);
    }

    // Descuentos y cortesías registrados desde caja (migración 076).
    const DISCOUNT = { productId: 'descuento', label: 'Descuento', maxUsd: 500 };

    function isDiscountSale(sale) {
        if (!sale || typeof sale !== 'object') return false;
        return (sale.productId || sale.product_id) === DISCOUNT.productId;
    }

    function discountUsdOf(items) {
        return (items || []).reduce((sum, it) => (
            isDiscountSale(it) ? sum + Math.abs(parseFloat(it.price) || 0) * (it.quantity || 1) : sum
        ), 0);
    }

    function formatDiscountName(kind, reason) {
        const prefix = kind === 'cortesia' ? 'Cortesía' : 'Descuento';
        const cleanReason = String(reason || '').replace(/[[\]]/g, '').trim().slice(0, 80);
        return cleanReason ? `${prefix}: ${cleanReason}` : prefix;
    }

    root.Combos = { PROMO, matchesName, comboPreview, IVA_EXEMPT, POS_FIRST, isIvaExemptSale, ivaExemptUsdOf, posOrder, COMBOS, HABITUALES, STAFF, DELIVERY, EXTRA, DISCOUNT, isDiscountSale, discountUsdOf, formatDiscountName, isExtraSale, cleanExtraName, parseAmount, extraUsdOf, isDeliverySale, parseDeliveryUsd, deliveryUsdOf, caracasWeekday, isPromoDay, fixedBsPrice, comboCategory, comboProducts, comboPastelBsPrice, findDrink, comboBsToday, staffBsPrice, isStaffSale, HIDDEN, visibleCombos, isHiddenCategory, isHiddenFromSale, isHiddenOnWeb };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.Combos;
})(typeof window !== 'undefined' ? window : globalThis);

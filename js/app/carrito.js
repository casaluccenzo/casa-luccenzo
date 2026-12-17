// Carrito de la caja: combos, comida del personal, delivery, extras, cantidades y cobro.
//
// Antes formaba parte de js/app.js. Script clásico (no módulo ES): comparte el
// ámbito global con los demás archivos de js/app/ y js/ui/, así que el orden de
// carga importa. Ese orden vive en sistema/index.html (y se repite en sw.js y
// js/app/index.js; tests/script-order.test.js comprueba que coincidan).

// Las cuentas en preparación pertenecen a esta caja (navegador/dispositivo).
// El stock sigue reservado por los movimientos sale/sale_return existentes:
// cambiar de pestaña o restaurar el carrito NO vuelve a descontarlo.
const OPEN_SALES_KEY = 'casa_lucenzo_open_sales_v1';
let openSales = [];
let activeOpenSaleId = null;
let nextOpenSaleNumber = 1;
let openSaleBusy = false;
let pendingOpenSaleMovements = [];
let openSaleMovementFlush = null;

function newOpenSale(clientName = '', fromClients = false) {
    return {
        id: crypto.randomUUID ? crypto.randomUUID() : 'venta_' + Date.now() + '_' + Math.random().toString(36).slice(2),
        number: nextOpenSaleNumber++, clientName, fromClients, items: [],
        editingTimestamp: null, editingSales: null
    };
}

function activeOpenSale() {
    return openSales.find(s => s.id === activeOpenSaleId);
}

function openSaleLabel(sale) {
    return sale.clientName || 'Venta #' + sale.number;
}

function selectOpenSale(sale) {
    activeOpenSaleId = sale.id;
    currentCart = sale.items;
}

function saveOpenSales() {
    const active = activeOpenSale();
    if (!active) return false;
    active.items = currentCart;
    try {
        localStorage.setItem(OPEN_SALES_KEY, JSON.stringify({
            sales: openSales, activeId: activeOpenSaleId, nextNumber: nextOpenSaleNumber,
            movements: pendingOpenSaleMovements
        }));
        return true;
    } catch (error) {
        console.error('No se pudieron guardar las cuentas abiertas', error);
        window.UIManager.showToast('No se guardaron las cuentas en este equipo. No recargues la página; revisa el almacenamiento.', 'fa-solid fa-triangle-exclamation', 8000);
        return false;
    }
}

function restoreOpenSales() {
    try {
        const stored = JSON.parse(localStorage.getItem(OPEN_SALES_KEY) || 'null');
        if (stored && Array.isArray(stored.sales) && stored.sales.length
            && stored.sales.every(s => s && typeof s.id === 'string' && Number.isSafeInteger(s.number) && Array.isArray(s.items))) {
            openSales = stored.sales;
            pendingOpenSaleMovements = Array.isArray(stored.movements) ? stored.movements : [];
            nextOpenSaleNumber = Math.max(Number(stored.nextNumber) || 1, ...openSales.map(s => s.number + 1));
            selectOpenSale(openSales.find(s => s.id === stored.activeId) || openSales[0]);
            return;
        }
    } catch (e) { console.error('No se pudieron recuperar las cuentas abiertas', e); }

    // Migración de la cuenta única anterior sin generar movimientos de stock.
    let legacy = [];
    let oldSales = null;
    try {
        legacy = JSON.parse(localStorage.getItem('casa_lucenzo_current_cart') || '[]');
        oldSales = JSON.parse(sessionStorage.getItem('casa_lucenzo_editing_sales') || 'null');
    } catch (e) { console.error('No se pudo recuperar el carrito anterior', e); }
    const legacyName = sessionStorage.getItem('casa_lucenzo_editing_client_name') || '';
    const first = newOpenSale(legacyName, !!legacyName);
    first.items = Array.isArray(legacy) ? legacy : [];
    first.editingTimestamp = sessionStorage.getItem('casa_lucenzo_editing_timestamp');
    first.editingSales = Array.isArray(oldSales) ? oldSales : null;
    openSales = [first];
    selectOpenSale(first);
    if (saveOpenSales()) {
        localStorage.removeItem('casa_lucenzo_current_cart');
        sessionStorage.removeItem('casa_lucenzo_editing_client_name');
        sessionStorage.removeItem('casa_lucenzo_editing_timestamp');
        sessionStorage.removeItem('casa_lucenzo_editing_sales');
    }
}

function cartOperationLocked() {
    return openSaleBusy || handleCheckoutCart._inProgress
        || (typeof closeDayAndResetLogs === 'function' && closeDayAndResetLogs._inProgress);
}

function repaintOpenSale() {
    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
}

function switchOpenSale(id) {
    if (cartOperationLocked() || id === activeOpenSaleId) return false;
    const sale = openSales.find(s => s.id === id);
    if (!sale || !saveOpenSales()) return false;
    selectOpenSale(sale);
    saveOpenSales();
    repaintOpenSale();
    return true;
}

function startOpenSale(clientName = '', fromClients = false) {
    if (cartOperationLocked() || !saveOpenSales()) return false;
    const active = activeOpenSale();
    // Reutilizar la cuenta vacía sin nombre evita acumular pestañas inútiles.
    if (active && !currentCart.length && !active.clientName && !active.editingTimestamp) {
        active.clientName = clientName;
        active.fromClients = fromClients;
    } else {
        const sale = newOpenSale(clientName, fromClients);
        openSales.push(sale);
        selectOpenSale(sale);
    }
    saveOpenSales();
    repaintOpenSale();
    return true;
}

function renameOpenSale() {
    if (cartOperationLocked()) return;
    const sale = activeOpenSale();
    if (!sale) return;
    const name = prompt('Nombre o referencia de la cuenta (opcional):', sale.clientName || '');
    if (name === null) return;
    // Los corchetes delimitan el cliente en el formato histórico de sales.name.
    sale.clientName = name.replace(/[[\]\r\n]/g, ' ').trim().slice(0, 80);
    saveOpenSales();
    repaintOpenSale();
}

function finishOpenSale() {
    const index = openSales.findIndex(s => s.id === activeOpenSaleId);
    if (index !== -1) openSales.splice(index, 1);
    if (!openSales.length) openSales.push(newOpenSale());
    selectOpenSale(openSales[Math.min(Math.max(index, 0), openSales.length - 1)]);
    saveOpenSales();
}

// Persistir también los movimientos pendientes de estas cuentas. El mismo id
// se reintenta si se corta internet después de que Postgres recibió el INSERT.
function queueOpenSaleMovement(product, delta, type) {
    if (!delta) return;
    const api = window.SupabaseManager;
    if (!api.isConfigured() || api.isTestEnvironment?.() || !api.getClient) {
        recordStockMovement(product, delta, type, activeOpenSaleId);
        return;
    }
    pendingOpenSaleMovements.push({
        id: crypto.randomUUID ? crypto.randomUUID() : 'sm_' + Date.now() + '_' + Math.random().toString(36).slice(2),
        productId: product.id, delta, type, sourceUuid: activeOpenSaleId,
        deviceId: myDeviceId, createdAt: new Date().toISOString(),
        stockAfter: product.stock
    });
}

function commitOpenSaleChanges() {
    if (saveOpenSales()) void flushOpenSaleMovements();
}

// Reutiliza el cliente Supabase autenticado del POS, sin cambiar credenciales
// o permisos. La resolución de conflictos ignora duplicados (append-only).
// Devuelve 'ok', 'offline' (sin red: se reintenta igual) o 'rejected' (el
// servidor respondió con un error: cuenta como intento fallido).
async function sendOpenSaleMovement(api, move) {
    const db = api.getClient?.();
    if (!db) return 'offline';
    try {
        const { error } = await db.from('stock_movements').upsert({
            id: move.id, product_id: move.productId, delta: move.delta, type: move.type,
            source_uuid: move.sourceUuid, device_id: move.deviceId, created_at: move.createdAt
        }, { onConflict: 'id', ignoreDuplicates: true });
        if (error) throw error;
        return 'ok';
    } catch (error) {
        console.warn('Movimiento pendiente de inventario; se reintentará', error);
        const message = String(error?.message || error || '');
        const isNetwork = navigator.onLine === false || /fetch|network|timeout|abort/i.test(message);
        move.lastError = message.slice(0, 160) || 'Error desconocido';
        if (isNetwork) return 'offline';
        move.attempts = (move.attempts || 0) + 1;
        return 'rejected';
    }
}

// Un movimiento que el servidor rechaza siempre (producto borrado, permiso,
// dato inválido) no puede trabar la cola ni el cierre: tras estos intentos se
// aparta a un registro local, se anota en la actividad y la cola sigue.
const OPEN_SALE_MOVEMENT_MAX_REJECTIONS = 5;
const OPEN_SALE_DISCARDED_KEY = 'casa_lucenzo_open_sales_discarded_movements';

function setAsideOpenSaleMovements(moves, reason) {
    if (!moves.length) return;
    try {
        const prev = JSON.parse(localStorage.getItem(OPEN_SALE_DISCARDED_KEY) || '[]');
        const kept = (Array.isArray(prev) ? prev : []).concat(moves.map(m => ({ ...m, discardedAt: new Date().toISOString(), reason })));
        localStorage.setItem(OPEN_SALE_DISCARDED_KEY, JSON.stringify(kept.slice(-200)));
    } catch (e) { console.error('No se pudo guardar el registro de movimientos apartados', e); }
    const ids = new Set(moves.map(m => m.id));
    pendingOpenSaleMovements = pendingOpenSaleMovements.filter(m => !ids.has(m.id));
    const detail = moves.map(m => {
        const p = typeof products !== 'undefined' && products.find(x => x.id === m.productId);
        return (p ? p.name : m.productId) + ' ' + (m.delta > 0 ? '+' : '') + m.delta;
    }).join(', ');
    if (typeof logActivity === 'function') {
        logActivity('Inventario sin sincronizar', moves.length + ' movimiento(s) de stock apartados (' + reason + '): ' + detail + '. Revisa esa vitrina.');
    }
    saveOpenSales();
}

async function flushOpenSaleMovements() {
    const api = window.SupabaseManager;
    if (openSaleMovementFlush) return openSaleMovementFlush;
    if (!pendingOpenSaleMovements.length || !api.isConfigured() || api.isTestEnvironment?.() || navigator.onLine === false) {
        return pendingOpenSaleMovements.length;
    }
    openSaleMovementFlush = (async () => {
        // Se recorre toda la cola: un movimiento fallido ya no frena a los demás.
        for (const move of [...pendingOpenSaleMovements]) {
            const result = await sendOpenSaleMovement(api, move);
            if (result === 'offline') break;
            if (result === 'ok') {
                pendingOpenSaleMovements = pendingOpenSaleMovements.filter(m => m.id !== move.id);
            }
            if (!saveOpenSales()) break;
        }
        const poisoned = pendingOpenSaleMovements.filter(m => (m.attempts || 0) >= OPEN_SALE_MOVEMENT_MAX_REJECTIONS);
        if (poisoned.length) {
            setAsideOpenSaleMovements(poisoned, 'el servidor los rechazó ' + OPEN_SALE_MOVEMENT_MAX_REJECTIONS + ' veces: ' + (poisoned[0].lastError || ''));
            window.UIManager.showToast('Hay ' + poisoned.length + ' movimiento(s) de stock que el servidor no aceptó. Se apartaron para no trabar la caja; revisa esa vitrina.', 'fa-solid fa-triangle-exclamation', 8000);
        }
        return pendingOpenSaleMovements.length;
    })();
    try {
        return await openSaleMovementFlush;
    } finally {
        openSaleMovementFlush = null;
        if (typeof renderOpenSalesBar === 'function') renderOpenSalesBar();
    }
}

/**
 * Salida manual para el cierre: si quedan movimientos sin enviar (sin
 * internet o servidor caído), se pregunta si cerrar igual. Si se acepta, se
 * apartan al registro local y se anotan en la actividad.
 * @returns {boolean} true si se puede seguir con el cierre
 */
function resolvePendingOpenSaleMovementsForClose() {
    const pending = pendingOpenSaleMovements.length;
    if (!pending) return true;
    const lastError = pendingOpenSaleMovements.find(m => m.lastError)?.lastError;
    const ok = confirm('Hay ' + pending + ' movimiento(s) de inventario que no llegaron al servidor'
        + (lastError ? ' (último error: ' + lastError + ')' : ' (sin conexión)') + '.\n\n'
        + 'Si cierras igual, se apartan y el stock de esos productos puede quedar desfasado en las otras cajas: revísalo con "Cargar pasteles".\n\n'
        + '¿Cerrar la jornada de todas formas?');
    if (!ok) return false;
    setAsideOpenSaleMovements([...pendingOpenSaleMovements], 'cierre de jornada sin poder enviarlos');
    return true;
}

// Solo las cuentas con productos o correcciones pendientes impiden cerrar.
function pendingOpenSales() {
    return openSales.filter(s => s.items.length || s.editingTimestamp);
}

function warnPendingOpenSales() {
    const pending = pendingOpenSales();
    if (!pending.length) return false;
    const labels = pending.slice(0, 4).map(openSaleLabel).join(', ');
    window.UIManager.showToast('Hay ' + pending.length + ' cuenta(s) sin terminar: ' + labels + (pending.length > 4 ? '…' : '') + '. Cóbralas o cancélalas antes del cierre.', 'fa-solid fa-triangle-exclamation', 8000);
    return true;
}

// Mantiene la política histórica de permitir corregir una vitrina desfasada,
// pero no permite asignar a otro pedido las unidades ya reservadas en esta caja.
function availableOpenSaleStock(product) {
    const pending = pendingOpenSaleMovements.filter(m => m.productId === product.id).at(-1);
    return pending ? Math.min(product.stock, pending.stockAfter) : product.stock;
}

function canReserveForOpenSale(product, quantity) {
    const available = availableOpenSaleStock(product);
    if (quantity <= Math.max(0, Number(available) || 0)) return true;
    const reservedElsewhere = openSales.some(s => s.id !== activeOpenSaleId
        && s.items.some(i => i.productId === product.id && i.quantity > 0));
    if (!reservedElsewhere) return true;
    window.UIManager.showToast('No quedan unidades disponibles de ' + product.name + ': otra cuenta abierta tiene unidades reservadas.', 'fa-solid fa-triangle-exclamation');
    return false;
}

/**
 * Adds one combo to the active cart: one line per pastel flavor at its fixed
 * price of the day plus the drink at the combo's price, each tagged with the
 * combo so the cart keeps them apart from loose items. Stock is taken from
 * every product, the same way a loose sale does.
 * @param {string} comboId Combos.COMBOS[].id
 * @param {string[]} flavorIds One pastelito product id per pastel in the combo
 */
function addComboToCart(comboId, flavorIds) {
    if (cartOperationLocked()) return;
    const combo = Combos && Combos.COMBOS.find(c => c.id === comboId);
    if (!combo) return;
    const drink = Combos.findDrink(combo, products);
    if (!drink) {
        window.UIManager.showToast(`⚠️ No encuentro "${combo.drink}" en los productos. Revisa el nombre en Configuración.`, "fa-solid fa-triangle-exclamation");
        return;
    }
    if (!(bcvRate > 0)) {
        window.UIManager.showToast("⚠️ Falta la tasa BCV del día para cobrar el combo en Bs.", "fa-solid fa-triangle-exclamation");
        return;
    }
    const pasteles = flavorIds.map(id => products.find(p => p.id === id)).filter(Boolean);
    if (pasteles.length !== combo.pasteles) return;

    triggerHaptic(15);
    // Inside a combo the pastel takes the weekday promo; loose ones never do.
    const lines = pasteles.map(p => ({ product: p, price: bsToUsd(Combos.comboPastelBsPrice(p, undefined, combo), bcvRate) || saleUsdPrice(p, bcvRate) }));
    lines.push({ product: drink, price: bsToUsd(combo.drinkBs, bcvRate) });

    const quantities = new Map();
    lines.forEach(({ product }) => quantities.set(product, (quantities.get(product) || 0) + 1));
    if ([...quantities].some(([product, quantity]) => !canReserveForOpenSale(product, quantity))) return;

    lines.forEach(({ product, price }) => {
        const key = `${product.id}|${combo.id}`;
        const cartItem = currentCart.find(item => cartKeyOf(item) === key);
        if (cartItem) {
            cartItem.quantity++;
        } else {
            currentCart.push({
                productId: product.id,
                name: `${product.name} · ${combo.name}`,
                price,
                quantity: 1,
                combo: combo.id
            });
        }
        const before = availableOpenSaleStock(product);
        product.stock = before - 1;
        queueOpenSaleMovement(product, product.stock - before, 'sale');
        warnIfOversold(product);
    });
    window.StorageManager.saveProducts(products);
    commitOpenSaleChanges();

    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
    window.UIManager.showToast(`🥟 ${combo.name} agregado a la cuenta.`, "fa-solid fa-circle-check");
}
window.addComboToCart = addComboToCart;

/**
 * Adds one pastel for the staff to the active cart, at cost with no IVA (see
 * Combos.staffBsPrice). It keeps its own cart line ("Pollo · Consumo
 * personal", combo 'personal') so it never merges with a regular sale, and
 * takes stock like any other sale so the vitrina and the cierre still add up.
 * @param {string} productId Pastelito product id
 */
function addStaffMealToCart(productId) {
    if (cartOperationLocked()) return;
    const product = products.find(p => p.id === productId);
    if (!product || !Combos) return;
    const bs = Combos.staffBsPrice(product);
    if (!(bs > 0)) {
        window.UIManager.showToast(`⚠️ "${product.name}" no tiene costo cargado. Ponlo en Editar producto → Costo Bs.`, "fa-solid fa-triangle-exclamation");
        return;
    }
    if (!(bcvRate > 0)) {
        window.UIManager.showToast("⚠️ Falta la tasa BCV del día para cobrar en Bs.", "fa-solid fa-triangle-exclamation");
        return;
    }

    triggerHaptic(15);
    if (!canReserveForOpenSale(product, 1)) return;
    const key = `${product.id}|personal`;
    const cartItem = currentCart.find(item => cartKeyOf(item) === key);
    if (cartItem) {
        cartItem.quantity++;
    } else {
        currentCart.push({
            productId: product.id,
            name: `${product.name} · ${Combos.STAFF.label}`,
            price: bsToUsd(bs, bcvRate),
            quantity: 1,
            combo: 'personal'
        });
    }
    const before = availableOpenSaleStock(product);
    product.stock = before - 1;
    queueOpenSaleMovement(product, product.stock - before, 'sale');
    warnIfOversold(product);
    window.StorageManager.saveProducts(products);
    commitOpenSaleChanges();

    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
    window.UIManager.showToast(`👥 ${product.name} para el personal: Bs ${bs.toLocaleString('es-VE')}.`, "fa-solid fa-circle-check");
}
window.addStaffMealToCart = addStaffMealToCart;

/**
 * Pone (o cambia, o quita con 0) el cargo de delivery de la cuenta activa:
 * una sola línea con el monto en $ que cobra el motorizado. No es un producto
 * (no toca la vitrina ni products.price) y va fuera de IVA y de la factura
 * talonario (ver Combos.DELIVERY).
 * @param {number} usd Monto en dólares; 0 lo quita
 */
function setCartDelivery(usd) {
    if (cartOperationLocked()) return;
    if (!Combos) return;
    const D = Combos.DELIVERY;
    const amount = Math.round((parseFloat(usd) || 0) * 100) / 100;
    const idx = currentCart.findIndex(item => Combos.isDeliverySale(item));
    if (!(amount > 0)) {
        if (idx !== -1) currentCart.splice(idx, 1);
    } else if (amount > D.maxUsd) {
        window.UIManager.showToast(`⚠️ El delivery no puede pasar de $${D.maxUsd}.`, "fa-solid fa-triangle-exclamation");
        return;
    } else if (idx !== -1) {
        currentCart[idx].price = amount;
        currentCart[idx].quantity = 1;
    } else {
        currentCart.push({ productId: D.productId, name: D.name, price: amount, quantity: 1, combo: 'delivery' });
    }
    triggerHaptic(15);
    saveOpenSales();
    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.showToast(amount > 0
        ? `🛵 Delivery $${amount.toFixed(2)} agregado (fuera de IVA).`
        : "🛵 Delivery quitado de la cuenta.", "fa-solid fa-motorcycle");
}
window.setCartDelivery = setCartDelivery;

/**
 * Agrega a la cuenta activa un producto extra: algo que no está en el sistema
 * (un jugo o una bebida comprada en el local de al lado). Lleva el nombre y
 * el precio que pone la caja; es venta del local con IVA incluido y va en la
 * factura talonario. No toca la vitrina, el stock ni products.price (ver
 * Combos.EXTRA). Si ya hay una línea con el mismo nombre y precio, suma.
 * @param {{name: string, unitUsd: number, qty: number, costBs?: number}} extra
 */
function addCartExtra({ name, unitUsd, qty, costBs = 0 }) {
    if (cartOperationLocked()) return false;
    if (!Combos) return false;
    const E = Combos.EXTRA;
    const cleanName = Combos.cleanExtraName(name);
    const price = Math.round((parseFloat(unitUsd) || 0) * 1e6) / 1e6;
    const quantity = Math.floor(parseFloat(qty) || 0);
    const cost = Math.round((parseFloat(costBs) || 0) * 100) / 100;
    if (!cleanName) {
        window.UIManager.showToast("⚠️ Escriba el nombre del producto.", "fa-solid fa-triangle-exclamation");
        return false;
    }
    if (!(price > 0) || price > E.maxUsd) {
        window.UIManager.showToast(`⚠️ Revise el precio (hasta $${E.maxUsd} por unidad).`, "fa-solid fa-triangle-exclamation");
        return false;
    }
    if (!(quantity >= 1) || quantity > E.maxQty) {
        window.UIManager.showToast(`⚠️ La cantidad va de 1 a ${E.maxQty}.`, "fa-solid fa-triangle-exclamation");
        return false;
    }
    const same = currentCart.find(item => Combos.isExtraSale(item) && item.name === cleanName && Math.abs(item.price - price) < 1e-6 && (item.costBs || 0) === cost);
    if (same) {
        same.quantity = Math.min(E.maxQty, same.quantity + quantity);
    } else {
        currentCart.push({
            productId: E.productId,
            name: cleanName,
            price,
            quantity,
            costBs: cost,
            combo: `extra-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
        });
    }
    triggerHaptic(15);
    saveOpenSales();
    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.showToast(`🛍️ ${quantity} × ${cleanName} agregado a la cuenta.`, "fa-solid fa-bag-shopping");
    return true;
}
window.addCartExtra = addCartExtra;

/**
 * Heads-up when a sale leaves the vitrina below zero. The sale itself still
 * goes through; the negative count is what tells the cashier a recount is due.
 * @param {Object} product Product just sold
 */
function warnIfOversold(product) {
    if (product.stock >= 0) return;
    window.UIManager.showToast(`⚠️ "${product.name}" quedó en ${product.stock}. Se vendió igual; corrige la vitrina cuando puedas.`, "fa-solid fa-triangle-exclamation");
}

/**
 * Handle stock adjustments, records transactions, triggers vibrations and floating numbers
 * @param {string} id Product identifier
 * @param {number} amount Change amount (+1 or -1)
 * @param {MouseEvent} event Click event to extract coordinates
 */
function adjustStock(id, amount, event) {
    if (cartOperationLocked()) return;
    const product = products.find(p => p.id === id);
    if (!product) return;

    if (amount === -1) {
        if (!canReserveForOpenSale(product, 1)) return;
        // Adding 1 to cart / selling. An empty (or negative) vitrina no longer
        // blocks the sale: the count on screen can lag the shelf, and refusing
        // a real sale is worse than a negative number to fix with a recount.
        // Spawn floating number indicator on tap coordinates
        if (event && event.clientX !== undefined) {
            window.UIManager.spawnFloatingIndicator(event.clientX, event.clientY, `-1`, 'float-minus');
        }

        triggerHaptic(15);

        // Add to active cart
        const cartItem = currentCart.find(item => item.productId === id && !item.combo);
        if (cartItem) {
            cartItem.quantity++;
        } else {
            currentCart.push({
                productId: product.id,
                name: product.name,
                price: saleUsdPrice(product, bcvRate),
                quantity: 1
            });
        }
        const originalStock = availableOpenSaleStock(product);
        product.stock = originalStock - 1;
        window.StorageManager.saveProducts(products);

        queueOpenSaleMovement(product, product.stock - originalStock, 'sale');
        commitOpenSaleChanges();
        warnIfOversold(product);

        // Audio warning if stock falls under threshold
        if (product.stock <= product.min && originalStock > product.min) {
            window.UIManager.showToast(`⚠️ ¡Atención! "${product.name}" se está agotando. Ya se avisó a la cocina.`, "fa-solid fa-bell");
            if (preferences.sound) {
                window.AudioManager.playAlertSound();
            }
            triggerHaptic([50, 60, 50]);
        }

        // Render Cart and Local
        window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
        window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
        if (window.InventoryManager && window.InventoryManager.updateLowStockUI) {
            window.InventoryManager.updateLowStockUI(products, ingredients, currentRole);
        }
    } else if (amount === 1) {
        // Restocking vitrina (standard + button)
        if (event && event.clientX !== undefined) {
            window.UIManager.spawnFloatingIndicator(event.clientX, event.clientY, `+1`, 'float-plus');
        }

        triggerHaptic(15);

        const beforeLoad = product.stock;
        applyStockLoad(product, 1);
        window.StorageManager.saveProducts(products);

        recordStockMovement(product, product.stock - beforeLoad, 'load');

        window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
    }
}

/**
 * Handle manual quantity entry, updating the active cart and adjusting available stock
 * @param {string} id Product identifier
 * @param {number} newQty Target quantity to purchase (from manual input)
 */
function handleCartQtyChange(id, newQty) {
    if (cartOperationLocked()) return;
    const product = products.find(p => p.id === id);
    if (!product) return;

    const cartItem = currentCart.find(item => item.productId === id && !item.combo);
    const q_old = cartItem ? cartItem.quantity : 0;
    
    newQty = Number(newQty);
    if (!Number.isSafeInteger(newQty) || newQty < 0) return;

    const diff = newQty - q_old;
    if (diff === 0) return; // No change
    if (diff > 0 && !canReserveForOpenSale(product, diff)) return;

    triggerHaptic(15);

    const originalStock = availableOpenSaleStock(product);
    product.stock = originalStock - diff;
    window.StorageManager.saveProducts(products);

    queueOpenSaleMovement(product, product.stock - originalStock, diff > 0 ? 'sale' : 'sale_return');
    if (diff > 0) warnIfOversold(product);

    // Update cart items array
    if (newQty === 0) {
        const cartItemIndex = currentCart.findIndex(item => item.productId === id && !item.combo);
        if (cartItemIndex !== -1) {
            currentCart.splice(cartItemIndex, 1);
        }
    } else {
        if (cartItem) {
            cartItem.quantity = newQty;
        } else {
            currentCart.push({
                productId: product.id,
                name: product.name,
                price: saleUsdPrice(product, bcvRate),
                quantity: newQty
            });
        }
    }
    commitOpenSaleChanges();

    // Audio warning if stock falls under threshold
    if (product.stock <= product.min && originalStock > product.min) {
        window.UIManager.showToast(`⚠️ ¡Atención! "${product.name}" se está agotando. Ya se avisó a la cocina.`, "fa-solid fa-bell");
        if (preferences.sound) {
            window.AudioManager.playAlertSound();
        }
        triggerHaptic([50, 60, 50]);
    }

    // Re-render Views
    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
}

/**
 * Increment cart item quantity (taking from vitrina stock)
 */
function handleAddToCart(productId) {
    if (cartOperationLocked()) return;
    // The quick-access bar hands over the product itself.
    if (productId && typeof productId === 'object') productId = productId.id;
    // Producto extra: "+" suma uno a esa línea (no hay vitrina que descontar).
    if (Combos && String(productId).startsWith(`${Combos.EXTRA.productId}|`)) {
        const line = currentCart.find(item => cartKeyOf(item) === productId);
        if (!line || line.quantity >= Combos.EXTRA.maxQty) return;
        triggerHaptic(15);
        line.quantity++;
        saveOpenSales();
        window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
        return;
    }
    // "+" is hidden on combo lines; another combo goes through the combo picker.
    if (String(productId).includes('|')) return;
    const product = products.find(p => p.id === productId);
    if (!product) return;

    triggerHaptic(15);

    if (!canReserveForOpenSale(product, 1)) return;
    const cartItem = currentCart.find(item => item.productId === productId && !item.combo);
    if (cartItem) {
        cartItem.quantity++;
    } else {
        currentCart.push({
            productId: product.id,
            name: product.name,
            price: saleUsdPrice(product, bcvRate),
            quantity: 1
        });
    }
    const beforeAdd = availableOpenSaleStock(product);
    product.stock = beforeAdd - 1;
    window.StorageManager.saveProducts(products);

    queueOpenSaleMovement(product, product.stock - beforeAdd, 'sale');
    commitOpenSaleChanges();
    warnIfOversold(product);

    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
}

/**
 * Decrement cart item quantity (returning to vitrina stock)
 */
function handleRemoveFromCart(cartKey) {
    if (cartOperationLocked()) return;
    const cartItemIndex = currentCart.findIndex(item => cartKeyOf(item) === cartKey);
    if (cartItemIndex === -1) return;

    triggerHaptic(15);

    const cartItem = currentCart[cartItemIndex];
    const product = products.find(p => p.id === cartItem.productId);

    if (product) {
        const beforeRemove = availableOpenSaleStock(product);
        product.stock = beforeRemove + 1;
        window.StorageManager.saveProducts(products);
        queueOpenSaleMovement(product, product.stock - beforeRemove, 'sale_return');
    }

    cartItem.quantity--;
    if (cartItem.quantity <= 0) {
        currentCart.splice(cartItemIndex, 1);
    }
    commitOpenSaleChanges();

    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
}

/**
 * Cierra una pestaña de corrección sin tocar la cuenta original: solo devuelve
 * (o vuelve a descontar) la diferencia entre lo que hay en la pestaña y lo que
 * tenía la cuenta, porque esa cuenta ya descontó su stock al venderse.
 * @param {object} sale Pestaña con editingTimestamp/editingSales
 */
function discardOpenSaleCorrection(sale) {
    const original = new Map();
    (sale.editingSales || []).forEach(s => original.set(s.productId, (original.get(s.productId) || 0) + 1));
    const now = new Map();
    sale.items.forEach(i => now.set(i.productId, (now.get(i.productId) || 0) + i.quantity));
    const ids = new Set([...original.keys(), ...now.keys()]);
    ids.forEach(id => {
        const product = products.find(p => p.id === id);
        if (!product) return; // delivery, extras: no hay vitrina
        const back = (now.get(id) || 0) - (original.get(id) || 0);
        if (!back) return;
        product.stock = availableOpenSaleStock(product) + back;
        queueOpenSaleMovement(product, back, back > 0 ? 'sale_return' : 'sale');
    });
    window.StorageManager.saveProducts(products);
    finishOpenSale();
    void flushOpenSaleMovements();
    repaintOpenSale();
    window.UIManager.showToast('Cambios descartados. La cuenta quedó como estaba.', 'fa-solid fa-rotate-left');
}

/**
 * Empty the current cart, returning all items back to vitrina stock
 */
async function handleClearCart() {
    if (cartOperationLocked()) return;
    const sale = activeOpenSale();
    if (!sale) return;
    // En una pestaña de corrección, "Descartar cambios" deja la cuenta original
    // como estaba (no la anula). Solo si su factura ya se anuló al abrir la
    // corrección no puede quedar igual, y se ofrece anularla completa.
    if (sale.editingTimestamp && !sale.invoiceVoided) {
        if (!confirm('¿Descartar los cambios de "' + openSaleLabel(sale) + '"?\n\nLa cuenta queda como estaba antes de modificarla (NO se anula) y lo que agregaste o quitaste vuelve a la vitrina.')) return;
        discardOpenSaleCorrection(sale);
        return;
    }
    const question = sale.editingTimestamp
        ? '¿ANULAR la cuenta "' + openSaleLabel(sale) + '"?\n\nSu factura ya se anuló al abrir la corrección, así que no puede quedar como estaba. Aceptar anula la cuenta completa y sus productos vuelven a la vitrina.\n\nSi solo quieres corregirla, pulsa Cancelar y cóbrala de nuevo.'
        : '¿Cancelar la cuenta "' + openSaleLabel(sale) + '"? Sus productos volverán a la vitrina. Las demás cuentas no se modificarán.';
    if (!confirm(question)) return;
    openSaleBusy = true;
    try {
        // La corrección de una cuenta ya registrada debe confirmar su anulación
        // antes de liberar stock, para no devolverlo si falla la conexión.
        if (sale.editingTimestamp && window.SupabaseManager.isConfigured()) {
            if (!await window.SupabaseManager.voidSalesByTimestamp(sale.editingTimestamp, 'Cuenta vaciada durante edición')) {
                window.UIManager.showToast('No se confirmó la anulación. La cuenta sigue abierta; vuelve a intentarlo.', 'fa-solid fa-triangle-exclamation');
                return;
            }
        }
        if (sale.editingTimestamp) {
            salesLog = salesLog.filter(s => s.timestamp !== sale.editingTimestamp);
            window.StorageManager.saveSalesLog(salesLog);
        }
        currentCart.forEach(cartItem => {
            const product = products.find(p => p.id === cartItem.productId);
            if (product) {
                product.stock = availableOpenSaleStock(product) + cartItem.quantity;
                queueOpenSaleMovement(product, cartItem.quantity, 'sale_return');
            }
        });
        window.StorageManager.saveProducts(products);
        finishOpenSale();
        void flushOpenSaleMovements();
        repaintOpenSale();
        window.UIManager.renderCashRegister(salesLog, expenses);
        window.UIManager.renderSalesHistory(salesLog, handleUndoSale, handleEditSale);
        window.UIManager.renderClientesView(salesLog, handleUndoSale, handleEditSale, markTransactionAsPaid, products);
        window.UIManager.showToast('Cuenta cancelada.', 'fa-solid fa-trash-can');
    } finally {
        openSaleBusy = false;
    }
}

/**
 * Checkout active cart: ask for client name, record grouped sales log, sync to Supabase, and clear cart
 */
/**
 * COBRAR del modo simple (js/ui/caja.js): la misma cuenta que "Cobrar /
 * Registrar venta": pide nombre y cédula con el buscador de clientes (Gustavo,
 * 09/12: "como antes"), y al crearla abre de una vez "Seleccionar método de
 * pago". Si cierran esa
 * ventana sin cobrar, la cuenta queda en Cuentas Activas como siempre.
 * Al corregir una cuenta (Modificar) va por el camino normal, con su nombre.
 */
function handleQuickCheckout() {
    return handleCheckoutCart({ quick: true });
}

async function handleCheckoutCart(opts) {
    if (currentCart.length === 0 || openSaleBusy || (typeof closeDayAndResetLogs === 'function' && closeDayAndResetLogs._inProgress)) return;
    const draft = activeOpenSale();
    if (!draft || !saveOpenSales()) return;
    // Cuando es el listener de un botón llega el evento del clic, no opciones.
    const quick = !!(opts && opts.quick === true) && !draft.editingTimestamp;

    // A double-tap on "Cobrar" (or a stray duplicate click while the previous
    // checkout is still awaiting Supabase) used to run this whole function
    // twice concurrently. On a "Modificar" edit, both copies delete-then-
    // insert the same account under the same timestamp -- if the second
    // delete lands after the first insert, it wipes the first copy's rows
    // and both copies insert on top, stacking duplicate rows silently
    // (no error, no extra activity log entry). This flag makes a second
    // call while one is already in flight a no-op instead of a second run.
    if (handleCheckoutCart._inProgress) {
        window.UIManager.showToast("⏳ Ya se está procesando esta cuenta, esperá un momento.", "fa-solid fa-hourglass-half");
        return;
    }
    handleCheckoutCart._inProgress = true;
    try {

    triggerHaptic(15);
    const defaultName = draft.clientName || '';
    const cameFromClientes = draft.fromClients;
    // Nombre y cédula en una sola ventana, con buscador de clientes que ya
    // vinieron (js/clientes-frecuentes.js).
    // Al modificar una cuenta el nombre viene como "Nombre - V-123": la cédula va en su casilla.
    const defaultMatch = defaultName.match(/^(.*?)\s+-\s+([VJEGP]-[\d.\-\s]+)$/i);
    const clientData = await window.UIManager.promptClientData(
        defaultMatch ? defaultMatch[1] : defaultName,
        salesLog,
        defaultMatch ? defaultMatch[2].trim() : ''
    );
    if (clientData === null) return; // Cancelled

    const rawName = (clientData.name || '').trim() || openSaleLabel(draft);
    const rawRif = (clientData.rif || '').trim();
    const clientName = rawRif ? `${rawName} - ${rawRif}` : rawName;
    draft.clientName = clientName;
    if (!saveOpenSales()) return;
    
    const editingTimestamp = draft.editingTimestamp;
    const editingSales = draft.editingSales;
    let timestamp = editingTimestamp || new Date().toISOString();
    while (!editingTimestamp && salesLog.some(s => s.timestamp === timestamp)) {
        timestamp = new Date(Date.parse(timestamp) + 1).toISOString();
    }

    // Create sales log items for each cart product (as open active account)
    const newSales = [];
    currentCart.forEach(cartItem => {
        const prod = products.find(p => p.id === cartItem.productId);
        for (let i = 0; i < cartItem.quantity; i++) {
            const saleItem = {
                uuid: crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2) + Date.now().toString(36),
                productId: cartItem.productId,
                name: `${cartItem.name} [${clientName}]`,
                price: cartItem.price || 0,
                // Producto extra: lo que costó afuera (si la caja lo puso).
                // Costo en $ (si lo tiene) se pasa a Bs con la tasa de este cobro.
                cost: prod ? window.AnalyticsManager.productCostBs(prod, bcvRate) : (Combos && Combos.isExtraSale(cartItem) ? (cartItem.costBs || 0) : 0),
                bcvRate, timestamp: timestamp
            };
            newSales.push(saleItem);
        }
    });

    if (editingTimestamp && !editingSales?.length) {
        window.UIManager.showToast('Faltan los datos originales de la cuenta; no se registró otra venta.', 'fa-solid fa-triangle-exclamation');
        return;
    }
    const correcting = !!editingTimestamp;
    if (correcting) {
        if (window.SupabaseManager.isConfigured()) {
            const old = editingSales;
            const { remaining } = await window.SupabaseManager.flushPendingSales();
            if (remaining || !(await window.SupabaseManager.corregirCuenta(editingTimestamp, old, newSales))) {
                window.UIManager.showToast('Corrección sin confirmar. Actualiza la cuenta antes de reintentar.', 'fa-solid fa-triangle-exclamation');
                return;
            }
        }
        salesLog = salesLog.filter(s => s.timestamp !== editingTimestamp);
    }
    salesLog.push(...newSales);
    window.StorageManager.saveSalesLog(salesLog);
    logActivity("Registro Venta", `Venta de ${newSales.length} ítems por $${newSales.reduce((s,x)=>s+x.price, 0).toFixed(2)}. Cliente: ${clientName || 'Sin Nombre'}`);

    // Registrar la venta en la cola persistente antes de retirar el borrador.
    const saveWrite = !correcting && window.SupabaseManager.isConfigured()
        ? window.SupabaseManager.insertSales(newSales)
        : Promise.resolve(true);

    finishOpenSale();

    // Refresh UI views
    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
    window.UIManager.renderCashRegister(salesLog, expenses);
    window.UIManager.renderSalesHistory(salesLog, handleUndoSale, handleEditSale);
    window.UIManager.renderClientesView(salesLog, handleUndoSale, handleEditSale, markTransactionAsPaid, products);

    if (!quick) window.UIManager.showToast(`📝 Cuenta de "${clientName}" creada en Cuentas Activas (Consumiendo).`, "fa-solid fa-user-clock");

    // Return straight to Cuentas Activas when this checkout came from Clientes
    // (editing an existing account, or starting a new one from there) -- avoids
    // having to manually re-click the tab while juggling several accounts.
    if (cameFromClientes) {
        window.UIManager.switchView('clientes');
    }

    // Modo simple: directo a "Seleccionar método de pago" de esta cuenta
    // (el mismo de Cuentas Activas → Registrar Pago). Velocidad (2026-12-09):
    // antes la ventana esperaba a que el servidor confirmara la venta (medio
    // segundo o más con internet lento). La venta ya está en salesLog y en la
    // cola de pendientes, así que la ventana abre ya; markTransactionAsPaid
    // espera esta misma escritura antes de renombrar las filas en el servidor.
    if (quick) {
        rememberPendingSaleWrite(timestamp, saveWrite);
        markTransactionAsPaid(timestamp);
    }

    await saveWrite;

    // Admin stats re-read the stored sales, so they go after the write.
    if (currentRole === 'admin') {
        loadAndRenderAdminStats();
    }

    } finally {
        handleCheckoutCart._inProgress = false;
    }
}


if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', () => {
        restoreOpenSales();
        window.addEventListener('online', () => { void flushOpenSaleMovements(); });
        // Reintentos solo si quedan reservas/devoluciones pendientes.
        setInterval(() => { void flushOpenSaleMovements(); }, 15000);
    });
}

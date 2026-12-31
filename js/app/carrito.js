// @ts-check
// Carrito de la caja: combos, comida del personal, delivery, extras, cantidades y cobro.
//
// Antes formaba parte de js/app.js. Script clásico (no módulo ES): comparte el
// ámbito global con los demás archivos de js/app/ y js/ui/, así que el orden de
// carga importa. Ese orden vive en sistema/index.html (y se repite en sw.js y
// js/app/index.js; tests/script-order.test.js comprueba que coincidan).

/**
 * ¿Hay una cuenta abierta con "Modificar"? Mientras la haya, lo que se guarde
 * REEMPLAZA esa cuenta (cl_correct), no crea una nueva.
 */
function isEditingAccount() {
    return !!(sessionStorage.getItem('casa_lucenzo_editing_timestamp') && sessionStorage.getItem('casa_lucenzo_editing_sales'));
}

/**
 * 31/12/2026: una cuenta en modificación no puede quedar vacía quitando
 * productos. Con el carrito vacío desaparecía el aviso "Modificando cuenta"
 * pero la edición seguía abierta, y la venta del cliente siguiente reemplazaba
 * la cuenta anterior. Devuelve true (y avisa) si hay que impedir el cambio.
 * @param {number} linesAfter Líneas que quedarían en el carrito
 */
function blocksEmptyingEdit(linesAfter) {
    if (linesAfter > 0 || currentCart.length === 0 || !isEditingAccount()) return false;
    window.UIManager.showToast("⚠️ Esta cuenta no puede quedar vacía. Agregue primero el producto nuevo, o toque Cancelar para dejarla como estaba.", "fa-solid fa-triangle-exclamation");
    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    return true;
}

/**
 * 31/12/2026: mientras "Guardar cambios" espera al servidor, lo que se marcara
 * o quitara se perdía: al confirmar, la caja se vacía. Se pide esperar.
 */
let _savingEdit = false;
function blockedWhileSavingEdit() {
    if (!_savingEdit) return false;
    window.UIManager.showToast("⏳ Se están guardando los cambios de la cuenta. Espera un momento y vuelve a marcar.", "fa-solid fa-hourglass-half");
    return true;
}

/**
 * Segundo seguro: si se empieza a marcar con el carrito vacío y quedó una
 * modificación colgada, se suelta (la cuenta vieja queda como estaba) para que
 * lo nuevo sea siempre una venta aparte.
 */
function releaseStaleEdit() {
    if (currentCart.length === 0 && isEditingAccount()) restoreEditedAccount();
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
    if (blockedWhileSavingEdit()) return;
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
    releaseStaleEdit();

    triggerHaptic(15);
    // Inside a combo the pastel takes the weekday promo; loose ones never do.
    const lines = pasteles.map(p => ({ product: p, price: bsToUsd(Combos.comboPastelBsPrice(p, undefined, combo), bcvRate) || saleUsdPrice(p, bcvRate) }));
    lines.push({ product: drink, price: bsToUsd(combo.drinkBs, bcvRate) });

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
        const before = product.stock;
        product.stock = product.stock - 1;
        recordStockMovement(product, product.stock - before, 'sale');
        warnIfOversold(product);
    });
    window.StorageManager.saveProducts(products);
    localStorage.setItem('casa_lucenzo_current_cart', JSON.stringify(currentCart));

    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
    window.UIManager.showToast(`🥟 ${combo.name} agregado a la cuenta.`, "fa-solid fa-circle-check");
}
window.addComboToCart = addComboToCart;

const HABITUAL_CLIENT_KEY = 'casa_lucenzo_habitual_client';

/**
 * Pedido habitual de un cliente fijo (Combos.HABITUALES): los pasteles elegidos
 * y la bebida van a la cuenta igual que tocarlos uno por uno en la vitrina
 * (precio normal de venta suelta, mismo descuento de stock). Guarda el nombre
 * y RIF en sessionStorage para pre-llenar el cobro.
 * @param {string} habitualId
 * @param {string[]} flavorIds
 */
function addHabitualToCart(habitualId, flavorIds) {
    const h = Combos && Array.isArray(Combos.HABITUALES) ? Combos.HABITUALES.find(x => x.id === habitualId) : null;
    if (!h) return;
    const ids = [...(flavorIds || []), h.drinkId];
    if (ids.some(id => !products.some(p => p.id === id))) {
        window.UIManager.showToast(`⚠️ Falta un producto del pedido de ${h.name}. Revisa los productos.`, 'fa-solid fa-triangle-exclamation');
        return;
    }
    ids.forEach(id => adjustStock(id, -1, null));
    sessionStorage.setItem(HABITUAL_CLIENT_KEY, JSON.stringify({ name: h.name, rif: h.rif || '' }));
    window.UIManager.showToast(`⭐ Pedido de ${h.name} en la cuenta. Al cobrar ya sale su nombre${h.rif ? ' y RIF' : ''}.`, 'fa-solid fa-circle-check');
}
window.addHabitualToCart = addHabitualToCart;

/** Nombre y RIF del cliente habitual cuyo pedido está en la cuenta, o null. */
function readHabitualClient() {
    try {
        const v = JSON.parse(sessionStorage.getItem(HABITUAL_CLIENT_KEY) || 'null');
        return v && v.name ? v : null;
    } catch (_) {
        return null;
    }
}

/**
 * Adds one pastel for the staff to the active cart, at cost with no IVA (see
 * Combos.staffBsPrice). It keeps its own cart line ("Pollo · Consumo
 * personal", combo 'personal') so it never merges with a regular sale, and
 * takes stock like any other sale so the vitrina and the cierre still add up.
 * @param {string} productId Pastelito product id
 */
function addStaffMealToCart(productId) {
    if (blockedWhileSavingEdit()) return;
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

    releaseStaleEdit();
    triggerHaptic(15);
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
    const before = product.stock;
    product.stock = product.stock - 1;
    recordStockMovement(product, product.stock - before, 'sale');
    warnIfOversold(product);
    window.StorageManager.saveProducts(products);
    localStorage.setItem('casa_lucenzo_current_cart', JSON.stringify(currentCart));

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
    if (blockedWhileSavingEdit()) return;
    if (!Combos) return;
    const D = Combos.DELIVERY;
    const amount = Math.round((parseFloat(String(usd)) || 0) * 100) / 100;
    const idx = currentCart.findIndex(item => Combos.isDeliverySale(item));
    if (!(amount > 0)) {
        if (idx !== -1 && blocksEmptyingEdit(currentCart.length - 1)) return;
        if (idx !== -1) currentCart.splice(idx, 1);
    } else if (amount > D.maxUsd) {
        window.UIManager.showToast(`⚠️ El delivery no puede pasar de $${D.maxUsd}.`, "fa-solid fa-triangle-exclamation");
        return;
    } else if (idx !== -1) {
        currentCart[idx].price = amount;
        currentCart[idx].quantity = 1;
    } else {
        releaseStaleEdit();
        currentCart.push({ productId: D.productId, name: D.name, price: amount, quantity: 1, combo: 'delivery' });
    }
    triggerHaptic(15);
    localStorage.setItem('casa_lucenzo_current_cart', JSON.stringify(currentCart));
    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.showToast(amount > 0
        ? `🛵 Delivery $${amount.toFixed(2)} agregado (fuera de IVA).`
        : "🛵 Delivery quitado de la cuenta.", "fa-solid fa-motorcycle");
}
window.setCartDelivery = setCartDelivery;

/**
 * Aplica o quita un descuento / cortesía con registro formal (migración 076).
 */
function setCartDiscount({ kind = 'descuento', amountUsd = 0, reason = '', authorizedBy = '' } = {}) {
    if (blockedWhileSavingEdit()) return;
    if (!Combos) return;
    const D = Combos.DISCOUNT;
    const idx = currentCart.findIndex(item => Combos.isDiscountSale(item));
    const subtotal = currentCart.reduce((sum, item) => (
        (Combos.isDeliverySale(item) || Combos.isDiscountSale(item))
            ? sum
            : sum + Math.max(0, parseFloat(item.price) || 0) * (item.quantity || 1)
    ), 0);
    const maxAllowed = Math.min(subtotal, D.maxUsd);
    const rawAmount = Math.round((parseFloat(String(amountUsd)) || 0) * 100) / 100;
    const amount = Math.round(Math.min(rawAmount, maxAllowed) * 100) / 100;
    if (!(amount > 0)) {
        if (idx !== -1 && blocksEmptyingEdit(currentCart.length - 1)) return;
        if (idx !== -1) currentCart.splice(idx, 1);
    } else {
        const cleanKind = kind === 'cortesia' ? 'cortesia' : 'descuento';
        const cleanReason = String(reason || '').trim().slice(0, 200) || (cleanKind === 'cortesia' ? 'Cortesía' : 'Descuento en caja');
        const cleanAuth = String(authorizedBy || '').trim().slice(0, 120) || (currentUser?.name || currentRole || 'Caja');
        const line = {
            productId: D.productId,
            name: Combos.formatDiscountName(cleanKind, cleanReason),
            price: -amount,
            quantity: 1,
            combo: 'descuento',
            discountMeta: { kind: cleanKind, reason: cleanReason, authorizedBy: cleanAuth, amountUsd: amount }
        };
        if (idx !== -1) currentCart[idx] = line;
        else currentCart.push(line);
    }
    triggerHaptic(15);
    localStorage.setItem('casa_lucenzo_current_cart', JSON.stringify(currentCart));
    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.showToast(
        amount > 0 ? `🏷️ ${kind === 'cortesia' ? 'Cortesía' : 'Descuento'} -$${amount.toFixed(2)} aplicado.` : '🏷️ Descuento quitado.',
        'fa-solid fa-tag'
    );
}
window.setCartDiscount = setCartDiscount;

/**
 * Agrega a la cuenta activa un producto extra: algo que no está en el sistema
 * (un jugo o una bebida comprada en el local de al lado). Lleva el nombre y
 * el precio que pone la caja; es venta del local con IVA incluido y va en la
 * factura talonario. No toca la vitrina, el stock ni products.price (ver
 * Combos.EXTRA). Si ya hay una línea con el mismo nombre y precio, suma.
 * @param {{name: string, unitUsd: number, qty: number, costBs?: number}} extra
 */
function addCartExtra({ name, unitUsd, qty, costBs = 0 }) {
    if (blockedWhileSavingEdit()) return false;
    if (!Combos) return false;
    const E = Combos.EXTRA;
    const cleanName = Combos.cleanExtraName(name);
    const price = Math.round((parseFloat(String(unitUsd)) || 0) * 1e6) / 1e6;
    const quantity = Math.floor(parseFloat(String(qty)) || 0);
    const cost = Math.round((parseFloat(String(costBs)) || 0) * 100) / 100;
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
    releaseStaleEdit();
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
    localStorage.setItem('casa_lucenzo_current_cart', JSON.stringify(currentCart));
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
    if (blockedWhileSavingEdit()) return;
    const product = products.find(p => p.id === id);
    if (!product) return;
    if (amount === -1 && blockedWithoutBsPrice(product)) return;

    if (amount === -1) {
        // Adding 1 to cart / selling. An empty (or negative) vitrina no longer
        // blocks the sale: the count on screen can lag the shelf, and refusing
        // a real sale is worse than a negative number to fix with a recount.
        // Spawn floating number indicator on tap coordinates
        if (event && event.clientX !== undefined) {
            window.UIManager.spawnFloatingIndicator(event.clientX, event.clientY, `-1`, 'float-minus');
        }

        triggerHaptic(15);

        // Add to active cart
        releaseStaleEdit();
        const cartItem = currentCart.find(item => item.productId === id && !item.combo);
        if (cartItem) {
            cartItem.quantity++;
        } else {
            currentCart.push({
                productId: product.id,
                name: product.name,
                price: saleUsdPrice(product, bcvRate),
                quantity: 1,
                taxExempt: product.tax_exempt === true
            });
        }
        localStorage.setItem('casa_lucenzo_current_cart', JSON.stringify(currentCart));

        const originalStock = product.stock;
        product.stock = product.stock - 1;
        window.StorageManager.saveProducts(products);

        recordStockMovement(product, product.stock - originalStock, 'sale');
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
    if (blockedWhileSavingEdit()) return;
    const product = products.find(p => p.id === id);
    if (!product) return;

    const cartItem = currentCart.find(item => item.productId === id && !item.combo);
    const q_old = cartItem ? cartItem.quantity : 0;
    
    if (newQty < 0 || isNaN(newQty)) {
        newQty = 0;
    }

    const diff = newQty - q_old;
    if (diff === 0) return; // No change
    if (diff > 0 && blockedWithoutBsPrice(product)) return;
    if (newQty === 0 && blocksEmptyingEdit(currentCart.length - 1)) return;
    if (diff > 0) releaseStaleEdit();

    triggerHaptic(15);

    const originalStock = product.stock;
    product.stock = product.stock - diff;
    window.StorageManager.saveProducts(products);

    recordStockMovement(product, product.stock - originalStock, diff > 0 ? 'sale' : 'sale_return');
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
                quantity: newQty,
                taxExempt: product.tax_exempt === true
            });
        }
    }
    localStorage.setItem('casa_lucenzo_current_cart', JSON.stringify(currentCart));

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
    if (blockedWhileSavingEdit()) return;
    // The quick-access bar hands over the product itself.
    if (productId && typeof productId === 'object') productId = productId.id;
    // Producto extra: "+" suma uno a esa línea (no hay vitrina que descontar).
    if (Combos && String(productId).startsWith(`${Combos.EXTRA.productId}|`)) {
        const line = currentCart.find(item => cartKeyOf(item) === productId);
        if (!line || line.quantity >= Combos.EXTRA.maxQty) return;
        triggerHaptic(15);
        line.quantity++;
        localStorage.setItem('casa_lucenzo_current_cart', JSON.stringify(currentCart));
        window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
        return;
    }
    // "+" is hidden on combo lines; another combo goes through the combo picker.
    if (String(productId).includes('|')) return;
    const product = products.find(p => p.id === productId);
    if (!product) return;
    if (blockedWithoutBsPrice(product)) return;
    releaseStaleEdit();

    triggerHaptic(15);

    const cartItem = currentCart.find(item => item.productId === productId && !item.combo);
    if (cartItem) {
        cartItem.quantity++;
    } else {
        currentCart.push({
            productId: product.id,
            name: product.name,
            price: saleUsdPrice(product, bcvRate),
            quantity: 1,
            taxExempt: product.tax_exempt === true
        });
    }
    localStorage.setItem('casa_lucenzo_current_cart', JSON.stringify(currentCart));

    const beforeAdd = product.stock;
    product.stock = product.stock - 1;
    window.StorageManager.saveProducts(products);

    recordStockMovement(product, product.stock - beforeAdd, 'sale');
    warnIfOversold(product);

    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
}

/**
 * Decrement cart item quantity (returning to vitrina stock)
 */
function handleRemoveFromCart(cartKey) {
    if (blockedWhileSavingEdit()) return;
    const cartItemIndex = currentCart.findIndex(item => cartKeyOf(item) === cartKey);
    if (cartItemIndex === -1) return;
    if (currentCart[cartItemIndex].quantity <= 1 && blocksEmptyingEdit(currentCart.length - 1)) return;

    triggerHaptic(15);

    const cartItem = currentCart[cartItemIndex];
    const product = products.find(p => p.id === cartItem.productId);

    if (product) {
        const beforeRemove = product.stock;
        product.stock = product.stock >= product.max ? product.stock + 1 : Math.min(product.max, product.stock + 1);
        window.StorageManager.saveProducts(products);
        recordStockMovement(product, product.stock - beforeRemove, 'sale_return');
    }

    cartItem.quantity--;
    if (cartItem.quantity <= 0) {
        currentCart.splice(cartItemIndex, 1);
    }
    localStorage.setItem('casa_lucenzo_current_cart', JSON.stringify(currentCart));

    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
}

/**
 * Empty the current cart, returning all items back to vitrina stock
 */
async function handleClearCart() {
    if (currentCart.length === 0) return;
    if (blockedWhileSavingEdit()) return;

    triggerHaptic(20);
    // En "Modificar", vaciar ANULA una cuenta ya registrada: que se lea claro.
    const question = isEditingAccount()
        ? `⚠️ Vas a ANULAR la cuenta ya registrada de "${sessionStorage.getItem('casa_lucenzo_editing_client_name') || 'Cliente'}"${sessionStorage.getItem('casa_lucenzo_editing_payment_method') ? ', que ya está COBRADA' : ''}. Dejará de contar en las ventas.\n\nSi solo quieres salir sin cambiarla, toca "Cancelar" aquí y luego el botón Cancelar de la cuenta.\n\n¿Anular la cuenta?`
        : "¿Estás seguro de que quieres vaciar la cuenta del cliente? Todos los productos se devolverán a la vitrina.";
    if (confirm(question)) {
        currentCart.forEach(cartItem => {
            const product = products.find(p => p.id === cartItem.productId);
            if (product) {
                const beforeClear = product.stock;
                product.stock = product.stock >= product.max ? product.stock + cartItem.quantity : Math.min(product.max, product.stock + cartItem.quantity);
                recordStockMovement(product, product.stock - beforeClear, 'sale_return');
            }
        });

        // Delete old sales from Supabase if we were editing an existing account.
        // Same timestamp-keyed delete as handleCheckoutCart -- a stale uuid list
        // could otherwise leave the account undeleted while the screen clears
        // locally, so it silently reappears in Cuentas Activas on the next sync.
        const editingSalesStr = sessionStorage.getItem('casa_lucenzo_editing_sales');
        const editingTimestampForClear = sessionStorage.getItem('casa_lucenzo_editing_timestamp');
        if (editingSalesStr && editingTimestampForClear) {
            await settleEditAttempt();
            if (window.SupabaseManager.isConfigured()) {
                const voided = await window.SupabaseManager.voidSalesByTimestamp(editingTimestampForClear, "Cuenta vaciada durante edición");
                if (!voided) {
                    window.UIManager.showToast("⚠️ No se pudo confirmar el vaciado por falta de conexión. La cuenta podría reaparecer -- revisala en Cuentas Activas.", "fa-solid fa-triangle-exclamation");
                }
            }
            sessionStorage.removeItem('casa_lucenzo_editing_sales');
            sessionStorage.removeItem('casa_lucenzo_editing_timestamp');
            sessionStorage.removeItem('casa_lucenzo_editing_payment_method');
            clearEditBackup();
        }
        sessionStorage.removeItem('casa_lucenzo_editing_client_name');
        sessionStorage.removeItem(HABITUAL_CLIENT_KEY);

        currentCart = [];
        localStorage.removeItem('casa_lucenzo_current_cart');
        window.StorageManager.saveProducts(products);

        window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
        window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
        window.UIManager.showToast("🧹 Cuenta del cliente vaciada.", "fa-solid fa-trash-can");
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

/**
 * Permite cambiar nombre y cédula/RIF de una cuenta que se está modificando
 * sin tener que volver a pasar por el flujo completo de cobro.
 */
async function handleEditClientNameInCart() {
    const defaultName = sessionStorage.getItem('casa_lucenzo_editing_client_name') || '';
    const defaultMatch = defaultName.match(/^(.*?)\s+-\s+([VJEGP]-[\d.\-\s]+)$/i);
    const initialName = defaultMatch ? defaultMatch[1] : defaultName;
    const initialRif = defaultMatch ? defaultMatch[2].trim() : '';
    const clientData = await window.UIManager.promptClientData(initialName, salesLog, initialRif);
    if (clientData === null) return;
    const rawName = (clientData.name || '').trim() || `Cliente #${salesLog.length + 1}`;
    const rawRif = (clientData.rif || '').trim();
    const updatedLabel = rawRif ? `${rawName} - ${rawRif}` : rawName;
    sessionStorage.setItem('casa_lucenzo_editing_client_name', updatedLabel);
    saveEditBackup();
    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
}
if (typeof window !== 'undefined') window.handleEditClientNameInCart = handleEditClientNameInCart;

let _checkoutInProgress = false;
async function handleCheckoutCart(opts) {
    if (currentCart.length === 0) return;
    // Cuando es el listener de un botón llega el evento del clic, no opciones.
    const editingTimestamp = sessionStorage.getItem('casa_lucenzo_editing_timestamp');
    const editingSalesStr = sessionStorage.getItem('casa_lucenzo_editing_sales');
    const editingPaymentMethod = sessionStorage.getItem('casa_lucenzo_editing_payment_method') || '';
    const correcting = !!(editingSalesStr && editingTimestamp);
    const payAfterSave = !!(opts && opts.payAfterSave === true);
    const askClient = !!(opts && opts.askClient === true);
    const quick = !!(opts && opts.quick === true) && !editingTimestamp;

    // A double-tap on "Cobrar" (or a stray duplicate click while the previous
    // checkout is still awaiting Supabase) used to run this whole function
    // twice concurrently. On a "Modificar" edit, both copies delete-then-
    // insert the same account under the same timestamp -- if the second
    // delete lands after the first insert, it wipes the first copy's rows
    // and both copies insert on top, stacking duplicate rows silently
    // (no error, no extra activity log entry). This flag makes a second
    // call while one is already in flight a no-op instead of a second run.
    if (_checkoutInProgress) {
        window.UIManager.showToast("⏳ Ya se está procesando esta cuenta, esperá un momento.", "fa-solid fa-hourglass-half");
        return;
    }
    _checkoutInProgress = true;
    try {

    triggerHaptic(15);
    const defaultName = sessionStorage.getItem('casa_lucenzo_editing_client_name') || "";
    const cameFromClientes = !!defaultName;
    let clientName = defaultName;
    if (!correcting || askClient || !defaultName) {
        // Nombre y cédula en una sola ventana, con buscador de clientes que ya
        // vinieron (js/clientes-frecuentes.js).
        // Al modificar una cuenta el nombre viene como "Nombre - V-123": la cédula va en su casilla.
        const defaultMatch = defaultName.match(/^(.*?)\s+-\s+([VJEGP]-[\d.\-\s]+)$/i);
        const habitual = defaultName ? null : readHabitualClient();
        const initialClientName = defaultMatch ? defaultMatch[1] : (defaultName || (habitual ? habitual.name : ''));
        const initialClientRif = defaultMatch ? defaultMatch[2].trim() : (habitual ? habitual.rif : '');
        const clientData = await window.UIManager.promptClientData(
            initialClientName,
            salesLog,
            initialClientRif
        );
        if (clientData === null) return; // Cancelled

        const rawName = (clientData.name || '').trim() || `Cliente #${salesLog.length + 1}`;
        const rawRif = (clientData.rif || '').trim();
        clientName = rawRif ? `${rawName} - ${rawRif}` : rawName;
    }

    const timestamp = editingTimestamp || new Date().toISOString();
    const preservePayment = correcting && !!editingPaymentMethod && !payAfterSave;
    const paidSuffix = preservePayment
        ? (editingPaymentMethod === '__paid__' ? ' (Pagado)' : ` (Pagado - ${editingPaymentMethod})`)
        : '';

    // Create sales log items for each cart product (conservando pago si se modifica una cuenta cobrada)
    const newSales = [];
    currentCart.forEach(cartItem => {
        const prod = products.find(p => p.id === cartItem.productId);
        for (let i = 0; i < cartItem.quantity; i++) {
            const saleItem = {
                uuid: crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2) + Date.now().toString(36),
                productId: cartItem.productId,
                name: `${cartItem.name} [${clientName}]${paidSuffix}`,
                price: cartItem.price || 0,
                // Producto extra: lo que costó afuera (si la caja lo puso).
                // Costo en $ (si lo tiene) se pasa a Bs con la tasa de este cobro.
                cost: prod ? window.AnalyticsManager.productCostBs(prod, bcvRate) : (Combos && Combos.isExtraSale(cartItem) ? (cartItem.costBs || 0) : 0),
                bcvRate, timestamp: timestamp,
                ...(preservePayment && editingPaymentMethod !== '__paid__' ? { payment_method: editingPaymentMethod } : {})
            };
            newSales.push(saleItem);
        }
    });

    if (correcting) {
        if (window.SupabaseManager.isConfigured()) {
            _savingEdit = true;
            try {
                const flushed = await withTimeout(window.SupabaseManager.flushPendingSales(), 12000);
                const remaining = flushed ? flushed.remaining : 1;
                await settleEditAttempt();
                const old = JSON.parse(sessionStorage.getItem('casa_lucenzo_editing_sales') || editingSalesStr);
                let saved = false;
                if (!remaining) {
                    // Se anota ANTES de enviar: si se pierde la respuesta, así se
                    // puede averiguar si el servidor llegó a guardarla.
                    sessionStorage.setItem(EDIT_ATTEMPT_KEY, JSON.stringify(newSales));
                    saveEditBackup();
                    saved = !!(await withTimeout(window.SupabaseManager.corregirCuenta(editingTimestamp, old, newSales), 15000))
                        || (await settleEditAttempt()) === 'saved';
                }
                if (!saved) {
                    window.UIManager.showToast('Todavía no se pudo confirmar el cambio. La cuenta sigue abierta aquí: vuelve a tocar Guardar cuando haya internet.', 'fa-solid fa-triangle-exclamation', 9000);
                    return;
                }
            } finally {
                _savingEdit = false;
            }
        }
        salesLog = salesLog.filter(s => s.timestamp !== editingTimestamp);
        sessionStorage.removeItem('casa_lucenzo_editing_sales');
        sessionStorage.removeItem('casa_lucenzo_editing_timestamp');
        sessionStorage.removeItem('casa_lucenzo_editing_payment_method');
        clearEditBackup();
    }
    sessionStorage.removeItem('casa_lucenzo_editing_client_name');
    sessionStorage.removeItem(HABITUAL_CLIENT_KEY);
    salesLog.push(...newSales);
    window.StorageManager.saveSalesLog(salesLog);
    const discountLines = currentCart.filter(it => it && it.discountMeta && it.discountMeta.amountUsd > 0);
    if (discountLines.length > 0) {
        discountLines.forEach(dl => {
            const meta = dl.discountMeta;
            const amtUsd = Math.round((Number(meta.amountUsd) || 0) * 100) / 100;
            const amtBs = Math.round(amtUsd * (Number(bcvRate) || 0) * 100) / 100;
            if (window.SupabaseManager && typeof window.SupabaseManager.insertSaleDiscount === 'function' && window.SupabaseManager.isConfigured()) {
                Promise.resolve(window.SupabaseManager.insertSaleDiscount({
                    sale_timestamp: timestamp,
                    kind: meta.kind,
                    amount_usd: amtUsd,
                    amount_bs: amtBs,
                    bcv_rate: bcvRate,
                    reason: meta.reason,
                    client_name: clientName,
                    authorized_by: meta.authorizedBy,
                    actor_role: currentRole || 'venta'
                })).catch(() => {});
            }
            logActivity('Descuento / Cortesía', `${meta.kind === 'cortesia' ? 'Cortesía' : 'Descuento'} -$${amtUsd.toFixed(2)} · Motivo: ${meta.reason} · Autorizó: ${meta.authorizedBy} · Cliente: ${clientName}`);
        });
    }
    logActivity("Registro Venta", `Venta de ${newSales.length} ítems por $${newSales.reduce((s,x)=>s+x.price, 0).toFixed(2)}. Cliente: ${clientName || 'Sin Nombre'}`);

    currentCart = [];
    localStorage.removeItem('casa_lucenzo_current_cart');

    // Refresh UI views
    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
    window.UIManager.renderCashRegister(salesLog, expenses);
    window.UIManager.renderSalesHistory(salesLog, handleUndoSale, handleEditSale);
    window.UIManager.renderClientesView(salesLog, handleUndoSale, handleEditSale, markTransactionAsPaid, products);

    if (correcting && preservePayment) {
        const paidLabel = editingPaymentMethod === '__paid__' ? 'Pagado' : editingPaymentMethod;
        window.UIManager.showToast(`✅ Cuenta de "${clientName}" actualizada (${paidLabel}).`, "fa-solid fa-circle-check");
    } else if (correcting && !payAfterSave) {
        window.UIManager.showToast(`✅ Cambios guardados en la cuenta de "${clientName}".`, "fa-solid fa-circle-check");
    } else if (!quick && !payAfterSave) {
        window.UIManager.showToast(`📝 Cuenta de "${clientName}" creada en Cuentas Activas (Consumiendo).`, "fa-solid fa-user-clock");
    }

    // Return straight to Cuentas Activas when this checkout came from Clientes
    // (editing an existing account, or starting a new one from there) -- avoids
    // having to manually re-click the tab while juggling several accounts.
    if (cameFromClientes) {
        window.UIManager.switchView('clientes');
    }

    // Save AFTER painting: the account is already in salesLog (and in
    // localStorage), so Cuentas Activas shows it right away instead of
    // waiting on the local-DB (or network) write first -- that wait is what
    // made new accounts "arrive late" on the till. Still awaited inside the
    // try so the double-tap guard stays up until the write lands.
    // insertSales anota las ventas en la cola de pendientes antes de
    // escribirlas en Supabase; si falla la red quedan en este equipo y se
    // reintentan solas (flushPendingSales). Maneja sus propios errores.
    const saveWrite = !correcting && window.SupabaseManager.isConfigured()
        ? window.SupabaseManager.insertSales(newSales)
        : Promise.resolve(true);

    // Modo simple: directo a "Seleccionar método de pago" de esta cuenta
    // (el mismo de Cuentas Activas → Registrar Pago). Velocidad (2026-12-09):
    // antes la ventana esperaba a que el servidor confirmara la venta (medio
    // segundo o más con internet lento). La venta ya está en salesLog y en la
    // cola de pendientes, así que la ventana abre ya; markTransactionAsPaid
    // espera esta misma escritura antes de renombrar las filas en el servidor.
    if (quick || (correcting && payAfterSave)) {
        if (quick) rememberPendingSaleWrite(timestamp, saveWrite);
        markTransactionAsPaid(timestamp);
    }

    await saveWrite;

    if (correcting && preservePayment) {
        await autoIssueInvoice(timestamp);
    }

    // Admin stats re-read the stored sales, so they go after the write.
    if (currentRole === 'admin') {
        loadAndRenderAdminStats();
    }

    } finally {
        _checkoutInProgress = false;
    }
}

// ---------------------------------------------------------------------------
// Rescate de la v1.0.103 (pestañas de ventas simultáneas, revertidas).
// Si esta caja quedó con cuentas en preparación o movimientos de stock sin
// enviar guardados por esa versión, se pasan al carrito único de siempre:
// - la cuenta seleccionada (o la primera con productos) vuelve al carrito;
// - las demás se cancelan devolviendo su stock y se avisa cuáles eran;
// - los movimientos pendientes se envían con su mismo id (sin duplicar).
const V103_OPEN_SALES_KEY = 'casa_lucenzo_open_sales_v1';
const V103_PENDING_MOVES_KEY = 'casa_lucenzo_v103_pending_moves';

function rescueV103OpenSales() {
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(V103_OPEN_SALES_KEY) || 'null'); } catch (e) { stored = null; }
    if (!stored || !Array.isArray(stored.sales)) return null;
    const moves = Array.isArray(stored.movements) ? stored.movements.slice() : [];
    const withItems = stored.sales.filter(s => s && Array.isArray(s.items) && s.items.length);
    const keep = withItems.find(s => s.id === stored.activeId) || withItems[0] || null;
    const cancelled = withItems.filter(s => s !== keep);
    const label = s => s.clientName || ('Venta #' + s.number);

    cancelled.forEach(sale => sale.items.forEach(item => {
        // Delivery y productos extra no tienen vitrina: no hay stock que devolver.
        if (!item.productId || !item.quantity || item.combo === 'delivery' || String(item.combo || '').startsWith('extra')) return;
        moves.push({
            id: crypto.randomUUID ? crypto.randomUUID() : 'sm_' + Date.now() + '_' + Math.random().toString(36).slice(2),
            productId: item.productId, delta: item.quantity, type: 'sale_return', sourceUuid: sale.id,
            deviceId: typeof myDeviceId !== 'undefined' ? myDeviceId : null, createdAt: new Date().toISOString()
        });
    }));

    try {
        if (keep && !localStorage.getItem('casa_lucenzo_current_cart')) {
            localStorage.setItem('casa_lucenzo_current_cart', JSON.stringify(keep.items));
            if (keep.clientName) sessionStorage.setItem('casa_lucenzo_editing_client_name', keep.clientName);
            if (keep.editingTimestamp && Array.isArray(keep.editingSales)) {
                sessionStorage.setItem('casa_lucenzo_editing_timestamp', keep.editingTimestamp);
                sessionStorage.setItem('casa_lucenzo_editing_sales', JSON.stringify(keep.editingSales));
            }
        }
        if (moves.length) {
            const prev = JSON.parse(localStorage.getItem(V103_PENDING_MOVES_KEY) || '[]');
            localStorage.setItem(V103_PENDING_MOVES_KEY, JSON.stringify(prev.concat(moves)));
        }
        localStorage.removeItem(V103_OPEN_SALES_KEY);
    } catch (e) {
        console.error('No se pudieron recuperar las cuentas de la versión anterior', e);
        return null;
    }
    return { kept: keep ? label(keep) : null, cancelled: cancelled.map(s => label(s) + ' (' + s.items.reduce((n, i) => n + i.quantity, 0) + ' art.)') };
}

async function flushV103PendingMoves() {
    let moves;
    try { moves = JSON.parse(localStorage.getItem(V103_PENDING_MOVES_KEY) || '[]'); } catch (e) { moves = []; }
    if (!moves.length) return 0;
    const api = window.SupabaseManager;
    const db = api && api.isConfigured() && api.getClient ? api.getClient() : null;
    if (!db || navigator.onLine === false) return moves.length;
    const left = [];
    for (const m of moves) {
        try {
            const { error } = await db.from('stock_movements').upsert({
                id: m.id, product_id: m.productId, delta: m.delta, type: m.type,
                source_uuid: m.sourceUuid || null, device_id: m.deviceId || null, created_at: m.createdAt
            }, { onConflict: 'id', ignoreDuplicates: true });
            if (error) throw error;
        } catch (e) {
            console.warn('Movimiento de stock de la versión anterior sin enviar', e);
            m.attempts = (m.attempts || 0) + 1;
            // Tras varios intentos se deja de reintentar para no acumular basura.
            if (m.attempts < 10) left.push(m);
        }
    }
    try {
        if (left.length) localStorage.setItem(V103_PENDING_MOVES_KEY, JSON.stringify(left));
        else localStorage.removeItem(V103_PENDING_MOVES_KEY);
    } catch (e) { /* sin espacio: se reintenta en la próxima carga */ }
    return left.length;
}

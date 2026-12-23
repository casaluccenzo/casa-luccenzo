// @ts-check
// Vista Local (caja): despachos pendientes, grilla de productos e indicadores.
//
// Antes formaba parte de js/ui.js. Script clásico (no módulo ES): comparte el
// ámbito global con los demás archivos de js/app/ y js/ui/, así que el orden de
// carga importa. Ese orden vive en sistema/index.html (y se repite en sw.js y
// js/app/index.js; tests/script-order.test.js comprueba que coincidan).

/**
 * Render pending dispatches (en camino) at the top of local display
 * @param {Array} replenishments Current replenishments list
 * @param {Function} onConfirm Callback when user clicks "Recibido"
 */
function renderPendingDispatches(replenishments, onConfirm) {
    const container = document.getElementById('dispatch-container');
    if (!container) return;

    const pending = replenishments.filter(r => r.status === 'en_camino');
    if (pending.length === 0) {
        container.innerHTML = '';
        container.classList.add('hidden');
        return;
    }

    container.classList.remove('hidden');
    container.innerHTML = `
        <div class="dispatch-card">
            <div class="dispatch-card-header">
                <span class="dispatch-card-title">
                    <i class="fa-solid fa-truck-ramp-box animate-pulse"></i> ¡Envío en camino desde la cocina!
                </span>
            </div>
            <ul class="dispatch-list">
                ${pending.map(p => `<li>${p.amount} ${escapeHtml(p.unit)} de <strong>${escapeHtml(p.name)}</strong></li>`).join('')}
            </ul>
            <button class="btn-confirm-receipt" id="btn-confirm-receipt">
                <i class="fa-solid fa-square-check"></i> ¡YA LLEGÓ! CONFIRMAR RECIBIDO
            </button>
        </div>
    `;

    const confirmBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-confirm-receipt'));
    confirmBtn.addEventListener('click', async () => {
        // One batch, one load. Lock the button for the whole round trip so an
        // impatient double tap cannot put the same mercancía in twice.
        if (confirmBtn.disabled) return;
        confirmBtn.disabled = true;
        confirmBtn.style.opacity = '0.6';
        confirmBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> CONFIRMANDO...';
        try {
            await onConfirm();
        } finally {
            // The list re-renders on success; only a failure leaves this node
            // on screen, and then it must be usable again.
            if (document.body.contains(confirmBtn)) {
                confirmBtn.disabled = false;
                confirmBtn.style.opacity = '';
                confirmBtn.innerHTML = '<i class="fa-solid fa-square-check"></i> ¡YA LLEGÓ! CONFIRMAR RECIBIDO';
            }
        }
    });
}

// ================= MODO SIMPLE (desde v1.0.76) =================
// La caja con lo justo, como en el otro local: botones grandes por sabor y
// por bebida, un toque = uno más a la cuenta, y "COBRAR" va directo al método
// de pago. Lo demás (buscador, pestañas, IVA desglosado, delivery, producto
// extra, ticket, Personal) sigue ahí con "Ver todo". Es solo cómo se ve en
// ESTE equipo (localStorage): no cambia precios, ventas, facturas ni cierre;
// cada toque usa el mismo adjustStock y el cobro la misma cuenta de siempre.
const MODO_SIMPLE_KEY = 'casa_lucenzo_modo_simple';

function isModoSimple() {
    try { return localStorage.getItem(MODO_SIMPLE_KEY) !== '0'; } catch (e) { return true; }
}

function setModoSimple(on) {
    try { localStorage.setItem(MODO_SIMPLE_KEY, on ? '1' : '0'); } catch (e) { /* sin almacenamiento: queda por esta vez */ }
    applyModoSimpleChrome();
    if (typeof renderAllViews === 'function') renderAllViews();
}

/** Pone o quita la clase del body y el texto del botón y del título. */
function applyModoSimpleChrome() {
    const on = isModoSimple();
    document.body.classList.toggle('modo-simple', on);
    const btn = document.getElementById('btn-modo-simple');
    if (btn) {
        btn.innerHTML = on
            ? '<i class="fa-solid fa-sliders"></i> Ver todo'
            : '<i class="fa-solid fa-hand-pointer"></i> Modo simple';
        btn.title = on ? 'Mostrar todas las opciones de la caja' : 'Botones grandes y cobro rápido';
    }
    const title = /** @type {HTMLElement | null} */ (document.querySelector('#view-local .view-title'));
    if (title) {
        if (!title.dataset.full) title.dataset.full = title.textContent;
        title.textContent = on ? 'Vender' : title.dataset.full;
    }
}

/** "Bs 2.300" o "Bs 805,73" (sin decimales si es redondo). */
function simpleBsLabel(n) {
    const v = Math.round((n || 0) * 100) / 100;
    const whole = Math.abs(v - Math.round(v)) < 0.005;
    return 'Bs ' + v.toLocaleString('es-VE', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
}

/** Precio en Bs que se cobra hoy por una unidad suelta (igual que la cuenta). */
function simpleBsPrice(product) {
    const fixed = fixedBsOf(product);
    if (fixed > 0) return fixed;
    // EL PUÑO: sin precio fijo en Bs no hay precio (no se pasa desde $).
    if (isBsOnly()) return 0;
    return (product.price || 0) * (window.bcvRate || 1);
}

/** "($1,09)" con products.price tal cual (dólares); vacío si no tiene. */
function simpleUsdLabel(product) {
    if (isBsOnly()) return ''; // EL PUÑO: sin dólares
    const usd = Number(product && product.price) || 0;
    if (usd <= 0) return '';
    return '($' + usd.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ')';
}

function renderSimpleGrid(products, adjustStock, listContainer) {
    const combosBar = document.getElementById('combos-bar');
    if (combosBar) combosBar.classList.add('hidden');

    const list = (window.Combos && window.Combos.posOrder) ? window.Combos.posOrder(products) : products;
    // Cada categoría con su color (franja y fondo de la tarjeta), para
    // distinguirlas de un vistazo al vender rápido (pedido de Gustavo 11/12).
    const groups = [
        { key: 'pasteles', title: 'Pasteles', icon: 'fa-solid fa-fire', items: list.filter(p => p.category === 'pastelitos') },
        { key: 'bebidas', title: 'Bebidas', icon: 'fa-solid fa-glass-water', items: list.filter(p => p.category === 'bebidas') },
        { key: 'otros', title: 'Otros', icon: 'fa-solid fa-box', items: list.filter(p => p.category !== 'pastelitos' && p.category !== 'bebidas') }
    ].filter(g => g.items.length > 0);

    if (groups.length === 0) {
        listContainer.innerHTML = '<div style="text-align:center;color:var(--color-text-muted);font-size:0.875rem;padding:2rem 0;">No hay productos a la venta.</div>';
        return;
    }

    const cart = window.currentCart || [];
    const qtyOf = id => { const it = cart.find(i => i.productId === id && !i.combo); return it ? it.quantity : 0; };
    const TAG_ICON = { retornable: 'fa-solid fa-recycle', desechable: 'fa-regular fa-trash-can' };

    listContainer.innerHTML = groups.map(g => `
        <div class="simple-group simple-group--${g.key}">
            <div class="simple-group-title"><i class="${g.icon}" aria-hidden="true"></i> ${escapeHtml(g.title)}</div>
            <div class="simple-grid">
                ${g.items.map(p => {
                    const q = qtyOf(p.id);
                    const parts = productNameParts(p.name);
                    const price = bsPriceParts(simpleBsPrice(p));
                    const usd = simpleUsdLabel(p);
                    // EL PUÑO: sin precio fijo en Bs no se vende; se avisa en la tarjeta.
                    const noPrice = isBsOnly() && !(simpleBsPrice(p) > 0);
                    // Sin avisos de vitrina ("en -6", "sin cargar"): en el modo
                    // simple solo nombre, variante y precio. El stock se ve en "Ver todo".
                    return `
                    <button type="button" class="simple-tile${q > 0 ? ' in-cart' : ''}" data-id="${escapeHtml(p.id)}" aria-label="${escapeHtml(p.name)}, ${noPrice ? 'sin precio' : escapeHtml(simpleBsLabel(simpleBsPrice(p)))}">
                        ${q > 0 ? `<span class="simple-tile-qty">${q}</span>` : ''}
                        <span class="simple-tile-name">${escapeHtml(parts.base)}</span>
                        ${parts.tags.length ? `<span class="simple-tile-tags">${parts.tags.map(t => `<span class="simple-tag simple-tag--${t.kind}">${TAG_ICON[t.kind] ? `<i class="${TAG_ICON[t.kind]}" aria-hidden="true"></i>` : ''}${escapeHtml(t.label)}</span>`).join('')}</span>` : ''}
                        <span class="simple-tile-foot">
                            ${noPrice ? '<span class="simple-tile-price simple-tile-noprice">Sin precio</span>' : `<span class="simple-tile-price"><span class="simple-price-cur">Bs</span><span class="simple-price-whole">${price.whole}</span>${price.cents ? `<span class="simple-price-cents">${price.cents}</span>` : ''}</span>`}
                            ${usd ? `<span class="simple-tile-usd">${escapeHtml(usd)}</span>` : ''}
                        </span>
                    </button>`;
                }).join('')}
            </div>
        </div>`).join('');

    listContainer.querySelectorAll('.simple-tile').forEach(btn => {
        btn.addEventListener('click', (e) => adjustStock(btn.getAttribute('data-id'), -1, e));
    });
}

/**
 * Panel "Cuentas activas" al costado de la caja (tablet y computadora, en
 * los dos modos; en celular sigue en Clientes → Cuentas). Lo llama renderClientesView con las cuentas sin pagar.
 */
function renderLocalCuentasActivas(activeGroups, onOpen) {
    const list = document.getElementById('local-cuentas-list');
    const count = document.getElementById('local-cuentas-count');
    const col = document.getElementById('local-cuentas-col');
    if (!list) return;
    const groups = (activeGroups || []).slice().sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
    if (count) count.textContent = groups.length ? String(groups.length) : '';
    if (col) col.classList.toggle('has-cuentas', groups.length > 0);
    const prevKeys = new Set(Array.from(list.querySelectorAll('.local-cuenta')).map(b => b.getAttribute('data-key')));
    if (groups.length === 0) {
        list.innerHTML = '';
        return;
    }
    const rate = window.bcvRate || 1;
    list.innerHTML = groups.map((g, i) => {
        let hora = '';
        try { hora = parseUTCTimestamp(g.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (e) { /* sin hora */ }
        const items = (g.items || []).reduce((n, it) => n + (it.quantity || 0), 0);
        const key = String(g.timestamp || '') + '|' + String(g.clientName || '');
        const isNew = prevKeys.size > 0 && !prevKeys.has(key);
        return `
        <button type="button" class="local-cuenta${isNew ? ' is-new' : ''}" data-i="${i}" data-key="${escapeHtml(key)}">
            <span class="local-cuenta-top">
                <span class="local-cuenta-name">${escapeHtml(g.clientName || 'Cliente')}</span>
                <span class="local-cuenta-hora">${escapeHtml(hora)}</span>
            </span>
            <span class="local-cuenta-bottom">
                <span class="local-cuenta-items">${items} ${items === 1 ? 'artículo' : 'artículos'}</span>
                <span class="local-cuenta-total">${escapeHtml(simpleBsLabel((g.total || 0) * rate))}</span>
            </span>
        </button>`;
    }).join('');
    list.querySelectorAll('.local-cuenta').forEach(btn => {
        btn.addEventListener('click', () => onOpen(groups[Number(btn.getAttribute('data-i'))]));
    });
}

// Botón "Ver todo / Modo simple" (sistema/index.html).
document.addEventListener('DOMContentLoaded', () => {
    applyModoSimpleChrome();
    const btn = document.getElementById('btn-modo-simple');
    if (btn) btn.addEventListener('click', () => setModoSimple(!isModoSimple()));
});

/**
 * Render vitrina list items in the store view, filtered by category and search query
 * @param {Array} products Current products list
 * @param {Function} adjustStock Callback to adjust stock levels (id, amount, clickEvent)
 * @param {string} activeCategory Filter category ID
 * @param {string} searchQuery Filter text query
 */
function renderLocal(products, adjustStock, activeCategory = 'todos', searchQuery = '') {
    const listContainer = document.getElementById('inventory-list');
    if (!listContainer) return;
    products = forSale(products);

    // Render POS Quick Access Bar (Productos Frecuentes)
    const quickBarContainer = document.getElementById('pos-quick-items-list');
    if (quickBarContainer && window.SalesManager && window.SalesManager.getQuickProductsList) {
        const quickProducts = window.SalesManager.getQuickProductsList(products);
        if (quickProducts && quickProducts.length > 0) {
            quickBarContainer.innerHTML = quickProducts.map(p => `
                <button class="btn-quick-pos-item" data-id="${p.id}" style="padding: 0.35rem 0.65rem; border-radius: 8px; border: 1px solid var(--color-gold); background: rgba(201, 162, 74, 0.15); color: #FFF; font-weight: 800; font-size: 11px; cursor: pointer; display: flex; align-items: center; gap: 0.35rem;">
                    <i class="fa-solid fa-plus-circle" style="color: var(--color-gold);"></i> ${escapeHtml(p.name)} (${isBsOnly() ? escapeHtml(fixedBsOf(p) > 0 ? bsLabel(fixedBsOf(p)) : 'sin precio') : `$${(p.price || 0).toFixed(2)}`})
                </button>
            `).join('');

            quickBarContainer.querySelectorAll('.btn-quick-pos-item').forEach(btn => {
                btn.addEventListener('click', () => {
                    const productId = btn.getAttribute('data-id');
                    const targetProduct = products.find(p => p.id === productId);
                    if (targetProduct) {
                        const activeAddToCart = window.handleAddToCart || ((product) => {
                            if (window.SalesManager && window.SalesManager.addToCart) {
                                window.currentCart = window.SalesManager.addToCart(window.currentCart || [], product);
                                window.UIManager.renderActiveCart(window.currentCart, window.handleAddToCart, window.handleRemoveFromCart, window.handleClearCart, window.handleCheckoutCart);
                            }
                        });
                        activeAddToCart(targetProduct);
                    }
                });
            });
        }
    }

    // Render vitrina header summary stats
    const statsContainer = document.getElementById('vitrina-summary-stats');
    if (statsContainer) {
        const pastelitoProducts = products.filter(p => p.category === 'pastelitos');
        const totalStock = pastelitoProducts.reduce((sum, p) => sum + (p.stock || 0), 0);
        const totalMax = pastelitoProducts.reduce((sum, p) => sum + (p.max || 0), 0);
        const totalCritical = pastelitoProducts.filter(p => p.stock <= p.min).length;

        statsContainer.innerHTML = `
            <div class="vitrina-stat-badge gold">
                <i class="fa-solid fa-cookie-bite"></i> 
                <span>Total Vitrina: <strong>${totalStock} / ${totalMax}</strong> piezas</span>
            </div>
            ${totalCritical > 0 ? `
                <div class="vitrina-stat-badge" style="border-color: rgba(239,68,68,0.4); color: var(--color-danger);">
                    <i class="fa-solid fa-triangle-exclamation"></i> 
                    <span>Críticos: <strong>${totalCritical}</strong></span>
                </div>
            ` : `
                <div class="vitrina-stat-badge success">
                    <i class="fa-solid fa-circle-check"></i> 
                    <span>Vitrina Llena</span>
                </div>
            `}
        `;
    }
    
    applyModoSimpleChrome();
    if (isModoSimple()) {
        renderSimpleGrid(products, adjustStock, listContainer);
        updateKitchenBadge(products);
        return;
    }

    if (activeCategory === 'personal') {
        renderStaffMeals(products, listContainer, searchQuery);
        return;
    }

    renderCombosBar(products);

    listContainer.innerHTML = '';

    // Apply category filter
    let filteredProducts = activeCategory === 'todos' 
        ? products 
        : products.filter(p => {
            const cat = (window.StorageManager && window.StorageManager.getProductCategory) 
                ? window.StorageManager.getProductCategory(p) 
                : (p.category || 'pastelitos');
            return cat === activeCategory;
        });

    // Apply search filter (name or SKU / barcode)
    if (searchQuery.trim() !== '') {
        const query = searchQuery.toLowerCase().trim();
        filteredProducts = filteredProducts.filter(p =>
            window.Combos.matchesName(p.name, query) ||
            (p.sku && String(p.sku).toLowerCase().includes(query))
        );
    }

    // Algunos productos van de primeros en su pestaña (ver Combos.POS_FIRST).
    if (window.Combos && window.Combos.posOrder) filteredProducts = window.Combos.posOrder(filteredProducts);

    if (filteredProducts.length === 0) {
        listContainer.innerHTML = `
            <div style="text-align: center; color: var(--color-text-muted); font-size: 0.875rem; padding: 2rem 0;">
                No se encontraron productos.
            </div>
        `;
        return;
    }

    filteredProducts.forEach(product => {
        const isCritical = product.stock <= product.min;
        const card = document.createElement('div');
        
        card.className = `product-card${isCritical ? ' critical' : ''}`;
        
        // Stock manual (v1.0.66): un sabor en negativo se sigue vendiendo;
        // se marca claro para cargarlo con "Cargar pasteles".
        const alertBadge = product.stock < 0
            ? `<span class="badge-alert animate-pulse">En negativo</span>`
            : (isCritical ? `<span class="badge-alert animate-pulse">¡Falta!</span>` : '');
            
        const stockStyle = isCritical ? 'stock-value critical' : 'stock-value';
        // max=0 is used deliberately for items whose daily stock varies by flavor
        // (pastelería) -- there's no fixed cap to compare against, so just show the
        // count. For items with a real max, stock can still legitimately exceed it
        // (e.g. a delivery bigger than what fits on display) -- don't lose that real
        // count, just don't show a confusing "44 de 34" either.
        const hasMax = product.max > 0;
        const overMax = hasMax && product.stock > product.max;
        let stockOfMaxText;
        if (!hasMax) {
            stockOfMaxText = escapeHtml(product.unit);
        } else if (overMax) {
            stockOfMaxText = `${escapeHtml(product.unit)} <span style="opacity:.7;font-size:.85em;">(vitrina llena, máx. ${product.max})</span>`;
        } else {
            stockOfMaxText = `de ${product.max} ${escapeHtml(product.unit)}`;
        }

        // Find current quantity of this product in the active cart
        const cartItem = (window.currentCart || []).find(item => item.productId === product.id && !item.combo);
        const cartQty = cartItem ? cartItem.quantity : 0;
        const cartQtyDisplay = cartQty > 0 ? cartQty : '';

        const safeThumb = (window.SupabaseManager && typeof window.SupabaseManager.sanitizeImageUrl === 'function')
            ? window.SupabaseManager.sanitizeImageUrl(product.image_url)
            : null;
        card.innerHTML = `
            ${safeThumb ? `<img src="${escapeHtml(safeThumb)}" class="product-thumb" alt="" loading="lazy" onerror="this.remove()">` : ''}
            <div class="product-info">
                <div class="product-header-row">
                    <h3 class="product-name" title="${escapeHtml(product.name)}">${escapeHtml(product.name)}</h3>
                    ${alertBadge}
                </div>
                <p class="product-stock-desc">
                    Quedan: <span class="${stockStyle}">${product.stock}</span> ${stockOfMaxText}
                    <span style="color: var(--color-gold); margin-left: 0.5rem; font-weight: 600;">
                        ${isBsOnly()
                            ? (fixedBsOf(product) > 0 ? bsLabel(fixedBsOf(product)) : 'Sin precio en Bs')
                            : fixedBsOf(product) > 0
                            ? `Bs. ${fixedBsOf(product).toFixed(2)}
                        <span style="font-size: 0.725rem; font-weight: 400; opacity: 0.8; margin-left: 0.25rem;">(${fixedBsOf(product) < product.price_bs ? 'promo hoy' : 'fijo'} &bull; ≈ $${(fixedBsOf(product) / (window.bcvRate || 1)).toFixed(2)})</span>`
                            : `$${(product.price || 0).toFixed(2)} 
                        <span style="font-size: 0.725rem; font-weight: 400; opacity: 0.8; margin-left: 0.25rem;">(Bs. ${((product.price || 0) * (window.bcvRate || 1)).toFixed(2)})</span>`}
                    </span>
                </p>
            </div>
            <div style="display: flex; align-items: center; gap: 0.35rem;">
                <input type="tel" data-id="${product.id}" class="cart-qty-input" min="0" value="${cartQtyDisplay}" placeholder="0" inputmode="numeric" pattern="[0-9]*">
                ${cartQty > 0 
                    ? `<button data-id="${product.id}" data-action="increase" class="btn-touch btn-success disabled" disabled title="Ya en cuenta">✓</button>`
                    : `<button data-id="${product.id}" data-action="increase" class="btn-touch btn-success" title="Agregar a la cuenta">+</button>`
                }
            </div>
        `;

        const btnIncrease = card.querySelector('[data-action="increase"]');
        if (btnIncrease && cartQty === 0) {
            btnIncrease.addEventListener('click', (e) => {
                adjustStock(product.id, -1, e);
            });
        }

        const qtyInput = /** @type {HTMLInputElement | null} */ (card.querySelector('.cart-qty-input'));
        if (qtyInput) {
            qtyInput.setAttribute('readonly', 'readonly');
            qtyInput.style.cursor = 'pointer';
            qtyInput.addEventListener('click', (e) => {
                e.preventDefault();
                /** @type {HTMLElement} */ (e.target).blur();
                openQuantitySelectorModal(product, cartQty, (val) => {
                    if (window.handleCartQtyChange) {
                        window.handleCartQtyChange(product.id, val);
                    }
                });
            });
        }

        listContainer.appendChild(card);
    });

    updateKitchenBadge(products);
}

/**
 * Spawns a floating indicator anim element at the specified screen coordinates
 * @param {number} x clientX Coordinate
 * @param {number} y clientY Coordinate
 * @param {string} text Symbol to show (e.g. '-1', '+1')
 * @param {string} colorClass CSS color class (e.g. 'float-plus', 'float-minus')
 */
function spawnFloatingIndicator(x, y, text, colorClass) {
    if (x === undefined || y === undefined) return;

    const el = document.createElement('div');
    el.className = `floating-indicator ${colorClass}`;
    el.innerText = text;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;

    document.body.appendChild(el);

    // Remove element once CSS animation ends
    setTimeout(() => {
        el.remove();
    }, 800);
}

/**
 * Update the red circle indicator count on the Kitchen tab
 * @param {Array} products Current products list
 */
function updateKitchenBadge(products) {
    const neededCount = forSale(products).filter(p => p.stock < p.max).length;
    const badge = document.getElementById('kitchen-badge');
    const wsBtn = document.getElementById('btn-whatsapp-share');

    if (badge) {
        if (neededCount > 0) {
            badge.innerText = neededCount;
            badge.classList.remove('hidden');
        } else {
            badge.classList.add('hidden');
        }
    }

    if (wsBtn) {
        if (neededCount > 0) {
            wsBtn.classList.remove('opacity-50');
            wsBtn.style.pointerEvents = 'auto';
        } else {
            wsBtn.classList.add('opacity-50');
            wsBtn.style.pointerEvents = 'none';
        }
    }
}

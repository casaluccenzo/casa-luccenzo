// @ts-check
// Ajustes, toasts, teclado de PIN, estado de conexión e insumos.
//
// Antes formaba parte de js/ui.js. Script clásico (no módulo ES): comparte el
// ámbito global con los demás archivos de js/app/ y js/ui/, así que el orden de
// carga importa. Ese orden vive en sistema/index.html (y se repite en sw.js y
// js/app/index.js; tests/script-order.test.js comprueba que coincidan).

/**
 * Render list of products inside the admin settings modal
 * @param {Array} products Current products list
 * @param {Function} editProduct Callback to prompt editing a product (id)
 * @param {Function} deleteProduct Callback to delete a product (id)
 */
let _settingsListState = null;

function _normSearch(t) {
    return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
}

function _wireSettingsFilters() {
    const q = document.getElementById('settings-products-search');
    const cat = document.getElementById('settings-products-cat');
    const rerender = () => {
        if (_settingsListState) {
            renderSettingsProducts(_settingsListState.products, _settingsListState.edit, _settingsListState.del);
        }
    };
    if (q && !q.dataset.wired) { q.dataset.wired = '1'; q.addEventListener('input', rerender); }
    if (cat && !cat.dataset.wired) { cat.dataset.wired = '1'; cat.addEventListener('change', rerender); }
}

function renderPromoPreview(products) {
    const box = document.getElementById('admin-combo-preview');
    const C = window.Combos;
    if (!box || !C?.comboPreview) return;
    const available = (products || []).filter(p => !C.isHiddenFromSale(p));
    const bs = n => 'Bs. ' + n.toLocaleString('es-VE', { maximumFractionDigits: 2 });
    const today = new Date();
    const lines = [
        C.HIDDEN.combos ? 'Combos desactivados. Precios simulados para hoy.' : 'Precios estimados de hoy.',
        'Promo de ' + C.PROMO.label + ' · Hasta ' + bs(C.PROMO.priceBs) + ' por pastel elegible en combo. No aplica a ventas individuales.'
    ];
    for (const combo of C.COMBOS) {
        const info = C.comboPreview(combo, available, today);
        let price = 'Falta precio fijo';
        if (!C.comboProducts(combo, available).length) price = 'Sin sabores disponibles';
        else if (!C.findDrink(combo, available)) price = 'Falta bebida en el catálogo';
        else if (info.min) price = bs(info.min) + (info.max > info.min ? ' – ' + bs(info.max) : '') + (info.promo ? ' · Promo' : '');
        lines.push(combo.name + ' · ' + price);
    }
    box.style.whiteSpace = 'pre-line';
    box.textContent = lines.join('\n');
}

function renderSettingsProducts(products, editProduct, deleteProduct) {
    renderPromoPreview(products);
    const container = document.getElementById('settings-products-list');
    if (!container) return;

    _settingsListState = { products, edit: editProduct, del: deleteProduct };
    _wireSettingsFilters();
    if (typeof syncCategorySelects === 'function') syncCategorySelects();

    // Solo cambia lo que se muestra: no toca precios ni datos.
    const searchEl = /** @type {HTMLInputElement | null} */ (document.getElementById('settings-products-search'));
    const catEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('settings-products-cat'));
    const term = _normSearch(searchEl ? searchEl.value : '');
    const catFilter = catEl ? catEl.value : '';
    const isHidden = p => !!(window.Combos && window.Combos.isHiddenFromSale(p));
    const shown = (products || []).filter(p =>
        (!catFilter || (catFilter === '__ocultos' ? isHidden(p) : (p.category || 'pastelitos') === catFilter)) &&
        (!term || (window.Combos?.matchesName?.(p.name, term) ?? _normSearch(p.name).includes(term)) || (p.sku && _normSearch(p.sku).includes(term)))
    );

    const counter = document.getElementById('settings-products-count');
    if (counter) counter.textContent = shown.length === (products || []).length
        ? `${shown.length} productos`
        : `${shown.length} de ${(products || []).length}`;

    container.innerHTML = '';
    if (shown.length === 0) {
        container.innerHTML = '<div style="padding:1rem;text-align:center;font-size:12px;opacity:.7;">No hay productos con ese filtro.</div>';
        return;
    }

    shown.forEach(p => {
        const item = document.createElement('div');
        item.className = "settings-product-item";

        const catMeta = (typeof getCatalogCategories === 'function' ? getCatalogCategories() : []).find(c => c.slug === p.category);
        let catLabel = catMeta ? catMeta.name : (p.category || 'Pastelitos');
        const hidden = isHidden(p);
        if (hidden) catLabel += p.hidden === true ? ' (🙈 oculto)' : ' (oculto, no se vende)';
        // Solo los ocultos a mano (products.hidden) se vuelven a mostrar desde
        // aquí; las categorías ocultas por código (Combos.HIDDEN) no.
        const canToggle = typeof window.toggleProductHidden === 'function' && (p.hidden === true || !hidden);
        if (hidden) item.style.opacity = '0.6';

        const safeImg = (window.SupabaseManager && typeof window.SupabaseManager.sanitizeImageUrl === 'function')
            ? window.SupabaseManager.sanitizeImageUrl(p.image_url)
            : null;
        const skuTag = p.sku ? ` | SKU: ${escapeHtml(p.sku)}` : '';
        const taxTag = p.tax_exempt === true ? ' | Exento IVA' : '';
        const recipeTag = p.deduct_recipe_on_sale === true ? ' | Receta en venta' : '';
        item.innerHTML = `
            ${safeImg ? `<img src="${escapeHtml(safeImg)}" class="product-thumb" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}
            <div class="settings-product-info">
                <span class="settings-product-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span>
                <span class="settings-product-details">
                    Precio: ${window.EL_PUNO_MODE ? (p.price_bs > 0 ? escapeHtml(bsLabel(p.price_bs)) : 'sin precio en Bs') : `$${(p.price || 0).toFixed(2)}${p.price_bs > 0 ? ` (fijo Bs. ${p.price_bs.toFixed(2)})` : ''}`} | ${catLabel}${skuTag}${taxTag}${recipeTag} | Máx: ${p.max} | Alerta: &le;${p.min} | ${escapeHtml(p.unit)}
                </span>
            </div>
            <div class="settings-actions">
                ${canToggle ? `<button class="btn-settings-action" data-action="toggle-hidden" title="${p.hidden === true ? 'Volver a mostrar' : 'Ocultar (ya no lo vendemos)'}" style="color: ${p.hidden === true ? '#10B981' : 'var(--color-text-muted)'};">
                    <i class="fa-solid ${p.hidden === true ? 'fa-eye' : 'fa-eye-slash'}" style="font-size: 10px;"></i>
                </button>` : ''}
                <button class="btn-settings-action edit" data-action="edit" title="Editar">
                    <i class="fa-solid fa-pen" style="font-size: 10px;"></i>
                </button>
                <button class="btn-settings-action delete" data-action="delete" title="Eliminar">
                    <i class="fa-solid fa-trash-can" style="font-size: 10px;"></i>
                </button>
            </div>
        `;

        item.querySelector('[data-action="edit"]').addEventListener('click', () => {
            editProduct(p.id);
        });
        
        const toggleBtn = item.querySelector('[data-action="toggle-hidden"]');
        if (toggleBtn) toggleBtn.addEventListener('click', () => window.toggleProductHidden(p.id));

        item.querySelector('[data-action="delete"]').addEventListener('click', () => {
            deleteProduct(p.id);
        });

        container.appendChild(item);
    });
}

function renderCategoriesManager(categories, products = [], callbacks = {}) {
    const container = document.getElementById('admin-categories-list');
    if (!container) return;
    const list = (Array.isArray(categories) && categories.length > 0 ? categories : (typeof getCatalogCategories === 'function' ? getCatalogCategories() : []))
        .slice()
        .sort((a, b) => (Number(a.sort_order) || 50) - (Number(b.sort_order) || 50) || String(a.name).localeCompare(String(b.name)));
    if (list.length === 0) {
        container.innerHTML = '<div style="font-size:12px;opacity:.7;padding:0.5rem 0;">Sin categorías registradas.</div>';
        return;
    }
    container.innerHTML = list.map((c, idx) => {
        const count = (products || []).filter(p => (p.category || 'pastelitos') === c.slug).length;
        return `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;padding:0.45rem 0.6rem;border-bottom:1px solid rgba(255,255,255,0.06);">
                <div style="min-width:0;display:flex;align-items:center;gap:0.45rem;">
                    <span>${escapeHtml(c.icon || '📦')}</span>
                    <strong style="font-size:0.82rem;color:#fff;">${escapeHtml(c.name)}</strong>
                    <span style="font-size:0.72rem;color:var(--color-text-muted);">${count} prod.</span>
                </div>
                <div style="display:flex;gap:0.25rem;">
                    <button type="button" class="btn-settings-action" data-cat-up="${escapeHtml(c.slug)}" ${idx === 0 ? 'disabled' : ''} title="Subir">↑</button>
                    <button type="button" class="btn-settings-action" data-cat-down="${escapeHtml(c.slug)}" ${idx === list.length - 1 ? 'disabled' : ''} title="Bajar">↓</button>
                    <button type="button" class="btn-settings-action edit" data-cat-edit="${escapeHtml(c.slug)}" title="Renombrar"><i class="fa-solid fa-pen" style="font-size:10px;"></i></button>
                    <button type="button" class="btn-settings-action delete" data-cat-del="${escapeHtml(c.slug)}" title="Eliminar"><i class="fa-solid fa-trash-can" style="font-size:10px;"></i></button>
                </div>
            </div>`;
    }).join('');
    if (callbacks.onMove) {
        container.querySelectorAll('[data-cat-up]').forEach(b => b.addEventListener('click', () => callbacks.onMove(/** @type {HTMLElement} */ (b).dataset.catUp, -1)));
        container.querySelectorAll('[data-cat-down]').forEach(b => b.addEventListener('click', () => callbacks.onMove(/** @type {HTMLElement} */ (b).dataset.catDown, 1)));
    }
    if (callbacks.onRename) {
        container.querySelectorAll('[data-cat-edit]').forEach(b => b.addEventListener('click', () => callbacks.onRename(/** @type {HTMLElement} */ (b).dataset.catEdit)));
    }
    if (callbacks.onDelete) {
        container.querySelectorAll('[data-cat-del]').forEach(b => b.addEventListener('click', () => callbacks.onDelete(/** @type {HTMLElement} */ (b).dataset.catDel)));
    }
}

/**
 * Toggle admin settings modal visibility
 * @param {boolean} show Open or close
 * @param {Array} products Optional products list to render if opening
 * @param {Function} editProduct Callback for editing a product
 * @param {Function} deleteProduct Callback for deleting a product
 */
function toggleSettingsModal(show, products, editProduct, deleteProduct) {
    if (show) {
        switchView('admin-dashboard');
        // Switch to settings sub-tab
        const tabPrefBtn = document.getElementById('admin-tab-btn-preferences');
        const panelPref = document.getElementById('admin-panel-preferences');
        if (tabPrefBtn && panelPref) {
            const tabBtns = document.querySelectorAll('.admin-tab-btn');
            const panels = document.querySelectorAll('.admin-panel');
            tabBtns.forEach(b => b.classList.remove('active'));
            panels.forEach(p => p.classList.remove('active'));
            tabPrefBtn.classList.add('active');
            panelPref.classList.add('active');
        }
        if (products) {
            renderSettingsProducts(products, editProduct, deleteProduct);
        }
    } else {
        // If they close, switch to dashboard summary
        const tabSummaryBtn = document.getElementById('admin-tab-btn-summary');
        const panelSummary = document.getElementById('admin-panel-summary');
        if (tabSummaryBtn && panelSummary) {
            const tabBtns = document.querySelectorAll('.admin-tab-btn');
            const panels = document.querySelectorAll('.admin-panel');
            tabBtns.forEach(b => b.classList.remove('active'));
            panels.forEach(p => p.classList.remove('active'));
            tabSummaryBtn.classList.add('active');
            panelSummary.classList.add('active');
        }
    }
}

/**
 * Show a sleek toast message at the bottom of the screen
 * @param {string} message Text to display
 * @param {string} iconClass FontAwesome class list (e.g. 'fa-solid fa-circle-check')
 */
let _toastHideTimeout = null;
function showToast(message, iconClass, durationMs = 3500) {
    const toast = document.getElementById('toast');
    const toastMessage = document.getElementById('toast-message');
    const toastIcon = document.getElementById('toast-icon');

    if (!toast || !toastMessage || !toastIcon) return;

    toastMessage.innerText = message;
    toastIcon.innerHTML = `<i class="${iconClass}"></i>`;

    toast.classList.add('show');

    // Un aviso nuevo reemplaza al anterior: su temporizador no debe
    // esconder el nuevo antes de tiempo.
    if (_toastHideTimeout) clearTimeout(_toastHideTimeout);
    const hideTimeout = _toastHideTimeout = setTimeout(() => {
        toast.classList.remove('show');
    }, durationMs);

    toast.onclick = () => {
        clearTimeout(hideTimeout);
        toast.classList.remove('show');
    };
}

// ================= NEW ACCESSIBILITY & SECURITY FUNCTIONS =================

/**
 * Binds the click handlers for the PIN keypad overlay
 * @param {Function} onPINValid Validation callback (returns true if valid)
 */
function initPinKeypad(onPINValid) {
    const input = /** @type {HTMLInputElement | null} */ (document.getElementById('pin-input'));
    if (!input) return;

    input.value = '';
    
    // Create clone and replace to clear old event listeners
    const newInput = /** @type {HTMLInputElement} */ (input.cloneNode(true));
    input.parentNode.replaceChild(newInput, input);

    newInput.addEventListener('input', (e) => {
        const val = newInput.value.trim();
        
        if (val.length >= 4) {
            // Attempt instant match on typing
            const isValid = onPINValid(val, false);
            if (isValid) {
                newInput.value = '';
            } else if (val.length >= 8) {
                // Maximum 8 digits reached without match - trigger final submission failure
                const isFinalValid = onPINValid(val, true);
                if (!isFinalValid) {
                    newInput.value = '';
                }
            }
        }
    });

    newInput.addEventListener('keydown', (e) => {
        if (/** @type {KeyboardEvent} */ (e).key === 'Enter') {
            const val = newInput.value.trim();
            if (val.length >= 4) {
                const isValid = onPINValid(val, true);
                if (!isValid) {
                    newInput.value = '';
                }
            }
        }
    });

    // Tap overlay anywhere to focus
    const overlay = document.getElementById('pin-overlay');
    if (overlay) {
        overlay.onclick = () => {
            newInput.focus();
        };
    }

    // Auto-focus input
    setTimeout(() => {
        newInput.focus();
    }, 300);
}

/**
 * Update the connection status dot
 * @param {'online' | 'local' | 'offline'} status Status mode
 */
function updateConnectionStatus(status) {
    const dot = document.getElementById('conn-status');
    if (!dot) return;

    if (window.SupabaseManager && window.SupabaseManager.isTestEnvironment && window.SupabaseManager.isTestEnvironment()) {
        dot.className = 'conn-status offline';
        dot.style.cssText = "display: inline-flex; align-items: center; justify-content: center; background: linear-gradient(135deg, #7C3AED 0%, #4C1D95 100%); color: #ffffff; padding: 2px 6px; border-radius: 4px; font-size: 9px; font-weight: 900; letter-spacing: 0.05em; border: 1px solid rgba(255,255,255,0.3); height: 16px; font-family: var(--font-sans);";
        dot.innerHTML = `<i class="fa-solid fa-flask" style="margin-right: 3px; font-size: 8px;"></i> MODO PRUEBAS`;
        dot.setAttribute('title', 'Entorno de Pruebas Aislado (No afecta la base de datos oficial)');
        return;
    }

    dot.className = `conn-status ${status}`;

    let title = 'Sincronizado con base de datos (En vivo)';
    if (status === 'local') title = 'Modo Local Activo (Sin Base de Datos)';
    if (status === 'offline') title = 'Sin Internet / Guardando cambios localmente';

    dot.setAttribute('title', title);
}

/**
 * Render ingredients pantry stock levels inside the kitchen view
 * @param {Array} ingredients Current ingredients stock
 * @param {Function} onAddStock Callback when clicked "Comprar" to add stock
 */
function renderIngredientsPantry(ingredients, onAddStock) {
    const kitchen = document.getElementById('view-cocina');
    if (!kitchen) return;
    const old = /** @type {HTMLDetailsElement | null} */ (document.getElementById('kitchen-pantry-card'));
    const pantry = document.createElement('details');
    pantry.id = 'kitchen-pantry-card';
    pantry.open = Boolean(old?.open);
    old?.remove();
    if (!ingredients?.length || !['admin', 'cocina'].includes(currentRole)) return;
    pantry.style.cssText = 'margin:12px 0;padding:12px 16px;border-radius:12px;background:#142a44;color:#f6f1e4';
    const summary = document.createElement('summary');
    summary.style.cssText = 'cursor:pointer;font-weight:700;padding:6px 0';
    const pending = ingredients.filter(i => i.count_pending).length;
    summary.textContent = 'Insumos de cocina' + (pending ? ' · ' + pending + ' sin contar' : '');
    pantry.appendChild(summary);
    for (const ing of ingredients) {
        const line = document.createElement('div');
        line.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 0;border-top:1px solid #38516b;flex-wrap:wrap';
        const label = document.createElement('span');
        label.textContent = ing.name + ' · ' + (ing.count_pending ? 'Sin contar' : Number(ing.stock).toLocaleString('es-VE', { maximumFractionDigits: 4 }) + ' ' + ing.unit);
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = ing.count_pending ? 'Registrar peso' : 'Agregar';
        button.style.cssText = 'background:#ffdc86;color:#13273f;border:0;border-radius:8px;padding:10px;font-weight:700';
        button.onclick = async () => {
            button.disabled = true;
            try { await onAddStock(ing.id, Boolean(ing.count_pending)); }
            finally { button.disabled = false; }
        };
        line.append(label, button);
        pantry.appendChild(line);
    }
    kitchen.appendChild(pantry);
}

// @ts-check
// Preferencias y gestión de productos (crear, editar, borrar, restaurar).
//
// Antes formaba parte de js/app.js. Script clásico (no módulo ES): comparte el
// ámbito global con los demás archivos de js/app/ y js/ui/, así que el orden de
// carga importa. Ese orden vive en sistema/index.html (y se repite en sw.js y
// js/app/index.js; tests/script-order.test.js comprueba que coincidan).

// ================= ADMIN PREFERENCES =================

/**
 * Handle preference toggles changes (sound and vibration checkboxes)
 */
function handlePreferencesChange() {
    const soundVal = /** @type {any} */ (document.getElementById('pref-sound')).checked;
    const vibrateVal = /** @type {any} */ (document.getElementById('pref-vibrate')).checked;
    const supUrl = /** @type {any} */ (document.getElementById('pref-supabase-url')).value.trim();
    const supKey = /** @type {any} */ (document.getElementById('pref-supabase-key')).value.trim();

    const keysChanged = preferences.supabaseUrl !== supUrl || preferences.supabaseKey !== supKey;

    preferences.sound = soundVal;
    preferences.vibration = vibrateVal;
    preferences.supabaseUrl = supUrl;
    preferences.supabaseKey = supKey;

    window.StorageManager.savePreferences(preferences);
    
    if (vibrateVal) {
        triggerHaptic(15);
    }

    if (keysChanged) {
        console.log("Supabase connection credentials changed. Re-initializing...");
        const initialized = window.SupabaseManager.init();
        if (initialized) {
            window.UIManager.updateConnectionStatus('online');
            loadAllDataFromSupabase();
            window.SupabaseManager.subscribeToChanges(handleRealtimeDbUpdate);
        } else {
            window.UIManager.updateConnectionStatus('local');
            loadAllDataFromLocalStorage();
        }
    }
}

// ================= PRODUCT EDITING =================

/** ¿El formulario "Nuevo Producto" está en precio fijo en Bs? */
function isNewPriceFixedBs() {
    const mode = /** @type {any} */ (document.getElementById('new-price-mode'));
    return !window.EL_PUNO_MODE && !!mode && mode.value === 'bs';
}

/**
 * "Nuevo Producto": muestra solo el campo del precio elegido ($ o Bs fijo) y
 * la referencia en dólares del precio fijo.
 */
function updateNewPriceMode() {
    const fixedMode = isNewPriceFixedBs();
    const usdEl = /** @type {any} */ (document.getElementById('new-price'));
    const bsEl = /** @type {any} */ (document.getElementById('new-price-bs-fixed'));
    const hintEl = document.getElementById('new-price-bs-fixed-hint');
    if (!usdEl || !bsEl) return;
    // El campo que no se usa se desactiva: oculto y con un valor inválido
    // impediría guardar.
    usdEl.disabled = fixedMode;
    usdEl.closest('.form-field').classList.toggle('hidden', fixedMode);
    bsEl.disabled = !fixedMode;
    bsEl.required = fixedMode;
    bsEl.closest('.form-field').classList.toggle('hidden', !fixedMode);
    if (!fixedMode) bsEl.value = '';
    if (hintEl) {
        const fixed = parseFloat(bsEl.value) || 0;
        const rate = window.bcvRate || bcvRate || 0;
        hintEl.textContent = fixed > 0 && rate > 0
            ? `Se cobra siempre Bs. ${fixed.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}, aunque cambie la tasa. Hoy ≈ $${(fixed / rate).toFixed(2)}.`
            : 'No cambia con la tasa del dólar.';
    }
    previewProductMargin('new');
}

/**
 * Add a new product to list from configuration panel
 * @param {Event} e Submit event
 */
function addNewProduct(e) {
    e.preventDefault();
    
    const nameInput = /** @type {any} */ (document.getElementById('new-name'));
    const maxInput = /** @type {any} */ (document.getElementById('new-max'));
    const minInput = /** @type {any} */ (document.getElementById('new-min'));
    const unitSelect = /** @type {any} */ (document.getElementById('new-unit'));
    const priceInput = /** @type {any} */ (document.getElementById('new-price'));
    const costInput = /** @type {any} */ (document.getElementById('new-cost'));
    const categorySelect = /** @type {any} */ (document.getElementById('new-category'));

    const name = nameInput.value.trim();
    const max = parseInt(maxInput.value);
    const min = parseInt(minInput.value);
    const unit = unitSelect.value;
    const fixedMode = isNewPriceFixedBs();
    const priceBs = fixedMode
        ? Math.round((parseFloat(/** @type {any} */ (document.getElementById('new-price-bs-fixed')).value) || 0) * 100) / 100
        : 0;
    const rate = window.bcvRate || bcvRate || 0;
    // Con precio fijo, products.price guarda la referencia en $ de hoy. Se
    // calcula solo al crear: después nada lo reescribe (regla de Gustavo).
    const price = fixedMode
        ? (rate > 0 ? Math.round(priceBs / rate * 100) / 100 : 0)
        : parseFloat(priceInput.value) || 0;
    const cost = parseFloat(costInput.value) || 0;
    const category = categorySelect.value;

    if (!name) return;
    if (fixedMode && !(priceBs > 0)) {
        alert("Escribe el precio fijo en bolívares.");
        return;
    }

    triggerHaptic(15);

    const id = name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, '_');

    if (products.some(p => p.id === id)) {
        alert("Ya existe un producto con un nombre similar.");
        return;
    }

    const newProd = { id, name, stock: max, min, max, unit, price, cost, category, initial_stock: max };
    // EL PUÑO: el precio que se escribe es en Bs y queda como precio fijo.
    if (window.EL_PUNO_MODE && price > 0) newProd.price_bs = price;
    if (fixedMode) newProd.price_bs = priceBs;
    products.push(newProd);
    window.StorageManager.saveProducts(products);

    // Postgres recalcula products.stock desde stock_movements (migración 033):
    // sin esta carga inicial, la primera venta dejaba el producto en negativo.
    // Va después del producto para que el movimiento no llegue antes que él.
    if (window.SupabaseManager.isConfigured()) {
        Promise.resolve(window.SupabaseManager.upsertProduct(newProd))
            .then(() => recordStockMovement(newProd, max, 'load'));
    }

    window.UIManager.renderSettingsProducts(products, editProductPrompt, deleteProduct);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);

    /** @type {any} */ (document.getElementById('add-product-form')).reset();
    updateNewPriceMode();
    window.UIManager.showToast(`✨ "${name}" agregado con éxito.`, "fa-solid fa-plus");
    logActivity("Producto Agregado", `Nuevo producto registrado: ${name} (Precio: ${fixedMode ? `Bs. ${priceBs.toFixed(2)} fijo` : `$${price.toFixed(2)}`}, Max: ${max})`);
}

function sanitizeLocalProductImageUrl(url) {
    if (window.SupabaseManager && typeof window.SupabaseManager.sanitizeImageUrl === 'function') {
        return window.SupabaseManager.sanitizeImageUrl(url);
    }
    if (typeof url !== 'string') return null;
    const t = url.trim();
    if (!t || /\s/.test(t)) return null;
    for (let i = 0; i < t.length; i++) {
        const code = t.charCodeAt(i);
        if (code < 0x20 || code === 0x7f) return null;
    }
    if (t.startsWith('/img/') || /^https:\/\/[^/]+/i.test(t)) return t;
    return null;
}

function renderEditProductImagePreview(url) {
    const img = /** @type {any} */ (document.getElementById('edit-prod-image-preview'));
    const status = document.getElementById('edit-prod-image-status');
    const safe = sanitizeLocalProductImageUrl(url);
    if (img) {
        if (safe) {
            img.src = safe;
            img.classList.remove('hidden');
        } else {
            img.removeAttribute('src');
            img.classList.add('hidden');
        }
    }
    if (status) {
        if (!url || !String(url).trim()) {
            status.textContent = 'Sin foto (se muestra el ícono de categoría).';
        } else if (safe) {
            status.textContent = 'Foto lista para mostrarse en caja y menú web.';
        } else {
            status.textContent = 'URL no válida: usa https:// o /img/.';
        }
    }
}

async function compressProductImage(file, maxSize = 720, quality = 0.82) {
    if (!file || typeof document === 'undefined' || typeof window.createImageBitmap !== 'function') {
        return file;
    }
    try {
        const bitmap = await window.createImageBitmap(file);
        const scale = Math.min(1, maxSize / Math.max(bitmap.width || 1, bitmap.height || 1));
        const width = Math.max(1, Math.round((bitmap.width || 1) * scale));
        const height = Math.max(1, Math.round((bitmap.height || 1) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return file;
        ctx.drawImage(bitmap, 0, 0, width, height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        return blob || file;
    } catch {
        return file;
    }
}

function editProductPrompt(id) {
    const product = products.find(p => p.id === id);
    if (!product) return;

    triggerHaptic(15);

    /** @type {any} */ (document.getElementById('edit-prod-id')).value = product.id;
    /** @type {any} */ (document.getElementById('edit-prod-name')).value = product.name;
    /** @type {any} */ (document.getElementById('edit-prod-price')).value = product.price !== undefined ? product.price : 1.50;
    /** @type {any} */ (document.getElementById('edit-prod-cost')).value = product.cost !== undefined ? product.cost : 0;
    /** @type {any} */ (document.getElementById('edit-prod-price-bs-fixed')).value = product.price_bs > 0 ? product.price_bs : '';
    /** @type {any} */ (document.getElementById('edit-prod-category')).value = product.category || 'pastelitos';
    /** @type {any} */ (document.getElementById('edit-prod-stock')).value = product.stock !== undefined ? product.stock : 0;
    /** @type {any} */ (document.getElementById('edit-prod-max')).value = product.max !== undefined ? product.max : 20;
    /** @type {any} */ (document.getElementById('edit-prod-min')).value = product.min !== undefined ? product.min : 6;
    const skuEl = /** @type {any} */ (document.getElementById('edit-prod-sku'));
    if (skuEl) skuEl.value = product.sku || '';
    const taxExemptEl = /** @type {any} */ (document.getElementById('edit-prod-tax-exempt'));
    if (taxExemptEl) taxExemptEl.checked = product.tax_exempt === true;
    const deductRecipeEl = /** @type {any} */ (document.getElementById('edit-prod-deduct-recipe'));
    if (deductRecipeEl) deductRecipeEl.checked = product.deduct_recipe_on_sale === true;
    const recipesBox = document.getElementById('edit-prod-recipes-box');
    if (recipesBox) {
        recipesBox.classList.toggle('hidden', product.deduct_recipe_on_sale !== true);
        if (product.deduct_recipe_on_sale === true) {
            renderEditProductRecipes(product.id);
        }
    }
    const imgUrlEl = /** @type {any} */ (document.getElementById('edit-prod-image-url'));
    if (imgUrlEl) imgUrlEl.value = product.image_url || '';
    renderEditProductImagePreview(product.image_url || '');

    updateEditPriceBsPreview();
    renderEditHiddenButton(product);

    document.getElementById('edit-product-modal').classList.remove('hidden');
}

/**
 * Renderiza el editor inline de ingredientes (en g/ml por unidad) dentro de #edit-product-modal.
 * Es retrocompatible: si la tabla `product_recipes` (migración 079) aún no existe en la base,
 * `fetchProductRecipes` devuelve [] sin romper la edición del producto.
 * @param {string} productId
 */
async function renderEditProductRecipes(productId) {
    const selectEl = /** @type {HTMLSelectElement | null} */ (document.getElementById('edit-prod-recipe-ingredient'));
    const listEl = document.getElementById('edit-prod-recipes-list');
    const statusEl = document.getElementById('edit-prod-recipe-status');
    if (!selectEl || !listEl || !statusEl) return;

    const kgIngredients = Array.isArray(ingredients)
        ? ingredients.filter(i => i && i.id && (i.unit === 'kg' || !i.unit))
        : [];
    if (kgIngredients.length > 0) {
        selectEl.innerHTML = kgIngredients
            .map(i => `<option value="${escapeHtml(i.id)}">${escapeHtml(i.name || i.id)}</option>`)
            .join('');
    } else {
        selectEl.innerHTML = '<option value="" disabled selected>Sin ingredientes en kg</option>';
    }

    listEl.innerHTML = '<span class="field-hint">Cargando receta…</span>';
    let rows = [];
    if (window.SupabaseManager?.isConfigured?.() && typeof window.SupabaseManager.fetchProductRecipes === 'function') {
        rows = await window.SupabaseManager.fetchProductRecipes(productId);
    }

    if (!Array.isArray(rows) || rows.length === 0) {
        listEl.innerHTML = '';
        statusEl.textContent = 'Sin ingredientes configurados aún.';
        return;
    }

    const byId = new Map(kgIngredients.map(i => [i.id, i.name || i.id]));
    listEl.innerHTML = rows.map(row => {
        const label = byId.get(row.ingredient_id) || row.ingredient_id;
        return `
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; font-size: 0.78rem; padding: 0.25rem 0.45rem; background: rgba(255,255,255,0.03); border-radius: 6px;">
                <span style="color: var(--color-white); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(label)}</span>
                <span style="display: flex; align-items: center; gap: 0.45rem; flex-shrink: 0;">
                    <strong style="color: var(--color-gold);">${Number(row.grams_per_unit)} g</strong>
                    <button type="button" class="btn-settings-action delete" data-del-recipe-ing="${escapeHtml(row.ingredient_id)}" title="Quitar ingrediente" style="font-size: 11px;">✕</button>
                </span>
            </div>
        `;
    }).join('');

    const calc = window.RecipeCalculator?.computeDirectSaleDeductionKg
        ? window.RecipeCalculator.computeDirectSaleDeductionKg(rows, 1)
        : {};
    const totalKg = Object.values(calc).reduce((sum, v) => sum + Number(v || 0), 0);
    const totalG = Math.round(totalKg * 1000 * 100) / 100;
    statusEl.textContent = `Descuento por unidad: ${totalG} g (${(Math.round(totalKg * 10000) / 10000)} kg).`;
}

function previewProductMargin(prefix) {
    /** @returns {any} */
    const field = key => document.getElementById(prefix + '-' + key);
    const output = field('margin');
    if (!output) return;
    const original = prefix === 'edit-prod' && products.find(p => p.id === field('id').value);
    const rate = Number(window.bcvRate || bcvRate);
    const fixed = Number(field('price-bs-fixed')?.value);
    const price = Math.round((fixed > 0 ? fixed : Number(field('price').value) * rate) * 100) / 100;
    const entered = Number(field('cost').value);
    const useUsd = original?.cost_usd > 0 && Math.abs(entered - (Number(original.cost) || 0)) <= 0.005;
    const cost = useUsd ? window.AnalyticsManager.productCostBs(original, rate) : entered;
    output.style.color = 'var(--color-text-muted)';
    if ((!(fixed > 0) || useUsd) && !(rate > 0)) {
        output.textContent = 'Margen pendiente de tasa.';
    } else if (!(cost > 0) || !(price > 0)) {
        output.textContent = cost > 0 ? 'Falta el precio para calcular el margen.' : 'Falta el costo para calcular el margen.';
    } else {
        const amount = Math.round(price * 100) - Math.round(cost * 100);
        const format = n => n.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        output.textContent = 'Margen bruto estimado por unidad · Bs. ' + format(amount / 100) +
            ' (' + format(amount / price) + ' %)' + (useUsd ? ' · Costo en USD convertido a Bs.' : '');
        if (amount < 0) output.style.color = 'var(--color-danger)';
    }
}

function updateEditPriceBsPreview() {
    previewProductMargin('edit-prod');
    const priceEl = /** @type {any} */ (document.getElementById('edit-prod-price'));
    const bsEl = document.getElementById('edit-prod-price-bs');
    if (priceEl && bsEl) {
        const price = parseFloat(priceEl.value) || 0;
        const rate = window.bcvRate || bcvRate || 1;
        const bsVal = price * rate;
        bsEl.innerHTML = `<i class="fa-solid fa-calculator" style="font-size: 9px;"></i> ≈ Bs. ${bsVal.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    const fixedEl = /** @type {any} */ (document.getElementById('edit-prod-price-bs-fixed'));
    const hintEl = document.getElementById('edit-prod-price-bs-fixed-hint');
    if (fixedEl && hintEl && window.EL_PUNO_MODE) {
        // EL PUÑO: solo Bs, sin referencia en dólares.
        const fixed = parseFloat(fixedEl.value) || 0;
        hintEl.textContent = fixed > 0 ? `Se cobra ${bsLabel(fixed)}.` : 'Sin precio en Bs: este producto no se puede vender.';
    } else if (fixedEl && hintEl) {
        const fixed = parseFloat(fixedEl.value) || 0;
        const rate = window.bcvRate || bcvRate || 0;
        hintEl.textContent = fixed > 0 && rate > 0
            ? `Se cobra Bs. ${fixed.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} fijo. Hoy ≈ $${(fixed / rate).toFixed(2)}. El precio en $ no cambia.`
            : 'Vacío: se cobra el precio en dólares.';
    }
}

/**
 * Ocultar / volver a mostrar un producto en la caja y en el menú web
 * (products.hidden, migración 057). No borra nada: el producto, su precio y
 * sus ventas siguen en la base, y cierres e informes suman igual.
 * @param {string} id Product identifier
 */
async function toggleProductHidden(id) {
    const product = products.find(p => p.id === id);
    if (!product) return;
    const hide = product.hidden !== true;
    triggerHaptic(15);

    if (hide && !confirm(`¿Ocultar "${product.name}"?\n\nDeja de salir en la caja y en el menú web. No se borra nada: su precio y sus ventas quedan guardados, y lo puedes volver a mostrar cuando quieras.`)) return;

    if (window.SupabaseManager.isConfigured()) {
        const result = await window.SupabaseManager.setProductHidden(id, hide);
        if (result === 'sin-sql') {
            window.UIManager.showToast("⚠️ Falta activar esta opción: corre primero el SQL de \"ocultar productos\" en Supabase.", "fa-solid fa-triangle-exclamation");
            return;
        }
        if (result !== 'ok') {
            window.UIManager.showToast("⚠️ No se pudo guardar (¿sin conexión?). Prueba de nuevo.", "fa-solid fa-wifi");
            return;
        }
    }

    product.hidden = hide;
    window.StorageManager.saveProducts(products);

    // Si estaba en la cuenta abierta, se queda ahí (ya se iba a vender);
    // solo deja de salir en la lista.
    window.UIManager.renderSettingsProducts(products, editProductPrompt, deleteProduct);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
    if (window.UIManager.updateKitchenBadge) window.UIManager.updateKitchenBadge(products);
    renderEditHiddenButton(product);
    window.UIManager.showToast(hide ? `🙈 "${product.name}" oculto. Ya no sale en la caja ni en la web.` : `👁️ "${product.name}" vuelve a salir en la caja y en la web.`, hide ? "fa-solid fa-eye-slash" : "fa-solid fa-eye");
    logActivity(hide ? "Producto Oculto" : "Producto Visible", `${hide ? 'Ocultado' : 'Vuelve a mostrarse'}: ${product.name}`);
}

/** Botón de ocultar/mostrar dentro de "Editar producto". */
function renderEditHiddenButton(product) {
    const btn = document.getElementById('btn-edit-prod-hidden');
    const idEl = /** @type {any} */ (document.getElementById('edit-prod-id'));
    if (!btn || !product || !idEl || idEl.value !== product.id) return;
    const hidden = product.hidden === true;
    btn.dataset.hidden = hidden ? '1' : '0';
    btn.innerHTML = hidden
        ? '<i class="fa-solid fa-eye"></i> Oculto · Volver a mostrar en la caja'
        : '<i class="fa-solid fa-eye-slash"></i> Ya no lo vendemos · Ocultar';
    const note = document.getElementById('edit-prod-hidden-note');
    if (note) note.textContent = hidden
        ? 'No sale en la caja ni en el menú web. Sus ventas y su precio siguen guardados.'
        : 'Ocultar no borra nada: sus ventas y su precio quedan guardados.';
}

/**
 * Remove product from list
 * @param {string} id Product identifier
 */
function deleteProduct(id) {
    const product = products.find(p => p.id === id);
    if (!product) return;

    triggerHaptic(15);

    if (confirm(`¿Estás seguro de que quieres eliminar "${product.name}"?`)) {
        triggerHaptic(15);
        products = products.filter(p => p.id !== id);
        window.StorageManager.saveProducts(products);

        if (window.SupabaseManager.isConfigured()) {
            window.SupabaseManager.deleteProduct(id);
        }

        window.UIManager.renderSettingsProducts(products, editProductPrompt, deleteProduct);
        window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
        window.UIManager.showToast("🗑️ Producto eliminado.", "fa-solid fa-trash");
        logActivity("Producto Eliminado", `Eliminado del menú: ${product.name}`);
    }
}

/**
 * Restores the inventory to the factory-default items and clears sales log
 */
function restoreDefaultProducts() {
    triggerHaptic(15);
    if (confirm("¿Estás seguro de reiniciar a los productos por defecto? Esto borrará tus cambios e historial de caja.")) {
        triggerHaptic(20);
        
        if (window.SupabaseManager.isConfigured()) {
            products.forEach(p => window.SupabaseManager.deleteProduct(p.id));
            salesLog.forEach(s => window.SupabaseManager.voidSale(s.uuid, "Restauración de productos por defecto"));
            expenses.forEach(e => window.SupabaseManager.deleteExpense(e.uuid));
            debts.forEach(d => window.SupabaseManager.deleteDebt(d.uuid));
            replenishments.forEach(r => window.SupabaseManager.deleteReplenishment(r.uuid));
        }

        products = window.StorageManager.resetToDefaults();
        ingredients = window.StorageManager.loadIngredients(); // reset ingredients too

        if (window.SupabaseManager.isConfigured()) {
            products.forEach(p => window.SupabaseManager.upsertProduct(p));
            ingredients.forEach(i => window.SupabaseManager.upsertIngredient(i));
        }

        salesLog = [];
        expenses = [];
        debts = [];
        replenishments = [];
        
        renderAllViews();
        
        window.UIManager.showToast("🔄 Sistema reiniciado con éxito.", "fa-solid fa-rotate-left");
    }
}

// ================= CATEGORÍAS EDITABLES (migración 077) =================

function _refreshCategoriesUI() {
    window.productCategories = productCategories;
    if (window.StorageManager && window.StorageManager.saveCategories) {
        window.StorageManager.saveCategories(productCategories);
    }
    if (window.UIManager) {
        if (typeof window.UIManager.syncCategorySelects === 'function') {
            window.UIManager.syncCategorySelects(productCategories);
        }
        if (typeof window.UIManager.renderCategoriesManager === 'function') {
            window.UIManager.renderCategoriesManager(productCategories, products, {
                onRename: handleRenameCategory,
                onMove: handleMoveCategory,
                onDelete: handleDeleteCategory
            });
        }
    }
    renderAllViews();
}

async function handleAddCategory(e) {
    e.preventDefault();
    if (currentRole !== 'admin') {
        window.UIManager.showToast('🔒 Solo el Administrador puede crear categorías.', 'fa-solid fa-lock');
        return;
    }
    const nameEl = /** @type {any} */ (document.getElementById('new-cat-name'));
    const iconEl = /** @type {any} */ (document.getElementById('new-cat-icon'));
    const orderEl = /** @type {any} */ (document.getElementById('new-cat-order'));
    const name = nameEl ? nameEl.value.trim() : '';
    if (!name) return;
    const slug = window.StorageManager.slugifyCategory(name);
    if (!slug) {
        window.UIManager.showToast('⚠️ Escribe un nombre válido para la categoría.', 'fa-solid fa-triangle-exclamation');
        return;
    }
    if (!Array.isArray(productCategories) || productCategories.length === 0) {
        productCategories = window.StorageManager.loadCategories();
    }
    if (productCategories.some(c => c.slug === slug)) {
        window.UIManager.showToast(`⚠️ Ya existe la categoría "${name}".`, 'fa-solid fa-triangle-exclamation');
        return;
    }
    const cat = {
        slug,
        name: name.slice(0, 80),
        icon: (iconEl && iconEl.value.trim()) ? iconEl.value.trim().slice(0, 12) : '📦',
        sort_order: orderEl && orderEl.value !== '' ? (parseInt(orderEl.value, 10) || 60) : ((productCategories.length + 1) * 10),
        active: true
    };
    productCategories.push(cat);
    productCategories.sort((a, b) => (Number(a.sort_order) || 50) - (Number(b.sort_order) || 50) || a.name.localeCompare(b.name));
    if (window.SupabaseManager && window.SupabaseManager.isConfigured() && navigator.onLine) {
        await window.SupabaseManager.upsertProductCategory(cat);
    }
    if (nameEl) nameEl.value = '';
    if (iconEl) iconEl.value = '';
    if (orderEl) orderEl.value = '';
    _refreshCategoriesUI();
    window.UIManager.showToast(`🏷️ Categoría "${cat.name}" creada.`, 'fa-solid fa-tag');
    logActivity('Categoría Creada', `${cat.icon} ${cat.name} (${cat.slug})`);
}

async function handleRenameCategory(slug) {
    if (currentRole !== 'admin') return;
    const cat = (productCategories || []).find(c => c.slug === slug);
    if (!cat) return;
    const nextName = prompt(`Nuevo nombre para "${cat.name}":`, cat.name);
    if (nextName === null) return;
    const trimmed = nextName.trim();
    if (!trimmed) return;
    cat.name = trimmed.slice(0, 80);
    if (window.SupabaseManager && window.SupabaseManager.isConfigured() && navigator.onLine) {
        await window.SupabaseManager.upsertProductCategory(cat);
    }
    _refreshCategoriesUI();
    window.UIManager.showToast(`✏️ Categoría actualizada a "${cat.name}".`, 'fa-solid fa-pen');
}

async function handleMoveCategory(slug, dir) {
    if (currentRole !== 'admin') return;
    const list = (productCategories || []).slice().sort((a, b) => (Number(a.sort_order) || 50) - (Number(b.sort_order) || 50) || a.name.localeCompare(b.name));
    const idx = list.findIndex(c => c.slug === slug);
    const swapIdx = idx + (dir < 0 ? -1 : 1);
    if (idx < 0 || swapIdx < 0 || swapIdx >= list.length) return;
    const tmp = list[idx];
    list[idx] = list[swapIdx];
    list[swapIdx] = tmp;
    list.forEach((c, i) => { c.sort_order = (i + 1) * 10; });
    productCategories = list;
    if (window.SupabaseManager && window.SupabaseManager.isConfigured() && navigator.onLine) {
        await Promise.all([
            window.SupabaseManager.upsertProductCategory(list[idx]),
            window.SupabaseManager.upsertProductCategory(list[swapIdx])
        ]);
    }
    _refreshCategoriesUI();
}

async function handleDeleteCategory(slug) {
    if (currentRole !== 'admin') return;
    const cat = (productCategories || []).find(c => c.slug === slug);
    if (!cat) return;
    const usedCount = (products || []).filter(p => (p.category || 'pastelitos') === slug).length;
    if (usedCount > 0) {
        window.UIManager.showToast(`⚠️ No puedes borrar "${cat.name}": ${usedCount} producto(s) la usan.`, 'fa-solid fa-triangle-exclamation');
        return;
    }
    if (!confirm(`¿Eliminar la categoría "${cat.name}"?`)) return;
    productCategories = productCategories.filter(c => c.slug !== slug);
    if (window.SupabaseManager && window.SupabaseManager.isConfigured() && navigator.onLine) {
        await window.SupabaseManager.deleteProductCategory(slug);
    }
    _refreshCategoriesUI();
    window.UIManager.showToast(`🗑️ Categoría "${cat.name}" eliminada.`, 'fa-solid fa-trash');
}

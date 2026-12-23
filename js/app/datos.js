// @ts-check
// Carga de datos (Supabase/local), estadísticas del panel, usuarios y tiempo real.
//
// Antes formaba parte de js/app.js. Script clásico (no módulo ES): comparte el
// ámbito global con los demás archivos de js/app/ y js/ui/, así que el orden de
// carga importa. Ese orden vive en sistema/index.html (y se repite en sw.js y
// js/app/index.js; tests/script-order.test.js comprueba que coincidan).

// ================= DATA SYNCHRONIZATION FROM CLOUD =================

// Tracks the last time data was actually confirmed fresh from Supabase (a
// full poll or a live realtime message), shown in Resumen so a stale device
// (screen locked/backgrounded, browser throttles its timers) is visibly
// distinguishable from a live one instead of silently showing an old number.
let lastSyncAt = null;

function markSyncFresh() {
    lastSyncAt = new Date();
    updateSyncFreshnessDisplay();
}

function updateSyncFreshnessDisplay() {
    const el = document.getElementById('resumen-last-sync');
    if (!el || !lastSyncAt) return;
    const seconds = Math.max(0, Math.floor((Date.now() - lastSyncAt.getTime()) / 1000));
    let text;
    if (seconds < 5) {
        text = 'justo ahora';
    } else if (seconds < 60) {
        text = `hace ${seconds}s`;
    } else {
        const minutes = Math.floor(seconds / 60);
        text = `hace ${minutes} min`;
    }
    el.innerHTML = `<i class="fa-solid fa-rotate"></i> Actualizado ${text}`;
}

/**
 * Loads today's records and stocks from Supabase database
 */
async function loadAllDataFromSupabase() {
    console.log("Loading dashboard statistics and logs from Supabase...");
    
    const SM = window.SupabaseManager;

    // Velocidad (2026-12-09): antes todo iba en cadena -- app_config, y
    // recién después productos, ventas, gastos, etc. Con internet lento cada
    // paso es medio segundo o más. Ahora lo que no depende del cierre de
    // jornada (productos, deudas, reposiciones, insumos, pedidos web) sale ya,
    // en paralelo con app_config. Las ventas y gastos dependen del último
    // cierre: si este equipo no tiene ventas pendientes de subir, se piden ya
    // con el último cierre conocido y, si app_config trae otro, se vuelven a
    // pedir. Mismo resultado que antes, una espera menos.
    const othersPromise = Promise.all([
        SM.fetchProducts(),
        SM.fetchDebts(),
        SM.fetchReplenishments(),
        SM.fetchIngredients(),
        SM.fetchPedidosOnline()
    ]);
    let guessedFilter = null;
    let salesPromise = null;
    // Cuándo salió la consulta de ventas que se va a usar: lo que este equipo
    // subió después de ese momento puede no venir en la respuesta.
    let salesFetchStartedAt = Date.now();
    const hasPendingSales = ((window.StorageManager.loadPendingSales && window.StorageManager.loadPendingSales()) || []).length > 0;
    if (!hasPendingSales && SM.getSalesFilterTime) {
        guessedFilter = SM.hasServerLastClose()
            ? SM.getSalesFilterTime()
            : (window.StorageManager.loadLastCloseTime() || SM.getSalesFilterTime());
        salesFetchStartedAt = Date.now();
        salesPromise = Promise.all([SM.fetchSales(guessedFilter), SM.fetchExpenses(guessedFilter)]);
        // Si al final no se usa, que un error no quede como promesa rechazada suelta.
        salesPromise.catch(() => {});
    }

    // 1. Fetch app configuration first (to get exchange rate, 2FA status, and day close timestamps)
    const supConfig = await SM.fetchAppConfig();
    if (supConfig) {
        bcvRate = brandRate(parseFloat(supConfig.bcv_rate) || 732.48);
        useAutoBcv = supConfig.use_auto_bcv !== false;
        window.bcvRate = bcvRate;
        window.StorageManager.saveBcvPreferences(bcvRate, useAutoBcv);


        // Load Day Close status
        if (window.SupabaseManager.getDbSupportsLastClose() && supConfig.last_close_time) {
            lastCloseTime = supConfig.last_close_time;
            window.StorageManager.saveLastCloseTime(lastCloseTime);
        } else {
            lastCloseTime = window.StorageManager.loadLastCloseTime();
        }

        // Sync DOM components
        const autoCheckbox = /** @type {any} */ (document.getElementById('pref-bcv-auto'));
        const bcvRateInput = /** @type {any} */ (document.getElementById('pref-bcv-rate'));
        const headerBcvInput = /** @type {any} */ (document.getElementById('header-bcv-rate-input'));
        if (autoCheckbox) autoCheckbox.checked = useAutoBcv;
        if (bcvRateInput) {
            bcvRateInput.value = bcvRate;
            bcvRateInput.disabled = useAutoBcv;
        }
        if (headerBcvInput) headerBcvInput.value = bcvRate;

        // NOTE: the live BCV rate is NOT fetched here. This function runs on the
        // periodic background re-sync, and calling fetchBcvRate() on every cycle
        // meant two slow external API calls + (pre-guard) a full re-render every
        // time. The rate is refreshed on its own schedule: on app load, every
        // 6h, on tab-focus when >=6h stale, and on day close. Any rate another
        // device pushed is still picked up above via supConfig.bcv_rate.
    } else {
        lastCloseTime = window.StorageManager.loadLastCloseTime();
    }

    // 1b. Antes de leer las ventas, subir las que este equipo tenga
    // pendientes (hechas sin conexión): así el servidor ya las trae y no se
    // confunden con ventas borradas.
    await SM.flushPendingSales();

    // 2. Ventas y gastos con el cierre ya confirmado por app_config. Si la
    // descarga adelantada usó ese mismo cierre, sirve tal cual; si no (otro
    // equipo cerró la jornada, o app_config no respondió), se piden de nuevo
    // exactamente como antes.
    // (fetchUsers() used to run here too -- it always failed against a 'users'
    // table that doesn't exist (public.profiles replaced it), and its result
    // was discarded either way since supUsers was never truthy. Removed to
    // stop the guaranteed PGRST205 warning and wasted round-trip on every load.)
    if (!salesPromise || !supConfig || SM.getSalesFilterTime() !== guessedFilter) {
        salesFetchStartedAt = Date.now();
        salesPromise = Promise.all([SM.fetchSales(), SM.fetchExpenses()]);
    }
    const [[supSales, supExpenses], [supProducts, supDebts, supRepls, supIng, supPedidos]] = await Promise.all([
        salesPromise,
        othersPromise
    ]);

    if (supPedidos) {
        pedidosOnline = supPedidos;
    }

    // Save and load products (auto-merge missing default products like dulces)
    if (supProducts && supProducts.length > 0) {
        products = supProducts.map(p => ({
            ...p,
            category: window.StorageManager ? window.StorageManager.getProductCategory(p) : (p.category || 'pastelitos')
        }));
    } else {
        products = window.StorageManager.loadProducts();
    }

    window.StorageManager.saveProducts(products);
    
    // Save and load sales (merge local sales if any were saved offline or during schema mismatch)
    const deletedUuidsSet = new Set(window.StorageManager.loadDeletedSalesUuids() || []);
    const lastCloseDate = lastCloseTime ? window.parseUTCTimestamp(lastCloseTime) : null;

    const rawLocalSales = (window.StorageManager.loadSalesLog() || []).filter(s => !s.uuid || !deletedUuidsSet.has(s.uuid));
    const localSales = rawLocalSales.filter(s => {
        if (!s || !s.timestamp) return false;
        if (lastCloseDate) {
            try {
                return window.parseUTCTimestamp(s.timestamp) >= lastCloseDate;
            } catch (e) {
                return false;
            }
        }
        return true;
    });

    if (supSales && supSales.length > 0) {
        const pendingRenames = new Map();
        if (window.StorageManager && window.StorageManager.loadPendingMutations) {
            for (const op of window.StorageManager.loadPendingMutations()) {
                if (op && op.kind === 'upsert_sale' && op.payload && op.payload.uuid && op.payload.name) {
                    pendingRenames.set(op.payload.uuid, {
                        name: op.payload.name,
                        payment_method: op.payload.payment_method || null
                    });
                }
            }
        }
        const cleanSupSales = supSales
            .filter(s => !s.uuid || !deletedUuidsSet.has(s.uuid))
            .map(s => {
                if (pendingRenames.size === 0 || !pendingRenames.has(s.uuid)) return s;
                const pending = pendingRenames.get(s.uuid);
                return {
                    ...s,
                    name: pending.name,
                    ...(pending.payment_method ? { payment_method: pending.payment_method } : {})
                };
            });
        const supUuids = new Set(cleanSupSales.map(s => s.uuid));
        const missingLocal = localSales.filter(s => s.uuid && !supUuids.has(s.uuid));

        // Una venta que está en ESTE equipo pero no en el servidor puede ser:
        //  a) una venta real de este equipo que todavía no se pudo subir
        //     (está en la cola de pendientes) -> se queda en la caja y se
        //     reintenta sola; nunca va a cuarentena;
        //  b) una fila que un admin borró o corrigió en el servidor -> no se
        //     re-inserta sola (bug "La guaira", 2026-08-14: re-insertar a
        //     ciegas resucitaba cuentas corregidas), va a cuarentena para que
        //     una persona la revise ("Limpiar Caché").
        // Hasta la v1.0.67 todo caía en (b): sin PowerSync no quedaba
        // registro de qué ventas faltaban por subir, y las ventas hechas con
        // el internet caído desaparecían de la caja (28/11/2026).
        // También cuentan como "de este equipo, en camino" las que el
        // servidor confirmó mientras esta consulta ya iba en camino: no
        // vienen en la respuesta pero tampoco fueron borradas.
        const pendingUuids = new Set((window.StorageManager.loadPendingSales() || []).map(s => s.uuid));
        if (SM.salesConfirmedSince) {
            SM.salesConfirmedSince(salesFetchStartedAt - 2000).forEach(u => pendingUuids.add(u));
        }
        const stillPending = missingLocal.filter(s => pendingUuids.has(s.uuid));
        const unexplained = missingLocal.filter(s => !pendingUuids.has(s.uuid));

        salesLog = applyInFlightSaleRenames([...cleanSupSales, ...stillPending]);

        if (unexplained.length > 0) {
            window.StorageManager.addQuarantinedSales(
                unexplained,
                'Faltaba en el servidor tras la sincronización'
            );
            console.warn(`${unexplained.length} local sale(s) missing from the server -- moved to quarantine for manual review.`, unexplained.map(s => s.uuid));
        }
        if (stillPending.length > 0) {
            console.warn(`${stillPending.length} venta(s) de este equipo siguen pendientes de subir; se mantienen en la caja.`);
        }

        // Si algo en cuarentena ya está en el servidor (recuperado a mano o
        // subido por otro intento), ya no hace falta revisarlo.
        window.StorageManager.removeQuarantinedSalesByUuid(Array.from(supUuids));
        window.StorageManager.saveSalesLog(salesLog);
    } else if (localSales.length > 0) {
        salesLog = localSales;
    } else {
        salesLog = [];
    }

    // Clean any temporary auto-injected test sales from salesLog and sanitize integrity
    salesLog = sanitizeDataIntegrity(salesLog.filter(s => !s.uuid || !s.uuid.startsWith('chica_')));
    window.StorageManager.saveSalesLog(salesLog);

    // Save and load expenses
    if (supExpenses) {
        expenses = supExpenses;
        window.StorageManager.saveExpenses(expenses);
    } else {
        expenses = window.StorageManager.loadExpenses();
    }

    // Save and load debts
    if (supDebts) {
        debts = supDebts;
        window.StorageManager.saveDebts(debts);
    } else {
        debts = window.StorageManager.loadDebts();
    }

    // Save and load replenishments (never resurrect a batch already loaded into
    // the vitrina -- its DELETE may not have committed before this fetch ran)
    const consumedRepls = new Set(window.StorageManager.loadConsumedReplenishmentUuids());
    if (supRepls) {
        replenishments = supRepls.filter(r => !consumedRepls.has(r.uuid));
        window.StorageManager.saveReplenishments(replenishments);
    } else {
        replenishments = window.StorageManager.loadReplenishments().filter(r => !consumedRepls.has(r.uuid));
    }

    // Save and load raw ingredients
    if (supIng && supIng.length > 0) {
        ingredients = supIng;
        window.StorageManager.saveIngredients(ingredients);
    } else {
        ingredients = window.StorageManager.loadIngredients();
    }

    // Categorías editables (migración 077)
    if (window.SupabaseManager && typeof window.SupabaseManager.fetchProductCategories === 'function') {
        const supCats = await window.SupabaseManager.fetchProductCategories().catch(() => null);
        if (Array.isArray(supCats) && supCats.length > 0) {
            productCategories = supCats;
            window.StorageManager.saveCategories(productCategories);
        } else {
            productCategories = window.StorageManager.loadCategories();
        }
    } else {
        productCategories = window.StorageManager.loadCategories();
    }
    window.productCategories = productCategories;
    if (window.UIManager && typeof window.UIManager.syncCategorySelects === 'function') {
        window.UIManager.syncCategorySelects(productCategories);
    }

    // Refresco general (al abrir, cada 3 min, al volver a la app): puede reusar
    // la semana de ventas del Resumen si se bajó hace < 60 s y no cambió nada.
    renderAllViews({ statsMaxAgeMs: 60 * 1000 });
    markSyncFresh();
}

/**
 * Fallback to standard offline localStorage values
 */
function loadAllDataFromLocalStorage() {
    products = window.StorageManager.loadProducts();
    salesLog = sanitizeDataIntegrity(window.StorageManager.loadSalesLog());
    expenses = window.StorageManager.loadExpenses();
    debts = window.StorageManager.loadDebts();
    replenishments = window.StorageManager.loadReplenishments();
    ingredients = window.StorageManager.loadIngredients();
    productCategories = window.StorageManager.loadCategories ? window.StorageManager.loadCategories() : [];
    window.productCategories = productCategories;
    if (window.UIManager && typeof window.UIManager.syncCategorySelects === 'function') {
        window.UIManager.syncCategorySelects(productCategories);
    }
    
    const bcvPrefs = window.StorageManager.loadBcvPreferences();
    bcvRate = brandRate(bcvPrefs.bcvRate || 732.48);
    bcvEurRate = parseFloat(bcvPrefs.bcvEurRate) || 0;
    useAutoBcv = bcvPrefs.useAutoBcv !== false;
    window.bcvRate = bcvRate;
    window.bcvEurRate = bcvEurRate;
    


    // Load last close time from localStorage
    lastCloseTime = window.StorageManager.loadLastCloseTime();

    renderAllViews();
}

// Velocidad (2026-11-16): la semana de ventas del Resumen del admin se bajaba
// completa en CADA renderAllViews -- al abrir la app se pedía 2-3 veces seguidas
// (applyUserRole y luego el refresco general), y otra vez en cada foco/refresco.
// Ahora la ruta de refresco general (loadAllDataFromSupabase) puede reusar la
// última descarga si tiene menos de `statsMaxAgeMs` Y no llegó ninguna venta,
// gasto o cierre por tiempo real desde entonces (adminStatsDataVersion). Todas
// las demás llamadas (abrir la pestaña, después de cobrar, cierre de jornada,
// deshacer/corregir) siguen bajando datos frescos como antes.
let adminStatsDataVersion = 0;
let adminStatsDataCache = null; // { data, at, version }
let adminStatsDataInFlight = null; // { promise, version }
function invalidateAdminStatsCache() {
    adminStatsDataVersion++;
}
async function fetchAdminStatsData(maxAgeMs) {
    if (maxAgeMs > 0) {
        const c = adminStatsDataCache;
        if (c && c.version === adminStatsDataVersion && (Date.now() - c.at) < maxAgeMs) {
            return c.data;
        }
        // Ya hay una descarga en camino y nada cambió desde que empezó: esperarla
        // en vez de pedir lo mismo otra vez.
        const f = adminStatsDataInFlight;
        if (f && f.version === adminStatsDataVersion) {
            return f.promise;
        }
    }
    const versionAtStart = adminStatsDataVersion;
    const promise = window.SupabaseManager.fetchStatsData();
    const entry = { promise, version: versionAtStart };
    adminStatsDataInFlight = entry;
    try {
        const data = await promise;
        if (data && Array.isArray(data.sales)) {
            adminStatsDataCache = { data, at: Date.now(), version: versionAtStart };
        }
        return data;
    } finally {
        if (adminStatsDataInFlight === entry) adminStatsDataInFlight = null;
    }
}

async function loadAndRenderAdminStats(opts = {}) {
    if (currentRole !== 'admin') return;
    const statsMaxAgeMs = opts.statsMaxAgeMs || 0;

    // Se dispara ya mismo, en paralelo con todo lo demás: fetchActivityLogs()
    // ya trae su propio fallback a localStorage si no hay Supabase configurado
    // o si la red falla, así que no depende de la rama online de abajo y no
    // vale la pena bloquear el resto del render esperándolo.
    const recentActivityPromise = window.SupabaseManager.fetchActivityLogs();

    let statsSales = salesLog;
    let statsExpenses = expenses;
    // Arranca en false y solo sube si el fetch responde: offline, `statsSales`
    // sigue siendo el turno local y los deltas quedan ocultos en vez de mentir.
    let gotFullHistory = false;
    // Gastos de la semana tal como llegaron de Supabase. Se guarda aparte de
    // `statsExpenses` porque abajo ese puede quedarse con el dato local si la
    // semana no tuvo gastos, y para el delta necesitamos saber la diferencia
    // entre "no hubo gastos" y "no tengo el historial".
    let weekExpenses = null;

    if (window.SupabaseManager.isConfigured() && navigator.onLine) {
        try {
            const data = await fetchAdminStatsData(statsMaxAgeMs);
            if (data && Array.isArray(data.sales)) {
                // Merge Supabase stats data with local salesLog to ensure 100% of sales are captured
                const supUuids = new Set(data.sales.map(s => s.uuid));
                const localUnsynced = salesLog.filter(s => s.uuid && !supUuids.has(s.uuid));
                statsSales = [...data.sales, ...localUnsynced];
                gotFullHistory = true;
                if (Array.isArray(data.expenses)) {
                    const supExpUuids = new Set(data.expenses.map(e => e.uuid));
                    const localExpUnsynced = expenses.filter(e => e.uuid && !supExpUuids.has(e.uuid));
                    weekExpenses = [...data.expenses, ...localExpUnsynced];
                }
                if (data.expenses && data.expenses.length > 0) {
                    statsExpenses = weekExpenses;
                }
            }
        } catch(e) {
            console.error("Failed to load historical stats from Supabase", e);
        }
    }

    // Cache statsSales globally for toggle rendering
    adminStatsSales = statsSales;
    adminStatsExpenses = weekExpenses || statsExpenses;
    adminStatsFullHistory = gotFullHistory;
    loadAndRenderUsersManagement();
    window.UIManager.renderStats(statsSales, statsExpenses, products, {
        fullHistory: gotFullHistory,
        deltaExpenses: adminStatsExpenses
    });
    window.UIManager.renderHourlyStats(adminStatsSales, hourlyActiveMode);
    window.UIManager.renderCriticalStockAlerts(products, handleQuickReplenishment);
    loadAndRenderSalePriceAlerts();
    window.UIManager.renderPaymentAndCategoryStats(statsSales, products, paymentStatsFilter, categoryStatsFilter);

    try {
        window.UIManager.renderRecentActivity(await recentActivityPromise);
    } catch (e) {
        console.error("Failed to load recent activity for Resumen", e);
    }
}

/**
 * Aviso "Precios a revisar" del Resumen (migración 050). No bloquea el resto
 * del panel: si falla o no hay conexión, simplemente no se muestra.
 */
async function loadAndRenderSalePriceAlerts() {
    if (currentRole !== 'admin' || !window.SupabaseManager || !window.SupabaseManager.fetchSalePriceAlerts) return;
    const alerts = await window.SupabaseManager.fetchSalePriceAlerts();
    window.UIManager.renderSalePriceAlerts(alerts, async (saleUuid) => {
        const ok = await window.SupabaseManager.markSalePriceAlertReviewed(saleUuid, currentUser ? currentUser.name : null);
        if (ok) logActivity('Precio revisado', `Venta ${saleUuid} marcada como revisada en "Precios a revisar"`);
        return ok;
    });
}

async function mostrarMermas() {
    const panel = document.getElementById('registro-mermas');
    if (!panel || currentRole !== 'admin') return;
    const form = /** @type {any} */ (document.getElementById('form-merma'));
    const prod = /** @type {any} */ (document.getElementById('merma-producto'));
    const qty = /** @type {any} */ (document.getElementById('merma-cantidad'));
    const motivo = /** @type {any} */ (document.getElementById('merma-motivo'));
    const info = document.getElementById('mermas-periodo');
    const boton = form.querySelector('button');
    const anterior = prod.value;
    prod.replaceChildren(new window.Option('Selecciona producto', ''));
    for (const p of products.filter(x => !x.hidden && x.stock > 0)) {
        prod.add(new window.Option(p.name + ' · ' + p.stock + ' disponibles', p.id, false, p.id === anterior));
    }
    const db = window.SupabaseManager.isConfigured() && window.SupabaseManager.getClient();
    boton.disabled = !db || !!form.dataset.busy;
    if (!db) { info.textContent = 'Se necesita conexión al inventario para registrar mermas.'; return; }
    form.onsubmit = async event => {
        event.preventDefault();
        const p = products.find(x => x.id === prod.value);
        const n = Number(qty.value);
        if (currentRole !== 'admin' || form.dataset.busy) return;
        if (!p || !Number.isInteger(n) || n <= 0 || n > p.stock) {
            info.textContent = 'Revisa las unidades disponibles.';
            return;
        }
        const causa = motivo.value;
        if (!confirm('¿Descontar ' + n + ' de ' + p.name + ' por ' + causa.toLowerCase() + '?')) return;
        const firma = JSON.stringify([p.id,n,causa]);
        if (form.dataset.firma !== firma) {
            form.dataset.firma = firma;
            form.dataset.id = crypto.randomUUID();
        }
        boton.disabled = true;
        form.dataset.busy = '1';
        try {
            const stock = await window.SupabaseManager.operacionCaja('cl_merma', {
                p_id: form.dataset.id, p_producto: p.id, p_cantidad: n, p_motivo: causa, p_equipo: myDeviceId
            });
            if (stock == null) { info.textContent = 'Merma sin confirmar. Actualiza el inventario antes de reintentar.'; return; }
            delete form.dataset.firma;
            p.stock = Number(stock);
            window.StorageManager.saveProducts(products);
            form.reset();
            logActivity('Merma de vitrina', p.name + ' ×' + n + ' · ' + causa);
            window.UIManager.showToast('Merma registrada. Quedan ' + stock + ' unidades.', 'fa-solid fa-check');
        } finally {
            delete form.dataset.busy;
            boton.disabled = false;
        }
        await mostrarMermas();
    };
    const desde = new Date(Date.now() - 30 * 86400000).toISOString();
    const { data, error } = await db.from('stock_movements').select('product_id,delta,note')
        .eq('type','count_down').like('note','Merma: %').gte('created_at',desde)
        .order('created_at',{ascending:false}).limit(500);
    if (error) { info.textContent = 'No se pudo consultar el historial de mermas.'; return; }
    const grupos = new Map();
    let total = 0;
    for (const m of data) {
        const clave = (products.find(x => x.id === m.product_id)?.name || m.product_id) + ' · ' + m.note.slice(7);
        grupos.set(clave, (grupos.get(clave) || 0) - m.delta);
        total -= m.delta;
    }
    info.textContent = total + ' unidades descartadas' + (data.length === 500 ? ' en los últimos 500 movimientos' : '') + '.';
    for (const [clave, n] of [...grupos].sort((a,b) => b[1]-a[1])) {
        const linea = document.createElement('div');
        linea.textContent = clave + ' ×' + n;
        info.appendChild(linea);
    }
}

async function loadAndRenderAnalytics(forceRefetch = false) {
    if (currentRole !== 'admin') return;

    const panelMerma = /** @type {any} */ (document.getElementById('registro-mermas'));
    if (panelMerma) {
        panelMerma.ontoggle = () => { if (panelMerma.open) mostrarMermas(); };
        if (panelMerma.open) mostrarMermas();
    }
    const container = document.getElementById('admin-analytics-container');
    const hasCached = Array.isArray(analyticsSalesCache[analyticsRangeDays]);

    if (forceRefetch) {
        delete analyticsSalesCache[analyticsRangeDays];
        delete analyticsOrdersSummaryCache[analyticsRangeDays];
        delete analyticsOrdersCache[analyticsRangeDays];
        delete analyticsDiscountsCache[analyticsRangeDays];
    }

    if (!hasCached || forceRefetch) {
        if (container) {
            container.innerHTML = `<div style="font-size: 0.85rem; color: var(--color-text-muted); text-align: center; padding: 1.5rem 0;">Cargando historial de ventas...</div>`;
        }
        let fromIso = null;
        if (analyticsRangeDays > 0) {
            const startDate = new Date();
            startDate.setDate(startDate.getDate() - analyticsRangeDays);
            startDate.setHours(0, 0, 0, 0);
            fromIso = startDate.toISOString();
        }
        if (window.SupabaseManager.isConfigured() && navigator.onLine) {
            try {
                const [history, ordersSummary, recentOrders, discountsSummary] = await Promise.all([
                    window.SupabaseManager.fetchSalesHistory(analyticsRangeDays),
                    typeof window.SupabaseManager.fetchOrdersSummary === 'function'
                        ? window.SupabaseManager.fetchOrdersSummary(fromIso, null).catch(() => null)
                        : Promise.resolve(null),
                    typeof window.SupabaseManager.fetchOrders === 'function'
                        ? window.SupabaseManager.fetchOrders(fromIso, null, 40).catch(() => [])
                        : Promise.resolve([]),
                    typeof window.SupabaseManager.fetchDiscountsSummary === 'function'
                        ? window.SupabaseManager.fetchDiscountsSummary(fromIso, null).catch(() => null)
                        : Promise.resolve(null)
                ]);
                analyticsSalesCache[analyticsRangeDays] = history;
                analyticsOrdersSummaryCache[analyticsRangeDays] = ordersSummary;
                analyticsOrdersCache[analyticsRangeDays] = Array.isArray(recentOrders) ? recentOrders : [];
                analyticsDiscountsCache[analyticsRangeDays] = discountsSummary;
            } catch (e) {
                console.error("Failed to load sales history for analytics", e);
                analyticsSalesCache[analyticsRangeDays] = [];
                analyticsOrdersSummaryCache[analyticsRangeDays] = null;
                analyticsOrdersCache[analyticsRangeDays] = [];
                analyticsDiscountsCache[analyticsRangeDays] = null;
            }
        } else {
            // Offline / not configured: fall back to whatever is already in
            // memory (the current operational window, not the requested
            // range) -- the toast is what keeps a shorter/emptier-than-
            // expected chart from reading as "poco se vendió" instead of
            // "no se pudo traer el historial completo".
            requireOnline('El historial completo de Análisis');
            analyticsSalesCache[analyticsRangeDays] = salesLog;
            analyticsOrdersSummaryCache[analyticsRangeDays] = null;
            analyticsOrdersCache[analyticsRangeDays] = [];
            analyticsDiscountsCache[analyticsRangeDays] = null;
        }
    }

    const salesHistory = analyticsSalesCache[analyticsRangeDays] || [];
    const targetWeekday = getAnalyticsPrepWeekday();
    const targetLabel = analyticsPrepMode === 'tomorrow' ? 'Mañana' : 'Hoy';
    window.UIManager.renderSalesAnalytics(salesHistory, products, targetWeekday, targetLabel, {
        ordersSummary: analyticsOrdersSummaryCache[analyticsRangeDays] || null,
        recentOrders: analyticsOrdersCache[analyticsRangeDays] || [],
        discountsSummary: analyticsDiscountsCache[analyticsRangeDays] || null
    });
}

async function loadAndRenderUsersManagement() {
    systemUsers = window.StorageManager ? window.StorageManager.loadUsers() : [];
    
    let supabaseProfiles = null;
    let profilesFetchFailed = false;
    if (window.SupabaseManager && window.SupabaseManager.isConfigured() && navigator.onLine) {
        try {
            supabaseProfiles = await window.SupabaseManager.fetchProfiles();
            if (supabaseProfiles === null) {
                profilesFetchFailed = true;
            } else {
                // profiles is the real source of truth now (see signUpNewUser /
                // setProfileActive) -- keep a local cache so the panel still
                // shows something sensible while offline, instead of whatever
                // was left over from the old localStorage-only user flow.
                systemUsers = supabaseProfiles;
                if (window.StorageManager) window.StorageManager.saveUsers(systemUsers);
            }
        } catch (e) {
            console.error("Failed to fetch Supabase profiles:", e);
            profilesFetchFailed = true;
        }
    }

    window.UIManager.renderUsersManagement(
        systemUsers,
        (userToEdit) => openUserModal(userToEdit),
        (userIdToDeactivate) => deactivateUserHandler(userIdToDeactivate)
    );

    const userSelect = document.getElementById('select-admin-target-user');
    if (userSelect) {
        const displayUsers = (supabaseProfiles && supabaseProfiles.length > 0) ? supabaseProfiles : systemUsers;
        if (displayUsers && displayUsers.length > 0) {
            userSelect.innerHTML = displayUsers.map(u => {
                // Label the role the user actually has, not one guessed from
                // their username -- mislabelling here is how an admin picks
                // the wrong account when assigning a PIN.
                const roleKey = (u.role || '').toLowerCase();
                const roleLabel = roleKey === 'admin' ? 'Admin' : (roleKey === 'cocina' ? 'Cocina' : 'Ventas');
                const displayName = u.name || u.username;
                return `<option value="${escapeHtml(u.id)}">${escapeHtml(displayName)} (${roleLabel})</option>`;
            }).join('');
        } else if (profilesFetchFailed) {
            // Distinguish "the fetch failed" from "there are genuinely zero
            // users" -- this used to silently show "No hay usuarios" (or get
            // stuck on the HTML's "Cargando usuarios..." placeholder) with no
            // indication that the real problem was a dead/expired session,
            // not an empty staff list. Re-entering via quick PIN instead of a
            // full login is the most common way the Supabase Auth session
            // goes stale mid-shift.
            userSelect.innerHTML = `<option value="">⚠️ No se pudo cargar -- volvé a iniciar sesión completa</option>`;
        } else {
            userSelect.innerHTML = `<option value="">No hay usuarios</option>`;
        }
    }
}

function openUserModal(user = null) {
    const modal = document.getElementById('user-modal');
    if (!modal) return;

    const usernameInput = /** @type {any} */ (document.getElementById('user-modal-username'));
    const usernameNote = document.getElementById('user-modal-username-note');
    const passwordField = document.getElementById('user-modal-password-field');
    const passwordNote = document.getElementById('user-modal-password-note');
    const passwordInput = /** @type {any} */ (document.getElementById('user-modal-password'));

    document.getElementById('user-modal-title').textContent = user ? '✏️ Editar Usuario' : '➕ Nuevo Usuario';
    /** @type {any} */ (document.getElementById('user-modal-id')).value = user ? user.id : '';
    /** @type {any} */ (document.getElementById('user-modal-name')).value = user ? (user.name || '') : '';
    /** @type {any} */ (document.getElementById('user-modal-username')).value = user ? (user.username || '') : '';
    /** @type {any} */ (document.getElementById('user-modal-role')).value = user ? user.role : 'venta';

    passwordInput.value = '';
    // A real password can't be shown back (it's never stored anywhere this
    // app can read it) and can't be changed for an existing account without
    // a service-role Admin API call, which a browser-only client doesn't
    // have. Editing is name/role only; creating still needs a password.
    const isEditing = !!user;
    usernameInput.readOnly = isEditing;
    usernameNote.classList.toggle('hidden', !isEditing);
    passwordField.classList.toggle('hidden', isEditing);
    passwordInput.required = !isEditing;
    passwordNote.classList.toggle('hidden', !isEditing);

    modal.classList.remove('hidden');
}

function closeUserModal() {
    const modal = document.getElementById('user-modal');
    if (modal) modal.classList.add('hidden');
}

async function deactivateUserHandler(id) {
    if (!confirm("¿Desactivar este usuario? No va a poder iniciar sesión hasta que lo reactives.")) return;
    if (!window.SupabaseManager.isConfigured()) {
        window.UIManager.showToast("⚠️ Conexión con Supabase no disponible.", "fa-solid fa-wifi");
        return;
    }
    const ok = await window.SupabaseManager.setProfileActive(id, false);
    if (ok) {
        window.UIManager.showToast("🚫 Usuario desactivado.", "fa-solid fa-user-slash");
        logActivity("Usuario Desactivado", `Usuario ${id} desactivado por admin`);
    } else {
        window.UIManager.showToast("❌ No se pudo desactivar el usuario.", "fa-solid fa-circle-xmark");
    }
    loadAndRenderUsersManagement();
}

/**
 * Triggers rendering for all active templates
 */
function renderAllViews(opts = {}) {
    window.UIManager.renderSearchBar(handleSearchChange);
    window.UIManager.renderCategoryFilterBar(activeCategory, handleCategoryChange, products);
    window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
    window.UIManager.renderActiveCart(currentCart, handleAddToCart, handleRemoveFromCart, handleClearCart, handleCheckoutCart);
    window.UIManager.renderPendingDispatches(replenishments, confirmReceipt);
    window.UIManager.renderCashRegister(salesLog, expenses);
    window.UIManager.renderSalesHistory(salesLog, handleUndoSale, handleEditSale);
    window.UIManager.renderClientesView(salesLog, handleUndoSale, handleEditSale, markTransactionAsPaid, products);
    window.UIManager.renderCocina(products, deliverProduct, replenishments, salesLog);

    window.UIManager.renderExpenses(expenses, deleteExpense);
    window.UIManager.renderDebts(debts, settleDebtPayment, deletePaidDebt);
    window.UIManager.renderIngredientsPantry(ingredients, addIngredientStock);

    if (currentRole === 'admin' || currentRole === 'local') {
        window.UIManager.renderPedidosOnline(pedidosOnline, handleConfirmPedido, handleRechazarPedido);
        window.UIManager.updatePedidosBadge(pedidosOnline);
    }

    if (currentRole === 'admin') {
        loadAndRenderAdminStats({ statsMaxAgeMs: opts.statsMaxAgeMs || 0 });
        updateAdminDashboard();
    }
    if (window.InventoryManager && window.InventoryManager.updateLowStockUI) {
        window.InventoryManager.updateLowStockUI(products, ingredients, currentRole);
    }
}

/**
 * Handle real-time PostgreSQL updates, syncing memory state and re-rendering grids
 * @param {string} tableName Updated table key
 */
// Realtime sends ONE event per sale row, and an account is one row per item,
// so a 10-item account arrived as 10 events -- each one used to repaint
// Caja, Historial, Cuentas Activas (and the admin charts) from scratch,
// keeping the till busy and making the new account show up late. The data
// is still patched per event; only the repaint is coalesced into one, a
// moment after the burst settles.
let realtimeSalesRenderTimer = null;
function scheduleRealtimeSalesRender() {
    if (realtimeSalesRenderTimer) clearTimeout(realtimeSalesRenderTimer);
    realtimeSalesRenderTimer = setTimeout(() => {
        realtimeSalesRenderTimer = null;
        window.UIManager.renderCashRegister(salesLog, expenses);
        window.UIManager.renderSalesHistory(salesLog, handleUndoSale);
        window.UIManager.renderClientesView(salesLog, handleUndoSale, handleEditSale, markTransactionAsPaid, products);
        if (currentRole === 'admin') {
            // `expenses` (turno actual) se mantiene como tercer argumento para
            // no alterar los totales que ya pintaba; el delta usa el cache de
            // la semana vía `deltaExpenses`.
            window.UIManager.renderStats(adminStatsSales, expenses, products, {
                fullHistory: adminStatsFullHistory,
                deltaExpenses: adminStatsExpenses
            });
            window.UIManager.renderHourlyStats(adminStatsSales, hourlyActiveMode);
            window.UIManager.renderPaymentAndCategoryStats(adminStatsSales, products, paymentStatsFilter, categoryStatsFilter);
        }
    }, 120);
}

async function handleRealtimeDbUpdate(tableName, payload) {
    console.log(`Realtime postgres update detected for table: ${tableName}`, payload);
    markSyncFresh();
    if (!payload || tableName === 'sales' || tableName === 'expenses' || tableName === 'app_config' || tableName === 'all') {
        invalidateAdminStatsCache();
    }

    // Fallback: If no payload is supplied, perform standard full fetch
    if (!payload || !payload.eventType) {
        performFullFetch(tableName);
        return;
    }

    const { eventType, new: newRow, old: oldRow } = payload;

    if (tableName === 'products') {
        if (eventType === 'DELETE') {
            products = products.filter(p => p.id !== oldRow.id);
        } else {
            const idx = products.findIndex(p => p.id === newRow.id);
            const formatted = {
                id: newRow.id,
                name: newRow.name,
                stock: parseInt(newRow.stock),
                min: parseInt(newRow.min),
                max: parseInt(newRow.max),
                unit: newRow.unit,
                price: parseFloat(newRow.price) || 0,
                cost: parseFloat(newRow.cost) || 0,
                cost_usd: newRow.cost_usd != null ? (parseFloat(newRow.cost_usd) || null) : null,
                // Sin esto, un cambio en vivo de cualquier producto le borraba
                // el precio fijo en Bs en este equipo hasta recargar.
                price_bs: newRow.price_bs != null ? (parseFloat(newRow.price_bs) || null) : null,
                // Oculto desde "Editar producto" (migración 057).
                hidden: newRow.hidden === true,
                category: newRow.category || 'pastelitos',
                initial_stock: (newRow.initial_stock !== null && newRow.initial_stock !== undefined) ? parseInt(newRow.initial_stock) : parseInt(newRow.stock)
            };
            if (idx !== -1) {
                products[idx] = formatted;
            } else {
                products.push(formatted);
            }
        }
        window.StorageManager.saveProducts(products);
        window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
        window.UIManager.renderCocina(products, deliverProduct, replenishments, salesLog);
        window.UIManager.updateKitchenBadge(products);
        window.UIManager.renderClientesView(salesLog, handleUndoSale, handleEditSale, markTransactionAsPaid, products);
        if (currentRole === 'admin') {
            window.UIManager.renderCriticalStockAlerts(products, handleQuickReplenishment);
        }
    } else if (tableName === 'sales') {
        const startOfDay = new Date();
        startOfDay.setHours(0,0,0,0);
        const filterTime = lastCloseTime ? window.parseUTCTimestamp(lastCloseTime) : startOfDay;

        if (eventType === 'DELETE' || (newRow && newRow.voided_at)) {
            // Plan B, Task 7: a voided sale (spec §5.2) must vanish from the
            // register/reports exactly like the DELETE this used to only
            // handle -- without this check the row stayed patched into
            // salesLog with voided_at set but nothing here ever looks at
            // that field, so it would keep counting toward totals forever.
            const uuidToRemove = eventType === 'DELETE' ? (oldRow && oldRow.uuid) : (newRow && newRow.uuid);
            if (uuidToRemove) {
                salesLog = salesLog.filter(s => s && s.uuid !== uuidToRemove);
            }
        } else {
            const safeName = (newRow && typeof newRow.name === 'string') ? newRow.name
                : ((newRow && typeof newRow.product_name === 'string') ? newRow.product_name : '');
            if (!newRow || !newRow.uuid || !safeName) {
                return;
            }
            const normalizedTs = (window.SupabaseManager && typeof window.SupabaseManager.normalizeSaleTimestamp === 'function')
                ? window.SupabaseManager.normalizeSaleTimestamp(newRow.timestamp)
                : newRow.timestamp;
            const saleDate = window.parseUTCTimestamp(normalizedTs);
            if (saleDate >= filterTime) {
                const idx = salesLog.findIndex(s => s.uuid === newRow.uuid);
                const formatted = {
                    uuid: newRow.uuid,
                    productId: newRow.product_id,
                    name: safeName,
                    price: parseFloat(newRow.price) || 0,
                    cost_at_sale: (newRow.cost_at_sale !== null && newRow.cost_at_sale !== undefined) ? parseFloat(newRow.cost_at_sale) : null,
                    bcv_rate: (newRow.bcv_rate !== null && newRow.bcv_rate !== undefined) ? parseFloat(newRow.bcv_rate) : null,
                    payment_method: newRow.payment_method || null,
                    timestamp: normalizedTs
                };
                // Si este equipo ya la cobró y el nombre nuevo va en camino,
                // no dejar que el aviso de la inserción la vuelva a "pendiente".
                if (inFlightSaleRenames.has(formatted.uuid)) {
                    const pending = inFlightSaleRenames.get(formatted.uuid);
                    formatted.name = typeof pending === 'string' ? pending : pending.name;
                    if (pending && typeof pending === 'object' && pending.payment_method) {
                        formatted.payment_method = pending.payment_method;
                    }
                }
                if (idx !== -1) {
                    if (eventType === 'INSERT' && isSaleRowPaid(salesLog[idx]) && !isSaleRowPaid(formatted)) {
                        formatted.name = salesLog[idx].name;
                        formatted.payment_method = salesLog[idx].payment_method || formatted.payment_method;
                    }
                    salesLog[idx] = formatted;
                } else {
                    salesLog.push(formatted);
                }
            }
        }
        window.StorageManager.saveSalesLog(salesLog);
        pnlCache = {}; // an incoming sale changes P&L numbers — force a refetch on next tab open / refresh
        scheduleRealtimeSalesRender();
        if (currentRole === 'admin') {
            if (eventType === 'DELETE' || (newRow && newRow.voided_at)) {
                const uuidToRemove = eventType === 'DELETE' ? (oldRow && oldRow.uuid) : (newRow && newRow.uuid);
                if (uuidToRemove) {
                    adminStatsSales = adminStatsSales.filter(s => s.uuid !== uuidToRemove);
                } else if (oldRow && oldRow.timestamp) {
                    adminStatsSales = adminStatsSales.filter(s => s.timestamp !== oldRow.timestamp);
                }
            } else if (eventType === 'INSERT' || eventType === 'UPDATE') {
                const statName = (newRow && typeof newRow.name === 'string') ? newRow.name
                    : ((newRow && typeof newRow.product_name === 'string') ? newRow.product_name : '');
                if (!statName) return;
                const statTs = (window.SupabaseManager && typeof window.SupabaseManager.normalizeSaleTimestamp === 'function')
                    ? window.SupabaseManager.normalizeSaleTimestamp(newRow.timestamp)
                    : newRow.timestamp;
                const statFormatted = {
                    uuid: newRow.uuid,
                    productId: newRow.product_id,
                    name: statName,
                    price: parseFloat(newRow.price) || 0,
                    timestamp: statTs
                };
                const idx = statFormatted.uuid
                    ? adminStatsSales.findIndex(s => s.uuid === statFormatted.uuid)
                    : adminStatsSales.findIndex(s => s.timestamp === statFormatted.timestamp && s.productId === statFormatted.productId);
                if (idx !== -1) {
                    adminStatsSales[idx] = statFormatted;
                } else {
                    adminStatsSales.push(statFormatted);
                }
            }
            // (admin charts repaint inside scheduleRealtimeSalesRender)
        }
    } else if (tableName === 'expenses') {
        const startOfDay = new Date();
        startOfDay.setHours(0,0,0,0);
        const filterTime = lastCloseTime ? window.parseUTCTimestamp(lastCloseTime) : startOfDay;

        // Any categorized expense (arriendo/sueldos/servicios/otros/…) is logged
        // from the Ganancias/Gastos admin tab and belongs only to the P&L —
        // it must never enter the shift ledger on any device (the cash register /
        // day-close is currency-blind and would mis-count a Bs row as USD).
        // Only the counter quick-expense, which carries NO category, flows through.
        const inboundCat = (newRow && newRow.category ? String(newRow.category).toLowerCase() : '');
        if (eventType !== 'DELETE' && inboundCat !== '') {
            return;
        }

        if (eventType === 'DELETE') {
            expenses = expenses.filter(e => e.uuid !== oldRow.uuid);
        } else {
            const expDate = window.parseUTCTimestamp(newRow.timestamp);
            if (expDate > filterTime) {
                const idx = expenses.findIndex(e => e.uuid === newRow.uuid);
                const formatted = {
                    uuid: newRow.uuid,
                    description: newRow.description,
                    amount: parseFloat(newRow.amount) || 0,
                    timestamp: newRow.timestamp
                };
                if (idx !== -1) {
                    expenses[idx] = formatted;
                } else {
                    expenses.push(formatted);
                }
            }
        }
        window.StorageManager.saveExpenses(expenses);
        window.UIManager.renderCashRegister(salesLog, expenses);
        window.UIManager.renderExpenses(expenses, deleteExpense);
        if (currentRole === 'admin') {
            // Mismo patrón que la rama `sales` de este handler: sin `opts`, un
            // evento de gasto en tiempo real ocultaba los chips de delta (recién
            // agregados) y volvía a los totales locales del turno en vez del
            // cache semanal, haciendo que las cifras "parpadearan" según qué
            // tabla disparó el último evento.
            window.UIManager.renderStats(adminStatsSales, expenses, products, {
                fullHistory: adminStatsFullHistory,
                deltaExpenses: adminStatsExpenses
            });
        }
    } else if (tableName === 'debts' || tableName === 'debt_payments') {
        const actualizadas = await window.SupabaseManager.fetchDebts();
        if (!actualizadas) return;
        debts = actualizadas;
        window.StorageManager.saveDebts(debts);
        window.UIManager.renderDebts(debts, settleDebtPayment, deletePaidDebt);
    } else if (tableName === 'replenishments') {
        if (eventType === 'DELETE') {
            replenishments = replenishments.filter(r => r.uuid !== oldRow.uuid);
        } else if (!window.StorageManager.loadConsumedReplenishmentUuids().includes(newRow.uuid)) {
            const idx = replenishments.findIndex(r => r.uuid === newRow.uuid);
            const formatted = {
                uuid: newRow.uuid,
                productId: newRow.product_id,
                name: newRow.name,
                amount: parseInt(newRow.amount),
                unit: newRow.unit,
                status: newRow.status,
                timestamp: newRow.timestamp
            };
            if (idx !== -1) {
                replenishments[idx] = formatted;
            } else {
                replenishments.push(formatted);
            }
        }
        window.StorageManager.saveReplenishments(replenishments);
        window.UIManager.renderPendingDispatches(replenishments, confirmReceipt);
        window.UIManager.renderCocina(products, deliverProduct, replenishments, salesLog);
    } else if (tableName === 'ingredients') {
        if (eventType === 'DELETE') {
            ingredients = ingredients.filter(i => i.id !== oldRow.id);
        } else {
            const idx = ingredients.findIndex(i => i.id === newRow.id);
            const formatted = {
                id: newRow.id,
                name: newRow.name,
                stock: parseFloat(newRow.stock) || 0,
                count_pending: newRow.count_pending === true,
                unit: newRow.unit
            };
            if (idx !== -1) {
                ingredients[idx] = formatted;
            } else {
                ingredients.push(formatted);
            }
        }
        window.StorageManager.saveIngredients(ingredients);
        window.UIManager.renderIngredientsPantry(ingredients, addIngredientStock);
    } else if (tableName === 'app_config') {
        if (newRow) {
            // Check if last_close_time changed
            if (newRow.last_close_time && newRow.last_close_time !== lastCloseTime) {
                console.log("Detecting Day Close event from another device. Clearing local sales and reloading data across all devices...");
                lastCloseTime = newRow.last_close_time;
                window.StorageManager.saveLastCloseTime(lastCloseTime);
                
                salesLog = [];
                expenses = [];
                window.StorageManager.clearSalesLog();
                window.StorageManager.clearExpenses();

                await loadAllDataFromSupabase();
                renderAllViews();

                window.UIManager.showToast("🔔 Cierre de caja realizado por Administrador. Caja en $0.00.", "fa-solid fa-bell");
                return;
            }

            const incomingBcvRate = brandRate(parseFloat(newRow.bcv_rate) || 732.48);
            const bcvRateChanged = incomingBcvRate !== bcvRate;
            bcvRate = incomingBcvRate;
            useAutoBcv = newRow.use_auto_bcv !== false;
            window.bcvRate = bcvRate;
            if (bcvRateChanged) {
                bcvLastFetchTime = new Date().toISOString();
                window.StorageManager.saveBcvLastFetch(bcvLastFetchTime);
            }
            window.StorageManager.saveBcvPreferences(bcvRate, useAutoBcv);

            // Sync DOM components
            const autoCheckbox = /** @type {any} */ (document.getElementById('pref-bcv-auto'));
            const bcvRateInput = /** @type {any} */ (document.getElementById('pref-bcv-rate'));
            if (autoCheckbox) autoCheckbox.checked = useAutoBcv;
            if (bcvRateInput) {
                bcvRateInput.value = bcvRate;
                bcvRateInput.disabled = useAutoBcv;
            }
            updateBcvHeaderDisplay();

            // Re-render all views
            window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
            window.UIManager.renderCashRegister(salesLog, expenses);
            window.UIManager.renderSalesHistory(salesLog, handleUndoSale);
            window.UIManager.renderDebts(debts, settleDebtPayment, deletePaidDebt);
            window.UIManager.renderQuickConversionTable();
        }
    } else if (tableName === 'active_sessions') {
        const targetId = eventType === 'DELETE' ? (oldRow ? oldRow.device_id : null) : (newRow ? newRow.device_id : null);
        
        if (targetId === myDeviceId) {
            if (eventType === 'DELETE' || (newRow && newRow.is_blocked)) {
                console.warn("My session was deleted or blocked by administrator. Logging out...");
                window.UIManager.showToast("🚫 Tu sesión ha sido cerrada por el administrador.", "fa-solid fa-lock");
                lockSession();
            }
        }
        
        // Re-render the active devices list if currently open
        const listDiv = document.getElementById('settings-devices-list');
        if (listDiv && !document.getElementById('view-admin-dashboard').classList.contains('hidden')) {
            loadAndRenderActiveDevices();
        }
    } else if (tableName === 'pedidos_online') {
        if (eventType === 'DELETE') {
            pedidosOnline = pedidosOnline.filter(p => p.id !== oldRow.id);
        } else {
            const idx = pedidosOnline.findIndex(p => p.id === newRow.id);
            if (idx !== -1) {
                pedidosOnline[idx] = newRow;
            } else {
                pedidosOnline.unshift(newRow);
                if ((currentRole === 'admin' || currentRole === 'local') && newRow.status === 'pendiente') {
                    window.UIManager.showToast(`🛍️ Nuevo pedido online de ${newRow.customer_name} ($${Number(newRow.total).toFixed(2)})`, "fa-solid fa-bag-shopping");
                }
            }
        }
        if (currentRole === 'admin' || currentRole === 'local') {
            window.UIManager.renderPedidosOnline(pedidosOnline, handleConfirmPedido, handleRechazarPedido);
            window.UIManager.updatePedidosBadge(pedidosOnline);
        }
    }
}

/**
 * Fallback full-fetch logic if real-time payloads fail or sync starts
 */
async function performFullFetch(tableName) {
    // subscribeToChanges() calls onDbChange('all', null) after it re-establishes
    // a dropped realtime channel, to resync whatever was missed while the socket
    // was down. There was no 'all' branch, so that resync silently did nothing
    // and the device stayed stale until the next 45s poll. Route it through the
    // same loader the startup path uses -- it already merges safely against the
    // offline queues rather than clobbering local state.
    if (tableName === 'all') {
        await loadAllDataFromSupabase();
        return;
    }

    if (tableName === 'products') {
        const data = await window.SupabaseManager.fetchProducts();
        if (data) {
            products = data;
            window.StorageManager.saveProducts(products);
            window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
            window.UIManager.renderCocina(products, deliverProduct, replenishments, salesLog);
            window.UIManager.updateKitchenBadge(products);
        }
    } else if (tableName === 'sales') {
        const data = await window.SupabaseManager.fetchSales();
        if (data) {
            salesLog = applyInFlightSaleRenames(data);
            window.StorageManager.saveSalesLog(salesLog);
            window.UIManager.renderCashRegister(salesLog, expenses);
            window.UIManager.renderSalesHistory(salesLog, handleUndoSale);
            if (currentRole === 'admin') {
                window.UIManager.renderStats(salesLog, expenses);
            }
        }
    } else if (tableName === 'expenses') {
        const data = await window.SupabaseManager.fetchExpenses();
        if (data) {
            expenses = data;
            window.StorageManager.saveExpenses(expenses);
            window.UIManager.renderCashRegister(salesLog, expenses);
            window.UIManager.renderExpenses(expenses, deleteExpense);
            if (currentRole === 'admin') {
                window.UIManager.renderStats(salesLog, expenses);
            }
        }
    } else if (tableName === 'debts') {
        const data = await window.SupabaseManager.fetchDebts();
        if (data) {
            debts = data;
            window.StorageManager.saveDebts(debts);
            window.UIManager.renderDebts(debts, settleDebtPayment, deletePaidDebt);
        }
    } else if (tableName === 'replenishments') {
        const data = await window.SupabaseManager.fetchReplenishments();
        if (data) {
            const consumed = new Set(window.StorageManager.loadConsumedReplenishmentUuids());
            replenishments = data.filter(r => !consumed.has(r.uuid));
            window.StorageManager.saveReplenishments(replenishments);
            window.UIManager.renderPendingDispatches(replenishments, confirmReceipt);
            window.UIManager.renderCocina(products, deliverProduct, replenishments, salesLog);
        }
    } else if (tableName === 'ingredients') {
        const data = await window.SupabaseManager.fetchIngredients();
        if (data) {
            ingredients = data;
            window.StorageManager.saveIngredients(ingredients);
            window.UIManager.renderIngredientsPantry(ingredients, addIngredientStock);
        }
    } else if (tableName === 'app_config') {
        const data = await window.SupabaseManager.fetchAppConfig();
        if (data) {
            const incomingBcvRate = brandRate(parseFloat(data.bcv_rate) || 732.48);
            const bcvRateChanged = incomingBcvRate !== bcvRate;
            bcvRate = incomingBcvRate;
            useAutoBcv = data.use_auto_bcv !== false;
            window.bcvRate = bcvRate;
            if (bcvRateChanged) {
                bcvLastFetchTime = new Date().toISOString();
                window.StorageManager.saveBcvLastFetch(bcvLastFetchTime);
            }
            window.StorageManager.saveBcvPreferences(bcvRate, useAutoBcv);

            // Sync custom security PINs
            if (data.pin_local) {
                pinLocal = data.pin_local;
                localStorage.setItem('casa_lucenzo_pin_local', pinLocal);
                const pinLocalInput = /** @type {any} */ (document.getElementById('pref-pin-local'));
                if (pinLocalInput) pinLocalInput.value = pinLocal;
            }
            if (data.pin_cocina) {
                pinCocina = data.pin_cocina;
                localStorage.setItem('casa_lucenzo_pin_cocina', pinCocina);
                const pinCocinaInput = /** @type {any} */ (document.getElementById('pref-pin-cocina'));
                if (pinCocinaInput) pinCocinaInput.value = pinCocina;
            }
            if (data.pin_admin) {
                pinAdmin = data.pin_admin;
                localStorage.setItem('casa_lucenzo_pin_admin', pinAdmin);
                const pinAdminInput = /** @type {any} */ (document.getElementById('pref-pin-admin'));
                if (pinAdminInput) pinAdminInput.value = pinAdmin;
            }

            // Sync DOM components
            const autoCheckbox = /** @type {any} */ (document.getElementById('pref-bcv-auto'));
            const bcvRateInput = /** @type {any} */ (document.getElementById('pref-bcv-rate'));
            if (autoCheckbox) autoCheckbox.checked = useAutoBcv;
            if (bcvRateInput) {
                bcvRateInput.value = bcvRate;
                bcvRateInput.disabled = useAutoBcv;
            }
            updateBcvHeaderDisplay();

            // Re-render
            window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
            window.UIManager.renderCashRegister(salesLog, expenses);
            window.UIManager.renderSalesHistory(salesLog, handleUndoSale);
            window.UIManager.renderDebts(debts, settleDebtPayment, deletePaidDebt);
            window.UIManager.renderQuickConversionTable();
        }
    }
}

/**
 * Helper to log role activity both to Supabase and locally
 * @param {string} action Action description
 * @param {string} details Extra info details
 */
function logActivity(action, details) {
    const role = currentRole || 'local';
    const actorName = currentUser ? currentUser.name : null;
    if (window.SupabaseManager.isConfigured()) {
        window.SupabaseManager.insertActivityLog(role, action, details, actorName);
    } else {
        // Just save locally
        try {
            const localLogs = JSON.parse(localStorage.getItem('casa_lucenzo_local_activity_logs') || '[]');
            localLogs.push({
                role: role,
                action: action,
                details: details || '',
                actor_name: actorName,
                timestamp: new Date().toISOString()
            });
            if (localLogs.length > 100) localLogs.shift();
            localStorage.setItem('casa_lucenzo_local_activity_logs', JSON.stringify(localLogs));
        } catch(e) {
            console.error("Local log failed", e);
        }
    }
}

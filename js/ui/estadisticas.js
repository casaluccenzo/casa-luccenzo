// @ts-check
// Estadísticas por hora, stock crítico, pagos/categorías y analítica de ventas.
//
// Antes formaba parte de js/ui.js. Script clásico (no módulo ES): comparte el
// ámbito global con los demás archivos de js/app/ y js/ui/, así que el orden de
// carga importa. Ese orden vive en sistema/index.html (y se repite en sw.js y
// js/app/index.js; tests/script-order.test.js comprueba que coincidan).

/**
 * Render hourly sales distribution histogram
 * @param {Array} salesLog Sales array
 * @param {string} mode 'today' or 'weekly'
 */
function renderHourlyStats(salesLog, mode = 'today') {
    const container = document.getElementById('hourly-chart-content');
    if (!container) return;

    // Active business operational hours (6 AM to 3 PM)
    const targetHours = [6, 7, 8, 9, 10, 11, 12, 13, 14];

    // Filter salesLog based on active mode
    let filteredSales;
    if (mode === 'today') {
        const startOfToday = new Date();
        startOfToday.setHours(0,0,0,0);
        filteredSales = salesLog.filter(s => {
            const d = parseUTCTimestamp(s.timestamp);
            return d >= startOfToday;
        });
    } else {
        filteredSales = salesLog; // salesLog represents the weekly sales
    }

    // Group sales into hourly buckets
    const hourlyData = {};
    let outsideCount = 0;
    let outsideRevenue = 0;

    targetHours.forEach(h => {
        hourlyData[h] = { count: 0, revenue: 0 };
    });

    filteredSales.forEach(s => {
        const d = parseUTCTimestamp(s.timestamp);
        const hr = d.getHours();
        if (hr >= 6 && hr <= 14) {
            hourlyData[hr].count++;
            hourlyData[hr].revenue += s.price || 0;
        } else {
            outsideCount++;
            outsideRevenue += s.price || 0;
        }
    });

    // Find the peak hour (highest revenue)
    let peakHour = -1;
    let maxRevenue = 0;
    targetHours.forEach(h => {
        if (hourlyData[h].revenue > maxRevenue) {
            maxRevenue = hourlyData[h].revenue;
            peakHour = h;
        }
    });

    const scaleMax = Math.max(...targetHours.map(h => hourlyData[h].revenue), outsideRevenue, 1.0);

    let colsHtml = '';
    targetHours.forEach(h => {
        const data = hourlyData[h];
        const isPeak = h === peakHour && data.revenue > 0;
        const pct = (data.revenue / scaleMax) * 100;
        
        // Format AM/PM labels
        const labelStr = h >= 12 ? (h === 12 ? '12 PM' : `${h - 12} PM`) : `${h} AM`;
        const peakClass = isPeak ? ' peak-hour' : '';

        colsHtml += `
            <div class="hourly-column${peakClass}">
                <div class="hourly-val">$${data.revenue.toFixed(1)}</div>
                <div class="hourly-bar-track">
                    <div class="hourly-bar-fill" style="height: ${pct}%"></div>
                </div>
                <div class="hourly-label" style="font-size: 8px;">${labelStr}</div>
            </div>
        `;
    });

    if (outsideCount > 0) {
        const outsidePct = (outsideRevenue / scaleMax) * 100;
        colsHtml += `
            <div class="hourly-column" style="border-left: 1px dashed rgba(255,255,255,0.15); padding-left: 4px;">
                <div class="hourly-val" style="color: var(--color-danger); font-weight: 800;">$${outsideRevenue.toFixed(1)}</div>
                <div class="hourly-bar-track" style="border-color: rgba(239, 68, 68, 0.2);">
                    <div class="hourly-bar-fill" style="height: ${outsidePct}%; background: linear-gradient(180deg, var(--color-danger), #991b1b);"></div>
                </div>
                <div class="hourly-label" style="color: var(--color-danger); font-size: 8px; font-weight: 800;">Fuera H.</div>
            </div>
        `;
    }

    let summaryText;
    if (peakHour !== -1 && hourlyData[peakHour].revenue > 0) {
        const peakLabel = peakHour >= 12 ? (peakHour === 12 ? '12:00 PM' : `${peakHour - 12}:00 PM`) : `${peakHour}:00 AM`;
        const totalVolume = hourlyData[peakHour].count;
        let outsideText = outsideCount > 0 ? ` | Fuera de Horario: <span style="color: var(--color-danger); font-weight: 800;">$${outsideRevenue.toFixed(2)}</span> (${outsideCount} ventas)` : '';
        summaryText = `
            <div style="font-size: 11px; color: var(--color-text-muted); margin-bottom: 0.5rem; font-weight: 700; display: flex; align-items: center; gap: 0.35rem; justify-content: space-between; flex-wrap: wrap;">
                <div>
                    <span style="color: var(--color-gold);"><i class="fa-solid fa-crown"></i> Hora Pico (6am-3pm):</span> 
                    <span style="color: var(--color-white); font-weight: 800;">${peakLabel}</span> con <strong style="color: var(--color-success); font-weight: 800;">$${hourlyData[peakHour].revenue.toFixed(2)}</strong> (${totalVolume} ventas)${outsideText}
                </div>
                <div style="font-size: 9px; color: var(--color-text-muted); font-style: italic;">
                    Mostrando ventas por hour (${mode === 'today' ? 'Hoy' : 'Semana'})
                </div>
            </div>
        `;
    } else {
        let outsideText = outsideCount > 0 ? ` (Ventas Fuera Horario: <span style="color: var(--color-danger); font-weight: 800;">$${outsideRevenue.toFixed(2)}</span> por ${outsideCount} ventas)` : '';
        summaryText = `
            <div style="display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: var(--color-text-muted); margin-bottom: 0.5rem;">
                <span>No hay ventas en horario de reporte (6 AM - 3 PM)${outsideText}.</span>
                <span style="font-size: 9px; font-style: italic;">Mostrando ventas por hour (${mode === 'today' ? 'Hoy' : 'Semana'})</span>
            </div>
        `;
    }

    container.innerHTML = `
        ${summaryText}
        <div class="hourly-chart-wrapper">
            ${colsHtml}
        </div>
    `;
}


/**
 * Renders the "Stock Crítico" banner on the Admin Dashboard: every product at
 * or below its minimum, plus a quick "Reponer" action per item and a link to
 * the full Productos tab. Uses the same stock<=min criteria as the header
 * badge (InventoryManager.getLowStockItems) so the two never disagree.
 * @param {Array} products Full product list
 * @param {Function} requestReplenishmentCallback (productId, productName, unit) => void
 */
function renderCriticalStockAlerts(products = [], requestReplenishmentCallback) {
    const container = document.getElementById('admin-critical-stock-container');
    if (!container) return;

    const lowStock = (window.InventoryManager && window.InventoryManager.getLowStockItems)
        ? window.InventoryManager.getLowStockItems(forSale(products))
        : [];
    // getLowStockItems() usa stock<=min, y trata un mínimo sin configurar (0)
    // como si "0" fuera el umbral real -- así que cualquier producto agotado
    // que nunca tuvo mínimo asignado se cuela como "crítico" sin serlo. Ese
    // ruido queda para el header/cocina (no lo tocamos, otros consumidores
    // dependen de él); acá exigimos un mínimo real configurado.
    const critical = lowStock.filter(p => (parseInt(p.min || p.stock_min) || 0) > 0);

    if (critical.length === 0) {
        container.classList.add('hidden');
        container.innerHTML = '';
        return;
    }

    container.classList.remove('hidden');
    container.innerHTML = `
        <div class="admin-critical-stock-banner">
            <div class="admin-critical-stock-items">
                <i class="fa-solid fa-triangle-exclamation"></i>
                <span class="admin-critical-stock-label">Stock Crítico</span>
                ${critical.map(p => `
                    <span class="admin-critical-stock-chip">
                        ${escapeHtml(p.name)} · <b>${p.stock}</b>
                        <button type="button" class="admin-critical-stock-replenish" data-id="${p.id}" title="Solicitar reposición">
                            <i class="fa-solid fa-truck-fast"></i>
                        </button>
                    </span>
                `).join('')}
            </div>
            <button type="button" id="btn-critical-stock-goto-inventory" class="btn-action-small">Ir a Inventario</button>
        </div>
    `;

    if (typeof requestReplenishmentCallback === 'function') {
        container.querySelectorAll('.admin-critical-stock-replenish').forEach(btn => {
            const product = critical.find(p => String(p.id) === /** @type {HTMLElement} */ (btn).dataset.id);
            if (!product) return;
            btn.addEventListener('click', () => {
                requestReplenishmentCallback(product.id, product.name, product.unit || 'unid.');
            });
        });
    }

    const gotoBtn = document.getElementById('btn-critical-stock-goto-inventory');
    if (gotoBtn) {
        gotoBtn.addEventListener('click', () => {
            const productsTab = document.getElementById('admin-tab-btn-products');
            if (productsTab) productsTab.click();
        });
    }
}

const SALE_PRICE_ALERT_REASONS = {
    precio_distinto: 'Precio distinto al del producto',
    combo_precio: 'Precio de combo que no cuadra',
    consumo_personal_precio: 'Consumo personal fuera del costo',
    delivery_fuera_de_rango: 'Delivery fuera de rango',
    extra_fuera_de_rango: 'Extra fuera de rango',
    descuento_fuera_de_rango: 'Descuento fuera de rango',
    producto_desconocido: 'Producto que no existe',
    precio_invalido: 'Precio negativo o vacío',
    tasa_bcv_invalida: 'Venta sin tasa BCV válida',
    tasa_bcv_desfasada: 'Tasa BCV muy alejada de la oficial',
    fecha_desfasada: 'Fecha de venta fuera de rango (reloj desfasado)'
};

/**
 * Aviso del Resumen: ventas cuyo precio no cuadró con el producto (el servidor
 * las anota en sale_price_alerts, migración 050). La venta ya está guardada;
 * esto es para que el admin revise y, si estaba bien, la marque "Revisada".
 * @param {Array} alerts Filas sin revisar de sale_price_alerts
 * @param {Function} onReviewed (saleUuid) => Promise<boolean>
 */
function renderSalePriceAlerts(alerts = [], onReviewed) {
    const container = document.getElementById('admin-price-alerts-container');
    if (!container) return;
    if (!alerts.length) {
        container.classList.add('hidden');
        container.innerHTML = '';
        return;
    }

    const fmtBs = v => (v === null || v === undefined) ? '—'
        : 'Bs ' + Number(v).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fmtWhen = ts => ts ? new Date(ts).toLocaleString('es-VE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';

    container.classList.remove('hidden');
    container.innerHTML = `
        <div class="admin-price-alerts">
            <div class="admin-price-alerts-head">
                <i class="fa-solid fa-scale-unbalanced"></i>
                <span class="admin-critical-stock-label">Precios a revisar (${alerts.length})</span>
                <span class="admin-price-alerts-hint">La venta se guardó; revisa si el cobro fue correcto.</span>
            </div>
            <ul class="admin-price-alerts-list">
                ${alerts.map(a => `
                    <li>
                        <div class="admin-price-alerts-main">
                            <b>${escapeHtml(a.name || a.product_id || '')}</b>
                            <span>${escapeHtml(SALE_PRICE_ALERT_REASONS[a.reason] || a.reason)} · cobrado ${fmtBs(a.paid_bs)} ($${Number(a.price || 0).toFixed(2)}), esperado ${escapeHtml(a.expected || '—')} · ${fmtWhen(a.sale_timestamp)}</span>
                        </div>
                        <button type="button" class="btn-action-small admin-price-alert-ok" data-uuid="${escapeHtml(a.sale_uuid)}">Revisada</button>
                    </li>
                `).join('')}
            </ul>
        </div>
    `;

    container.querySelectorAll('.admin-price-alert-ok').forEach(btn => {
        const b = /** @type {HTMLButtonElement} */ (btn);
        b.addEventListener('click', async () => {
            b.disabled = true;
            const ok = typeof onReviewed === 'function' ? await onReviewed(b.dataset.uuid) : false;
            if (!ok) {
                b.disabled = false;
                showToast('No se pudo marcar como revisada. Revisa la conexión.', 'fa-solid fa-triangle-exclamation');
                return;
            }
            renderSalePriceAlerts(alerts.filter(a => a.sale_uuid !== b.dataset.uuid), onReviewed);
        });
    });
}

/**
 * Render payment methods & category performance widgets
 * @param {Array} salesLog 
 * @param {Array} products 
 */
/**
 * Render Payment Methods and Category Sales stats with independent Day / Week time filters
 * @param {Array} salesLog Sales array
 * @param {Array} products Products array
 * @param {string} paymentFilter 'day' or 'week'
 * @param {string} categoryFilter 'day' or 'week'
 */
function renderPaymentAndCategoryStats(salesLog = [], products = [], paymentFilter = 'day', categoryFilter = 'day') {
    const paymentContainer = document.getElementById('payment-methods-content');
    const categoryContainer = document.getElementById('category-performance-content');
    if (!paymentContainer || !categoryContainer) return;

    // Update toggle button styles
    const updateToggleBtnUI = (dayBtnId, weekBtnId, activeFilter) => {
        const dayBtn = document.getElementById(dayBtnId);
        const weekBtn = document.getElementById(weekBtnId);
        if (dayBtn && weekBtn) {
            dayBtn.classList.toggle('active', activeFilter !== 'week');
            weekBtn.classList.toggle('active', activeFilter === 'week');
        }
    };

    updateToggleBtnUI('btn-stats-payment-day', 'btn-stats-payment-week', paymentFilter);
    updateToggleBtnUI('btn-stats-cat-day', 'btn-stats-cat-week', categoryFilter);

    // Calculate dates for filtering
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    
    // Start of week (Monday at 00:00:00)
    const dayOfWeek = now.getDay();
    const diffToMonday = (dayOfWeek === 0 ? 6 : dayOfWeek - 1);
    const startOfWeek = new Date(startOfDay);
    startOfWeek.setDate(startOfDay.getDate() - diffToMonday);

    // Filter salesLog for Payment Methods
    const paymentSales = salesLog.filter(s => {
        if (!s.timestamp) return true;
        const d = window.parseUTCTimestamp ? window.parseUTCTimestamp(s.timestamp) : new Date(s.timestamp);
        return paymentFilter === 'week' ? (d >= startOfWeek) : (d >= startOfDay);
    });

    // Filter salesLog for Category Sales
    const categorySales = salesLog.filter(s => {
        if (!s.timestamp) return true;
        const d = window.parseUTCTimestamp ? window.parseUTCTimestamp(s.timestamp) : new Date(s.timestamp);
        return categoryFilter === 'week' ? (d >= startOfWeek) : (d >= startOfDay);
    });

    // 1. Process payment methods (helper compartido con el PDF de cierre:
    // js/ui/shared.js). Transferencia y Biopago tienen su fila; las cuentas
    // abiertas y los abonos ya no se suman como "Efectivo Divisas".
    const { rows: methodRows, total: totalSalesVal } = window.groupSalesByPaymentMethod(paymentSales);

    let paymentHtml = '';
    if (totalSalesVal > 0) {
        methodRows.forEach(m => {
            const pct = totalSalesVal > 0 ? (m.amount / totalSalesVal) * 100 : 0;
            paymentHtml += `
                <div>
                    <div class="progress-widget-row">
                        <span class="progress-widget-label">${m.icon} ${escapeHtml(m.label)}</span>
                        <span class="progress-widget-value">$${m.amount.toFixed(2)} (${pct.toFixed(0)}%)</span>
                    </div>
                    <div class="progress-widget-bar-bg">
                        <div class="progress-widget-bar-fill ${m.cssClass}" style="width: ${pct}%;"></div>
                    </div>
                </div>
            `;
        });
    } else {
        const noSalesPeriodText = paymentFilter === 'week' ? 'esta semana' : 'hoy';
        paymentHtml = `<div style="font-size: 11px; color: var(--color-text-muted); text-align: center; padding: 1rem 0;">Sin ventas registradas ${noSalesPeriodText}.</div>`;
    }
    paymentContainer.innerHTML = paymentHtml;

    // 2. Process Categories
    const categories = {
        'pastelitos': { label: '🥐 Pastelitos', count: 0, amount: 0, class: 'fill-category-1' },
        'empanadas': { label: '🥟 Empanadas', count: 0, amount: 0, class: 'fill-category-1' },
        'minis': { label: '🥐 Pastelitos mini', count: 0, amount: 0, class: 'fill-category-1' },
        'bebidas': { label: '🥤 Bebidas & Jugos', count: 0, amount: 0, class: 'fill-category-2' },
        'dulces': { label: '🍬 Dulces', count: 0, amount: 0, class: 'fill-category-5' },
        'otros': { label: '📦 Otros / Varios', count: 0, amount: 0, class: 'fill-category-2' },
        'extra': { label: '🛍️ Productos extra', count: 0, amount: 0, class: 'fill-category-2' },
        'delivery': { label: '🛵 Delivery (fuera de IVA)', count: 0, amount: 0, class: 'fill-category-5' }
    };

    let totalCatVal = 0;
    categorySales.forEach(s => {
        if (s.productId === 'abono') return;
        const product = products.find(p => p.id === s.productId);
        let cat = 'otros';
        if (window.Combos && window.Combos.isDeliverySale(s)) {
            cat = 'delivery';
        } else if (window.Combos && window.Combos.isExtraSale(s)) {
            cat = 'extra';
        } else if (product && categories[product.category]) {
            cat = product.category;
        }
        categories[cat].count++;
        categories[cat].amount += s.price || 0;
        totalCatVal += s.price || 0;
    });

    let catHtml = '';
    if (totalCatVal > 0) {
        Object.entries(categories).forEach(([key, c]) => {
            const pct = totalCatVal > 0 ? (c.amount / totalCatVal) * 100 : 0;
            catHtml += `
                <div>
                    <div class="progress-widget-row">
                        <span class="progress-widget-label">${c.label} (${c.count} uds)</span>
                        <span class="progress-widget-value">$${c.amount.toFixed(2)} (${pct.toFixed(0)}%)</span>
                    </div>
                    <div class="progress-widget-bar-bg">
                        <div class="progress-widget-bar-fill ${c.class}" style="width: ${pct}%;"></div>
                    </div>
                </div>
            `;
        });
    } else {
        const noCatPeriodText = categoryFilter === 'week' ? 'esta semana' : 'hoy';
        catHtml = `<div style="font-size: 11px; color: var(--color-text-muted); text-align: center; padding: 1rem 0;">Sin ventas de productos ${noCatPeriodText}.</div>`;
    }
    categoryContainer.innerHTML = catHtml;
}

const ANALYTICS_CATEGORY_FILL = {
    pastelitos: 'fill-category-1',
    empanadas: 'fill-category-1',
    minis: 'fill-category-1',
    bebidas: 'fill-category-2',
    dulces: 'fill-category-5'
};
const ANALYTICS_CATEGORY_LABELS = {
    pastelitos: '🥐 Pastelitos',
    empanadas: '🥟 Empanadas',
    minis: '🥐 Pastelitos mini',
    bebidas: '🥤 Bebidas',
    dulces: '🍬 Dulces',
    otros: '📦 Otros'
};

/**
 * Render the "Análisis" admin tab: day-over-day comparison, recent-days
 * bar list, weekday sales pattern, flavor ranking, and the daily prep
 * recommendation. All calculations come from window.AnalyticsManager
 * (js/analytics.js); this function only turns that data into HTML using
 * the same .progress-widget-bar-bg/fill pattern as renderPaymentAndCategoryStats.
 * @param {Array} salesHistory Sales rows for the selected lookback range
 * @param {Array} products Product catalog (for names/categories/max stock)
 * @param {number} targetWeekday Day (0=Domingo..6=Sábado) to build the prep recommendation for
 * @param {string} targetLabel Human label for that day, e.g. "Hoy" or "Mañana"
 * @param {Object} [opts] { ordersSummary, recentOrders } desde public.orders
 */
function renderSalesAnalytics(salesHistory = [], products = [], targetWeekday = new Date().getDay(), targetLabel = 'Hoy', opts = {}) {
    const container = document.getElementById('admin-analytics-container');
    if (!container) return;

    const AM = window.AnalyticsManager;
    if (!AM) {
        container.innerHTML = `<div style="font-size: 0.85rem; color: var(--color-text-muted); text-align: center; padding: 1rem 0;">No se pudo cargar el módulo de análisis.</div>`;
        return;
    }

    const resumen = AM.indicadoresDireccion(salesHistory);
    const ticketStats = typeof AM.normalizeOrdersSummary === 'function'
        ? AM.normalizeOrdersSummary(opts && opts.ordersSummary, salesHistory)
        : null;
    const recentOrders = Array.isArray(opts && opts.recentOrders) ? opts.recentOrders.slice(0, 40) : [];
    const lealtad = AM.fidelizacion(salesHistory);
    const avisos = AM.alertasOperacion(resumen, products);
    const dailyTotals = AM.aggregateSalesByDay(salesHistory);
    if (dailyTotals.length === 0) {
        container.innerHTML = `<div style="font-size: 0.85rem; color: var(--color-text-muted); text-align: center; padding: 1.5rem 0;">Todavía no hay suficiente historial de ventas para analizar. Volvé a mirar esta pestaña en unos días.</div>`;
        return;
    }

    const weekdayPattern = AM.getWeekdayPattern(salesHistory);
    const flavorRanking = AM.getFlavorRanking(salesHistory, products, { limit: 10 });
    // El máximo de vitrina cambia al cierre y no representa la capacidad de producción.
    const catalogo = products.filter(p => !p.hidden).map(p => p.category === 'pastelitos' ? { ...p, max: null } : p);
    const recommendation = AM.getDailyPrepRecommendation(salesHistory, catalogo, targetWeekday);

    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const todayEntry = dailyTotals.find(d => d.dateStr === todayKey);
    const todayTotal = todayEntry ? todayEntry.total : 0;
    const comparison = AM.compareVsWeekdayAverage(todayTotal, weekdayPattern, now.getDay());
    const comparisonColor = comparison.pctChange === null ? 'var(--color-text-muted)' : (comparison.pctChange >= 0 ? '#34D399' : '#F87171');

    // Últimos días (más recientes primero)
    const recentDays = dailyTotals.slice(-14).reverse();
    const maxDayTotal = Math.max(...recentDays.map(d => d.total), 0.01);
    const dayListHtml = recentDays.map(d => {
        const pct = (d.total / maxDayTotal) * 100;
        const label = new Date(d.dateStr + 'T00:00:00').toLocaleDateString('es-VE', { weekday: 'short', day: 'numeric', month: 'short' });
        return `
            <div>
                <div class="progress-widget-row">
                    <span class="progress-widget-label">${escapeHtml(label)}</span>
                    <span class="progress-widget-value">$${d.total.toFixed(2)} (${d.count} vtas)</span>
                </div>
                <div class="progress-widget-bar-bg">
                    <div class="progress-widget-bar-fill fill-usd" style="width: ${pct}%;"></div>
                </div>
            </div>
        `;
    }).join('');

    // Patrón semanal, ordenado Lunes..Domingo
    const orderedWeekdays = [1, 2, 3, 4, 5, 6, 0].map(w => weekdayPattern[w]);
    const maxWeekdayAvg = Math.max(...orderedWeekdays.map(w => w.avgTotal), 0.01);
    const weekdayHtml = orderedWeekdays.map(w => {
        const pct = (w.avgTotal / maxWeekdayAvg) * 100;
        return `
            <div>
                <div class="progress-widget-row">
                    <span class="progress-widget-label">${w.label}</span>
                    <span class="progress-widget-value">$${w.avgTotal.toFixed(2)} prom. (${w.sampleSize} sem.)</span>
                </div>
                <div class="progress-widget-bar-bg">
                    <div class="progress-widget-bar-fill fill-pm" style="width: ${pct}%;"></div>
                </div>
            </div>
        `;
    }).join('');

    // Ranking de sabores
    const maxQty = Math.max(...flavorRanking.map(f => f.quantity), 1);
    const rankingHtml = flavorRanking.length > 0 ? flavorRanking.map((f, i) => {
        const pct = (f.quantity / maxQty) * 100;
        const fillClass = ANALYTICS_CATEGORY_FILL[f.category] || 'fill-usd';
        return `
            <div>
                <div class="progress-widget-row">
                    <span class="progress-widget-label">#${i + 1} ${escapeHtml(f.name)}</span>
                    <span class="progress-widget-value">${f.quantity} uds &bull; $${f.amount.toFixed(2)}</span>
                </div>
                <div class="progress-widget-bar-bg">
                    <div class="progress-widget-bar-fill ${fillClass}" style="width: ${pct}%;"></div>
                </div>
            </div>
        `;
    }).join('') : `<div style="font-size: 11px; color: var(--color-text-muted); text-align: center; padding: 1rem 0;">Sin ventas registradas en este rango.</div>`;

    // Recomendación de preparación, agrupada por categoría
    const plan = recommendation.filter(r => r.category === 'pastelitos').map(r => {
        const prod = products.find(p => p.id === r.productId);
        const stock = Math.max(0, Number(prod?.stock) || 0);
        return { id: r.productId, name: prod?.name || r.productId, stock, max: r.suggested };
    });
    const insumos = window.RecipeCalculator?.calculateIngredients(plan) || [];
    const missingRecipes = window.RecipeCalculator?.missingRecipes(plan) || [];
    const groupedRec = {};
    recommendation.forEach(r => {
        if (!groupedRec[r.category]) groupedRec[r.category] = [];
        groupedRec[r.category].push(r);
    });
    const recHtml = Object.keys(groupedRec).length > 0 ? Object.entries(groupedRec).map(([cat, items]) => `
        <div style="margin-bottom: 0.75rem;">
            <div style="font-size: 10px; font-weight: 900; color: var(--color-gold); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 0.35rem;">
                ${ANALYTICS_CATEGORY_LABELS[cat] || cat}
            </div>
            ${items.map(r => `
                <div style="display: flex; justify-content: space-between; align-items: center; padding: 0.4rem 0.6rem; background: rgba(255,255,255,0.03); border-radius: 8px; margin-bottom: 0.3rem;">
                    <span style="font-size: 0.8rem; color: var(--color-white); font-weight: 700;">
                        ${escapeHtml(r.name)}${r.lowConfidence ? ' <span style="color: #FBBF24; font-size: 9px; font-weight: 800;">(dato preliminar)</span>' : ''}
                    </span>
                    <span style="font-family: monospace; font-weight: 900; color: var(--color-gold); font-size: 0.95rem;">${r.suggested} unid.
                        ${r.category === 'pastelitos' ? '<br>Faltan ' + Math.max(0, r.suggested - plan.find(p => p.id === r.productId).stock) : ''}</span>
                </div>
            `).join('')}
        </div>
    `).join('') : `<div style="font-size: 11px; color: var(--color-text-muted); text-align: center; padding: 1rem 0;">Sin historial suficiente para ese día todavía.</div>`;

    const hasTickets = Boolean(ticketStats && ticketStats.orders_count > 0);
    const ticketKpiLabel = hasTickets ? 'Ticket promedio' : 'Cuenta promedio';
    const ticketKpiVal = hasTickets ? ticketStats.avg_ticket_usd : resumen.ticket;
    const ticketKpiSub = hasTickets
        ? `${ticketStats.paid_count} pagados`
            + (ticketStats.open_count > 0 ? ` · ${ticketStats.open_count} abiertas` : '')
            + (ticketStats.voided_count > 0 ? ` · ${ticketStats.voided_count} anulados` : '')
            + (ticketStats.avg_ticket_bs > 0 ? ` · Bs ${Math.round(ticketStats.avg_ticket_bs).toLocaleString('es-VE')}` : '')
        : `${resumen.cuentas} cuentas agrupadas por fecha y hora exactas`;

    const pmRows = (ticketStats && Array.isArray(ticketStats.by_payment_method)) ? ticketStats.by_payment_method : [];
    const pmTotalUsd = pmRows.reduce((sum, m) => sum + (Number(m.total_usd) || 0), 0);
    const pmHtml = pmRows.length > 0 ? pmRows.map(m => {
        const known = typeof PAYMENT_METHOD_ROWS !== 'undefined'
            ? PAYMENT_METHOD_ROWS.find(r => r.key === m.method)
            : null;
        let icon = '•';
        let cssClass = 'fill-other';
        if (known) {
            icon = known.icon;
            cssClass = known.cssClass;
        } else if (m.method === 'Sin cobrar') {
            icon = '⏳';
            cssClass = 'fill-open';
        } else if (m.method === 'Deuda / Crédito') {
            icon = '🤝';
            cssClass = 'fill-other';
        }
        const totalUsd = Number(m.total_usd) || 0;
        const ordersCount = Number(m.orders_count) || 0;
        const pct = pmTotalUsd > 0 ? (totalUsd / pmTotalUsd) * 100 : 0;
        const avgMethod = ordersCount > 0 ? totalUsd / ordersCount : 0;
        return `
            <div>
                <div class="progress-widget-row">
                    <span class="progress-widget-label">${icon} ${escapeHtml(m.method)} (${ordersCount} tkt)</span>
                    <span class="progress-widget-value">$${totalUsd.toFixed(2)} (${pct.toFixed(0)}%) · prom. $${avgMethod.toFixed(2)}</span>
                </div>
                <div class="progress-widget-bar-bg">
                    <div class="progress-widget-bar-fill ${cssClass}" style="width: ${pct}%;"></div>
                </div>
            </div>
        `;
    }).join('') : `<div style="font-size: 11px; color: var(--color-text-muted); text-align: center; padding: 1rem 0;">Sin tickets registrados en este rango.</div>`;

    const orderStatusMeta = status => {
        if (status === 'paid') return { label: 'Pagado', color: '#34D399' };
        if (status === 'voided') return { label: 'Anulado', color: '#F87171' };
        return { label: 'Abierta', color: '#FBBF24' };
    };
    const recentOrdersHtml = recentOrders.length > 0 ? `
        <details class="rent-note" style="margin-top: 0.75rem;">
            <summary style="cursor: pointer; font-weight: 800; color: var(--color-gold);">🧾 Últimos ${recentOrders.length} tickets del período</summary>
            <div style="overflow-x: auto; margin-top: 0.5rem;">
                <table class="rent-table">
                    <thead>
                        <tr>
                            <th style="text-align: left;">Fecha / Hora</th>
                            <th style="text-align: left;">Estado</th>
                            <th style="text-align: left;">Método</th>
                            <th>Ítems</th>
                            <th>Total $</th>
                            <th class="hide-sm">Total Bs</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${recentOrders.map(o => {
                            const st = orderStatusMeta(o.status);
                            const when = o.sale_timestamp
                                ? new Date(o.sale_timestamp).toLocaleString('es-VE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Caracas' })
                                : '—';
                            const method = o.payment_method || (o.status === 'paid' ? 'Sin método' : 'Sin cobrar');
                            const totalBs = Number(o.total_bs) || 0;
                            return `
                                <tr>
                                    <td style="text-align: left; white-space: nowrap;">${escapeHtml(when)}</td>
                                    <td style="text-align: left; color: ${st.color}; font-weight: 700;">${st.label}</td>
                                    <td style="text-align: left;">${escapeHtml(method)}</td>
                                    <td style="text-align: right;">${Number(o.items_count) || 0}</td>
                                    <td style="text-align: right; font-weight: 700;">$${Number(o.total_usd || 0).toFixed(2)}</td>
                                    <td class="hide-sm" style="text-align: right;">${totalBs > 0 ? 'Bs ' + Math.round(totalBs).toLocaleString('es-VE') : '—'}</td>
                                </tr>
                            `;
                        }).join('')}
                    </tbody>
                </table>
            </div>
        </details>
    ` : '';

    container.innerHTML = `
        <h3>Resumen del período</h3>
        <section class="rent-note">
            <strong>Clientes que regresaron</strong>
            <p>${lealtad.identificados ? lealtad.recurrentes + ' de ' + lealtad.identificados + ' clientes identificados compraron en días distintos (' + Math.round(lealtad.recurrentes * 100 / lealtad.identificados) + '%).' : 'Sin cuentas con identificación en el período.'} Se excluyen clientes anónimos.</p>
            <strong>Prioridades de la jornada</strong>
            <ul>${avisos.map(a => '<li>' + escapeHtml(a) + '</li>').join('')}</ul>
            <button class="btn-action-small" type="button" id="resumen-gerencia-ia">Analizar indicadores con Gemini</button>
            <p id="informe-gerencia" aria-live="polite" style="white-space:pre-wrap">Solo se envían indicadores agrupados, sin nombres ni documentos.</p>
        </section>
        <div class="rent-kpis">
          <div class="rent-kpi"><div class="rent-kpi-label">Ventas de productos</div><strong>$${resumen.ventas.toFixed(2)}</strong><div class="rent-kpi-sub">Sin abonos ni envíos</div></div>
          <div class="rent-kpi"><div class="rent-kpi-label">${ticketKpiLabel}</div><strong>$${ticketKpiVal.toFixed(2)}</strong><div class="rent-kpi-sub">${escapeHtml(ticketKpiSub)}</div></div>
          <div class="rent-kpi"><div class="rent-kpi-label">Mayor actividad</div><strong>${resumen.pico == null ? '—' : resumen.pico + ':00 h'}</strong><div class="rent-kpi-sub">Por cuentas · Caracas</div></div>
          <div class="rent-kpi"><div class="rent-kpi-label">Resultado bruto parcial</div><strong>$${resumen.bruto.toFixed(2)}</strong><div class="rent-kpi-sub">Solo con costo y tasa históricos</div></div>
        </div>
        <p class="rent-note">Ventas sin costo o tasa: $${resumen.pendientes.toFixed(2)} · Líneas por debajo del costo: ${resumen.negativas}. Incluye cuentas abiertas. Los gastos se consultan en Rentabilidad.</p>
        <div style="background: rgba(10, 20, 38, 0.6); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 1rem; margin-bottom: 0.75rem;">
            <div style="font-size: 10px; font-weight: 900; color: var(--color-gold); text-transform: uppercase; letter-spacing: 0.05em;">HOY VS. PROMEDIO HISTÓRICO</div>
            <div style="font-size: 1.6rem; font-weight: 900; color: #FFFFFF; font-family: monospace; margin-top: 0.25rem;">$${todayTotal.toFixed(2)}</div>
            <div style="font-size: 0.8rem; color: ${comparisonColor}; font-weight: 700; margin-top: 0.15rem;">${comparison.label}</div>
        </div>

        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 0.75rem;">
            <div style="background: rgba(10, 20, 38, 0.6); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 1rem;">
                <div style="font-size: 10px; font-weight: 900; color: var(--color-gold); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 0.5rem;">📅 Últimos días</div>
                ${dayListHtml}
            </div>
            <div style="background: rgba(10, 20, 38, 0.6); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 1rem;">
                <div style="font-size: 10px; font-weight: 900; color: var(--color-gold); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 0.5rem;">📈 Patrón semanal (promedio)</div>
                ${weekdayHtml}
            </div>
            <div style="background: rgba(10, 20, 38, 0.6); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 1rem;">
                <div style="font-size: 10px; font-weight: 900; color: var(--color-gold); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 0.5rem;">💳 Métodos de pago (por tickets)</div>
                ${pmHtml}
            </div>
            <div style="background: rgba(10, 20, 38, 0.6); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 1rem;">
                <div style="font-size: 10px; font-weight: 900; color: var(--color-gold); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 0.5rem;">🏆 Sabores más vendidos</div>
                ${rankingHtml}
            </div>
            <div style="background: rgba(10, 20, 38, 0.6); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 1rem;">
                <div style="font-size: 10px; font-weight: 900; color: var(--color-gold); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 0.5rem;">👨‍🍳 Preparar para ${escapeHtml(targetLabel)}</div>
                <p class="rent-note">Meta según ventas del mismo día de la semana. El faltante descuenta el stock actual. Confirma que siga disponible antes de preparar.</p>
                ${recHtml}
                ${missingRecipes.length ? '<p>Sin receta, fuera del cálculo · ' + missingRecipes.map(p => escapeHtml(p.name)).join(', ') + '</p>' : ''}
                ${insumos.length ? '<details><summary>Insumos estimados para los faltantes</summary><p>Solo incluye recetas disponibles. No descuenta inventario.</p>' + insumos.map(i => '<div>' + escapeHtml(i.name) + ' · ' + i.amount + ' ' + i.unit + '</div>').join('') + '</details>' : ''}
            </div>
        </div>
        ${recentOrdersHtml}
        ${(() => {
            const ds = opts && opts.discountsSummary;
            const dCount = ds ? Number(ds.count) || 0 : 0;
            if (!dCount) return '';
            const dRows = Array.isArray(ds.recent) ? ds.recent : [];
            const dTotalUsd = Number(ds.total_usd) || 0;
            return `
            <details class="rent-note" style="margin-top: 0.75rem;">
                <summary style="cursor: pointer; font-weight: 800; color: #fca5a5;">🏷️ Descuentos y cortesías del período (${dCount} · -$${dTotalUsd.toFixed(2)})</summary>
                <div style="overflow-x: auto; margin-top: 0.5rem;">
                    <table class="rent-table">
                        <thead>
                            <tr>
                                <th style="text-align: left;">Fecha</th>
                                <th style="text-align: left;">Tipo</th>
                                <th style="text-align: left;">Motivo</th>
                                <th style="text-align: left;">Autorizó</th>
                                <th style="text-align: left;" class="hide-sm">Cliente</th>
                                <th>Monto</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${dRows.map(d => {
                                const when = d.sale_timestamp
                                    ? new Date(d.sale_timestamp).toLocaleString('es-VE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Caracas' })
                                    : '—';
                                const tipo = d.kind === 'cortesia' ? 'Cortesía' : 'Descuento';
                                const amtBs = Number(d.amount_bs) || 0;
                                return `
                                    <tr>
                                        <td style="text-align: left; white-space: nowrap;">${escapeHtml(when)}</td>
                                        <td style="text-align: left; font-weight: 700;">${tipo}</td>
                                        <td style="text-align: left;">${escapeHtml(d.reason || '—')}</td>
                                        <td style="text-align: left;">${escapeHtml(d.authorized_by || '—')}</td>
                                        <td style="text-align: left;" class="hide-sm">${escapeHtml(d.client_name || '—')}</td>
                                        <td style="text-align: right; color: #fca5a5; font-weight: 700;">-$${Number(d.amount_usd || 0).toFixed(2)}${amtBs > 0 ? `<br><small style="opacity:0.75;">-Bs ${Math.round(amtBs).toLocaleString('es-VE')}</small>` : ''}</td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            </details>`;
        })()}
    `;
    const boton = /** @type {HTMLButtonElement | null} */ (container.querySelector('#resumen-gerencia-ia'));
    const informe = container.querySelector('#informe-gerencia');
    if (boton && informe) boton.onclick = async () => {
        boton.disabled = true;
        informe.textContent = 'Preparando informe…';
        try {
            const sesion = await window.SupabaseManager.getCurrentSession();
            if (!sesion?.access_token) throw new Error('Sin sesión');
            const indicadores = { ventasUsd: +resumen.ventas.toFixed(2), cuentas: resumen.cuentas,
                faltanCostosOTasaUsd: +resumen.pendientes.toFixed(2), bajoCosto: resumen.negativas,
                horaPicoCaracas: resumen.pico, productosNegativos: products.filter(p => !p.hidden && p.stock < 0).length,
                clientesIdentificados: lealtad.identificados, recurrentes: lealtad.recurrentes };
            if (hasTickets) {
                indicadores.ticketPromedioUsd = +ticketStats.avg_ticket_usd.toFixed(2);
                indicadores.ticketsPagados = ticketStats.paid_count;
            }
            const res = await fetch('/api/gemini', {
                method: 'POST', signal: window.AbortSignal.timeout(20000),
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sesion.access_token },
                body: JSON.stringify({ query: 'En español, sugiere tres acciones operativas concretas para la panadería según estos indicadores del período seleccionado. Las ventas incluyen cuentas abiertas. No inventes causas, cifras ni ganancias. Máximo 100 palabras, texto plano. ' + JSON.stringify(indicadores) })
            });
            if (!res.ok) throw new Error('Sin respuesta');
            const { text } = await res.json();
            if (!text?.trim()) throw new Error('Vacío');
            informe.textContent = 'Sugerencias de Gemini\n' + text;
        } catch {
            informe.textContent = 'Gemini no está disponible. Las prioridades calculadas arriba siguen disponibles.';
        } finally { boton.disabled = false; }
    };
}

// @ts-check
// Navegación entre vistas, buscador y barra de categorías.
//
// Antes formaba parte de js/ui.js. Script clásico (no módulo ES): comparte el
// ámbito global con los demás archivos de js/app/ y js/ui/, así que el orden de
// carga importa. Ese orden vive en sistema/index.html (y se repite en sw.js y
// js/app/index.js; tests/script-order.test.js comprueba que coincidan).

// UI Rendering and DOM Interactions

function parseUTCTimestamp(timestampStr) {
    if (!timestampStr) return new Date();
    let cleanStr = timestampStr;
    if (typeof cleanStr === 'string') {
        cleanStr = cleanStr.replace(' ', 'T');
        if (!cleanStr.includes('Z') && !cleanStr.includes('+') && !/-\d{2}:\d{2}$/.test(cleanStr)) {
            cleanStr += 'Z';
        }
    }
    return new Date(cleanStr);
}
window.parseUTCTimestamp = parseUTCTimestamp;

// escapeHtml (XSS-safe HTML escaping) is defined once in js/ui/shared.js, which
// sistema/index.html loads before this file and exposes as a browser global.

/**
 * Switch view tabs in the header and toggle main sections
 * @param {string} view 'local', 'clientes', 'resumen', 'cocina', 'cambio', 'pedidos' o 'admin-dashboard'
 */
function switchView(view) {
    if (view !== 'admin-dashboard' && typeof stopSystemControlClock === 'function') {
        stopSystemControlClock();
    }
    const btnAdminDashboard = document.getElementById('btn-admin-dashboard');
    const btnLocal = document.getElementById('btn-local');
    const btnClientes = document.getElementById('btn-clientes');
    const btnResumen = document.getElementById('btn-resumen');
    const btnCocina = document.getElementById('btn-cocina');
    const btnCambio = document.getElementById('btn-cambio');
    const btnPedidos = document.getElementById('btn-pedidos');

    const viewAdminDashboard = document.getElementById('view-admin-dashboard');
    const viewLocal = document.getElementById('view-local');
    const viewClientes = document.getElementById('view-clientes');
    const viewResumen = document.getElementById('view-resumen');
    const viewCocina = document.getElementById('view-cocina');
    const viewCambio = document.getElementById('view-cambio');
    const viewPedidos = document.getElementById('view-pedidos');

    if (btnAdminDashboard) {
        btnAdminDashboard.classList.remove('active');
        btnAdminDashboard.classList.add('inactive');
        btnAdminDashboard.setAttribute('aria-selected', 'false');
    }

    btnLocal.classList.remove('active');
    btnLocal.classList.add('inactive');
    btnLocal.setAttribute('aria-selected', 'false');

    if (btnClientes) {
        btnClientes.classList.remove('active');
        btnClientes.classList.add('inactive');
        btnClientes.setAttribute('aria-selected', 'false');
    }

    if (btnResumen) {
        btnResumen.classList.remove('active');
        btnResumen.classList.add('inactive');
        btnResumen.setAttribute('aria-selected', 'false');
    }

    btnCocina.classList.remove('active');
    btnCocina.classList.add('inactive');
    btnCocina.setAttribute('aria-selected', 'false');

    if (btnCambio) {
        btnCambio.classList.remove('active');
        btnCambio.classList.add('inactive');
        btnCambio.setAttribute('aria-selected', 'false');
    }

    if (btnPedidos) {
        btnPedidos.classList.remove('active');
        btnPedidos.classList.add('inactive');
        btnPedidos.setAttribute('aria-selected', 'false');
    }

    if (viewAdminDashboard) viewAdminDashboard.classList.add('hidden');
    viewLocal.classList.add('hidden');
    if (viewClientes) viewClientes.classList.add('hidden');
    if (viewResumen) viewResumen.classList.add('hidden');
    viewCocina.classList.add('hidden');
    if (viewCambio) viewCambio.classList.add('hidden');
    if (viewPedidos) viewPedidos.classList.add('hidden');

    if (view === 'admin-dashboard') {
        if (btnAdminDashboard) {
            btnAdminDashboard.classList.add('active');
            btnAdminDashboard.classList.remove('inactive');
            btnAdminDashboard.setAttribute('aria-selected', 'true');
        }
        if (viewAdminDashboard) viewAdminDashboard.classList.remove('hidden');
    } else if (view === 'local') {
        btnLocal.classList.add('active');
        btnLocal.classList.remove('inactive');
        btnLocal.setAttribute('aria-selected', 'true');
        viewLocal.classList.remove('hidden');
    } else if (view === 'clientes') {
        if (btnClientes) {
            btnClientes.classList.add('active');
            btnClientes.classList.remove('inactive');
            btnClientes.setAttribute('aria-selected', 'true');
        }
        if (viewClientes) viewClientes.classList.remove('hidden');
    } else if (view === 'resumen') {
        if (btnResumen) {
            btnResumen.classList.add('active');
            btnResumen.classList.remove('inactive');
            btnResumen.setAttribute('aria-selected', 'true');
        }
        if (viewResumen) viewResumen.classList.remove('hidden');
    } else if (view === 'cocina') {
        btnCocina.classList.add('active');
        btnCocina.classList.remove('inactive');
        btnCocina.setAttribute('aria-selected', 'true');
        viewCocina.classList.remove('hidden');
    } else if (view === 'cambio') {
        if (btnCambio) {
            btnCambio.classList.add('active');
            btnCambio.classList.remove('inactive');
            btnCambio.setAttribute('aria-selected', 'true');
        }
        if (viewCambio) viewCambio.classList.remove('hidden');
    } else if (view === 'pedidos') {
        if (btnPedidos) {
            btnPedidos.classList.add('active');
            btnPedidos.classList.remove('inactive');
            btnPedidos.setAttribute('aria-selected', 'true');
        }
        if (viewPedidos) viewPedidos.classList.remove('hidden');
    }

    // Teléfono: la barra de pestañas se desliza de lado; centra la pestaña
    // activa para que nunca quede escondida. Solo mueve la barra, no la página.
    const navBar = document.getElementById('switch-nav-bar');
    const activeTab = /** @type {HTMLElement | null} */ (navBar && navBar.querySelector('button.active'));
    if (activeTab && navBar.scrollWidth > navBar.clientWidth) {
        navBar.scrollTo({
            left: activeTab.offsetLeft - (navBar.clientWidth - activeTab.offsetWidth) / 2,
            behavior: 'smooth'
        });
    }
}

/**
 * Render search input bar
 * @param {Function} onSearchChange Callback when search query changes
 */
function renderSearchBar(onSearchChange) {
    const container = document.getElementById('search-bar-container');
    if (!container) return;

    // Do not overwrite input if already rendered to prevent focus loss
    if (container.children.length > 0) return;

    container.innerHTML = `
        <div class="search-container">
            <i class="fa-solid fa-magnifying-glass search-icon"></i>
            <input type="text" id="search-input" class="search-input" placeholder="Buscar sabor (ej: mechada)...">
        </div>
    `;

    document.getElementById('search-input').addEventListener('input', (e) => {
        onSearchChange(/** @type {HTMLInputElement} */ (e.target).value);
    });
}

/** Productos que la caja sigue vendiendo: sin las categorías ocultas (Combos.HIDDEN). */
function forSale(products) {
    const C = window.Combos;
    return (products || []).filter(p => !(C && C.isHiddenFromSale(p)));
}

/**
 * Render category selector filters
 * @param {string} activeCategory Selected category ID
 * @param {Function} onCategoryChange Callback when category changes
 * @param {Array} products Current product list, used to hide categories with no products
 *   (different deployments of this same codebase carry different catalogs -- e.g. a
 *   location that doesn't sell "dulces" shouldn't show that pill at all).
 */
const DEFAULT_CATALOG_CATEGORIES = [
    { slug: 'pastelitos', name: 'Pastelitos', icon: '🥐', sort_order: 10, active: true },
    { slug: 'empanadas', name: 'Empanadas', icon: '🥟', sort_order: 20, active: true },
    { slug: 'minis', name: 'Minis', icon: '🥐', sort_order: 30, active: true },
    { slug: 'bebidas', name: 'Bebidas', icon: '🥤', sort_order: 40, active: true },
    { slug: 'dulces', name: 'Dulces', icon: '🍬', sort_order: 50, active: true }
];

function getCatalogCategories() {
    const src = (typeof window !== 'undefined' && Array.isArray(window.productCategories) && window.productCategories.length > 0)
        ? window.productCategories
        : DEFAULT_CATALOG_CATEGORIES;
    return src
        .filter(c => c && c.slug && c.name && c.active !== false)
        .slice()
        .sort((a, b) => (Number(a.sort_order) || 50) - (Number(b.sort_order) || 50) || String(a.name).localeCompare(String(b.name)));
}

function syncCategorySelects(categories) {
    const list = (Array.isArray(categories) && categories.length > 0) ? categories : getCatalogCategories();
    const fill = (id, prefixOptions = [], suffixOptions = []) => {
        const el = /** @type {HTMLSelectElement | null} */ (document.getElementById(id));
        if (!el) return;
        const prev = el.value;
        el.innerHTML = [
            ...prefixOptions.map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`),
            ...list.map(c => `<option value="${escapeHtml(c.slug)}">${escapeHtml(c.name)}</option>`),
            ...suffixOptions.map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`)
        ].join('');
        if (prev && Array.from(el.options).some(o => o.value === prev)) {
            el.value = prev;
        }
    };
    fill('new-category');
    fill('edit-prod-category');
    fill('settings-products-cat', [{ value: '', label: 'Todas' }], [{ value: '__ocultos', label: '🙈 Ocultos' }]);
}

function renderCategoryFilterBar(activeCategory, onCategoryChange, products) {
    const container = document.getElementById('category-filter-container');
    if (!container) return;

    const allCategories = getCatalogCategories().map(c => ({ id: c.slug, name: c.name }));
    // Solo las categorías con algo que la caja vende: una categoría oculta
    // (Combos.HIDDEN) sigue con su pestaña si tiene productos en keepInPos
    // (Dulces: cajas y Porción de Tres Leches).
    const presentIds = new Set(forSale(products).map(p => p.category));
    const categories = [
        { id: 'todos', name: 'Todo' },
        ...allCategories.filter(cat => presentIds.has(cat.id))
    ];
    // Pestaña del personal: solo si algún pastel tiene costo cargado.
    if (!window.EL_PUNO_MODE && window.Combos && (products || []).some(p => window.Combos.staffBsPrice(p) > 0)) { // EL PUÑO: sin pestaña Personal
        categories.push({ id: 'personal', name: '👥 Personal' });
    }

    container.innerHTML = '';
    categories.forEach(cat => {
        const btn = document.createElement('button');
        btn.className = `category-pill${activeCategory === cat.id ? ' active' : ''}`;
        btn.innerText = cat.name;
        btn.addEventListener('click', () => onCategoryChange(cat.id));
        container.appendChild(btn);
    });
}

function normalizeQuickText(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

/**
 * Determina si un rol tiene permiso para abrir una vista o pestaña de admin.
 * Devuelve { allowed, reason } con explicación clara en español.
 */
function checkViewAccess(role, target) {
    if (role === 'admin') return { allowed: true, reason: '' };
    const t = String(target || '');
    if (t === 'admin-dashboard' || t.startsWith('admin-tab-')) {
        return {
            allowed: false,
            reason: 'Solo el perfil Administrador tiene acceso al Panel de Control y Configuración.'
        };
    }
    if (t === 'cocina') {
        if (role === 'cocina') return { allowed: true, reason: '' };
        return {
            allowed: false,
            reason: 'La pantalla de Cocina solo está habilitada para Cocina o Administrador.'
        };
    }
    if (['local', 'clientes', 'resumen', 'cambio', 'pedidos'].includes(t)) {
        if (role === 'local') return { allowed: true, reason: '' };
        return {
            allowed: false,
            reason: 'Esta sección de caja no está habilitada para el perfil Cocina.'
        };
    }
    return { allowed: true, reason: '' };
}

const QUICK_VIEW_ITEMS = [
    { target: 'local', label: 'Vitrina / Caja', subtitle: 'Cobrar productos y carrito', keywords: 'venta caja pos vitrina local cobrar', icon: 'fa-shop' },
    { target: 'clientes', label: 'Clientes', subtitle: 'Cuentas activas e historial', keywords: 'cuentas abiertas historial facturas', icon: 'fa-users' },
    { target: 'resumen', label: 'Resumen y Créditos', subtitle: 'Ventas del día y fiados', keywords: 'resumen fiados creditos deudas abonos', icon: 'fa-chart-line' },
    { target: 'cocina', label: 'Cocina', subtitle: 'Comandas, despachos e insumos', keywords: 'cocina despachos tandas horno ingredientes', icon: 'fa-fire-burner' },
    { target: 'cambio', label: 'Conversor y Cambio', subtitle: 'USD, Bs y EUR BCV + caja', keywords: 'cambio conversor dolar euro bolivar tasa bcv calculadora', icon: 'fa-money-bill-transfer' },
    { target: 'pedidos', label: 'Pedidos Online', subtitle: 'Pedidos web y WhatsApp', keywords: 'pedidos online web delivery whatsapp', icon: 'fa-bag-shopping' },
    { target: 'admin-dashboard', label: 'Panel de Control', subtitle: 'Administración y reportes', keywords: 'admin control configuracion reportes', icon: 'fa-shield-halved' }
];

const QUICK_ADMIN_TABS = [
    { target: 'admin-tab-btn-summary', label: 'Admin: Resumen', subtitle: 'KPIs y estadísticas de la semana', keywords: 'dashboard kpi ventas resumen', icon: 'fa-gauge-high' },
    { target: 'admin-tab-btn-analytics', label: 'Admin: Análisis de Ventas', subtitle: 'Ticket promedio, tickets y sabores', keywords: 'analisis estadisticas tickets ticket promedio mermas sabores', icon: 'fa-chart-column' },
    { target: 'admin-tab-btn-products', label: 'Admin: Productos', subtitle: 'Catálogo, precios y stock', keywords: 'productos catalogo precios stock inventario', icon: 'fa-boxes-stacked' },
    { target: 'admin-tab-btn-costs', label: 'Admin: Costos y Compras', subtitle: 'Insumos y calculadora de costos', keywords: 'costos compras insumos ingredientes recetas', icon: 'fa-scale-balanced' },
    { target: 'admin-tab-btn-expenses', label: 'Admin: Gastos', subtitle: 'Registro y control de egresos', keywords: 'gastos egresos salidas', icon: 'fa-receipt' },
    { target: 'admin-tab-btn-pnl', label: 'Admin: P&L (Resultados)', subtitle: 'Estado de resultados mensual', keywords: 'pnl resultados ganancia perdida pdf', icon: 'fa-file-invoice-dollar' },
    { target: 'admin-tab-btn-rent', label: 'Admin: Rentabilidad', subtitle: 'Márgenes, fijos y reparto', keywords: 'rentabilidad margen socios reparto fijos', icon: 'fa-coins' },
    { target: 'admin-tab-btn-system-health', label: 'Admin: Centro de Control', subtitle: 'Estado en vivo de servicios', keywords: 'centro control supabase vercel telegram salud crons', icon: 'fa-server' },
    { target: 'admin-tab-btn-devices', label: 'Admin: Dispositivos', subtitle: 'Sesiones y equipos activos', keywords: 'dispositivos sesiones equipos', icon: 'fa-laptop' },
    { target: 'admin-tab-btn-logs', label: 'Admin: Bitácora', subtitle: 'Actividad y auditoría del sistema', keywords: 'bitacora logs auditoria', icon: 'fa-clock-rotate-left' },
    { target: 'admin-tab-btn-agent', label: 'Admin: Agente IA', subtitle: 'Asistente Lucenzo con Gemini', keywords: 'agente ia gemini asistente chat', icon: 'fa-wand-magic-sparkles' },
    { target: 'admin-tab-btn-preferences', label: 'Admin: Preferencias', subtitle: 'Tasa BCV, usuarios y ajustes', keywords: 'preferencias ajustes tasa bcv usuarios pin', icon: 'fa-sliders' }
];

/** @param {{ role?: string, products?: any[], bcvRate?: number }} [opts] */
function buildQuickMenuEntries({ role, products = [], bcvRate = 1 } = {}) {
    const entries = [];
    const rate = Number(bcvRate) > 0 ? Number(bcvRate) : 1;

    // EL PUÑO no tiene Conversor (dólares) ni Cocina.
    const elPuno = typeof window !== 'undefined' && !!window.EL_PUNO_MODE;
    QUICK_VIEW_ITEMS.forEach(item => {
        if (elPuno && (item.target === 'cambio' || item.target === 'cocina')) return;
        const access = checkViewAccess(role, item.target);
        entries.push({
            id: `view:${item.target}`,
            kind: 'view',
            target: item.target,
            label: item.label,
            subtitle: item.subtitle,
            keywords: item.keywords,
            icon: item.icon,
            locked: !access.allowed,
            lockReason: access.reason
        });
    });

    if (role === 'admin') {
        QUICK_ADMIN_TABS.forEach(tab => {
            entries.push({
                id: `tab:${tab.target}`,
                kind: 'admin-tab',
                target: tab.target,
                label: tab.label,
                subtitle: tab.subtitle,
                keywords: tab.keywords,
                icon: tab.icon,
                locked: false,
                lockReason: ''
            });
        });
    }

    if (role === 'admin' || role === 'local') {
        const sellable = forSale(products).filter(p => p && !p.hidden);
        sellable.forEach(p => {
            const usd = (window.Combos && typeof window.Combos.fixedBsPrice === 'function' && window.Combos.fixedBsPrice(p) > 0)
                ? window.Combos.fixedBsPrice(p) / rate
                : (Number(p.price) || 0);
            const bs = (window.Combos && typeof window.Combos.fixedBsPrice === 'function' && window.Combos.fixedBsPrice(p) > 0)
                ? window.Combos.fixedBsPrice(p)
                : usd * rate;
            const cat = p.category || 'producto';
            const stock = Number(p.stock) || 0;
            const skuPart = p.sku ? ` · SKU: ${String(p.sku).trim()}` : '';
            entries.push({
                id: `prod:${p.id}`,
                kind: 'product',
                target: 'local',
                productId: p.id,
                label: p.name || String(p.id),
                subtitle: elPuno
                    ? `${cat} · ${Number(p.price_bs) > 0 ? 'Bs ' + Math.round(Number(p.price_bs)).toLocaleString('es-VE') : 'sin precio en Bs'} · stock: ${stock}${skuPart}`
                    : `${cat} · $${usd.toFixed(2)} / Bs ${Math.round(bs).toLocaleString('es-VE')} · stock: ${stock}${skuPart}`,
                keywords: `producto agregar carrito ${cat} ${p.name || ''} ${p.sku || ''}`,
                icon: 'fa-plus-circle',
                locked: false,
                lockReason: ''
            });
        });
    }

    return [
        ...entries.filter(e => !e.locked),
        ...entries.filter(e => e.locked)
    ];
}

function filterQuickMenuEntries(entries = [], query = '') {
    const terms = normalizeQuickText(query).split(/\s+/).filter(Boolean);
    if (terms.length === 0) {
        return entries.slice(0, 12);
    }
    const matched = entries.filter(e => {
        const hay = normalizeQuickText(`${e.label || ''} ${e.subtitle || ''} ${e.keywords || ''}`);
        return terms.every(t => hay.includes(t));
    });
    return [
        ...matched.filter(e => !e.locked),
        ...matched.filter(e => e.locked)
    ].slice(0, 16);
}

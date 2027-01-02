// @ts-check
// ===== EL PUÑO GUAYANÉS: página oculta /el-puno/ =====
// APARTE del sistema normal. Solo hace algo con window.EL_PUNO_MODE (entrar
// por /el-puno/, ver el bloque al inicio de sistema/index.html). Lo que se
// oculta está en css/el-puno.css. Para darlo de baja o pasarlo a su propio
// repo: borrar este archivo, css/el-puno.css y las líneas marcadas "EL PUÑO".
//
// Aquí: el aviso "Dejar el menú de El Puño" para el admin. Con un toque deja
// en la caja solo estos 5 productos, a precio fijo en Bs, y oculta los demás
// (ocultar no borra ventas ni precios). Va contra la base propia de El Puño
// (window.EL_PUNO_DB), nunca contra la de Casa Lucenzo.
/* global TextEncoder, applyUserRole, products: writable, currentRole, bcvRate, adjustStock, activeCategory, searchQuery, logActivity */
// BASE DE DATOS DE EL PUÑO (otro sistema, aparte de Casa Lucenzo).
// Proyecto Supabase propio "el-puno" (cuenta aparte de El Puño). La key es
// la publicable (pública por diseño, como la de Casa Lucenzo en supabase.js);
// los permisos los pone RLS en esa base. Se crea con el script
// supabase/el-puno/base-el-puno.sql. Poner null vuelve al DEMO sin base
// (todo solo en el navegador). Nunca poner aquí la base de Casa Lucenzo.
window.EL_PUNO_DB = window.EL_PUNO_DB || {
    url: 'https://lbdtvjevqbpwndcxqvth.supabase.co',
    key: 'sb_publishable_xLmKG3e2SWH2ZfsVECESAg_nfMOiaDY'
};

// Siempre en /el-puno/ (con o sin base): letra grande para adultos mayores,
// un solo perfil (Ventas), sin ajustes.
if (window.EL_PUNO_MODE) {
    try { document.documentElement.classList.add('el-puno-simple'); } catch (e) { /* sin DOM */ }
    if (typeof document.addEventListener === 'function') {
        document.addEventListener('DOMContentLoaded', () => {
            const ventasPill = document.querySelector('.btn-quick-user-pill[data-user="vendedora"]');
            if (ventasPill) ventasPill.setAttribute('data-user', 'ventas');
            const userInput = /** @type {any} */ (document.getElementById('login-username-input'));
            if (userInput) userInput.placeholder = 'ventas';
            // Precios solo en Bs: el precio en $ del formulario de edición se
            // oculta (ya no es obligatorio) y el precio fijo en Bs pasa a ser
            // "el" precio. Al agregar un producto, el precio se escribe en Bs.
            const usdPrice = /** @type {any} */ (document.getElementById('edit-prod-price'));
            if (usdPrice) {
                usdPrice.required = false;
                const field = usdPrice.closest('.form-field');
                if (field) field.classList.add('el-puno-hide');
            }
            const bsFixed = /** @type {any} */ (document.getElementById('edit-prod-price-bs-fixed'));
            if (bsFixed) {
                bsFixed.placeholder = 'Ej. 2000';
                const label = bsFixed.closest('.form-field') && bsFixed.closest('.form-field').querySelector('label');
                if (label) label.innerHTML = '<i class="fa-solid fa-lock" style="color: #10B981;"></i> PRECIO EN BS';
            }
            const newPrice = /** @type {any} */ (document.getElementById('new-price'));
            if (newPrice) {
                // El Puño solo vende en Bs: no hay nada que elegir.
                const mode = document.getElementById('new-price-mode');
                if (mode && mode.closest('.form-field')) mode.closest('.form-field').classList.add('el-puno-hide');
                newPrice.value = '';
                newPrice.step = '1';
                newPrice.placeholder = 'Ej. 1000';
                const label = newPrice.closest('.form-field') && newPrice.closest('.form-field').querySelector('label');
                if (label) label.textContent = 'Precio (Bs)';
            }
            // Admin (solo para precios y productos): el engranaje se ve
            // únicamente con el perfil admin (clase el-puno-admin).
            const originalApply = window.applyUserRole;
            if (typeof originalApply === 'function') {
                window.applyUserRole = function (role) {
                    const out = originalApply.apply(this, arguments);
                    document.documentElement.classList.toggle('el-puno-admin', role === 'admin');
                    return out;
                };
            }
        });
    }
}

// INSTALAR EN EL TELÉFONO: botón grande "Instalar" (Android/Chrome/Edge,
// usa el aviso del navegador) o pasos cortos en iPhone (Compartir > Agregar
// a inicio). No sale si ya se abrió instalada o si tocaron "Ahora no".
if (window.EL_PUNO_MODE && typeof window.addEventListener === 'function') {
    (function () {
        const DISMISS_KEY = 'el_puno_instalar_cerrado';
        let deferredPrompt = null;
        const isInstalled = () => {
            try {
                return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
                    /** @type {any} */ (navigator).standalone === true;
            } catch (e) { return false; }
        };
        const dismissed = () => { try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch (e) { return false; } };
        const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent || '') ||
            (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

        function removeCard() {
            const old = document.getElementById('el-puno-install');
            if (old) old.remove();
        }

        function showCard(mode) {
            if (isInstalled() || dismissed() || !document.body) return;
            removeCard();
            const card = document.createElement('div');
            card.id = 'el-puno-install';
            card.className = 'el-puno-install';
            card.setAttribute('role', 'dialog');
            card.setAttribute('aria-label', 'Instalar El Puño en este teléfono');
            card.innerHTML = mode === 'ios'
                ? `<p class="el-puno-install-title">📲 Tener El Puño en la pantalla del teléfono</p>
                   <ol class="el-puno-install-steps">
                     <li>Toca el botón <b>Compartir</b> (el cuadro con la flecha ⬆️) abajo en Safari.</li>
                     <li>Toca <b>"Agregar a inicio"</b> y luego <b>Agregar</b>.</li>
                   </ol>
                   <button type="button" class="el-puno-install-later">Entendido</button>`
                : `<button type="button" class="el-puno-install-btn">📲 Instalar El Puño en este teléfono</button>
                   <button type="button" class="el-puno-install-later">Ahora no</button>`;
            const later = card.querySelector('.el-puno-install-later');
            if (later) later.addEventListener('click', () => {
                try { localStorage.setItem(DISMISS_KEY, '1'); } catch (e) { /* sin almacenamiento */ }
                removeCard();
            });
            const install = card.querySelector('.el-puno-install-btn');
            if (install) install.addEventListener('click', async () => {
                if (!deferredPrompt) return;
                const p = deferredPrompt;
                deferredPrompt = null;
                try {
                    p.prompt();
                    const choice = await p.userChoice;
                    if (choice && choice.outcome === 'accepted') removeCard();
                } catch (e) { /* el navegador no dejó: queda el botón */ }
            });
            document.body.appendChild(card);
        }

        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            deferredPrompt = e;
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', () => showCard('android'));
            } else {
                showCard('android');
            }
        });
        window.addEventListener('appinstalled', removeCard);
        if (typeof document.addEventListener === 'function') {
            document.addEventListener('DOMContentLoaded', () => { if (isIOS()) showCard('ios'); });
        }
    })();
}

// Al pasar del DEMO a la base propia: borrar UNA vez lo que el demo dejó en
// este teléfono (claves "elpuno:"), para que no se mezcle con la base.
if (window.EL_PUNO_MODE && window.EL_PUNO_DB) {
    try {
        if (!localStorage.getItem('el_puno_base_propia_v1')) {
            const P = 'elpuno:';
            for (const store of [localStorage, sessionStorage]) {
                const keys = [];
                for (let i = 0; i < store.length; i++) {
                    const k = store.key(i);
                    if (k && k.startsWith(P)) keys.push(k.slice(P.length));
                }
                keys.forEach(k => store.removeItem(k));
            }
            localStorage.setItem('el_puno_base_propia_v1', '1');
        }
    } catch (e) { /* sin almacenamiento */ }
}

// DEMO: menú ya cargado y un solo perfil (Ventas) con clave local.
if (window.EL_PUNO_MODE && !window.EL_PUNO_DB) {
    window.EL_PUNO_DEMO = true;
    try {
        document.documentElement.classList.add('el-puno-demo');
        if (!localStorage.getItem('casa_lucenzo_inventory_modular')) {
            const demoMenu = /** @type {any[]} */ ([
                ['pastelito', 'Pastelito', 'pastelitos', 'unid.', 2000, 60],
                ['malta', 'Malta Retornable', 'bebidas', 'botellas', 1000, 24],
                ['malta_desechable', 'Malta Desechable', 'bebidas', 'unid.', 1100, 24],
                ['papelon_con_limon', 'Papelón con limón', 'bebidas', 'vasos', 1000, 24],
                ['pepsi', 'Pepsi', 'bebidas', 'unid.', 1000, 24]
            ]).map(([id, name, category, unit, priceBs, max]) => ({
                id, name, category, unit, price_bs: priceBs,
                price: Math.round((priceBs / 700) * 100) / 100,
                stock: max, initial_stock: max, min: 0, max, cost: 0
            }));
            localStorage.setItem('casa_lucenzo_inventory_modular', JSON.stringify(demoMenu));
        }
    } catch (e) { /* sin almacenamiento: el demo arranca vacío */ }

    // Un solo perfil: Ventas. Candado básico sin base de datos: se compara el
    // SHA-256 de "usuario:clave" (la clave no queda escrita aquí, pero no es
    // seguridad real; con base propia vuelve el login de Supabase).
    const DEMO_LOGIN_SHA256 = '10610ee30b92dbf2d29c3a7cd85b996b8bf665ebfdb2758fa5a4dcb216346f3d';
    const sha256Hex = async (text) => {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
    };
    /** @type {any} */ (window).handleUserLogin = async function (username, password) {
        const user = String(username || '').trim().toLowerCase();
        const pass = String(password || '').trim();
        let ok;
        try { ok = (await sha256Hex(`${user}:${pass}`)) === DEMO_LOGIN_SHA256; } catch (e) { ok = false; }
        if (!ok) {
            window.UIManager.showToast('❌ Usuario o clave incorrectos.', 'fa-solid fa-circle-xmark');
            return false;
        }
        const demoUser = { id: 'ventas', username: 'ventas', name: 'Ventas', role: 'venta', active: true };
        sessionStorage.setItem('casa_lucenzo_active_user', JSON.stringify(demoUser));
        localStorage.setItem('casa_lucenzo_active_user', JSON.stringify(demoUser));
        sessionStorage.setItem('casa_lucenzo_active_role', 'local');
        applyUserRole('local');
        window.UIManager.showToast('🔓 ¡Bienvenido/a!', 'fa-solid fa-user-check');
        return true;
    };

}

(function () {
    if (!window.EL_PUNO_MODE) return;

    const MENU = [
        { id: 'pastelito', name: 'Pastelito', category: 'pastelitos', unit: 'unid.', priceBs: 2000, max: 60 },
        { id: 'malta', name: 'Malta Retornable', category: 'bebidas', unit: 'botellas', priceBs: 1000, max: 24 },
        { id: 'malta_desechable', name: 'Malta Desechable', category: 'bebidas', unit: 'unid.', priceBs: 1100, max: 24 },
        { id: 'papelon_con_limon', name: 'Papelón con limón', category: 'bebidas', unit: 'vasos', priceBs: 1000, max: 24 },
        { id: 'pepsi', name: 'Pepsi', category: 'bebidas', unit: 'unid.', priceBs: 1000, max: 24 }
    ];
    const MENU_IDS = new Set(MENU.map(m => m.id));

    // Con base propia, o en el deploy de El Puño. Nunca toca la base de
    // Casa Lucenzo (en el demo no hay base: todo queda en el navegador).
    function isElPunoDeploy() {
        return !!window.EL_PUNO_DB || window.APP_BRAND === 'el-puno-guayanes';
    }

    /** ¿La caja ya tiene exactamente el menú de El Puño? */
    function menuIsSet(list) {
        const visible = (list || []).filter(p => p.hidden !== true);
        if (visible.some(p => !MENU_IDS.has(p.id))) return false;
        return MENU.every(m => {
            const p = visible.find(x => x.id === m.id);
            return p && parseFloat(String(p.price_bs)) === m.priceBs && p.name === m.name;
        });
    }

    function renderBanner() {
        const view = document.getElementById('view-local');
        if (!view) return;
        let banner = document.getElementById('el-puno-menu-banner');
        const show = isElPunoDeploy() && currentRole === 'admin' && !menuIsSet(products);
        if (!show) { if (banner) banner.remove(); return; }
        if (banner) return;
        banner = document.createElement('div');
        banner.id = 'el-puno-menu-banner';
        banner.className = 'el-puno-menu-banner';
        banner.innerHTML = `<span>La caja todavía no tiene el menú de El Puño (Pastelito y 4 bebidas).</span>
            <button type="button" class="btn-action-small">Dejar el menú de El Puño</button>`;
        const bannerBtn = banner.querySelector('button');
        if (bannerBtn) bannerBtn.addEventListener('click', applyMenu);
        view.prepend(banner);
    }

    async function applyMenu() {
        const others = products.filter(p => !MENU_IDS.has(p.id) && p.hidden !== true);
        const list = MENU.map(m => `• ${m.name}: Bs ${m.priceBs.toLocaleString('es-VE')}`).join('\n');
        if (!confirm(`La caja va a quedar solo con:\n${list}\n\nSe ocultan ${others.length} productos más (no se borra nada: sus ventas quedan guardadas). ¿Continuar?`)) return;

        const rate = (typeof bcvRate === 'number' && bcvRate > 0) ? bcvRate : 1;
        for (const m of MENU) {
            const current = products.find(p => p.id === m.id);
            const product = {
                ...(current || { stock: 0, min: 0, initial_stock: 0 }),
                id: m.id,
                name: m.name,
                category: m.category,
                unit: m.unit,
                max: (current && current.max) || m.max,
                price_bs: m.priceBs,
                price: Math.round((m.priceBs / rate) * 100) / 100,
                hidden: false
            };
            if (window.SupabaseManager.isConfigured()) {
                await window.SupabaseManager.upsertProduct(product);
                if (current && current.hidden === true) await window.SupabaseManager.setProductHidden(m.id, false);
            }
            if (current) Object.assign(current, product); else products.push(product);
        }

        let failed = 0;
        for (const p of others) {
            const result = window.SupabaseManager.isConfigured() ? await window.SupabaseManager.setProductHidden(p.id, true) : 'ok';
            if (result === 'ok') {
                p.hidden = true;
            } else if (result === 'sin-sql') {
                // Base sin la columna "hidden": se borra el producto (las ventas
                // guardan su nombre y precio, así que no se pierden).
                await window.SupabaseManager.deleteProduct(p.id);
                products = products.filter(x => x.id !== p.id);
            } else {
                failed++;
            }
        }

        window.StorageManager.saveProducts(products);
        window.UIManager.renderLocal(products, adjustStock, activeCategory, searchQuery);
        logActivity('Menú El Puño', `Caja con ${MENU.length} productos; ${others.length - failed} ocultos`);
        window.UIManager.showToast(failed
            ? `⚠️ Menú puesto, pero ${failed} productos no se pudieron ocultar (¿sin conexión?). Toca otra vez el botón.`
            : '✅ Listo: la caja quedó con el menú de El Puño.', 'fa-solid fa-circle-check');
    }

    /** Referencias de Pago Móvil (últimos 4 números) por hora de la cuenta. */
    async function fetchMobileRefs(sinceIso) {
        if (!window.SupabaseManager || !window.SupabaseManager.isConfigured()) return new Map();
        const client = window.SupabaseManager.getClient && window.SupabaseManager.getClient();
        if (!client) return new Map();
        const { data, error } = await client.from('mobile_receipts')
            .select('sale_timestamp,reference').gte('sale_timestamp', sinceIso);
        if (error || !data) return new Map();
        return new Map(data.map(r => [new Date(r.sale_timestamp).getTime(), r.reference]));
    }

    /**
     * Resumen del cierre para WhatsApp: total, por método de pago y cada
     * venta por separado con su referencia de Pago Móvil.
     */
    async function buildCloseReport(sales, dateLabel, rate) {
        const bs = n => 'Bs ' + Math.round(n).toLocaleString('es-VE');
        const groups = new Map();
        for (const sale of (sales || [])) {
            if (!sale || !sale.timestamp) continue;
            const m = String(sale.name || '').match(/^(.*?)\s+\[(.*)\](?:\s*\(Pagado(?: - (.*?))?\))?$/);
            const product = m ? m[1] : String(sale.name || '');
            const key = sale.timestamp;
            if (!groups.has(key)) {
                groups.set(key, {
                    timestamp: key,
                    client: m ? m[2] : 'Cliente',
                    method: sale.payment_method || sale.paymentMethod || (m && m[3]) || '',
                    paid: /\(Pagado/.test(String(sale.name || '')),
                    items: new Map(),
                    total: 0
                });
            }
            const g = groups.get(key);
            const r = parseFloat(sale.bcvRate || sale.bcv_rate) || rate || 1;
            g.total += (Number(sale.price) || 0) * r;
            g.items.set(product, (g.items.get(product) || 0) + 1);
        }
        const list = [...groups.values()].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
        const since = list.length ? new Date(new Date(list[0].timestamp).getTime() - 60000).toISOString() : new Date().toISOString();
        let refs = new Map();
        try { refs = await fetchMobileRefs(since); } catch (e) { /* sin referencias: el resumen sale igual */ }

        // Cuenta sin cobrar: sin "(Pagado ...)" en el nombre. No suma al total.
        const isOpen = g => !g.paid;
        const paidList = list.filter(g => !isOpen(g));
        const total = paidList.reduce((sum, g) => sum + g.total, 0);
        const byMethod = new Map();
        paidList.forEach(g => {
            const k = /m[oó]vil/i.test(g.method) ? 'Pago Móvil' : 'Efectivo';
            const cur = byMethod.get(k) || { n: 0, total: 0 };
            byMethod.set(k, { n: cur.n + 1, total: cur.total + g.total });
        });

        const lines = [`🥐 *EL PUÑO GUAYANÉS*`, `📅 Cierre ${dateLabel}`, '', `💰 *Total: ${bs(total)}*`];
        for (const [k, v] of byMethod) lines.push(`${k === 'Pago Móvil' ? '📱' : '💵'} ${k}: ${bs(v.total)} (${v.n})`);
        lines.push('', `🧾 *Ventas (${list.length})*`);
        list.forEach((g, i) => {
            const time = new Date(g.timestamp).toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Caracas' });
            const items = [...g.items].map(([name, n]) => `${n} ${name}`).join(', ');
            const ref = refs.get(new Date(g.timestamp).getTime());
            const pay = isOpen(g) ? '⏳ Sin cobrar'
                : /m[oó]vil/i.test(g.method) ? `📱 Ref ${ref || 'sin referencia'}` : '💵 Efectivo';
            lines.push(`${i + 1}. ${time} · ${g.client} · ${bs(g.total)} · ${pay}`, `   ${items}`);
        });
        if (!list.length) lines.push('Sin ventas.');
        return lines.join('\n');
    }
    /** Cuentas sin cobrar de la lista de ventas: ['Carlos (Bs 8.200)', ...]. */
    function openAccounts(sales, rate) {
        const groups = new Map();
        for (const sale of (sales || [])) {
            if (!sale || !sale.timestamp || /\(Pagado/.test(String(sale.name || ''))) continue;
            const m = String(sale.name || '').match(/\[(.*)\]/);
            const g = groups.get(sale.timestamp) || { client: m ? m[1] : 'Cliente', total: 0 };
            g.total += (Number(sale.price) || 0) * (parseFloat(sale.bcvRate || sale.bcv_rate) || rate || 1);
            groups.set(sale.timestamp, g);
        }
        return [...groups.values()].map(g => `${g.client} (Bs ${Math.round(g.total).toLocaleString('es-VE')})`);
    }
    window.ElPuno = { buildCloseReport, openAccounts };

    // Historial: muestra la referencia del Pago Móvil al lado de cada cuenta
    // (sale de la tabla mobile_receipts de la base de El Puño).
    async function showMobileRefs() {
        const list = document.getElementById('sales-history-list') || document;
        const items = list.querySelectorAll('.history-item[data-stamp]');
        if (!items.length || !window.SupabaseManager || !window.SupabaseManager.isConfigured()) return;
        const byStamp = await fetchMobileRefs(new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString());
        items.forEach(/** @param {any} item */ item => {
            const ref = byStamp.get(new Date(item.dataset.stamp).getTime());
            const time = item.querySelector('.history-item-time');
            if (!ref || !time || time.querySelector('.el-puno-mobile-ref')) return;
            const tag = document.createElement('span');
            tag.className = 'el-puno-mobile-ref';
            tag.textContent = `Ref. ${ref}`;
            time.appendChild(tag);
        });
    }
    const originalRenderHistory = window.UIManager && window.UIManager.renderSalesHistory;
    if (originalRenderHistory) {
        window.UIManager.renderSalesHistory = function () {
            const out = originalRenderHistory.apply(this, arguments);
            showMobileRefs().catch(e => console.warn('El Puño: referencias', e));
            return out;
        };
    }

    // Se revisa cada vez que se pinta la vitrina (al entrar, al cargar datos).
    const originalRenderLocal = window.UIManager && window.UIManager.renderLocal;
    if (originalRenderLocal) {
        window.UIManager.renderLocal = function () {
            const out = originalRenderLocal.apply(this, arguments);
            try { renderBanner(); } catch (e) { console.warn('El Puño: aviso de menú', e); }
            return out;
        };
    }
})();

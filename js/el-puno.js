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
/* global products: writable, currentRole, bcvRate, adjustStock, activeCategory, searchQuery, logActivity */
// BASE DE DATOS DE EL PUÑO (otro sistema, aparte de Casa Lucenzo).
// Por ahora vive en el proyecto de Supabase "casa-lucenzo-dev"
// (kzthbjjfguivguppqeuq), usado SOLO por El Puño desde el 20/12/2026, hasta
// pasarlo a una base nueva propia: para mudarlo, cambiar url y key aquí.
// La key es la publicable (pública por diseño, protegida por RLS).
if (window.EL_PUNO_MODE) {
    window.EL_PUNO_DB = {
        url: 'https://kzthbjjfguivguppqeuq.supabase.co',
        key: 'sb_publishable_34PJk7x-lmA-M63JH4oRZA_G14TyOU1'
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

    // Con su propia base, el aviso puede salir en cualquier deploy: nunca
    // toca la base de Casa Lucenzo.
    function isElPunoDeploy() {
        return !!window.EL_PUNO_DB;
    }

    /** ¿La caja ya tiene exactamente el menú de El Puño? */
    function menuIsSet(list) {
        const visible = (list || []).filter(p => p.hidden !== true);
        if (visible.some(p => !MENU_IDS.has(p.id))) return false;
        return MENU.every(m => {
            const p = visible.find(x => x.id === m.id);
            return p && parseFloat(p.price_bs) === m.priceBs && p.name === m.name;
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
        banner.querySelector('button').addEventListener('click', applyMenu);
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

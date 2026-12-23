// @ts-check
// Tasa BCV: configuración, cabecera y consulta automática.
//
// Antes formaba parte de js/app.js. Script clásico (no módulo ES): comparte el
// ámbito global con los demás archivos de js/app/ y js/ui/, así que el orden de
// carga importa. Ese orden vive en sistema/index.html (y se repite en sw.js y
// js/app/index.js; tests/script-order.test.js comprueba que coincidan).

// ================= APP INITIALIZATION =================

/**
 * Saves BCV configuration locally and updates Supabase
 */
function saveAndSyncBcvConfig() {
    // EL PUÑO: no usa tasa BCV (todo en Bs), no hay nada que guardar.
    if (window.EL_PUNO_MODE) return;
    window.StorageManager.saveBcvPreferences(bcvRate, useAutoBcv);
    // Only admin/local are allowed to write app_config per RLS (DB role 'venta'
    // maps to frontend role 'local' -- see handleUserLogin's mappedRole) --
    // anonymous visitors and 'cocina' sessions would just hit a policy
    // violation on every auto-fetch, spamming the console and the offline
    // retry queue for nothing.
    if (currentRole === 'admin' || currentRole === 'local') {
        window.SupabaseManager.upsertAppConfig({ bcvRate, useAutoBcv });
    }
}

/**
 * Update the header exchange rate text, flagging it visually when the rate
 * hasn't been refreshed in over 24h (e.g. the app was left open across days
 * without a day close, so the BCV rate stopped tracking today's dollar).
 */
function updateBcvHeaderDisplay() {
    const el = /** @type {HTMLInputElement | null} */ (document.getElementById('header-bcv-rate-input'));
    if (!el) return;
    // EL PUÑO: se ve la tasa BCV del día (referencia), no la interna (1).
    const refRate = window.EL_PUNO_MODE ? elPunoRefRate() : 0;
    el.value = window.EL_PUNO_MODE ? (refRate > 0 ? String(refRate) : '') : String(bcvRate);
    if (window.EL_PUNO_MODE) el.readOnly = true;

    const ageHours = bcvLastFetchTime ? (Date.now() - new Date(bcvLastFetchTime).getTime()) / 3600000 : null;
    const isStale = ageHours === null || ageHours >= 24;
    el.classList.toggle('bcv-rate-stale', isStale);
    if (isStale) {
        const lastLabel = bcvLastFetchTime ? new Date(bcvLastFetchTime).toLocaleString() : 'nunca';
        el.title = `⚠️ Tasa BCV desactualizada (última actualización: ${lastLabel}). Verifica tu conexión.`;
    } else if (el.getAttribute('readonly')) {
        el.title = 'Tasa BCV del día (Solo modificable por Administrador)';
    } else {
        el.title = 'Toca para cambiar la tasa manualmente (Modo Administrador)';
    }

    const eurBadge = document.getElementById('header-eur-badge');
    const eurVal = document.getElementById('header-eur-val');
    if (eurBadge && eurVal) {
        if (bcvEurRate > 0) {
            eurVal.textContent = `€ ${bcvEurRate.toFixed(2)}`;
            eurBadge.style.display = 'flex';
        } else {
            eurBadge.style.display = 'none';
        }
    }
    const calcEurLabel = document.getElementById('calc-eur-rate-label');
    if (calcEurLabel) {
        calcEurLabel.textContent = bcvEurRate > 0 ? `EUR · Bs ${bcvEurRate.toFixed(2)}` : 'EUR';
    }
}

/**
 * Fetch the official BCV rate from DolarVZLA API (which updates correctly with next business day value date)
 */
// Sub-centavo drift between the two rate providers is noise, not a rate move.
// A difference at or under 1 céntimo counts as "unchanged" so fetchBcvRate can
// skip the expensive app_config write (fans out over realtime) + full
// renderAllViews() on a poll that found the same published rate. Exported for
// tests.
function bcvRateChangedEnough(prevRate, newRate) {
    if (!(newRate > 0)) return false;
    if (!(prevRate > 0)) return true;
    return Math.abs(newRate - prevRate) > 0.01;
}

async function fetchBcvRate(force = false) {
    if (!useAutoBcv && !force && !window.EL_PUNO_MODE) return;
    try {
        console.log("Fetching official BCV exchange rate...");
        let rate1 = 0;
        let rate2 = 0;
        let eur1 = 0;
        let eur2 = 0;

        // Provider 1: DolarVZLA (returns official rate for next business day)
        try {
            const res1 = await fetch('https://rates.dolarvzla.com/bcv/current.json');
            if (res1.ok) {
                const data1 = await res1.json();
                if (data1 && data1.current) {
                    if (data1.current.usd) rate1 = parseFloat(data1.current.usd);
                    if (data1.current.eur) eur1 = parseFloat(data1.current.eur);
                }
            }
        } catch(e1) {
            console.warn("DolarVZLA fetch failed:", e1);
        }

        // Provider 2: DolarAPI Venezuela
        try {
            const res2 = await fetch('https://ve.dolarapi.com/v1/dolares/oficial');
            if (res2.ok) {
                const data2 = await res2.json();
                if (data2 && (data2.promedio || data2.monto || data2.precio)) {
                    rate2 = parseFloat(data2.promedio || data2.monto || data2.precio);
                }
            }
        } catch(e2) {
            console.warn("DolarAPI fetch failed:", e2);
        }

        // Fallback EUR official rate only if Provider 1 did not supply it
        if (!(eur1 > 0)) {
            try {
                const resEur = await fetch('https://ve.dolarapi.com/v1/euros/oficial');
                if (resEur.ok) {
                    const dataEur = await resEur.json();
                    if (dataEur && (dataEur.promedio || dataEur.monto || dataEur.precio)) {
                        eur2 = parseFloat(dataEur.promedio || dataEur.monto || dataEur.precio);
                    }
                }
            } catch(eEur) {
                console.warn("DolarAPI EUR fetch failed:", eEur);
            }
        }

        const newEur = Math.max(eur1 || 0, eur2 || 0);
        if (newEur > 0) {
            const eurChanged = bcvRateChangedEnough(bcvEurRate, newEur);
            bcvEurRate = newEur;
            window.bcvEurRate = bcvEurRate;
            window.StorageManager.saveBcvPreferences(bcvRate, useAutoBcv, bcvEurRate);
            updateBcvHeaderDisplay();
            if (eurChanged && window.UIManager && typeof window.UIManager.renderQuickConversionTable === 'function') {
                window.UIManager.renderQuickConversionTable();
            }
        }

        // Pick the newest/highest valid official published rate
        const newRate = Math.max(rate1 || 0, rate2 || 0);

        if (newRate > 0 && window.EL_PUNO_MODE) {
            // EL PUÑO: la tasa solo se muestra arriba (referencia); las ventas
            // siguen en Bs con tasa 1 (brandRate), así que no se repinta nada más.
            try { localStorage.setItem('el_puno_tasa_ref', String(newRate)); } catch (e) { /* sin almacenamiento */ }
            bcvLastFetchTime = new Date().toISOString();
            window.StorageManager.saveBcvLastFetch(bcvLastFetchTime);
            updateBcvHeaderDisplay();
            if (window.UIManager && typeof window.UIManager.renderCashRegister === 'function') {
                window.UIManager.renderCashRegister(salesLog, expenses);
            }
            return;
        }

        if (newRate > 0) {
            const prevRate = bcvRate;
            const rateChanged = bcvRateChangedEnough(prevRate, newRate);

            bcvRate = newRate;
            window.bcvRate = bcvRate;
            useAutoBcv = true;

            // A successful fetch always refreshes the "last checked" clock even
            // when the published rate did not move -- otherwise the 6h-stale
            // guard on visibilitychange keeps re-firing this on every focus.
            bcvLastFetchTime = new Date().toISOString();
            window.StorageManager.saveBcvLastFetch(bcvLastFetchTime);

            // Everything below is expensive: saveAndSyncBcvConfig() writes
            // app_config (which fans out over realtime to every other device)
            // and renderAllViews() repaints all ~13 views. This used to run on
            // every poll regardless of whether the rate actually changed, which
            // is what made the POS feel slow. Only pay that cost on a real move.
            if (rateChanged) {
                saveAndSyncBcvConfig();
                console.log(`BCV Rate updated: ${prevRate} -> ${bcvRate} Bs.`);

                const bcvRateInput = /** @type {HTMLInputElement | null} */ (document.getElementById('pref-bcv-rate'));
                const autoCheckbox = /** @type {HTMLInputElement | null} */ (document.getElementById('pref-bcv-auto'));
                const headerBcvInput = /** @type {HTMLInputElement | null} */ (document.getElementById('header-bcv-rate-input'));
                if (bcvRateInput) {
                    bcvRateInput.value = String(bcvRate);
                    bcvRateInput.disabled = true;
                }
                if (headerBcvInput) {
                    headerBcvInput.value = String(bcvRate);
                }
                if (autoCheckbox) {
                    autoCheckbox.checked = true;
                }

                updateBcvHeaderDisplay();

                // Re-render UI
                renderAllViews();
            } else {
                console.log(`BCV Rate unchanged (${bcvRate} Bs) -- skipping sync + re-render.`);
            }
        }
    } catch (e) {
        console.error("Failed to fetch BCV rate, using fallback/cached value.", e);
    }
}

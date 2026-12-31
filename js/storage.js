// @ts-check
// LocalStorage management for Casa Lucenzo inventory, sales, expenses, debts, and ingredients

const DEFAULT_PRODUCTS = [
    { id: 'mechada', name: 'Carne Mechada', stock: 20, min: 6, max: 20, unit: 'unid.', price: 1.50, category: 'pastelitos' },
    { id: 'pollo', name: 'Pollo', stock: 20, min: 6, max: 20, unit: 'unid.', price: 1.50, category: 'pastelitos' },
    { id: 'molida', name: 'Carne Molida', stock: 12, min: 4, max: 12, unit: 'unid.', price: 1.50, category: 'pastelitos' },
    { id: 'queso', name: 'Queso', stock: 8, min: 3, max: 8, unit: 'unid.', price: 1.20, category: 'pastelitos' },
    { id: 'estaciones', name: '4 Estaciones (Especial)', stock: 12, min: 4, max: 12, unit: 'unid.', price: 1.80, category: 'pastelitos' },
    { id: 'primavera', name: 'Primavera (Especial)', stock: 8, min: 3, max: 8, unit: 'unid.', price: 1.80, category: 'pastelitos' },
    { id: 'ricota', name: 'Ricota con Tocineta', stock: 8, min: 3, max: 8, unit: 'unid.', price: 1.80, category: 'pastelitos' },
    { id: 'tocineta', name: 'Tocineta con Queso', stock: 12, min: 4, max: 12, unit: 'unid.', price: 1.80, category: 'pastelitos' },
    { id: 'malta', name: 'Malta Retornable', stock: 24, min: 6, max: 24, unit: 'botellas', price: 1.00, category: 'bebidas' },
    { id: 'samba_fresa', name: 'Samba de fresa', stock: 20, min: 5, max: 20, unit: 'unid.', price: 1.06, category: 'dulces' },
    { id: 'cocosette_maxi', name: 'Cocosette Maxi', stock: 18, min: 4, max: 18, unit: 'unid.', price: 0.90, category: 'dulces' },
    { id: 'susy_maxi', name: 'Susy Maxi', stock: 18, min: 4, max: 18, unit: 'unid.', price: 0.90, category: 'dulces' },
    { id: 'savoy_leche', name: 'Chocolate de Leche SAVOY 30 gr', stock: 12, min: 3, max: 12, unit: 'unid.', price: 1.44, category: 'dulces' },
    { id: 'savoy_cricri', name: 'Chocolate CRICRI SAVOY 30 gr', stock: 12, min: 3, max: 12, unit: 'unid.', price: 1.44, category: 'dulces' },
    { id: 'savoy_rikiti', name: 'Chocolate MANI RIKITI SAVOY 30 gr', stock: 12, min: 3, max: 12, unit: 'unid.', price: 1.44, category: 'dulces' },
    { id: 'pirulin_16g', name: 'Pirulin 16 gr', stock: 25, min: 5, max: 25, unit: 'unid.', price: 0.65, category: 'dulces' }
];

const DEFAULT_INGREDIENTS = [
    { id: 'harina', name: 'Harina de Trigo', stock: 25.0, unit: 'kg' },
    { id: 'margarina', name: 'Margarina / Grasa', stock: 10.0, unit: 'kg' },
    { id: 'carne_mechada', name: 'Carne Mechada (Relleno)', stock: 15.0, unit: 'kg' },
    { id: 'pollo', name: 'Pollo Desmechado (Relleno)', stock: 15.0, unit: 'kg' },
    { id: 'queso', name: 'Queso Blanco (Relleno)', stock: 10.0, unit: 'kg' }
];

const DEFAULT_USERS = [
    { id: 'usr_admin', username: 'admin', name: 'Enzo (Administrador)', role: 'admin', active: true },
    { id: 'usr_vendedora', username: 'vendedora', name: 'Vendedora POS', role: 'venta', active: true },
    { id: 'usr_cocina', username: 'cocina', name: 'Equipo de Cocina', role: 'cocina', active: true }
];

const INVENTORY_KEY = 'casa_lucenzo_inventory_modular';
const SALES_LOG_KEY = 'casa_lucenzo_sales_log';
const EXPENSES_KEY = 'casa_lucenzo_expenses';
const DEBTS_KEY = 'casa_lucenzo_debts';
const REPLENISHMENTS_KEY = 'casa_lucenzo_replenishments';
const PREFERENCES_KEY = 'casa_lucenzo_preferences';
const INGREDIENTS_KEY = 'casa_lucenzo_ingredients';
const USERS_KEY = 'casa_lucenzo_users';

function getProductCategory(p) {
    if (!p) return 'pastelitos';
    const idLower = (p.id || '').toLowerCase();
    const nameLower = (p.name || '').toLowerCase();

    const sweetKeywords = ['samba', 'cocosette', 'susy', 'savoy', 'pirulin', 'chocolate', 'cricri', 'rikiti', 'dulce', 'galleta', 'caramelo', 'nucita'];
    if (sweetKeywords.some(kw => idLower.includes(kw) || nameLower.includes(kw))) {
        return 'dulces';
    }

    const beverageKeywords = ['malta', 'refresco', 'jugo', 'agua', 'bebida', 'pepsi', 'coca', 'chinotto', 'hit', '7up', 'nestea', 'nestae'];
    if (beverageKeywords.some(kw => idLower.includes(kw) || nameLower.includes(kw))) {
        return 'bebidas';
    }

    if (p.category && p.category.trim() !== '') {
        return p.category;
    }

    return p.category || 'pastelitos';
}

/**
 * Loads products from localStorage, or returns default products if empty.
 */
function loadProducts() {
    const saved = localStorage.getItem(INVENTORY_KEY);
    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            
            // Auto-migration: check if database contains old high-limit max values (e.g. Mechada max = 50)
            const needsMigration = parsed.some(p => p.id === 'mechada' && p.max === 50);
            
            if (needsMigration) {
                console.log("Old stock limits detected. Migrating to new stock limits...");
                saveProducts(DEFAULT_PRODUCTS);
                return JSON.parse(JSON.stringify(DEFAULT_PRODUCTS));
            }

            return parsed.map(p => ({
                ...p,
                price: p.price !== undefined ? parseFloat(p.price) : 1.50,
                category: getProductCategory(p)
            }));
        } catch (e) {
            console.error("Error reading from local storage, loading defaults", e);
            return JSON.parse(JSON.stringify(DEFAULT_PRODUCTS));
        }
    }
    return JSON.parse(JSON.stringify(DEFAULT_PRODUCTS));
}

function saveProducts(products) {
    try {
        localStorage.setItem(INVENTORY_KEY, JSON.stringify(products));
    } catch (e) {
        console.error("Failed to save to local storage", e);
    }
}

function resetToDefaults() {
    try {
        localStorage.removeItem(INVENTORY_KEY);
        localStorage.removeItem(SALES_LOG_KEY);
        localStorage.removeItem(EXPENSES_KEY);
        localStorage.removeItem(DEBTS_KEY);
        localStorage.removeItem(REPLENISHMENTS_KEY);
        localStorage.removeItem(PREFERENCES_KEY);
        localStorage.removeItem(INGREDIENTS_KEY);
    } catch(e) {
        console.error("Failed to clear local storage", e);
    }
    return JSON.parse(JSON.stringify(DEFAULT_PRODUCTS));
}

// ================= SALES =================

function loadSalesLog() {
    try {
        const saved = localStorage.getItem(SALES_LOG_KEY);
        return saved ? JSON.parse(saved) : [];
    } catch (e) {
        return [];
    }
}

function saveSalesLog(log) {
    try {
        localStorage.setItem(SALES_LOG_KEY, JSON.stringify(log));
    } catch (e) {
        console.error("Failed to save sales log", e);
    }
}

function clearSalesLog() {
    localStorage.removeItem(SALES_LOG_KEY);
}

// ================= EXPENSES =================

function loadExpenses() {
    try {
        const saved = localStorage.getItem(EXPENSES_KEY);
        return saved ? JSON.parse(saved) : [];
    } catch (e) {
        return [];
    }
}

function saveExpenses(expenses) {
    try {
        localStorage.setItem(EXPENSES_KEY, JSON.stringify(expenses));
    } catch (e) {
        console.error("Failed to save expenses", e);
    }
}

function clearExpenses() {
    localStorage.removeItem(EXPENSES_KEY);
}

// ================= DEBTS (FIADOS) =================

function loadDebts() {
    try {
        const saved = localStorage.getItem(DEBTS_KEY);
        return saved ? JSON.parse(saved) : [];
    } catch (e) {
        return [];
    }
}

function saveDebts(debts) {
    try {
        localStorage.setItem(DEBTS_KEY, JSON.stringify(debts));
    } catch (e) {
        console.error("Failed to save debts", e);
    }
}

function clearDebts() {
    localStorage.removeItem(DEBTS_KEY);
}

// ================= REPLENISHMENTS (DISPATCHES) =================

function loadReplenishments() {
    try {
        const saved = localStorage.getItem(REPLENISHMENTS_KEY);
        return saved ? JSON.parse(saved) : [];
    } catch (e) {
        return [];
    }
}

function saveReplenishments(repls) {
    try {
        localStorage.setItem(REPLENISHMENTS_KEY, JSON.stringify(repls));
    } catch (e) {
        console.error("Failed to save replenishments", e);
    }
}

function clearReplenishments() {
    localStorage.removeItem(REPLENISHMENTS_KEY);
}

// ================= INGREDIENTS =================

function loadIngredients() {
    const saved = localStorage.getItem(INGREDIENTS_KEY);
    if (saved) {
        try {
            return JSON.parse(saved);
        } catch(e) {
            return JSON.parse(JSON.stringify(DEFAULT_INGREDIENTS));
        }
    }
    return JSON.parse(JSON.stringify(DEFAULT_INGREDIENTS));
}

function saveIngredients(ingredients) {
    try {
        localStorage.setItem(INGREDIENTS_KEY, JSON.stringify(ingredients));
    } catch (e) {
        console.error("Failed to save ingredients", e);
    }
}

// ================= PREFERENCES =================

function loadPreferences() {
    const saved = localStorage.getItem(PREFERENCES_KEY);
    if (saved) {
        try {
            return JSON.parse(saved);
        } catch(e) {
            return { sound: true, vibration: true };
        }
    }
    return { sound: true, vibration: true };
}

function savePreferences(prefs) {
    try {
        localStorage.setItem(PREFERENCES_KEY, JSON.stringify(prefs));
    } catch(e) {
        console.error("Failed to save preferences", e);
    }
}

// ================= PIN LOCKOUT (Plan B, Task 10) =================
//
// Per-user, persisted across reloads -- unlike the in-memory lockoutUntil/
// failedPinAttempts pair handleUserLogin() uses (a full password login is
// inherently online-only, so that one wasn't touched by this task).
// Deliberately local-only: profiles.pin_failed_attempts/pin_locked_until in
// Postgres are only ever written by the SECURITY DEFINER PIN RPCs, because
// the one UPDATE policy on profiles requires role='admin' (migración 001) --
// a plain client-side write here for a non-admin user would just get
// silently rejected by RLS once PowerSync tried to upload it. Keeping this
// counter local-only sidesteps that instead of fighting it.
const PIN_LOCKOUT_KEY_PREFIX = 'casa_lucenzo_pin_lockout_';

function loadPinLockoutState(userId) {
    try {
        const raw = localStorage.getItem(PIN_LOCKOUT_KEY_PREFIX + userId);
        if (!raw) return { attempts: 0, lockedUntil: null };
        const parsed = JSON.parse(raw);
        return { attempts: parsed.attempts || 0, lockedUntil: parsed.lockedUntil || null };
    } catch (e) {
        return { attempts: 0, lockedUntil: null };
    }
}

function savePinLockoutState(userId, state) {
    try {
        localStorage.setItem(PIN_LOCKOUT_KEY_PREFIX + userId, JSON.stringify(state));
    } catch (e) {
        console.error("Failed to save PIN lockout state", e);
    }
}

// ================= AUTH FRESHNESS (Plan B, Task 11) =================
//
// Last time this device proved it was actually online AND authenticated --
// updated only on SIGNED_IN/TOKEN_REFRESHED (js/supabase.js init()), never
// on INITIAL_SESSION (that one just reflects whatever's cached in storage,
// which could be read fully offline and would silently reset this clock).
// AuthManager.isOfflineLimitExceeded (js/auth.js) reads this to enforce the
// 30-day rule (spec §6, "Bordes").
const LAST_AUTH_ONLINE_KEY = 'casa_lucenzo_last_auth_online_at';

function loadLastAuthOnlineAt() {
    return localStorage.getItem(LAST_AUTH_ONLINE_KEY) || null;
}

function saveLastAuthOnlineAt(isoString) {
    try {
        localStorage.setItem(LAST_AUTH_ONLINE_KEY, isoString);
    } catch (e) {
        console.error("Failed to save last auth online timestamp", e);
    }
}

const BCV_PREFS_KEY = 'casa_lucenzo_bcv_prefs';

function loadBcvPreferences() {
    const saved = localStorage.getItem(BCV_PREFS_KEY);
    if (saved) {
        try {
            return JSON.parse(saved);
        } catch(e) {
            return { bcvRate: 732.48, useAutoBcv: true };
        }
    }
    return { bcvRate: 732.48, useAutoBcv: true };
}

function saveBcvPreferences(rate, auto, eurRate) {
    try {
        const prev = loadBcvPreferences() || {};
        const parsedEur = eurRate !== undefined ? parseFloat(eurRate) : parseFloat(prev.bcvEurRate);
        const resolvedEur = parsedEur > 0 ? parsedEur : (parseFloat(prev.bcvEurRate) || 0);
        localStorage.setItem(BCV_PREFS_KEY, JSON.stringify({
            bcvRate: parseFloat(rate) || 732.48,
            useAutoBcv: !!auto,
            bcvEurRate: resolvedEur
        }));
    } catch(e) {
        console.error("Failed to save BCV preferences", e);
    }
}

const BCV_LAST_FETCH_KEY = 'casa_lucenzo_bcv_last_fetch';

function loadBcvLastFetch() {
    return localStorage.getItem(BCV_LAST_FETCH_KEY);
}

function saveBcvLastFetch(iso) {
    try {
        localStorage.setItem(BCV_LAST_FETCH_KEY, iso || '');
    } catch(e) {
        console.error("Failed to save BCV last fetch time", e);
    }
}



const LAST_CLOSE_KEY = 'casa_lucenzo_last_close_time';

function loadLastCloseTime() {
    return localStorage.getItem(LAST_CLOSE_KEY);
}

function saveLastCloseTime(time) {
    localStorage.setItem(LAST_CLOSE_KEY, time || '');
}

const COST_INSUMOS_KEY = 'casa_lucenzo_cost_insumos';

const DEFAULT_COST_INSUMOS = [
    { id: 'harina', name: 'Harina de Trigo', type: 'solid', qty: 25, price: 22.00, unit: 'kg' },
    { id: 'margarina', name: 'Margarina / Grasa', type: 'solid', qty: 10, price: 18.00, unit: 'kg' },
    { id: 'carne_mechada', name: 'Carne Mechada Guisada', type: 'solid', qty: 15, price: 75.00, unit: 'kg' },
    { id: 'pollo', name: 'Pollo Guisado desmechado', type: 'solid', qty: 15, price: 50.00, unit: 'kg' },
    { id: 'queso', name: 'Queso Blanco Rayado', type: 'solid', qty: 10, price: 45.00, unit: 'kg' },
    { id: 'aceite', name: 'Aceite de Fritura (Líquido)', type: 'liquid', qty: 10, price: 20.00, unit: 'L' },
    { id: 'tocineta', name: 'Tocineta picada', type: 'solid', qty: 5, price: 30.00, unit: 'kg' }
];

function loadCostInsumos() {
    const saved = localStorage.getItem(COST_INSUMOS_KEY);
    if (saved) {
        try {
            return JSON.parse(saved);
        } catch (e) {
            return JSON.parse(JSON.stringify(DEFAULT_COST_INSUMOS));
        }
    }
    return JSON.parse(JSON.stringify(DEFAULT_COST_INSUMOS));
}

function saveCostInsumos(insumos) {
    try {
        localStorage.setItem(COST_INSUMOS_KEY, JSON.stringify(insumos));
    } catch (e) {
        console.error("Failed to save cost insumos", e);
    }
}

const DELETED_SALES_KEY = 'casa_lucenzo_deleted_sales_uuids';
const DELETED_SALES_MAX = 2000;

function loadDeletedSalesUuids() {
    try {
        const saved = localStorage.getItem(DELETED_SALES_KEY);
        return saved ? JSON.parse(saved) : [];
    } catch (e) {
        return [];
    }
}

function addDeletedSalesUuids(uuids) {
    if (!uuids) return;
    const list = Array.isArray(uuids) ? uuids : [uuids];
    if (list.length === 0) return;
    try {
        const current = loadDeletedSalesUuids();
        const set = new Set([...current, ...list]);
        localStorage.setItem(DELETED_SALES_KEY, JSON.stringify(Array.from(set).slice(-DELETED_SALES_MAX)));
    } catch (e) {
        console.error("Failed to save deleted sales uuids", e);
    }
}

const SALES_QUARANTINE_KEY = 'casa_lucenzo_sales_quarantine';
const SALES_QUARANTINE_MAX = 500;

/**
 * Sales this device still had locally but the server no longer has, with no
 * pending retry to explain the gap. They are pulled out of the active log so
 * they stop being re-inserted on every sync, but they are NEVER destroyed:
 * losing a real sale silently is worse than carrying a stale one, and only a
 * human can tell a deliberate server-side correction apart from a write that
 * genuinely never landed. Kept for review; capped so localStorage can't grow
 * without bound.
 */
function loadQuarantinedSales() {
    try {
        const saved = localStorage.getItem(SALES_QUARANTINE_KEY);
        return saved ? JSON.parse(saved) : [];
    } catch (e) {
        return [];
    }
}

function addQuarantinedSales(sales, reason) {
    const list = (Array.isArray(sales) ? sales : [sales]).filter(Boolean);
    if (list.length === 0) return;
    try {
        const existing = loadQuarantinedSales();
        const seen = new Set(existing.map(q => q.sale && q.sale.uuid).filter(Boolean));
        const additions = list
            .filter(s => s.uuid && !seen.has(s.uuid))
            .map(s => ({ sale: s, reason: reason || 'sin motivo registrado', quarantinedAt: new Date().toISOString() }));
        if (additions.length === 0) return;
        // Keep the most recent entries when the cap is hit.
        const merged = [...existing, ...additions].slice(-SALES_QUARANTINE_MAX);
        localStorage.setItem(SALES_QUARANTINE_KEY, JSON.stringify(merged));
    } catch (e) {
        console.error("Failed to quarantine sales", e);
    }
}

function clearQuarantinedSales() {
    localStorage.removeItem(SALES_QUARANTINE_KEY);
}

/**
 * Saca de la cuarentena las ventas que el servidor ya tiene (por ejemplo,
 * porque se recuperaron a mano o porque otro intento las subió). Devuelve
 * cuántas quitó.
 */
function removeQuarantinedSalesByUuid(uuids) {
    const set = new Set((uuids || []).filter(Boolean));
    if (set.size === 0) return 0;
    try {
        const existing = loadQuarantinedSales();
        const kept = existing.filter(q => !(q.sale && set.has(q.sale.uuid)));
        if (kept.length === existing.length) return 0;
        if (kept.length === 0) {
            clearQuarantinedSales();
        } else {
            localStorage.setItem(SALES_QUARANTINE_KEY, JSON.stringify(kept));
        }
        return existing.length - kept.length;
    } catch (e) {
        console.error("Failed to update sales quarantine", e);
        return 0;
    }
}

// 28/11/2026: cola de ventas pendientes de subir. Sin PowerSync (v1.0.65)
// una venta cuyo INSERT fallaba (internet caído) quedaba solo en salesLog, y
// la sincronización siguiente, al no verla en el servidor, la mandaba a la
// cuarentena y desaparecía de la caja (ventas nocturnas del 28/11). Ahora
// cada venta se anota aquí ANTES de escribirla y se borra solo cuando el
// servidor la confirma. Lo que está en esta cola es una venta real de este
// equipo que falta subir: se reintenta sola, nunca va a cuarentena.
const PENDING_SALES_KEY = 'casa_lucenzo_pending_sales';

function loadPendingSales() {
    try {
        const saved = localStorage.getItem(PENDING_SALES_KEY);
        const list = saved ? JSON.parse(saved) : [];
        return Array.isArray(list) ? list : [];
    } catch (e) {
        return [];
    }
}

/** @returns {boolean} true si quedó anotada en este equipo */
function addPendingSales(sales) {
    const list = (Array.isArray(sales) ? sales : [sales]).filter(s => s && s.uuid);
    if (list.length === 0) return true;
    try {
        const existing = loadPendingSales();
        const byUuid = new Map(existing.map(s => [s.uuid, s]));
        list.forEach(s => byUuid.set(s.uuid, s));
        localStorage.setItem(PENDING_SALES_KEY, JSON.stringify(Array.from(byUuid.values())));
        return true;
    } catch (e) {
        console.error("Failed to save pending sales", e);
        return false;
    }
}

/**
 * @param {string[]} uuids Ventas que el servidor ya confirmó
 * @param {Array} [sent] Las filas tal como se enviaron. Si la copia en la cola
 *   cambió mientras viajaban (se cobró la cuenta), esa venta se queda en la
 *   cola para que el cobro también llegue al servidor.
 */
function removePendingSales(uuids, sent) {
    const set = new Set((uuids || []).filter(Boolean));
    if (set.size === 0) return;
    const sentByUuid = new Map((sent || []).map(s => [s.uuid, s]));
    const changed = (s) => {
        const was = sentByUuid.get(s.uuid);
        return !!was && (was.name !== s.name || (was.payment_method || '') !== (s.payment_method || ''));
    };
    try {
        const kept = loadPendingSales().filter(s => !set.has(s.uuid) || changed(s));
        if (kept.length === 0) {
            localStorage.removeItem(PENDING_SALES_KEY);
        } else {
            localStorage.setItem(PENDING_SALES_KEY, JSON.stringify(kept));
        }
    } catch (e) {
        console.error("Failed to update pending sales", e);
    }
}

// Cola persistente de mutaciones offline (renombrar/cobrar cuentas existentes,
// anular ventas y registrar movimientos de stock). Evita que un corte breve de
// red descarte cambios silenciosamente cuando el siguiente sync lee el servidor.
const PENDING_MUTATIONS_KEY = 'casa_lucenzo_pending_mutations';
const PENDING_MUTATIONS_MAX = 1000;

function loadPendingMutations() {
    try {
        const saved = localStorage.getItem(PENDING_MUTATIONS_KEY);
        const list = saved ? JSON.parse(saved) : [];
        return Array.isArray(list) ? list : [];
    } catch (e) {
        return [];
    }
}

function addPendingMutations(ops) {
    const list = (Array.isArray(ops) ? ops : [ops]).filter(op => op && op.id && op.kind && op.payload);
    if (list.length === 0) return;
    try {
        const byKey = new Map();
        const applyOp = (op) => {
            const uuid = op.payload && op.payload.uuid;
            if (op.kind === 'void_sale' && uuid) {
                byKey.delete(`upsert:${uuid}`);
                byKey.set(`void:${uuid}`, op);
            } else if (op.kind === 'upsert_sale' && uuid) {
                if (byKey.has(`void:${uuid}`)) return;
                byKey.set(`upsert:${uuid}`, op);
            } else {
                byKey.set(op.id, op);
            }
        };
        loadPendingMutations().forEach(applyOp);
        list.forEach(applyOp);
        const merged = Array.from(byKey.values()).slice(-PENDING_MUTATIONS_MAX);
        localStorage.setItem(PENDING_MUTATIONS_KEY, JSON.stringify(merged));
    } catch (e) {
        console.error("Failed to save pending mutations", e);
    }
}

/** `sent`: igual que en removePendingSales, no borra lo que cambió en el camino. */
function removePendingMutations(ids, sent) {
    const set = new Set((ids || []).filter(Boolean));
    if (set.size === 0) return;
    const sentById = new Map((sent || []).map(op => [op.id, JSON.stringify(op.payload)]));
    const changed = (op) => sentById.has(op.id) && sentById.get(op.id) !== JSON.stringify(op.payload);
    try {
        const kept = loadPendingMutations().filter(op => op && (!set.has(op.id) || changed(op)));
        if (kept.length === 0) {
            localStorage.removeItem(PENDING_MUTATIONS_KEY);
        } else {
            localStorage.setItem(PENDING_MUTATIONS_KEY, JSON.stringify(kept));
        }
    } catch (e) {
        console.error("Failed to remove pending mutations", e);
    }
}

const CONSUMED_REPLENISHMENTS_KEY = 'casa_lucenzo_consumed_replenishment_uuids';

/**
 * Dispatches whose stock has already been added to the vitrina. Kept so a
 * background re-sync landing before the Supabase DELETE commits cannot bring
 * the "¡Ya llegó!" card back and let the same batch be counted twice.
 */
function loadConsumedReplenishmentUuids() {
    try {
        const saved = localStorage.getItem(CONSUMED_REPLENISHMENTS_KEY);
        return saved ? JSON.parse(saved) : [];
    } catch (e) {
        return [];
    }
}

function addConsumedReplenishmentUuids(uuids) {
    if (!uuids) return;
    const list = (Array.isArray(uuids) ? uuids : [uuids]).filter(Boolean);
    if (list.length === 0) return;
    try {
        const set = new Set([...loadConsumedReplenishmentUuids(), ...list]);
        // Bounded: a dispatch only needs protection until its DELETE settles.
        localStorage.setItem(CONSUMED_REPLENISHMENTS_KEY, JSON.stringify(Array.from(set).slice(-200)));
    } catch (e) {
        console.error("Failed to save consumed replenishment uuids", e);
    }
}

function clearConsumedReplenishmentUuids() {
    localStorage.removeItem(CONSUMED_REPLENISHMENTS_KEY);
}

function loadUsers() {
    try {
        const saved = localStorage.getItem(USERS_KEY);
        if (!saved) {
            localStorage.setItem(USERS_KEY, JSON.stringify(DEFAULT_USERS));
            return DEFAULT_USERS;
        }
        const parsed = JSON.parse(saved);
        if (!parsed || parsed.length === 0) {
            localStorage.setItem(USERS_KEY, JSON.stringify(DEFAULT_USERS));
            return DEFAULT_USERS;
        }
        return parsed;
    } catch (e) {
        console.error("Failed to load users from localStorage", e);
        return DEFAULT_USERS;
    }
}

function saveUsers(users) {
    try {
        localStorage.setItem(USERS_KEY, JSON.stringify(users));
    } catch (e) {
        console.error("Failed to save users to localStorage", e);
    }
}

// Expose to window namespace
const CATEGORIES_KEY = 'casa_lucenzo_categories';
const DEFAULT_CATEGORIES = [
    { slug: 'pastelitos', name: 'Pastelitos', icon: '🥐', sort_order: 10, active: true },
    { slug: 'empanadas', name: 'Empanadas', icon: '🥟', sort_order: 20, active: true },
    { slug: 'minis', name: 'Minis', icon: '🥐', sort_order: 30, active: true },
    { slug: 'bebidas', name: 'Bebidas', icon: '🥤', sort_order: 40, active: true },
    { slug: 'dulces', name: 'Dulces', icon: '🍬', sort_order: 50, active: true }
];

function slugifyCategory(name) {
    return String(name || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40);
}

function loadCategories() {
    try {
        const raw = localStorage.getItem(CATEGORIES_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
                return parsed
                    .filter(c => c && c.slug && c.name)
                    .sort((a, b) => (Number(a.sort_order) || 50) - (Number(b.sort_order) || 50) || String(a.name).localeCompare(String(b.name)));
            }
        }
    } catch (e) {}
    return DEFAULT_CATEGORIES.map(c => ({ ...c }));
}

function saveCategories(list) {
    try {
        const clean = (Array.isArray(list) ? list : [])
            .filter(c => c && c.slug && c.name)
            .map(c => ({
                slug: String(c.slug).trim().toLowerCase(),
                name: String(c.name).trim(),
                icon: String(c.icon || '📦').trim() || '📦',
                sort_order: Number.isFinite(Number(c.sort_order)) ? Number(c.sort_order) : 50,
                active: c.active !== false
            }))
            .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
        localStorage.setItem(CATEGORIES_KEY, JSON.stringify(clean));
    } catch (e) {
        console.error('Failed to save categories', e);
    }
}

/** @type {any} */ (window).StorageManager = {
    DEFAULT_CATEGORIES,
    slugifyCategory,
    loadCategories,
    saveCategories,
    DEFAULT_PRODUCTS,
    DEFAULT_INGREDIENTS,
    DEFAULT_USERS,
    DEFAULT_COST_INSUMOS,
    loadProducts,
    saveProducts,
    getProductCategory,
    resetToDefaults,
    loadSalesLog,
    saveSalesLog,
    clearSalesLog,
    loadDeletedSalesUuids,
    addDeletedSalesUuids,
    loadQuarantinedSales,
    addQuarantinedSales,
    clearQuarantinedSales,
    removeQuarantinedSalesByUuid,
    loadPendingSales,
    addPendingSales,
    removePendingSales,
    loadPendingMutations,
    addPendingMutations,
    removePendingMutations,
    loadExpenses,
    saveExpenses,
    clearExpenses,
    loadDebts,
    saveDebts,
    clearDebts,
    loadReplenishments,
    saveReplenishments,
    clearReplenishments,
    loadConsumedReplenishmentUuids,
    addConsumedReplenishmentUuids,
    clearConsumedReplenishmentUuids,
    loadIngredients,
    saveIngredients,
    loadUsers,
    saveUsers,
    loadCostInsumos,
    saveCostInsumos,
    loadPreferences,
    savePreferences,
    loadPinLockoutState,
    savePinLockoutState,
    loadLastAuthOnlineAt,
    saveLastAuthOnlineAt,
    loadBcvPreferences,
    saveBcvPreferences,
    loadBcvLastFetch,
    saveBcvLastFetch,
    loadLastCloseTime,
    saveLastCloseTime
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = window.StorageManager;
}

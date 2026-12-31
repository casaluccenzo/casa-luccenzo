// @ts-check
// Supabase Integration & Offline Queue Sync Manager

let client = null;
let activeSubscription = null;
let dbSupportsLastClose = false;
let supabaseLastCloseTime = null;

// Production Build Placeholder Injection (injected via scripts/build.js from process.env)
const DEFAULT_SUPABASE_URL = "__SUPABASE_URL__";
const DEFAULT_SUPABASE_KEY = "__SUPABASE_ANON_KEY__";

/**
 * Resolve the effective Supabase URL/key from user prefs, the build-injected
 * defaults, or this hardcoded production fallback.
 *
 * On Vercel the build DOES run (verified 2026-08-15: www.casalucenzo.com serves
 * this file with both constants substituted), so the fallback is what you get
 * locally via `npm run dev`, which serves the unbuilt source. Note the two are
 * not identical: Vercel currently injects a legacy JWT anon key while the
 * fallback below is the newer `sb_publishable_...` key. Same project, but worth
 * knowing when local and prod behave differently.
 *
 * The key here is the public anon/publishable key, meant to be client-visible and
 * protected by RLS, not a secret.
 */
function getSupabaseConfig() {
    // EL PUÑO (página oculta /el-puno/): OTRO SISTEMA con su propia base
    // (window.EL_PUNO_DB, en js/el-puno.js). Nunca toca la de Casa Lucenzo.
    // Sin base propia todavía: DEMO, todo se guarda solo en este navegador.
    if (window.EL_PUNO_MODE) return window.EL_PUNO_DB ? { url: window.EL_PUNO_DB.url, key: window.EL_PUNO_DB.key } : { url: '', key: '' };
    const prefs = window.StorageManager ? window.StorageManager.loadPreferences() : {};
    const url = prefs.supabaseUrl || (DEFAULT_SUPABASE_URL !== '__SUPABASE_URL__' ? DEFAULT_SUPABASE_URL : 'https://xttpaqokeyywjaajvjyu.supabase.co');
    const key = prefs.supabaseKey || (DEFAULT_SUPABASE_KEY !== '__SUPABASE_ANON_KEY__' ? DEFAULT_SUPABASE_KEY : 'sb_publishable_ZkI5REhQ3HMJFat15ENjsQ_fyd66_TX');
    return { url, key };
}

/**
 * Check if Supabase URL and Key are set up
 */
function isConfigured() {
    const { url, key } = getSupabaseConfig();
    return !!(url && key);
}

/**
 * Check if running in isolated test environment (Sandbox)
 */
function isTestEnvironment() {
    try {
        return window.location.port === '8080' || 
               window.location.search.includes('test=true') || 
               window.location.hash.includes('test');
    } catch(e) {
        return false;
    }
}

/**
 * Initialize the Supabase client using stored credentials or defaults
 */
function init() {
    if (isTestEnvironment()) {
        console.warn("🧪 MODO PRUEBAS (SANDBOX): Supabase deshabilitado en entorno de pruebas local para aislar producción.");
        client = null;
        return false;
    }

    if (!isConfigured()) {
        client = null;
        return false;
    }

    const { url, key } = getSupabaseConfig();

    if (window.supabase) {
        try {
            client = window.supabase.createClient(url, key);
            console.log("Supabase Client initialized successfully.");

            // Plan B, Task 11 (spec §6, "Bordes"): record proof of real
            // connectivity for the 30-day offline limit (AuthManager.
            // isOfflineLimitExceeded, js/auth.js). SIGNED_IN/TOKEN_REFRESHED
            // only fire after a genuine round-trip to Supabase Auth --
            // confirmed reading GoTrueClient's own source, not assumed.
            // INITIAL_SESSION is deliberately excluded: per its own
            // documented behavior it just reflects whatever was already in
            // storage, which a fully offline load can still produce, and
            // treating it as "online" would silently keep resetting this
            // clock forever on a device that never actually reconnects.
            client.auth.onAuthStateChange((event) => {
                if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
                    window.StorageManager.saveLastAuthOnlineAt(new Date().toISOString());
                }
            });

            return true;
        } catch (e) {
            console.error("Failed to initialize Supabase client", e);
            client = null;
            return false;
        }
    } else {
        console.warn("Supabase SDK is not loaded from CDN.");
        client = null;
        return false;
    }
}

// ================= DATA FETCHERS =================

// PostgREST caps every response at 1000 rows. A query that orders ascending and
// reads in one shot therefore loses its NEWEST rows once the table passes that
// mark -- silently, with no error. On 2026-08-11 that made a $18.02 day report
// as $7.38. Any unbounded sales read has to page.
const POSTGREST_PAGE_SIZE = 1000;
const POSTGREST_MAX_PAGES = 100;

/**
 * Read every row of a query by walking fixed-size pages.
 * @param {Function} buildQuery Receives the row offset, returns a PostgREST query
 * @returns {Promise<Array>} Every row, in query order
 */
async function fetchAllPages(buildQuery) {
    const rows = [];
    for (let page = 0; page < POSTGREST_MAX_PAGES; page++) {
        const { data, error } = await buildQuery(page * POSTGREST_PAGE_SIZE);
        if (error) throw error;
        if (!data || data.length === 0) break;
        rows.push(...data);
        if (data.length < POSTGREST_PAGE_SIZE) break;
    }
    return rows;
}

// 27/11/2026: PowerSync quitado por completo (v1.0.65). Desde la v1.0.58 ya
// estaba apagado y todo leía y escribía directo en Supabase; ahora ya ni se
// carga. Las funciones de abajo hablan solo con Supabase.

// Convierte a número las columnas `numeric` (null/undefined se dejan igual).
function toNum(v) {
    return (v === null || v === undefined) ? v : Number(v);
}

// `initial_stock` is the day's load baseline and 0 is a legitimate value
// (nothing loaded yet). Substituting `stock` for a missing value used to also
// fire on a real 0, silently rewriting the baseline on every background sync
// and making the day's totals drift.
function mapProductRow(p) {
    return {
        ...p,
        price: toNum(p.price),
        cost: toNum(p.cost),
        price_bs: toNum(p.price_bs),
        cost_usd: toNum(p.cost_usd),
        initial_stock: (p.initial_stock !== null && p.initial_stock !== undefined) ? p.initial_stock : p.stock
    };
}

function normalizeSaleTimestamp(ts) {
    if (typeof ts !== 'string' || !ts) return ts;
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,3}0*)?(?:Z|\+00(?::?00)?)$/.test(ts)) {
        const clean = ts.replace(' ', 'T').replace(/\+00(?::?00)?$/, 'Z');
        const d = new Date(clean);
        if (!isNaN(d.getTime())) return d.toISOString();
    }
    return ts;
}

function mapSaleRow(s) {
    const name = typeof s.name === 'string' ? s.name : (typeof s.product_name === 'string' ? s.product_name : '');
    return { ...s, name, timestamp: normalizeSaleTimestamp(s.timestamp), productId: s.product_id, price: toNum(s.price), bcv_rate: toNum(s.bcv_rate), cost_at_sale: toNum(s.cost_at_sale) };
}

function mapExpenseRow(e) {
    return { ...e, amount: toNum(e.amount), bcv_rate: toNum(e.bcv_rate) };
}

// Plan B, Task 8: debts.amount is the ORIGINAL debt (spec §5.3, append-only
// abonos) -- it never gets decremented in place anymore. What the UI shows
// and validates against is a computed balance (original - sum of
// debt_payments), attached here as `amount` for renderDebts/settleDebtPayment
// to keep reading unchanged; the untouched raw value survives as
// `originalAmount` so addDebt's "add more debt for this client" flow has the
// real base to add onto, not an already-paid-down number.
function mapDebtRow(d, paidAmount = 0) {
    const originalAmount = toNum(d.amount);
    return { ...d, clientName: d.client_name, originalAmount, amount: Math.max(0, originalAmount - paidAmount) };
}

async function fetchProducts() {
    if (!client) return null;
    try {
        const { data, error } = await client.from('products').select('*').order('name');
        if (error) throw error;
        return data.map(mapProductRow);
    } catch (e) {
        console.error("Error fetching products from Supabase:", e);
        return null;
    }
}

function currentSalesExpensesFilterTime() {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    return supabaseLastCloseTime ? supabaseLastCloseTime : todayStart.toISOString();
}

// `filterTimeOverride`: solo para la carga en paralelo de datos.js, que pide
// las ventas antes de que llegue app_config usando el último cierre que ya
// conoce; si el cierre resulta otro, vuelve a pedirlas sin override.
async function fetchSales(filterTimeOverride) {
    if (!client) return null;
    try {
        const filterTime = filterTimeOverride || currentSalesExpensesFilterTime();

        // Must page like every other unbounded sales read (see the note above
        // fetchAllPages). A single day normally sits far under the 1000-row
        // cap, but it is not guaranteed: a long stretch without a day close
        // widens this window, and a runaway duplication can add hundreds of
        // rows to one account by itself (2026-08-14). Truncating here is
        // especially costly now that loadAllDataFromSupabase treats a sale
        // absent from this result as removed server-side.
        const rows = await fetchAllPages(offset => client.from('sales').select('*')
            .gte('timestamp', filterTime)
            .is('voided_at', null)
            .order('timestamp', { ascending: true })
            .order('uuid', { ascending: true })
            .range(offset, offset + POSTGREST_PAGE_SIZE - 1));
        return rows.map(mapSaleRow);
    } catch (e) {
        console.error("Error fetching sales from Supabase:", e);
        return null;
    }
}

async function fetchExpenses(filterTimeOverride) {
    if (!client) return null;
    try {
        const filterTime = filterTimeOverride || currentSalesExpensesFilterTime();
        // Paged for the same reason as fetchSales above.
        const rows = await fetchAllPages(offset => client.from('expenses').select('*')
            .gte('timestamp', filterTime)
            .order('timestamp', { ascending: true })
            .order('uuid', { ascending: true })
            .range(offset, offset + POSTGREST_PAGE_SIZE - 1));
        return rows.map(mapExpenseRow);
    } catch (e) {
        console.error("Error fetching expenses from Supabase:", e);
        return null;
    }
}

async function fetchDebts() {
    if (!client) return null;
    try {
        const { data, error } = await client.from('debts').select('*').is('archived_at', null).order('timestamp', { ascending: false });
        if (error) throw error;
        const uuids = data.map(d => d.uuid).filter(Boolean);
        const paidByUuid = new Map();
        if (uuids.length > 0) {
            const { data: payments, error: payError } = await client.from('debt_payments').select('debt_uuid, amount').in('debt_uuid', uuids);
            if (payError) throw payError;
            (payments || []).forEach(p => paidByUuid.set(p.debt_uuid, (paidByUuid.get(p.debt_uuid) || 0) + toNum(p.amount)));
        }
        return data.map(d => mapDebtRow(d, paidByUuid.get(d.uuid) || 0));
    } catch (e) {
        console.error("Error fetching debts from Supabase:", e);
        return null;
    }
}

async function fetchReplenishments() {
    if (!client) return null;
    try {
        const { data, error } = await client.from('replenishments').select('*').neq('status', 'recibido');
        if (error) throw error;
        return data.map(r => ({ ...r, productId: r.product_id }));
    } catch (e) {
        console.error("Error fetching replenishments from Supabase:", e);
        return null;
    }
}

function mapIngredientRow(i) {
    return { ...i, stock: toNum(i.stock) };
}

async function fetchIngredients() {
    if (!client) return null;
    try {
        const { data, error } = await client.from('ingredients').select('*').order('name');
        if (error) throw error;
        return data.map(mapIngredientRow);
    } catch (e) {
        console.error("Error fetching ingredients from Supabase:", e);
        return null;
    }
}

async function fetchPedidosOnline() {
    if (!client) return null;
    try {
        const { data, error } = await client.from('pedidos_online').select('*').order('created_at', { ascending: false }).limit(100);
        if (error) throw error;
        return data;
    } catch (e) {
        console.error("Error fetching pedidos_online from Supabase:", e);
        return null;
    }
}

// ================= DATA MUTATORS =================

function sanitizeImageUrl(url) {
    if (typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (!trimmed || /\s/.test(trimmed)) return null;
    for (let i = 0; i < trimmed.length; i++) {
        const code = trimmed.charCodeAt(i);
        if (code < 0x20 || code === 0x7f) return null;
    }
    if (trimmed.startsWith('/img/')) return trimmed;
    if (/^https:\/\/[^/]+/i.test(trimmed)) return trimmed;
    if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(trimmed)) return trimmed;
    return null;
}

async function uploadProductImage(productId, file) {
    if (!client) return { ok: false, error: new Error('Supabase no configurado.') };
    if (!file) return { ok: false, error: new Error('Archivo de imagen inválido.') };
    const safeId = String(productId || 'producto')
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '_')
        .slice(0, 60) || 'producto';
    const mime = String(file.type || 'image/jpeg').toLowerCase();
    const ext = mime.includes('png') ? 'png' : (mime.includes('webp') ? 'webp' : 'jpg');
    const storagePath = `products/${safeId}-${Date.now()}.${ext}`;
    try {
        const { error: uploadErr } = await client.storage
            .from('product-images')
            .upload(storagePath, file, { upsert: true, contentType: mime });
        if (uploadErr) return { ok: false, error: uploadErr };
        const { data } = client.storage.from('product-images').getPublicUrl(storagePath);
        const url = sanitizeImageUrl(data && data.publicUrl);
        if (!url) return { ok: false, error: new Error('URL pública inválida.') };
        return { ok: true, url };
    } catch (e) {
        console.error('Supabase uploadProductImage failed:', e);
        return { ok: false, error: e };
    }
}

async function upsertProduct(product) {
    const initialStock = (product.initial_stock !== undefined && product.initial_stock !== null) ? product.initial_stock : (product.stock || 0);
    if (!client) return;
    const payload = {
        id: product.id,
        name: product.name,
        stock: product.stock,
        min: product.min,
        max: product.max,
        unit: product.unit,
        price: product.price,
        cost: product.cost || 0,
        price_bs: product.price_bs > 0 ? product.price_bs : null,
        category: product.category,
        initial_stock: initialStock,
        updated_at: new Date().toISOString()
    };
    if ('cost_usd' in product) payload.cost_usd = product.cost_usd > 0 ? product.cost_usd : null;
    if ('sku' in product) payload.sku = (typeof product.sku === 'string' && product.sku.trim()) ? product.sku.trim() : null;
    if ('image_url' in product) payload.image_url = sanitizeImageUrl(product.image_url);
    if ('tax_exempt' in product) payload.tax_exempt = product.tax_exempt === true;
    if ('deduct_recipe_on_sale' in product) payload.deduct_recipe_on_sale = product.deduct_recipe_on_sale === true;
    try {
        const { error } = await client.from('products').upsert(payload);
        if (error) {
            const msg = String(error.message || '');
            const missingCatalogCol = error.code === 'PGRST204' || error.code === '42703' || /\b(sku|image_url|tax_exempt|deduct_recipe_on_sale)\b/i.test(msg);
            if (missingCatalogCol && ('sku' in payload || 'image_url' in payload || 'tax_exempt' in payload || 'deduct_recipe_on_sale' in payload)) {
                delete payload.sku;
                delete payload.image_url;
                delete payload.tax_exempt;
                delete payload.deduct_recipe_on_sale;
                const retry = await client.from('products').upsert(payload);
                if (retry.error) throw retry.error;
                return;
            }
            throw error;
        }
    } catch (e) {
        console.error("Supabase upsertProduct failed:", e);
    }
}

// Plan B, Task 12: updateProductStock predates Task 6/9's append-only stock
// model (stock_movements + the recompute trigger). Its one remaining caller
// (loadAllDataFromSupabase's missing-default-product backfill, js/app/)
// was switched to upsertProduct(p) instead -- .update() silently no-ops on a
// row that doesn't exist yet, which upsert doesn't. insertStockMovement and
// resetPastelitoCapacity cover everything else it used to do.

// Plan B, Task 9 follow-up (encontrado por Gemini + análisis propio, no
// estaba en el plan original): `max` es un techo que el trigger de Postgres
// (recompute_product_stock, migración 030) solo puede CRECER --
// `GREATEST(initial_stock, max actual)`, nunca lo achica. Sacar el
// `updateProductStock(id, 0, 0, 0)` de `closeDayAndResetLogs` (como hizo el
// primer intento de Task 9) resolvía el conflicto de doble escritura para
// stock/initial_stock (esos SÍ se derivan enteros de stock_movements, con
// razón Task 6 dejó de escribirlos directo) pero rompía el reset de `max`
// por completo -- ningún mecanismo en Postgres lo vuelve a bajar a 0 solo.
// Esta función existe solo para esa columna puntual, local-first para que
// sobreviva un reload offline igual que cualquier otra escritura de Task 5+.
async function resetPastelitoCapacity(id) {
    if (!client) return;
    try {
        const { error } = await client.from('products').update({ max: 0 }).eq('id', id);
        if (error) throw error;
    } catch (e) {
        console.error("Supabase resetPastelitoCapacity failed:", e);
    }
}

// Rentabilidad: guarda SOLO el costo (Bs) de un producto. No reescribe precio,
// stock ni nada más -- a diferencia de upsertProduct, que reemplaza la fila.
// costUsd (opcional): costo en dólares (migracion 049). null = el costo
// queda solo en Bs y se borra el de dólares que hubiera.
async function updateProductCost(id, costBs, costUsd = null) {
    const cost = Math.max(0, Number(costBs) || 0);
    const usd = Number(costUsd) > 0 ? Number(costUsd) : null;
    if (!client) return false;
    try {
        const { error } = await client.from('products').update({ cost, cost_usd: usd, updated_at: new Date().toISOString() }).eq('id', id);
        if (error) throw error;
        return true;
    } catch (e) {
        console.error("Supabase updateProductCost failed:", e);
        return false;
    }
}

// Plan B, Task 6: modelo append-only para stock (spec §5.1a). En vez de
// pisar products.stock/max/initial_stock, cada carga/venta/recuento inserta
// UNA fila aca; recompute_product_stock() (migracion 033) recalcula esas 3
// columnas server-side a partir de la suma de estos movimientos + la hora
// del ultimo cierre. `type` (spec §5.1a): 'load' carga/recuento-hacia-arriba,
// 'sale' -1 del carrito, 'sale_return' +1 del carrito, 'count_down' recuento
// hacia abajo. El caller decide el type -- esta funcion no interpreta el
// signo de delta.
async function insertStockMovement({ productId, delta, type, sourceUuid = null, deviceId = null, note = null }) {
    const id = crypto.randomUUID ? crypto.randomUUID() : 'sm_' + Math.random().toString(36).substring(2) + Date.now().toString(36);
    const createdAt = new Date().toISOString();
    const payload = {
        id, product_id: productId, delta, type, source_uuid: sourceUuid,
        device_id: deviceId, created_at: createdAt, note
    };
    const enqueue = () => {
        if (window.StorageManager && window.StorageManager.addPendingMutations) {
            window.StorageManager.addPendingMutations({
                id: `sm:${id}`,
                kind: 'stock_movement',
                payload,
                createdAt
            });
        }
    };
    if (!client) {
        enqueue();
        return false;
    }
    try {
        const { error } = await client.from('stock_movements').insert(payload);
        if (error) {
            if (error.code === '23505') return true;
            throw error;
        }
        return true;
    } catch (e) {
        console.error("Supabase insertStockMovement failed; enqueued for retry:", e);
        enqueue();
        return false;
    }
}

// Ocultar / volver a mostrar un producto (migración 057). Solo toca
// products.hidden: ni precio, ni stock, ni ventas. Devuelve 'ok', 'sin-sql'
// (la columna aún no existe: falta correr la migración) o 'error'.
async function setProductHidden(id, hidden) {
    if (!client) return 'error';
    try {
        const { error } = await client.from('products').update({ hidden: !!hidden, updated_at: new Date().toISOString() }).eq('id', id);
        if (error) {
            const msg = String(error.message || '') + ' ' + String(error.code || '');
            if (/hidden/i.test(msg) && /(column|schema cache|PGRST204|42703)/i.test(msg)) return 'sin-sql';
            throw error;
        }
        return 'ok';
    } catch (e) {
        console.error("Supabase setProductHidden failed:", e);
        return 'error';
    }
}

async function deleteProduct(id) {
    if (!client) return;
    try {
        const { error } = await client.from('products').delete().eq('id', id);
        if (error) throw error;
    } catch (e) {
        console.error("Supabase deleteProduct failed:", e);
    }
}

// Plan B, Task 12: insertSale/insertSales/upsertSales never got a local-first
// branch in Tasks 4-11 (only products/expenses/debts/replenishments/
// ingredients/stock_movements did) -- they kept going Supabase-direct with
// the old offline queue as their only fallback. Retiring that queue without
// fixing this first would have meant a sale made fully offline had NO
// persistence path at all. `sales` IS in the local schema and fetchSales()
// already reads it local-first -- the write side just never caught up.
//
// A single shared helper covers all three: a brand-new sale (insertSale/
// insertSales) and a rename-in-place for an existing one (upsertSales, used
// by "marcar como pagado" and by the self-healing reconciliation below).
// INSERT OR REPLACE rewrites the whole local row (same "cannot UPSERT a
// view" limit as upsertProduct) -- unlike Postgres' partial-column upsert,
// SQLite has no equivalent, so any column the caller's `sale` object doesn't
// carry (voided_at/void_reason/bcv_rate/cost_at_sale) has to be read back
// first or it gets silently NULLed on an update.

function salePayload(sale) {
    const pm = sale.payment_method || sale.paymentMethod;
    return {
        uuid: sale.uuid,
        product_id: sale.productId,
        name: sale.name,
        price: sale.price,
        timestamp: sale.timestamp,
        bcv_rate: sale.bcvRate || sale.bcv_rate || window.bcvRate || null,
        cost_at_sale: (sale.cost !== undefined && sale.cost !== null) ? sale.cost
            : ((sale.cost_at_sale !== undefined && sale.cost_at_sale !== null) ? sale.cost_at_sale : null),
        ...(pm ? { payment_method: String(pm).trim() } : {})
    };
}

// 23505 = la venta ya está en el servidor (un reintento de algo que sí
// llegó). Para la cola de pendientes eso cuenta como guardada.
function isDuplicateKeyError(e) {
    return !!e && (e.code === '23505' || /duplicate key/i.test(e.message || ''));
}

// Sube ventas y devuelve los uuid que el servidor confirmó (incluidas las que
// ya tenía). Un lote con una venta repetida falla entero en Postgres, así que
// en ese caso se reintenta venta por venta.
async function writeSalesToServer(sales) {
    const confirmed = [];
    if (!client || sales.length === 0) return confirmed;
    const syncPaidIfDuplicate = async (sale) => {
        const pm = sale.payment_method || sale.paymentMethod;
        const isPaid = /\(Pagado/i.test(String(sale.name || '')) || !!pm;
        if (!isPaid) return true;
        const patch = {
            name: sale.name,
            ...(pm ? { payment_method: String(pm).trim() } : {})
        };
        const { error: updErr } = await client.from('sales').update(patch).eq('uuid', sale.uuid);
        return !updErr;
    };
    const { error } = await client.from('sales').insert(sales.map(salePayload));
    if (!error) return sales.map(s => s.uuid);
    if (!isDuplicateKeyError(error)) throw error;
    if (sales.length === 1) {
        const ok = await syncPaidIfDuplicate(sales[0]);
        return ok ? [sales[0].uuid] : [];
    }
    let lastError = null;
    for (const sale of sales) {
        const { error: rowError } = await client.from('sales').insert(salePayload(sale));
        if (!rowError) {
            confirmed.push(sale.uuid);
        } else if (isDuplicateKeyError(rowError)) {
            const ok = await syncPaidIfDuplicate(sale);
            if (ok) confirmed.push(sale.uuid);
            else lastError = rowError;
        } else {
            lastError = rowError;
        }
    }
    if (confirmed.length === 0 && lastError) throw lastError;
    return confirmed;
}

// uuid -> momento (ms) en que el servidor confirmó una venta de ESTE equipo.
// datos.js lo usa para no confundir una venta que se confirmó mientras ya
// venía en camino la lista de ventas (y por eso no está en ella) con una
// venta borrada en el servidor.
const recentlyConfirmedSales = new Map();
function markSalesConfirmed(uuids) {
    const now = Date.now();
    (uuids || []).forEach(u => recentlyConfirmedSales.set(u, now));
    // Solo hace falta recordar los últimos minutos.
    for (const [u, t] of recentlyConfirmedSales) {
        if (now - t > 10 * 60 * 1000) recentlyConfirmedSales.delete(u);
    }
}
function salesConfirmedSince(ms) {
    const out = new Set();
    for (const [u, t] of recentlyConfirmedSales) if (t >= ms) out.add(u);
    return out;
}

function notifyPendingSalesChanged() {
    if (typeof window.updateSyncStatusUI === 'function') window.updateSyncStatusUI();
}

// Toda venta nueva pasa por aquí: se anota en la cola ANTES de escribirla y
// sale de la cola solo cuando el servidor la confirma. Si falla (sin
// internet, sesión caída), queda en la cola y flushPendingSales() la sube
// después. Devuelve true si quedó guardada en el servidor.
/**
 * "Deshacer" mientras la venta todavía viajaba: la anulación no encontraba
 * nada que anular y la venta quedaba contando en el servidor. Al confirmarse,
 * si este equipo ya la había deshecho, se anula.
 */
async function voidConfirmedIfUndone(uuids) {
    if (!uuids.length || !window.StorageManager || !window.StorageManager.loadDeletedSalesUuids) return;
    const undone = new Set(window.StorageManager.loadDeletedSalesUuids() || []);
    for (const uuid of uuids.filter(u => undone.has(u))) {
        await voidSale(uuid, 'Cuenta deshecha por el usuario');
    }
}

async function insertSales(sales) {
    const list = (Array.isArray(sales) ? sales : [sales]).filter(s => s && s.uuid);
    if (list.length === 0) return true;
    if (!client) return false;
    let queued = false;
    if (window.StorageManager && window.StorageManager.addPendingSales) {
        queued = window.StorageManager.addPendingSales(list) !== false;
    }
    try {
        const confirmed = await writeSalesToServer(list);
        markSalesConfirmed(confirmed);
        if (window.StorageManager && window.StorageManager.removePendingSales) {
            window.StorageManager.removePendingSales(confirmed, list);
        }
        await voidConfirmedIfUndone(confirmed);
        notifyPendingSalesChanged();
        // Se cobró mientras se enviaba: subir también el cobro.
        const sentUuids = new Set(confirmed);
        if (window.StorageManager && window.StorageManager.loadPendingSales
            && window.StorageManager.loadPendingSales().some(s => sentUuids.has(s.uuid))) {
            void flushPendingSales();
        }
        return confirmed.length === list.length;
    } catch (e) {
        console.error("Supabase insertSales failed -- queued for retry:", e);
        notifyPendingSalesChanged();
        if (window.UIManager && window.UIManager.showToast) {
            window.UIManager.showToast(queued
                ? "⚠️ Sin conexión con el servidor: la venta quedó guardada en este equipo y se enviará sola al volver internet."
                : "🛑 Esta venta NO se pudo guardar: no hay conexión y este equipo no tiene espacio. Anótala en papel antes de seguir.", "fa-solid fa-triangle-exclamation", queued ? undefined : 20000);
        }
        return false;
    }
}

async function insertSale(sale) {
    return insertSales([sale]);
}

// Reintenta las ventas pendientes de este equipo. Las que el usuario deshizo
// mientras seguían pendientes (lápida en deleted_sales_uuids) se descartan
// en vez de subirse. Devuelve { sent, remaining }.
let _flushSalesRunning = null;
async function flushPendingSales() {
    if (!client || !window.StorageManager || !window.StorageManager.loadPendingSales) {
        return { sent: 0, remaining: 0 };
    }
    if (_flushSalesRunning) return _flushSalesRunning;
    _flushSalesRunning = (async () => {
        const deleted = new Set(window.StorageManager.loadDeletedSalesUuids() || []);
        const pending = window.StorageManager.loadPendingSales();
        const undone = pending.filter(s => deleted.has(s.uuid)).map(s => s.uuid);
        if (undone.length > 0) window.StorageManager.removePendingSales(undone);
        const toSend = pending.filter(s => !deleted.has(s.uuid));
        if (toSend.length === 0) {
            notifyPendingSalesChanged();
            try { await flushPendingMutations(); } catch (e) { console.warn('flushPendingMutations warning:', e); }
            return { sent: 0, remaining: 0 };
        }
        let confirmed = [];
        try {
            confirmed = await writeSalesToServer(toSend);
        } catch (e) {
            console.warn(`No se pudieron enviar ${toSend.length} venta(s) pendientes; se reintentará.`, e);
        }
        markSalesConfirmed(confirmed);
        window.StorageManager.removePendingSales(confirmed, toSend);
        await voidConfirmedIfUndone(confirmed);
        notifyPendingSalesChanged();
        const remaining = toSend.length - confirmed.length;
        if (confirmed.length > 0) {
            console.log(`${confirmed.length} venta(s) pendientes enviadas al servidor.`);
            if (window.UIManager && window.UIManager.showToast) {
                window.UIManager.showToast(`✅ ${confirmed.length} venta(s) guardadas sin conexión ya se enviaron al servidor.`, "fa-solid fa-cloud-arrow-up");
            }
        }
        try { await flushPendingMutations(); } catch (e) { console.warn('flushPendingMutations warning:', e); }
        return { sent: confirmed.length, remaining };
    })();
    try {
        return await _flushSalesRunning;
    } finally {
        _flushSalesRunning = null;
    }
}

let _flushMutationsRunning = null;
async function flushPendingMutations() {
    if (!client || !window.StorageManager || !window.StorageManager.loadPendingMutations) {
        return { sent: 0, remaining: 0 };
    }
    if (_flushMutationsRunning) return _flushMutationsRunning;
    _flushMutationsRunning = (async () => {
        const ops = window.StorageManager.loadPendingMutations();
        if (ops.length === 0) return { sent: 0, remaining: 0 };

        const doneIds = [];
        const upsertOps = ops.filter(op => op.kind === 'upsert_sale' && op.payload && op.payload.uuid);
        if (upsertOps.length > 0) {
            try {
                const { error } = await client.from('sales').upsert(upsertOps.map(op => op.payload));
                if (!error) {
                    upsertOps.forEach(op => doneIds.push(op.id));
                } else {
                    for (const op of upsertOps) {
                        const { error: rowErr } = await client.from('sales').upsert([op.payload]);
                        if (!rowErr) doneIds.push(op.id);
                    }
                }
            } catch (e) {
                console.warn('No se pudieron subir renombrados pendientes:', e);
            }
        }

        const voidOps = ops.filter(op => op.kind === 'void_sale' && op.payload && op.payload.uuid);
        for (const op of voidOps) {
            try {
                const { error } = await client.from('sales')
                    .update({ voided_at: op.payload.voided_at, void_reason: op.payload.void_reason || null })
                    .eq('uuid', op.payload.uuid);
                if (!error) doneIds.push(op.id);
            } catch (e) {
                console.warn('No se pudo subir anulación pendiente:', e);
            }
        }

        const stockOps = ops.filter(op => op.kind === 'stock_movement' && op.payload && op.payload.id);
        for (const op of stockOps) {
            try {
                const { error } = await client.from('stock_movements').insert(op.payload);
                if (!error || error.code === '23505') doneIds.push(op.id);
            } catch (e) {
                console.warn('No se pudo subir movimiento de stock pendiente:', e);
            }
        }

        if (doneIds.length > 0) {
            window.StorageManager.removePendingMutations(doneIds, ops);
        }
        return { sent: doneIds.length, remaining: ops.length - doneIds.length };
    })();
    try {
        return await _flushMutationsRunning;
    } finally {
        _flushMutationsRunning = null;
    }
}

async function upsertSales(sales) {
    if (!Array.isArray(sales) || sales.length === 0) return true;
    // Si alguna sigue pendiente de subir (hecha sin conexión), actualizar
    // también su copia en la cola para que no se suba con el nombre viejo.
    let toUpsert = sales.filter(Boolean);
    if (window.StorageManager && window.StorageManager.loadPendingSales) {
        const pendingUuids = new Set(window.StorageManager.loadPendingSales().map(s => s.uuid));
        const renamed = sales.filter(s => s && pendingUuids.has(s.uuid));
        if (renamed.length > 0) {
            window.StorageManager.addPendingSales(renamed);
            if (client) { void flushPendingSales(); }
        }
        toUpsert = sales.filter(s => s && !pendingUuids.has(s.uuid));
    }
    if (toUpsert.length === 0) return true;

    // Partial-column upsert on purpose: PostgREST only SETs the columns
    // listed here on conflict, it does not null out the rest -- exactly what
    // a rename (the only caller of this Supabase-direct path) needs.
    const basePayloads = toUpsert.map(sale => {
        const pm = sale.payment_method || sale.paymentMethod;
        return {
            uuid: sale.uuid,
            product_id: sale.productId,
            name: sale.name,
            price: sale.price,
            timestamp: sale.timestamp,
            ...(pm ? { payment_method: String(pm).trim() } : {})
        };
    });
    const enqueueUpserts = () => {
        if (window.StorageManager && window.StorageManager.addPendingMutations) {
            const nowIso = new Date().toISOString();
            window.StorageManager.addPendingMutations(basePayloads.map(p => ({
                id: `upsert:${p.uuid}`,
                kind: 'upsert_sale',
                payload: p,
                createdAt: nowIso
            })));
        }
    };
    if (!client) {
        enqueueUpserts();
        return false;
    }
    try {
        const { error } = await client.from('sales').upsert(basePayloads);
        if (error) throw error;
        if (window.StorageManager && window.StorageManager.removePendingMutations) {
            window.StorageManager.removePendingMutations(basePayloads.map(p => `upsert:${p.uuid}`));
        }
        return true;
    } catch (e) {
        console.error("Supabase upsertSales batch failed; enqueued for retry:", e);
        enqueueUpserts();
        return false;
    }
}


// Plan B, Task 7: sales are never DELETEd once synced (spec §5.2, hard
// rule) -- voidSale/voidSalesByTimestamp replace deleteSale/deleteSales/
// deleteSalesByTimestamp. A void is just a normal column UPDATE, so unlike
// the stock-movement writes (Task 5/6) it needs no INSERT OR REPLACE
// workaround for the "cannot UPSERT a view" limit -- plain UPDATE already
// works against PowerSync's local views.
async function voidSale(uuid, reason) {
    if (!uuid) return false;
    const nowIso = new Date().toISOString();
    const payload = { uuid, voided_at: nowIso, void_reason: reason || null };
    const enqueueVoid = () => {
        if (window.StorageManager && window.StorageManager.addPendingMutations) {
            window.StorageManager.addPendingMutations({
                id: `void:${uuid}`,
                kind: 'void_sale',
                payload,
                createdAt: nowIso
            });
        }
    };
    if (!client) {
        enqueueVoid();
        return false;
    }
    try {
        const { error } = await client.from('sales').update({ voided_at: nowIso, void_reason: reason || null }).eq('uuid', uuid);
        if (error) throw error;
        if (window.StorageManager && window.StorageManager.removePendingMutations) {
            window.StorageManager.removePendingMutations([`void:${uuid}`, `upsert:${uuid}`]);
        }
        return true;
    } catch (e) {
        console.error("Supabase voidSale failed; enqueued for retry:", e);
        enqueueVoid();
        return false;
    }
}

/**
 * Voids every not-yet-voided sales row for a given account (grouped by
 * timestamp, the same identity key used everywhere else -- Cuentas Activas,
 * Historial, handleEditSale) right before that account is replaced with a
 * corrected set. Matches by timestamp instead of a caller-supplied uuid list
 * so a stale/incomplete list (the account changed since it was last loaded
 * locally) can never leave old rows unvoided under the new set.
 *
 * The Supabase-direct fallback deliberately does NOT enqueue for later
 * offline retry, same reasoning deleteSalesByTimestamp used to have: a
 * queued "void everything under this timestamp" retried later would still
 * match -- and incorrectly void -- the corrected replacement rows once
 * they're inserted under that same timestamp (edits reuse the account's
 * original timestamp as its identity). Returns false so the caller can
 * abort the edit outright and have the cashier retry once back online. The
 * local-first (PowerSync) path below doesn't have this race: CRUD tracking
 * captures the specific rows affected at write time, not a timestamp
 * re-matched against Postgres later, so it's safe to run unconditionally.
 * @param {string} timestamp Account identity (ISO timestamp all its sale rows share)
 * @param {string} [reason] Reason recorded on every voided row
 * @returns {Promise<boolean>} true only if at least one row was voided just now
 */
async function voidSalesByTimestamp(timestamp, reason) {
    if (!timestamp) return false;
    const nowIso = new Date().toISOString();
    if (!client) return false;
    try {
        // .select() forces Postgres to hand back the rows it actually voided.
        // Without it, an RLS policy that silently filters the UPDATE out
        // (wrong role, expired session) still comes back as { error: null } --
        // a "success" that voided zero rows is exactly how the original
        // delete-based bug happened, so it must count as a failure here too.
        const { data, error } = await client.from('sales')
            .update({ voided_at: nowIso, void_reason: reason || null })
            .eq('timestamp', timestamp)
            .is('voided_at', null)
            .select('uuid');
        if (error) throw error;
        return Array.isArray(data) && data.length > 0;
    } catch (e) {
        console.error("Supabase voidSalesByTimestamp failed:", e);
        return false;
    }
}

async function insertExpense(expense) {
    if (!client) return;
    const payload = {
        uuid: expense.uuid,
        description: expense.description,
        amount: expense.amount,
        timestamp: expense.timestamp,
        category: expense.category || null,
        currency: expense.currency || 'USD',
        bcv_rate: expense.bcv_rate != null ? expense.bcv_rate : null
    };
    try {
        const { error } = await client.from('expenses').insert(payload);
        if (error) throw error;
    } catch (e) {
        console.error("Supabase insertExpense failed:", e);
    }
}

async function deleteExpense(uuid) {
    if (!client) return;
    try {
        const { error } = await client.from('expenses').delete().eq('uuid', uuid);
        if (error) throw error;
    } catch (e) {
        console.error("Supabase deleteExpense failed:", e);
    }
}

async function deleteExpenses(uuids) {
    if (!Array.isArray(uuids) || uuids.length === 0) return;
    if (!client) return;
    try {
        const { error } = await client.from('expenses').delete().in('uuid', uuids);
        if (error) throw error;
    } catch (e) {
        console.error("Supabase deleteExpenses batch failed:", e);
    }
}

async function fetchCreditProfile(id) {
    if (!client || !id) return null;
    const { data, error } = await client.from('customers').select('document,phone').eq('id', id).single();
    return error ? null : data;
}

async function upsertDebt(debt, previo, profile) {
    // Plan B, Task 8: debts.amount is the ORIGINAL debt, never the computed
    // balance -- always persist originalAmount (mapDebtRow's raw stored
    // value) when the caller has it. Falls back to .amount for a brand new
    // debt (addDebt's "new client" branch), where there are no payments yet
    // so the two are identical anyway.
    const amountToStore = (debt.originalAmount !== undefined && debt.originalAmount !== null) ? debt.originalAmount : debt.amount;
    if (!client) return;
    const payload = {
        uuid: debt.uuid,
        client_name: debt.clientName,
        amount: amountToStore,
        description: debt.description,
        timestamp: debt.timestamp
    };
    try {
        if (!previo) {
            const result = await client.rpc('cl_open_credit', {
                p_id: debt.uuid, p_name: debt.clientName, p_amount: amountToStore,
                p_note: debt.description, p_stamp: debt.timestamp,
                p_document: profile?.document || null, p_phone: profile?.phone || null
            });
            if (result.error?.code === '23505') return 'duplicate';
            if (result.error?.code === 'P0001') return 'conflict';
            if (result.error || !result.data) return false;
            debt.customer_id = result.data;
            return true;
        }
        const query = client.from('debts').update(payload).eq('uuid', debt.uuid)
            .eq('amount', previo.originalAmount ?? previo.amount).is('archived_at', null);
        const { data, error } = await query.select('uuid').single();
        return !error && data?.uuid === debt.uuid;
    } catch (e) {
        console.error("Supabase upsertDebt failed:", e);
        return false;
    }
}

async function deleteDebt(uuid) {
    if (!client) return;
    try {
        const { error } = await client.from('debts').delete().eq('uuid', uuid);
        if (error) throw error;
    } catch (e) {
        console.error("Supabase deleteDebt failed:", e);
    }
}

// Plan B, Task 8: abonos son append-only (spec §5.3) -- cada pago es una fila
// nueva en debt_payments, nunca una resta persistida en debts.amount. La
// deuda restante se deriva sumando estas filas (ver mapDebtRow/fetchDebts).
async function insertDebtPayment(debtUuid, amount, method, deviceId) {
    const id = crypto.randomUUID ? crypto.randomUUID() : 'dp_' + Math.random().toString(36).substring(2) + Date.now().toString(36);
    const createdAt = new Date().toISOString();
    if (!client) return;
    const payload = {
        id, debt_uuid: debtUuid, amount, method: method || null,
        device_id: deviceId || null, created_at: createdAt
    };
    try {
        const { error } = await client.from('debt_payments').insert(payload);
        if (error) throw error;
    } catch (e) {
        console.error("Supabase insertDebtPayment failed:", e);
    }
}

// pedidos_online is not part of PowerSync's sync stream (Task 1) -- online
// orders are inherently online-only, staff just confirm/reject them.
async function updatePedidoStatus(id, status) {
    if (!client) return false;
    try {
        const { data, error } = await client.from('pedidos_online').update({ status })
            .eq('id', id).eq('status', 'pendiente').select('id').single();
        return !error && data?.id === id;
    } catch { return false; }
}

/** uuids vigentes de una cuenta en el servidor; null si no se pudo saber. */
async function fetchLiveSaleUuids(timestamp) {
    if (!client || !timestamp) return null;
    try {
        const { data, error } = await client.from('sales').select('uuid').eq('timestamp', timestamp).is('voided_at', null);
        if (error) throw error;
        return Array.isArray(data) ? data.map(r => r.uuid) : null;
    } catch (e) {
        console.error('fetchLiveSaleUuids', e && e.message);
        return null;
    }
}

async function operacionCaja(nombre, args) {
    try {
        const { data, error } = await client.rpc(nombre, args);
        if (error) throw error;
        return data;
    } catch (e) {
        console.error(nombre, e.message);
        return null;
    }
}

async function upsertReplenishment(repl) {
    if (!client) return;
    const payload = {
        uuid: repl.uuid,
        product_id: repl.productId,
        name: repl.name,
        amount: repl.amount,
        unit: repl.unit,
        status: repl.status,
        timestamp: repl.timestamp
    };
    try {
        const { error } = await client.from('replenishments').upsert(payload);
        if (error) throw error;
    } catch (e) {
        console.error("Supabase upsertReplenishment failed:", e);
    }
}

async function deleteReplenishment(uuid) {
    if (!client) return;
    try {
        const { error } = await client.from('replenishments').delete().eq('uuid', uuid);
        if (error) throw error;
    } catch (e) {
        console.error("Supabase deleteReplenishment failed:", e);
    }
}

async function upsertIngredient(ing) {
    if (!client) return;
    const payload = {
        id: ing.id,
        name: ing.name,
        stock: ing.stock,
        unit: ing.unit,
        updated_at: new Date().toISOString()
    };
    try {
        const { error } = await client.from('ingredients').upsert(payload);
        if (error) throw error;
    } catch (e) {
        console.error("Supabase upsertIngredient failed:", e);
    }
}

// ================= AUTHENTICATION & PROFILES =================

async function signInUser(usernameOrEmail, password) {
    if (!client) return { user: null, session: null, profile: null, error: new Error("Supabase client no configurado.") };
    const rawInput = (usernameOrEmail || '').trim();
    const cleanUser = rawInput.toLowerCase();
    const email = cleanUser.includes('@') ? cleanUser : `${cleanUser}@casalucenzo.com`;

    try {
        const { data, error } = await client.auth.signInWithPassword({
            email: email,
            password: password
        });

        if (error) throw error;

        const session = data.session;
        const user = data.user;

        const emailPrefix = cleanUser.split('@')[0];

        // Only used to seed a profile that does not exist yet (a brand-new
        // account signing in for the first time). It is a guess made from the
        // login string, so it must never be allowed to overwrite a role that
        // already exists: `profiles.role` is the authority -- it is what every
        // RLS policy checks via get_user_role(), and what an admin edits from
        // the Usuarios panel.
        //
        // This used to also run as an `else if (profile.role !== derivedRole)`
        // branch that wrote the guess back on EVERY login. Promoting someone
        // from the panel therefore lasted exactly until their next sign-in,
        // when their username silently demoted them again.
        const seedRole = (emailPrefix.includes('admin') || cleanUser.includes('admin')) ? 'admin' : ((emailPrefix.includes('cocina') || cleanUser.includes('cocina')) ? 'cocina' : 'venta');

        let profile = await getUserProfile(user.id);
        if (!profile) {
            profile = {
                id: user.id,
                username: emailPrefix,
                name: user.user_metadata?.name || (seedRole === 'admin' ? 'Enzo (Administrador)' : (seedRole === 'cocina' ? 'Equipo de Cocina' : 'Vendedora POS')),
                role: seedRole,
                active: true
            };
            await upsertProfile(profile);
        }

        return { user, session, profile, error: null };
    } catch (e) {
        console.warn("Supabase Auth signIn failed:", e);
        return { user: null, session: null, profile: null, error: e };
    }
}

async function signOutUser() {
    if (!client) return;
    try {
        await client.auth.signOut();
    } catch (e) {
        console.warn("Supabase auth.signOut warning:", e);
    }
}

async function getCurrentSession() {
    if (!client) return null;
    try {
        const { data, error } = await client.auth.getSession();
        if (error) throw error;
        return data.session;
    } catch (e) {
        console.warn("Supabase getSession failed:", e);
        return null;
    }
}

// Plan B, Task 3: PowerSyncBackendConnector.uploadData needs to push the
// local CRUD queue to Supabase through the SAME authenticated session this
// module already holds (RLS is role-based) -- a second, separately
// constructed client would start out unauthenticated. Exposes the raw
// supabase-js client rather than duplicating every table's write logic here.
function getClient() {
    return client;
}

/**
 * Emite la factura carta de una cuenta (o devuelve la que ya tenía: la base
 * nunca le da dos números a la misma cuenta). Necesita conexión: el
 * correlativo lo reparte la base para que dos cajas no choquen.
 * @returns {Promise<{invoice: Object|null, error: string|null}>}
 */
async function issueInvoice({ saleTimestamp, clientName, clientRif, clientAddress, clientPhone, clientEmail, paymentMethod, bcvRate, items }) {
    if (!client) return { invoice: null, error: 'Sin conexión con el servidor.' };
    try {
        const { data, error } = await client.rpc('issue_invoice', {
            p_sale_timestamp: saleTimestamp,
            p_client_name: clientName,
            p_client_rif: clientRif,
            p_client_address: clientAddress || '',
            p_client_phone: clientPhone || '',
            p_client_email: clientEmail || '',
            p_payment_method: paymentMethod || '',
            p_bcv_rate: bcvRate,
            p_items: items
        });
        if (error) throw error;
        return { invoice: data, error: null };
    } catch (err) {
        console.error('issueInvoice:', err);
        return { invoice: null, error: err.message || 'No se pudo emitir la factura.' };
    }
}

// ================= NOTAS DE ENTREGA (migración 054) =================

/**
 * Emite (o devuelve, si ya existe) la nota de entrega de una cuenta
 * (source 'venta' + saleTimestamp) o de un pedido en línea confirmado
 * (source 'pedido' + pedidoId). Los productos los arma la base.
 */
async function issueDeliveryNote({ source, saleTimestamp = null, pedidoId = null, clientName = '', clientRif = '', clientPhone = '', showPrices = true, notes = '', bcvRate = null }) {
    if (!client) return { note: null, error: 'Sin conexión con el servidor.' };
    try {
        const { data, error } = await client.rpc('issue_delivery_note', {
            p_source: source,
            p_sale_timestamp: saleTimestamp,
            p_pedido_id: pedidoId,
            p_client_name: clientName || '',
            p_client_rif: clientRif || '',
            p_client_phone: clientPhone || '',
            p_show_prices: showPrices !== false,
            p_notes: notes || '',
            p_bcv_rate: bcvRate > 0 ? bcvRate : null
        });
        if (error) throw error;
        return { note: data, error: null };
    } catch (err) {
        console.error('issueDeliveryNote:', err);
        return { note: null, error: err.message || 'No se pudo emitir la nota de entrega.' };
    }
}

/** Nota ya emitida para una cuenta o un pedido, o null. */
async function fetchDeliveryNoteFor({ saleTimestamp = null, pedidoId = null }) {
    if (!client) return null;
    try {
        let q = client.from('delivery_notes').select('*').limit(1);
        q = pedidoId ? q.eq('pedido_id', pedidoId) : q.eq('sale_timestamp', saleTimestamp);
        const { data, error } = await q;
        if (error) throw error;
        return (data && data[0]) || null;
    } catch (err) {
        console.error('fetchDeliveryNoteFor:', err);
        return null;
    }
}

/** Últimas notas de entrega del local (las más nuevas primero). */
async function fetchDeliveryNotes({ limit = 200 } = {}) {
    if (!client) return { notes: [], error: 'Sin conexión con el servidor.' };
    try {
        const { data, error } = await client.from('delivery_notes').select('*')
            .order('issued_at', { ascending: false }).limit(limit);
        if (error) throw error;
        return { notes: data || [], error: null };
    } catch (err) {
        console.error('fetchDeliveryNotes:', err);
        return { notes: [], error: err.message || 'No se pudieron cargar las notas.' };
    }
}

async function markDeliveryNoteDelivered(id, receivedByName, receivedByRif) {
    if (!client) return { note: null, error: 'Sin conexión con el servidor.' };
    try {
        const { data, error } = await client.rpc('mark_delivery_note_delivered', {
            p_id: id, p_received_by_name: receivedByName, p_received_by_rif: receivedByRif || ''
        });
        if (error) throw error;
        return { note: data, error: null };
    } catch (err) {
        console.error('markDeliveryNoteDelivered:', err);
        return { note: null, error: err.message || 'No se pudo marcar como entregada.' };
    }
}

/** Anula una nota (solo admin, lo controla la base). */
async function voidDeliveryNote(id, reason) {
    if (!client) return { note: null, error: 'Sin conexión con el servidor.' };
    try {
        const { data, error } = await client.rpc('void_delivery_note', { p_id: id, p_reason: reason });
        if (error) throw error;
        return { note: data, error: null };
    } catch (err) {
        console.error('voidDeliveryNote:', err);
        return { note: null, error: err.message || 'No se pudo anular la nota.' };
    }
}

/**
 * Factura ya emitida para una cuenta, o null si todavía no tiene.
 */
async function fetchInvoiceForSale(saleTimestamp) {
    if (!client) return null;
    try {
        const { data, error } = await client.rpc('get_invoice_for_sale', { p_sale_timestamp: saleTimestamp });
        if (error) throw error;
        return data || null;
    } catch (err) {
        console.error('fetchInvoiceForSale:', err);
        return null;
    }
}

/**
 * Anula una factura emitida (solo admin, lo controla la base). Queda guardada
 * con su número y marcada ANULADA; ver supabase/migrations/043_void_invoices.sql.
 */
async function voidInvoice(number, reason) {
    if (!client) return { invoice: null, error: 'Sin conexión con el servidor.' };
    try {
        const { data, error } = await client.rpc('void_invoice', { p_number: number, p_reason: reason });
        if (error) throw error;
        return { invoice: data, error: null };
    } catch (err) {
        console.error('voidInvoice:', err);
        return { invoice: null, error: err.message || 'No se pudo anular la factura.' };
    }
}

/**
 * Número que llevará la próxima factura, o null sin conexión.
 * Ver supabase/migrations/045_invoice_numbering.sql.
 */
async function fetchInvoiceNextNumber() {
    if (!client) return null;
    try {
        const { data, error } = await client.rpc('get_invoice_next_number');
        if (error) throw error;
        return typeof data === 'number' ? data : null;
    } catch (err) {
        console.error('fetchInvoiceNextNumber:', err);
        return null;
    }
}

/**
 * Cambia el número de la próxima factura (solo admin). La base no deja
 * ponerlo en un número ya usado ni por debajo de la mayor emitida.
 */
async function setInvoiceNextNumber(next) {
    if (!client) return { next: null, error: 'Sin conexión con el servidor.' };
    try {
        const { data, error } = await client.rpc('set_invoice_next_number', { p_next: next });
        if (error) throw error;
        return { next: data, error: null };
    } catch (err) {
        console.error('setInvoiceNextNumber:', err);
        return { next: null, error: err.message || 'No se pudo cambiar el correlativo.' };
    }
}

/**
 * Corrige el N° y/o el número de control de una factura ya emitida (solo
 * admin). El cambio queda registrado con el valor anterior y el motivo.
 */
async function renumberInvoice(number, newNumber, newControl, reason) {
    if (!client) return { invoice: null, error: 'Sin conexión con el servidor.' };
    try {
        const { data, error } = await client.rpc('renumber_invoice', {
            p_number: number, p_new_number: newNumber, p_new_control: newControl || '', p_reason: reason
        });
        if (error) throw error;
        return { invoice: data, error: null };
    } catch (err) {
        console.error('renumberInvoice:', err);
        return { invoice: null, error: err.message || 'No se pudo corregir la factura.' };
    }
}

/**
 * Completa o corrige los datos del cliente de una factura ya emitida (caja o
 * admin) sin cambiar su número, productos ni montos. Sin cédula queda como
 * consumidor final. El cambio queda registrado con el valor anterior; ver
 * supabase/migrations/047_invoice_auto_issue.sql.
 */
async function updateInvoiceClient(number, { clientName, clientRif, clientAddress, clientPhone, clientEmail, reason }) {
    if (!client) return { invoice: null, error: 'Sin conexión con el servidor.' };
    try {
        const { data, error } = await client.rpc('update_invoice_client', {
            p_number: number,
            p_client_name: clientName || '',
            p_client_rif: clientRif || '',
            p_client_address: clientAddress || '',
            p_client_phone: clientPhone || '',
            p_client_email: clientEmail || '',
            p_reason: reason || ''
        });
        if (error) throw error;
        return { invoice: data, error: null };
    } catch (err) {
        console.error('updateInvoiceClient:', err);
        return { invoice: null, error: err.message || 'No se pudieron guardar los datos.' };
    }
}

/**
 * Anula la factura de una cuenta que se va a corregir o deshacer. La caja
 * solo puede con facturas de hoy; las de otros días, el admin.
 * @returns {Promise<{invoice: Object|null, error: string|null}>} invoice es
 *   null (sin error) si la cuenta no tenía factura emitida.
 */
async function voidInvoiceForCorrection(saleTimestamp, reason) {
    if (!client) return { invoice: null, error: 'Sin conexión con el servidor.' };
    try {
        const { data, error } = await client.rpc('void_invoice_for_correction', {
            p_sale_timestamp: saleTimestamp, p_reason: reason
        });
        if (error) throw error;
        return { invoice: data || null, error: null };
    } catch (err) {
        console.error('voidInvoiceForCorrection:', err);
        return { invoice: null, error: err.message || 'No se pudo anular la factura.' };
    }
}

/**
 * Facturas (emitidas y anuladas) de las cuentas desde `sinceIso`, para mostrar
 * el N° en Clientes → Historial. null si no se pudo consultar.
 */
// Leer todas las cajas del local con las mismas reglas de acceso del POS.
async function recordMobile(timestamp, receipt) {
    if (isTestEnvironment()) {
        const key = 'test-mobile-' + receipt.reference;
        const previous = sessionStorage.getItem(key);
        if (previous && previous !== timestamp) throw Error('Referencia repetida en pruebas.');
        sessionStorage.setItem(key, timestamp);
        return;
    }
    const { data, error } = await client.rpc('cl_record_mobile', {
        p_stamp: timestamp, p_ref: receipt.reference, p_bs: receipt.bs
    });
    if (error || data !== true) throw Error(error?.message || 'Referencia sin confirmar.');
}

async function fetchCloseInvoiceRows() {
    const since = currentSalesExpensesFilterTime();
    return fetchAllPages(offset => client.from('sales')
        .select('uuid,timestamp,name,product_id,price,invoice_sales(invoice_id,invoices(status))')
        .gt('timestamp', since)
        .is('voided_at', null)
        .order('timestamp', { ascending: true })
        .order('uuid', { ascending: true })
        .range(offset, offset + POSTGREST_PAGE_SIZE - 1));
}

async function fetchInvoicesSince(sinceIso) {
    if (!client) return null;
    try {
        const { data, error } = await client
            .from('invoices')
            .select('number, sale_timestamp, status, client_name, client_rif')
            .gte('sale_timestamp', sinceIso)
            .order('number', { ascending: true });
        if (error) throw error;
        return data || [];
    } catch (err) {
        console.error('fetchInvoicesSince:', err);
        return null;
    }
}

/**
 * Clientes que ya compraron con cédula, para el buscador al cobrar
 * (js/clientes-frecuentes.js): las facturas con cédula real y las cuentas cuyo
 * nombre lleva "[Nombre - V-123]". Solo lectura. null si no se pudo consultar.
 */
async function fetchOrders(fromIso = null, toIso = null, limit = null) {
    if (!client) return [];
    try {
        const buildQuery = (from, to) => {
            let query = client.from('orders')
                .select('*')
                .order('sale_timestamp', { ascending: false })
                .order('id', { ascending: true });
            if (fromIso) query = query.gte('sale_timestamp', fromIso);
            if (toIso) query = query.lt('sale_timestamp', toIso);
            return query.range(from, to);
        };
        const maxRows = Number(limit);
        let rows;
        if (maxRows > 0) {
            const { data, error } = await buildQuery(0, maxRows - 1);
            if (error) throw error;
            rows = data || [];
        } else {
            rows = await fetchAllPages(offset => buildQuery(offset, offset + POSTGREST_PAGE_SIZE - 1));
        }
        return rows.map(o => ({
            ...o,
            subtotal_usd: toNum(o.subtotal_usd),
            discount_usd: toNum(o.discount_usd),
            total_usd: toNum(o.total_usd),
            total_bs: toNum(o.total_bs),
            bcv_rate: toNum(o.bcv_rate)
        }));
    } catch (err) {
        console.error('fetchOrders:', err);
        return [];
    }
}

async function insertSaleDiscount(record) {
    if (!client || !record) return false;
    try {
        const payload = {
            sale_timestamp: record.sale_timestamp || new Date().toISOString(),
            kind: record.kind === 'cortesia' ? 'cortesia' : 'descuento',
            amount_usd: Math.round((Number(record.amount_usd) || 0) * 100) / 100,
            amount_bs: Math.round((Number(record.amount_bs) || 0) * 100) / 100,
            bcv_rate: Number(record.bcv_rate) > 0 ? Number(record.bcv_rate) : null,
            reason: String(record.reason || 'Sin motivo').trim().slice(0, 200),
            client_name: record.client_name ? String(record.client_name).trim().slice(0, 150) : null,
            authorized_by: String(record.authorized_by || 'Caja').trim().slice(0, 120),
            actor_role: String(record.actor_role || 'venta').trim().slice(0, 32)
        };
        if (!(payload.amount_usd > 0)) return false;
        const { error } = await client.from('sale_discounts').insert(payload);
        if (error) throw error;
        return true;
    } catch (err) {
        console.warn('insertSaleDiscount fallback:', err && err.message ? err.message : err);
        return false;
    }
}

async function fetchDiscountsSummary(fromIso = null, toIso = null) {
    if (!client) return null;
    try {
        const { data, error } = await client.rpc('cl_discounts_summary', {
            p_from: fromIso || null,
            p_to: toIso || null
        });
        if (error) throw error;
        return data || null;
    } catch (err) {
        console.warn('fetchDiscountsSummary fallback:', err && err.message ? err.message : err);
        return null;
    }
}

async function fetchProductCategories() {
    if (!client) return null;
    try {
        const { data, error } = await client.from('product_categories')
            .select('slug, name, icon, sort_order, active')
            .order('sort_order', { ascending: true })
            .order('name', { ascending: true });
        if (error) throw error;
        return Array.isArray(data) ? data : null;
    } catch (err) {
        console.warn('fetchProductCategories fallback:', err && err.message ? err.message : err);
        return null;
    }
}

async function upsertProductCategory(cat) {
    if (!client || !cat || !cat.slug || !cat.name) return false;
    try {
        const payload = {
            slug: String(cat.slug).trim().toLowerCase(),
            name: String(cat.name).trim().slice(0, 80),
            icon: String(cat.icon || '📦').trim().slice(0, 12) || '📦',
            sort_order: Number.isFinite(Number(cat.sort_order)) ? Number(cat.sort_order) : 50,
            active: cat.active !== false,
            updated_at: new Date().toISOString()
        };
        const { error } = await client.from('product_categories').upsert(payload, { onConflict: 'location_id,slug' });
        if (error) throw error;
        return true;
    } catch (err) {
        console.warn('upsertProductCategory failed:', err && err.message ? err.message : err);
        return false;
    }
}

async function fetchProductRecipes(productId = null) {
    if (!client) return [];
    try {
        let query = client.from('product_recipes')
            .select('id, product_id, ingredient_id, grams_per_unit, updated_at')
            .order('ingredient_id', { ascending: true });
        if (productId) query = query.eq('product_id', String(productId));
        const { data, error } = await query;
        if (error) throw error;
        return Array.isArray(data) ? data : [];
    } catch (err) {
        console.warn('fetchProductRecipes fallback:', err && err.message ? err.message : err);
        return [];
    }
}

async function upsertProductRecipe(productId, ingredientId, gramsPerUnit) {
    if (!client || !productId || !ingredientId) return false;
    const grams = Number(gramsPerUnit);
    if (!Number.isFinite(grams) || grams <= 0 || grams > 100000) return false;
    try {
        const payload = {
            product_id: String(productId),
            ingredient_id: String(ingredientId),
            grams_per_unit: Math.round(grams * 100) / 100,
            updated_at: new Date().toISOString()
        };
        const { error } = await client.from('product_recipes').upsert(payload, { onConflict: 'location_id,product_id,ingredient_id' });
        if (error) throw error;
        return true;
    } catch (err) {
        console.warn('upsertProductRecipe failed:', err && err.message ? err.message : err);
        return false;
    }
}

async function deleteProductRecipe(productId, ingredientId) {
    if (!client || !productId || !ingredientId) return false;
    try {
        const { error } = await client.from('product_recipes')
            .delete()
            .eq('product_id', String(productId))
            .eq('ingredient_id', String(ingredientId));
        if (error) throw error;
        return true;
    } catch (err) {
        console.warn('deleteProductRecipe failed:', err && err.message ? err.message : err);
        return false;
    }
}

async function deleteProductCategory(slug) {
    if (!client || !slug) return false;
    try {
        const { error } = await client.from('product_categories').delete().eq('slug', String(slug).trim().toLowerCase());
        if (error) throw error;
        return true;
    } catch (err) {
        console.warn('deleteProductCategory failed:', err && err.message ? err.message : err);
        return false;
    }
}

async function fetchOrdersSummary(fromIso = null, toIso = null) {
    if (!client) return null;
    try {
        const { data, error } = await client.rpc('cl_orders_summary', {
            p_from: fromIso || null,
            p_to: toIso || null
        });
        if (error) throw error;
        return data || null;
    } catch (err) {
        console.error('fetchOrdersSummary:', err);
        return null;
    }
}

async function fetchCustomerDirectory() {
    if (!client) return null;
    try {
        const { data, error } = await client.rpc('cl_customer_directory');
        if (error) throw error;
        return Array.isArray(data) ? data : null;
    } catch (err) {
        console.warn('fetchCustomerDirectory fallback:', err && err.message ? err.message : err);
        return null;
    }
}

async function fetchKnownClients() {
    if (!client) return null;
    try {
        // Vía rápida (migración 073): directorio pre-agregado en public.customers.
        const dir = await fetchCustomerDirectory();
        if (Array.isArray(dir) && dir.length > 0) {
            return { customers: dir, invoices: [], sales: [] };
        }
        const invoices = await fetchAllPages(offset => client.from('invoices')
            .select('client_name, client_rif, sale_timestamp')
            .neq('client_rif', 'V-00000000')
            .not('client_rif', 'is', null)
            .order('number', { ascending: true })
            .range(offset, offset + POSTGREST_PAGE_SIZE - 1));
        const sales = await fetchAllPages(offset => client.from('sales')
            .select('name, timestamp')
            .is('voided_at', null)
            .or('name.ilike.%- V-%,name.ilike.%- J-%,name.ilike.%- E-%,name.ilike.%- G-%,name.ilike.%- P-%')
            .order('timestamp', { ascending: true })
            .order('uuid', { ascending: true })
            .range(offset, offset + POSTGREST_PAGE_SIZE - 1));
        return { invoices, sales };
    } catch (err) {
        console.error('fetchKnownClients:', err);
        return null;
    }
}

async function getUserProfile(userId) {
    if (!client || !userId) return null;
    try {
        const { data, error } = await client.from('profiles').select('*').eq('id', userId).maybeSingle();
        if (error) throw error;
        return data;
    } catch (e) {
        console.warn("Fetch profile failed, checking legacy fallback:", e);
        return null;
    }
}

/**
 * Sets a quick 4-digit PIN for the logged-in user via RPC (hashed on server)
 * @param {string} pin 4-digit PIN string
 * @returns {Promise<object>} { success: boolean, error: object }
 */
async function setQuickPin(pin) {
    if (!client) return { success: false, error: new Error("Supabase client no configurado.") };
    try {
        const { error } = await client.rpc('set_quick_pin', { p_pin: pin });
        if (error) throw error;
        return { success: true, error: null };
    } catch (e) {
        console.error("Error setting quick PIN in Supabase:", e);
        return { success: false, error: e };
    }
}

/**
 * Sets a quick 4-digit PIN for any user (Admin authority) via RPC
 * @param {string} targetUserIdOrUsername Target user UUID
 * @param {string} pin 4-digit PIN string
 * @returns {Promise<object>} { success: boolean, error: object }
 */
async function setUserPinByAdmin(targetUserIdOrUsername, pin) {
    if (!client || !targetUserIdOrUsername) return { success: false, error: new Error("Supabase client o usuario no especificado.") };
    try {
        let uuid = targetUserIdOrUsername;
        
        // If target is not a valid UUID format (e.g. "usr_admin", "admin", "vendedora")
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid);
        if (!isUuid) {
            const targetUsername = uuid.replace(/^usr_/, '').toLowerCase();
            // A failed/empty lookup is handled by the ILIKE fallback below, so the error is not read here.
            const { data: profile } = await client.from('profiles').select('id').eq('username', targetUsername).maybeSingle();
            if (profile && profile.id) {
                uuid = profile.id;
            } else {
                // Fallback query by ILIKE in case username casing differs
                const { data: profList } = await client.from('profiles').select('id, username');
                const matched = (profList || []).find(p => (p.username || '').toLowerCase() === targetUsername);
                if (matched && matched.id) {
                    uuid = matched.id;
                } else {
                    throw new Error(`No se encontró el perfil en Supabase para el usuario "${targetUsername}".`);
                }
            }
        }

        const { error } = await client.rpc('admin_set_user_pin', { p_target_user_id: uuid, p_pin: pin });
        if (error) throw error;
        return { success: true, error: null };
    } catch (e) {
        console.error("Error setting user PIN by admin in Supabase:", e);
        return { success: false, error: e };
    }
}

/**
 * Verifies a quick PIN for a user (Plan B, Task 10 -- spec §6 punto 2).
 *
 * Local-first: once PowerSync has synced, this compares against
 * profiles.pin_hash straight from the local SQLite view via bcryptjs, no
 * network needed -- verified in a real browser that bcryptjs correctly
 * validates a hash pgcrypto's crypt(pin, gen_salt('bf')) produced (same
 * bcrypt spec). Falls back to the verify_quick_pin RPC (still callable by
 * an expired/anon session -- migración 023 kept it open on purpose for
 * exactly this screen) only when there's no local db yet (e.g. before the
 * very first sync ever completes on this device).
 *
 * The lockout counter (3 fails -> 60s) is intentionally NOT written to
 * profiles.pin_failed_attempts/pin_locked_until from here -- see
 * loadPinLockoutState in js/storage.js for why a plain client UPDATE to
 * those columns would silently fail under RLS for any non-admin user.
 * @param {string} userId User UUID
 * @param {string} pin 4-digit PIN string
 * @returns {Promise<boolean>} True if PIN is correct
 */
async function verifyQuickPin(userId, pin) {
    if (!userId || !pin) return false;
    const pinStr = String(pin).trim();
    if (!client) return false;
    try {
        const { data, error } = await client.rpc('verify_quick_pin', { p_user_id: userId, p_pin: pinStr });
        if (error) throw error;
        return data === true;
    } catch (e) {
        console.error("Error verifying quick PIN in Supabase:", e);
        return false;
    }
}

async function fetchProfiles() {
    if (!client) return null;
    try {
        const { data, error } = await client.from('profiles').select('*').order('username');
        if (error) throw error;
        return data.map(p => ({
            id: p.id,
            username: p.username,
            name: p.name,
            role: p.role,
            active: p.active !== false
        }));
    } catch (e) {
        // Used to fall back to fetchUsers(), which queries a 'users' table
        // that doesn't exist (public.profiles replaced it -- see migration
        // 001) and always fails with PGRST205. That fallback masked the real
        // error here (almost always an expired/missing Supabase Auth session
        // after re-entering via quick PIN instead of a fresh login) behind a
        // second, unrelated "table not found" error, and the caller had no
        // way to tell "no profiles" apart from "the fetch itself failed".
        console.error("Supabase fetchProfiles failed:", e.message || e);
        return null;
    }
}

async function upsertProfile(profile) {
    if (!client) return;
    try {
        const payload = {
            id: profile.id,
            username: profile.username,
            name: profile.name,
            role: profile.role,
            active: profile.active !== false,
            updated_at: new Date().toISOString()
        };
        const { error } = await client.from('profiles').upsert(payload);
        if (error) throw error;
    } catch (e) {
        console.error("Supabase upsertProfile failed:", e);
    }
}

async function signUpNewUser({ username, name, role, password }) {
    if (!client) return { success: false, error: new Error("Supabase no configurado.") };
    const cleanUser = (username || '').trim().toLowerCase();
    const email = `${cleanUser}@casalucenzo.com`;

    // signUp() switches the browser's active Supabase Auth session to the
    // account it just created. Save the admin's current session first and
    // restore it right after -- otherwise the admin creating a new cashier
    // account ends up logged in AS that blank new account instead.
    const { data: sessionData } = await client.auth.getSession();
    const adminSession = sessionData?.session || null;

    const restoreAdminSession = async () => {
        if (adminSession) {
            await client.auth.setSession({
                access_token: adminSession.access_token,
                refresh_token: adminSession.refresh_token
            }).catch(() => {});
        }
    };

    try {
        const { data, error } = await client.auth.signUp({
            email,
            password,
            options: { data: { username: cleanUser, name: name || cleanUser, role } }
        });
        if (error) throw error;
        if (!data.user) throw new Error("No se pudo crear el usuario (respuesta vacía).");

        await restoreAdminSession();
        // handle_new_user() (migration 001) already created the matching
        // profiles row from this metadata via the auth.users trigger.
        return { success: true, profile: { id: data.user.id, username: cleanUser, name: name || cleanUser, role, active: true } };
    } catch (e) {
        await restoreAdminSession();
        return { success: false, error: e };
    }
}

async function setProfileActive(id, active) {
    if (!client) return false;
    try {
        const { error } = await client.from('profiles').update({
            active,
            updated_at: new Date().toISOString()
        }).eq('id', id);
        if (error) throw error;
        return true;
    } catch (e) {
        console.error("Supabase setProfileActive failed:", e);
        return false;
    }
}

// Normaliza la fila de app_config: use_auto_bcv como booleano real (varios
// lugares comparan con `!== false`) y bcv_rate como número. Las columnas TOTP
// se borraron en la migración 059.
function mapAppConfigRow(data) {
    if (!data) return data;
    return {
        ...data,
        use_auto_bcv: !!data.use_auto_bcv,
        bcv_rate: toNum(data.bcv_rate)
    };
}

async function fetchAppConfig() {
    if (!client) return null;
    try {
        const { data: rawData, error } = await client.from('app_config').select('*').eq('id', 1).maybeSingle();
        if (error) throw error;
        const data = mapAppConfigRow(rawData);
        if (data) {
            dbSupportsLastClose = ('last_close_time' in data);
            if (dbSupportsLastClose && data.last_close_time) {
                supabaseLastCloseTime = data.last_close_time;
            }
        }
        return data;
    } catch (e) {
        console.error("Error fetching app config from Supabase:", e);
        return null;
    }
}

// Plan B, Task 2 gate: last_close_at() (migrations 026/030/033) reads
// MAX(day_closes.closed_at) to know where "today" starts for pastelitos
// stock. Nothing wrote to this table before -- the day close only ever
// touched app_config.last_close_time -- so that boundary never advanced and
// stock_computed (dormant shadow column, migration 030) was drifting upward
// by +15 every time the daily-restock cron ran. This is additive: it doesn't
// change what the day close already does, it just also records the same
// event where the Plan A/B trigger logic looks for it.
//
// Plan B, Task 12: this never got a local-first branch either (same gap as
// insertSale/insertSales -- see the comment above upsertSaleLocal), despite
// closeDayAndResetLogs() explicitly depending on it working offline (spec
// R1, "esta app tiene que poder operar offline un día entero"). Without it,
// a day close made fully offline zeroed the vitrina in memory but never
// moved last_close_at() at all once the old queue is gone.
async function insertDayClose(closedAt, deviceId) {
    const id = crypto.randomUUID ? crypto.randomUUID() : 'dc_' + Math.random().toString(36).substring(2) + Date.now().toString(36);
    if (!client) return false;
    const payload = { id, closed_at: closedAt, device_id: deviceId || null };
    try {
        const { error } = await client.from('day_closes').insert(payload);
        if (error) throw error;
        return true;
    } catch (e) {
        console.error("Supabase insertDayClose failed:", e);
        return false;
    }
}

async function upsertAppConfig(config) {
    // pin_local/pin_cocina/pin_admin (seteados mas abajo en el payload de
    // Supabase-direct) NO son columnas reales de app_config en Postgres --
    // verificado contra el esquema real (000_core_tables.sql + list_tables),
    // nunca se agregaron en ninguna migracion. Ese branch ya viene fallando
    // silenciosamente en produccion desde antes de Plan B (PostgREST rechaza
    // columnas inexistentes -> queda enganchado en el offline queue para
    // siempre). No se tocan aca tampoco -- ni schema.js las declara, asi que
    // intentar escribirlas localmente tiraria "no such column" en SQLite.
    // Devuelve true si el servidor guardó el cambio y false si no. Antes no
    // devolvía nada y tragaba el error: el cierre de jornada creía que había
    // cerrado aunque internet/el servidor fallara (ver closeDayAndResetLogs).
    if (!client) return false;
    // Partial upsert: only touch the columns the caller actually passed.
    // This used to unconditionally write bcv_rate + use_auto_bcv, so a call
    // that only meant to set last_close_time (the day close) clobbered the
    // exchange rate with the 732.48 fallback and turned auto-BCV off. From
    // 2026-09 the rate is kept current server-side (migration 021 cron), so
    // the browser has no business overwriting it unless the admin explicitly
    // edited it.
    const payload = {
        id: 1,
        updated_at: new Date().toISOString()
    };

    if (config.bcvRate !== undefined) {
        payload.bcv_rate = parseFloat(config.bcvRate) || 732.48;
    }
    if (config.useAutoBcv !== undefined) {
        payload.use_auto_bcv = !!config.useAutoBcv;
    }

    if (config.pinLocal !== undefined) payload.pin_local = config.pinLocal;
    if (config.pinCocina !== undefined) payload.pin_cocina = config.pinCocina;
    if (config.pinAdmin !== undefined) payload.pin_admin = config.pinAdmin;

    const settingLastClose = dbSupportsLastClose && config.lastCloseTime !== undefined;
    if (settingLastClose) {
        payload.last_close_time = config.lastCloseTime;
    }

    try {
        const { error } = await client.from('app_config').upsert(payload);
        if (error) throw error;
        // Solo después de que el servidor lo guardó: si falla, este equipo
        // sigue viendo el día abierto igual que la base y los demás equipos.
        if (settingLastClose) supabaseLastCloseTime = config.lastCloseTime;
        return true;
    } catch (e) {
        console.error("Supabase upsertAppConfig failed:", e);
        return false;
    }
}

async function fetchStatsData() {
    if (!client) return null;
    try {
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
        sevenDaysAgo.setHours(0, 0, 0, 0);

        // Fetch sales and expenses in parallel. A week of sales sits well under
        // the 1000-row cap today, but this read has no ordering at all, so
        // crossing it would drop an arbitrary slice rather than a known end.
        const [sales, expenses] = await Promise.all([
            fetchAllPages(offset => client.from('sales').select('*')
                .gte('timestamp', sevenDaysAgo.toISOString())
                .is('voided_at', null)
                .order('timestamp', { ascending: true })
                .range(offset, offset + POSTGREST_PAGE_SIZE - 1)),
            fetchAllPages(offset => client.from('expenses').select('*')
                .gte('timestamp', sevenDaysAgo.toISOString())
                .order('timestamp', { ascending: true })
                .range(offset, offset + POSTGREST_PAGE_SIZE - 1))
        ]);

        return {
            sales: sales.map(s => ({ ...s, productId: s.product_id })),
            expenses: expenses
        };
    } catch (e) {
        console.error("Error fetching stats data from Supabase:", e);
        return null;
    }
}

async function fetchExpensesRange(startISO, endISO) {
    if (!client) return [];
    try {
        return await fetchAllPages(offset => client.from('expenses').select('*')
            .gte('timestamp', startISO)
            .lt('timestamp', endISO)
            .order('timestamp', { ascending: true })
            .order('uuid', { ascending: true })
            .range(offset, offset + POSTGREST_PAGE_SIZE - 1));
    } catch (e) {
        console.error('fetchExpensesRange failed:', e.message);
        return [];
    }
}

async function fetchPnlData(startISO, endISO) {
    if (!client) return null;
    try {
        const [sales, expenses] = await Promise.all([
            fetchAllPages(offset => client.from('sales').select('*')
                .gte('timestamp', startISO)
                .lt('timestamp', endISO)
                .is('voided_at', null)
                .order('timestamp', { ascending: true })
                .order('uuid', { ascending: true })
                .range(offset, offset + POSTGREST_PAGE_SIZE - 1)),
            fetchExpensesRange(startISO, endISO)
        ]);
        const normSales = (sales || []).map(s => ({ ...s, productId: s.product_id }));
        return { sales: normSales, expenses: expenses || [] };
    } catch (e) {
        console.error('fetchPnlData failed:', e.message);
        return null;
    }
}

/**
 * Fetch sales and expenses for a specific date range (single day)
 * @param {string} dateStr Date string in YYYY-MM-DD format
 * @returns {Promise<Object|null>} { sales, expenses } for that day
 */
async function fetchDayReport(dateStr) {
    if (!client) return null;
    try {
        const dayStart = new Date(dateStr + 'T00:00:00');
        const dayEnd = new Date(dateStr + 'T23:59:59.999');

        const [salesRes, expensesRes, rateHistoryRes] = await Promise.all([
            client.from('sales').select('*')
                .gte('timestamp', dayStart.toISOString())
                .lte('timestamp', dayEnd.toISOString())
                .is('voided_at', null)
                .order('timestamp', { ascending: true }),
            client.from('expenses').select('*')
                .gte('timestamp', dayStart.toISOString())
                .lte('timestamp', dayEnd.toISOString())
                .order('timestamp', { ascending: true }),
            client.from('bcv_rate_history').select('bcv_rate').eq('rate_date', dateStr).maybeSingle()
        ]);

        if (salesRes.error) throw salesRes.error;
        if (expensesRes.error) throw expensesRes.error;

        const rawSales = salesRes.data || [];
        let dayBcvRate = null;
        for (const s of rawSales) {
            const r = parseFloat(s.bcv_rate || s.bcvRate);
            if (r && !isNaN(r) && r > 0) {
                dayBcvRate = r;
                break;
            }
        }

        // A day with no sales (or older rows from before sales.bcv_rate
        // existed) has nothing to infer a rate from -- fall back to that
        // day's recorded rate in bcv_rate_history, which is kept regardless
        // of whether anything sold that day (see migration 017).
        if (!dayBcvRate && !rateHistoryRes.error && rateHistoryRes.data) {
            const r = parseFloat(rateHistoryRes.data.bcv_rate);
            if (r && !isNaN(r) && r > 0) dayBcvRate = r;
        }

        return {
            dateStr: dateStr,
            bcvRate: dayBcvRate,
            sales: rawSales.map(s => ({
                ...s,
                productId: s.product_id,
                name: s.product_name || s.name || 'Producto',
                price: s.price || 0,
                bcvRate: parseFloat(s.bcv_rate || s.bcvRate) || null
            })),
            expenses: (expensesRes.data || []).map(e => ({
                ...e,
                amount: e.amount || 0
            }))
        };
    } catch (e) {
        console.error("Error fetching day report from Supabase:", e);
        return null;
    }
}

/**
 * PDFs de ventas guardados al cierre (tabla day_reports, migración 044).
 * Si la tabla todavía no existe devuelve [] y el historial sigue como antes.
 * @param {number} days Cuántos días hacia atrás
 */
async function fetchSavedDayReports(days = 30) {
    if (!client) return [];
    try {
        const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
        const { data, error } = await client.from('day_reports')
            .select('report_date, generated_at, trigger, accounts, total_bs')
            .gte('report_date', since)
            .order('report_date', { ascending: false });
        if (error) throw error;
        return data || [];
    } catch (e) {
        console.warn("day_reports no disponible:", e);
        return [];
    }
}

/**
 * Fetch list of unique days with sales activity in the last N days
 * @param {number} days Number of days to look back (default 30)
 * @returns {Promise<Array>} Array of date strings with activity
 */
async function fetchReportDays(days = 30) {
    if (!client) return [];
    try {
        const startDate = new Date();
        startDate.setDate(startDate.getDate() - days);
        startDate.setHours(0, 0, 0, 0);

        // Pages like every other unbounded sales read (see fetchAllPages).
        // Ordered descending and capped at 1000, this silently dropped the
        // OLDEST days of the window once the range crossed the cap -- the
        // report history would just stop listing days that plainly had sales.
        const data = await fetchAllPages(offset => client.from('sales')
            .select('timestamp')
            .gte('timestamp', startDate.toISOString())
            .is('voided_at', null)
            .order('timestamp', { ascending: false })
            .order('uuid', { ascending: true })
            .range(offset, offset + POSTGREST_PAGE_SIZE - 1));

        // Extract unique dates
        const uniqueDays = new Set();
        (data || []).forEach(s => {
            const d = window.parseUTCTimestamp ? window.parseUTCTimestamp(s.timestamp) : new Date(s.timestamp);
            uniqueDays.add(d.toISOString().split('T')[0]);
        });

        return Array.from(uniqueDays).sort().reverse();
    } catch (e) {
        console.error("Error fetching report days from Supabase:", e);
        return [];
    }
}

/**
 * Fetch raw sales history for analytics (day-over-day comparisons, weekday
 * patterns, flavor ranking, prep recommendations). Only pulls the columns
 * analytics actually needs -- lighter than fetchStatsData()'s `select('*')`
 * since this range is much wider (up to the full table vs. 7 days).
 * @param {number} days How many days back to fetch. Pass 0/null/undefined
 *   to fetch the entire sales history with no date cutoff (used by the
 *   "Todo el historial" range, so weekday averages account for every week
 *   the business has been open, not just a recent window).
 * @returns {Promise<Array>} Sale rows with productId normalized from product_id
 */
async function fetchSalesHistory(days) {
    if (!client) return [];
    try {
        let startIso = null;
        if (days) {
            const startDate = new Date();
            startDate.setDate(startDate.getDate() - days);
            startDate.setHours(0, 0, 0, 0);
            startIso = startDate.toISOString();
        }

        const rows = await fetchAllPages(offset => {
            let query = client.from('sales')
                .select('product_id, name, price, timestamp, cost_at_sale, bcv_rate, payment_method')
                .is('voided_at', null)
                .order('timestamp', { ascending: true }).order('uuid', { ascending: true })
                .range(offset, offset + POSTGREST_PAGE_SIZE - 1);
            if (startIso) query = query.gte('timestamp', startIso);
            return query;
        });

        return rows.map(s => ({ ...s, productId: s.product_id }));
    } catch (e) {
        console.error("Error fetching sales history from Supabase:", e);
        return [];
    }
}

/**
 * Fetch all active sessions
 * @returns {Promise<Array>} List of session rows
 */
async function fetchActiveSessions() {
    if (!client) return [];
    try {
        const { data, error } = await client.from('active_sessions').select('*').order('last_active_at', { ascending: false });
        if (error) throw error;
        return data || [];
    } catch (e) {
        console.error("Error fetching active sessions from Supabase:", e);
        return [];
    }
}

/**
 * Register or update device active session
 * @param {string} deviceId Unique client identifier
 * @param {string} deviceName User Agent string
 * @param {string} role App role
 * @returns {Promise<boolean>} Success state
 */
async function registerSession(deviceId, deviceName, role) {
    if (!client) return false;
    try {
        const payload = {
            device_id: deviceId,
            device_name: deviceName,
            role: role || 'local',
            last_active_at: new Date().toISOString(),
            is_blocked: false
        };
        const { error } = await client.from('active_sessions').upsert(payload, { onConflict: 'device_id' });
        if (error) throw error;
        return true;
    } catch (e) {
        console.error("Error registering session to Supabase:", e);
        return false;
    }
}

/**
 * Delete a session (kickout or logout)
 * @param {string} deviceId Device identifier
 */
async function deleteSession(deviceId) {
    if (!client) return;
    try {
        const { error } = await client.from('active_sessions').delete().eq('device_id', deviceId);
        if (error) throw error;
    } catch (e) {
        console.error("Error deleting session from Supabase:", e);
    }
}

/**
 * Block or unblock a session
 * @param {string} deviceId Device identifier
 * @param {boolean} isBlocked Block state
 */
async function blockSession(deviceId, isBlocked) {
    if (!client) return;
    try {
        const { error } = await client.from('active_sessions').update({ is_blocked: isBlocked }).eq('device_id', deviceId);
        if (error) throw error;
    } catch (e) {
        console.error("Error blocking session in Supabase:", e);
    }
}

/**
 * Trust or untrust a session
 * @param {string} deviceId Device identifier
 * @param {boolean} isTrusted Trust state
 */
async function trustSession(deviceId, isTrusted) {
    if (!client) return;
    try {
        const { error } = await client.from('active_sessions').update({ is_trusted: isTrusted }).eq('device_id', deviceId);
        if (error) throw error;
    } catch (e) {
        console.error("Error setting session trust in Supabase:", e);
    }
}

// ================= AUDIT & ACTIVITY LOGS =================

/**
 * Inserts a new activity log record
 * @param {string} role Profile role ('local', 'cocina', 'admin')
 * @param {string} action Action description
 * @param {string} details JSON or details string
 */
async function insertActivityLog(role, action, details, actorName) {
    // Also save locally for offline fallback
    try {
        const localLogs = JSON.parse(localStorage.getItem('casa_lucenzo_local_activity_logs') || '[]');
        localLogs.push({
            role: role || 'unknown',
            action: action || '',
            details: details || '',
            actor_name: actorName || null,
            timestamp: new Date().toISOString()
        });
        // Limit to 100 logs locally
        if (localLogs.length > 100) localLogs.shift();
        localStorage.setItem('casa_lucenzo_local_activity_logs', JSON.stringify(localLogs));
    } catch(e) {
        console.error("Local log write failed", e);
    }

    if (!client) return;
    const payload = {
        role: role || 'unknown',
        action: action || '',
        details: details || '',
        actor_name: actorName || null,
        timestamp: new Date().toISOString()
    };
    try {
        const { error } = await client.from('activity_logs').insert(payload);
        if (error) throw error;
    } catch (e) {
        console.error("Error inserting activity log to Supabase:", e);
    }
}

/**
 * Fetches recent activity logs
 * @returns {Promise<Array>} List of logs
 */
async function fetchActivityLogs() {
    if (!client) {
        try {
            const localLogs = JSON.parse(localStorage.getItem('casa_lucenzo_local_activity_logs') || '[]');
            return [...localLogs].reverse();
        } catch(e) {
            return [];
        }
    }
    try {
        const { data, error } = await client.from('activity_logs').select('*').order('timestamp', { ascending: false }).limit(50);
        if (error) throw error;
        return data || [];
    } catch (e) {
        console.error("Error fetching activity logs from Supabase:", e);
        try {
            const localLogs = JSON.parse(localStorage.getItem('casa_lucenzo_local_activity_logs') || '[]');
            return [...localLogs].reverse();
        } catch(err) {
            return [];
        }
    }
}

/**
 * Ventas cuyo precio no cuadró con el producto, sin revisar todavía
 * (tabla sale_price_alerts, migración 050). Solo informa: la venta ya se
 * guardó. Sin conexión, o si la tabla aún no existe, devuelve [] en silencio.
 * @returns {Promise<Array>}
 */
async function fetchSalePriceAlerts() {
    if (!client) return [];
    try {
        const { data, error } = await client.from('sale_price_alerts')
            .select('sale_uuid, sale_timestamp, product_id, name, price, paid_bs, expected, reason')
            .is('reviewed_at', null)
            .order('sale_timestamp', { ascending: false })
            .limit(50);
        if (error) throw error;
        return data || [];
    } catch (e) {
        console.warn('No se pudieron leer las alertas de precio:', e && e.message);
        return [];
    }
}

/**
 * Marca una alerta de precio como revisada por el admin.
 * @param {string} saleUuid
 * @param {string} reviewedBy Nombre de quien la revisó
 * @returns {Promise<boolean>}
 */
async function markSalePriceAlertReviewed(saleUuid, reviewedBy) {
    if (!client) return false;
    try {
        const { error } = await client.from('sale_price_alerts')
            .update({ reviewed_at: new Date().toISOString(), reviewed_by: reviewedBy || null })
            .eq('sale_uuid', saleUuid);
        if (error) throw error;
        return true;
    } catch (e) {
        console.error('Error marcando alerta de precio como revisada:', e);
        return false;
    }
}

let reconnectTimer = null;

/**
 * Subscribes to real-time events on all Supabase tables with auto-reconnection
 * @param {Function} onDbChange Callback when any table updates
 */
function subscribeToChanges(onDbChange) {
    if (!client) return;
    
    if (activeSubscription) {
        const prev = activeSubscription;
        activeSubscription = null;
        try {
            if (typeof client.removeChannel === 'function') {
                client.removeChannel(prev);
            } else {
                prev.unsubscribe();
            }
        } catch {
            try { prev.unsubscribe(); } catch { /* ya cerrado */ }
        }
    }

    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }

    const channel = client.channel('casa-lucenzo-realtime-sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, (p) => onDbChange('products', p))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'sales' }, (p) => onDbChange('sales', p))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'expenses' }, (p) => onDbChange('expenses', p))
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'debt_payments' }, (p) => onDbChange('debt_payments', p))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'debts' }, (p) => onDbChange('debts', p))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'replenishments' }, (p) => onDbChange('replenishments', p))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'ingredients' }, (p) => onDbChange('ingredients', p))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'app_config' }, (p) => onDbChange('app_config', p))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'active_sessions' }, (p) => onDbChange('active_sessions', p))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'activity_logs' }, (p) => onDbChange('activity_logs', p))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'pedidos_online' }, (p) => onDbChange('pedidos_online', p));

    activeSubscription = channel;

    channel.subscribe((status) => {
        if (activeSubscription !== channel) return;
        console.log(`Realtime channel status: ${status}`);
        if (status === 'SUBSCRIBED') {
            console.log("Subscribed to all PostgreSQL change channels successfully.");
        } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            console.warn(`Realtime channel interrupted (${status}). Scheduling auto-reconnect...`);
            if (!reconnectTimer) {
                reconnectTimer = setTimeout(() => {
                    reconnectTimer = null;
                    if (navigator.onLine && client) {
                        subscribeToChanges(onDbChange);
                        if (typeof onDbChange === 'function') {
                            onDbChange('all', null);
                        }
                    }
                }, 3000);
            }
        }
    });
}

// Expose to window namespace
window.SupabaseManager = {
    operacionCaja,
    recordMobile,
    async cerrarCaja(device, review) {
        if (!dbSupportsLastClose) return null;
        const cut = await operacionCaja('cl_close_reviewed', { p_previous: supabaseLastCloseTime, p_device: device, ...review });
        if (cut) supabaseLastCloseTime = cut;
        return cut;
    },
    fetchLiveSaleUuids,
    corregirCuenta: (stamp, old, rows) => operacionCaja('cl_correct', {
        p_stamp: stamp, p_old: old.map(s => s.uuid), p_rows: rows.map(salePayload)
    }),
    isConfigured,
    isTestEnvironment,
    init,
    signInUser,
    signOutUser,
    getCurrentSession,
    getUserProfile,
    setQuickPin,
    setUserPinByAdmin,
    verifyQuickPin,
    fetchProfiles,
    upsertProfile,
    signUpNewUser,
    setProfileActive,
    fetchProducts,
    fetchSales,
    fetchExpenses,
    fetchDebts,
    fetchReplenishments,
    fetchIngredients,
    fetchPedidosOnline,
    updatePedidoStatus,
    sanitizeImageUrl,
    uploadProductImage,
    upsertProduct,
    resetPastelitoCapacity,
    deleteProduct,
    setProductHidden,
    insertStockMovement,
    insertSale,
    insertSales,
    flushPendingSales,
    flushPendingMutations,
    upsertSales,
    voidSale,
    voidSalesByTimestamp,
    insertExpense,
    deleteExpense,
    deleteExpenses,
    upsertDebt,
    fetchCreditProfile,
    deleteDebt,
    insertDebtPayment,
    upsertReplenishment,
    deleteReplenishment,
    upsertIngredient,
    fetchAppConfig,
    upsertAppConfig,
    insertDayClose,
    getClient,
    issueInvoice,
    fetchInvoiceForSale,
    voidInvoice,
    fetchInvoiceNextNumber,
    setInvoiceNextNumber,
    renumberInvoice,
    updateInvoiceClient,
    voidInvoiceForCorrection,
    fetchInvoicesSince,
    fetchCloseInvoiceRows,
    issueDeliveryNote,
    fetchDeliveryNoteFor,
    fetchDeliveryNotes,
    markDeliveryNoteDelivered,
    voidDeliveryNote,
    fetchOrders,
    fetchOrdersSummary,
    fetchProductCategories,
    upsertProductCategory,
    deleteProductCategory,
    fetchProductRecipes,
    upsertProductRecipe,
    deleteProductRecipe,
    insertSaleDiscount,
    fetchDiscountsSummary,
    fetchCustomerDirectory,
    fetchKnownClients,
    subscribeToChanges,
    getSalesFilterTime: currentSalesExpensesFilterTime,
    salesConfirmedSince,
    hasServerLastClose: () => !!supabaseLastCloseTime,
    getDbSupportsLastClose: () => dbSupportsLastClose,
    fetchStatsData,
    fetchExpensesRange,
    fetchPnlData,
    updateProductCost,
    fetchDayReport,
    fetchReportDays,
    fetchSavedDayReports,
    fetchSalesHistory,
    fetchActiveSessions,
    registerSession,
    deleteSession,
    blockSession,
    trustSession,
    insertActivityLog,
    fetchActivityLogs,
    fetchSalePriceAlerts,
    markSalePriceAlertReviewed,
    normalizeSaleTimestamp
};

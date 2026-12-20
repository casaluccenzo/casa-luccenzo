// @ts-check
// Lógica compartida para el bot de Telegram de Casa Lucenzo:
//   - api/telegram-webhook.js     (bot de Telegram, producción)
//   - api/notify-pedido.js / api/sales-monitor.js / api/cierre-pdf.js (avisos por Telegram)

const crypto = require('crypto');
const { caracasDate, dayRangeUtc } = require('./day-report');

function normalizeText(str) {
    if (!str) return '';
    return String(str)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '');
}

/**
 * Envia un mensaje por el bot de Telegram (TELEGRAM_BOT_TOKEN). Compartido
 * por el webhook del bot y por los avisos automaticos (resumen diario de
 * ventas, pedidos online), que desde el 21/11/2026 van por Telegram en vez
 * de WhatsApp. Si Telegram rechaza el Markdown (un nombre con "_" o "*" sin
 * cerrar da "can't parse entities"), reintenta como texto plano para no
 * perder el aviso. Devuelve true si Telegram acepto el mensaje.
 */
/**
 * Envuelve `fetch` con un tiempo límite para evitar que un cron o webhook
 * quede colgado si Telegram o Supabase tardan demasiado.
 * @param {string} url
 * @param {RequestInit} [options]
 * @param {number} [timeoutMs]
 * @returns {Promise<Response>}
 */
function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
    const abortSignal = globalThis.AbortSignal;
    if (!options.signal && abortSignal && typeof abortSignal.timeout === 'function') {
        return fetch(url, { ...options, signal: abortSignal.timeout(timeoutMs) });
    }
    return fetch(url, options);
}

async function sendTelegramMessage(chatId, textBody) {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;

    if (!botToken) {
        console.log(`📱 [SIMULATED TELEGRAM OUTGOING TO ${chatId}]:\n${textBody}`);
        return false;
    }

    const send = async (parseMode) => {
        const body = { chat_id: chatId, text: textBody };
        if (parseMode) body.parse_mode = parseMode;
        return fetchWithTimeout(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }, 12000);
    };

    try {
        let resp = await send('Markdown');
        if (!resp.ok && resp.status === 400) {
            const errTxt = await resp.text();
            if (/parse entities/i.test(errTxt)) {
                resp = await send(null);
            } else {
                console.error('❌ Telegram sendMessage error:', errTxt);
                return false;
            }
        }
        if (!resp.ok) {
            console.error('❌ Telegram sendMessage error:', await resp.text());
            return false;
        }
        return true;
    } catch (e) {
        console.error('❌ Error sending Telegram message:', e.message);
        return false;
    }
}

/**
 * Chats de Telegram que reciben los avisos automaticos: los mismos ids de
 * TELEGRAM_ADMIN_ID que el bot ya trata como admin (en un chat privado el
 * chat_id es el id del usuario). Admite varios separados por coma.
 */
function getTelegramAdminChatIds() {
    return (process.env.TELEGRAM_ADMIN_ID || '').split(',').map(s => s.trim()).filter(Boolean);
}

const DEFAULT_PRODUCTS = [
    { id: 'p1', name: 'Pastelito de Queso', stock: 20, price: 1.50, category: 'pastelitos' },
    { id: 'p2', name: 'Pastelito de Pollo', stock: 15, price: 1.50, category: 'pastelitos' },
    { id: 'p3', name: 'Pastelito de Carne', stock: 12, price: 1.50, category: 'pastelitos' },
    { id: 'p6', name: 'Coca Cola 355ml', stock: 30, price: 1.00, category: 'bebidas' },
    { id: 'p7', name: 'Malta 250ml', stock: 24, price: 1.00, category: 'bebidas' }
];

/**
 * Lightweight Zero-Dependency Supabase REST Helper
 */
class SupabaseRest {
    constructor(url, key) {
        this.url = url?.replace(/\/$/, '');
        this.key = key;
    }

    async get(table, select = '*') {
        if (!this.url || !this.key) return null;
        try {
            const resp = await fetchWithTimeout(`${this.url}/rest/v1/${table}?select=${encodeURIComponent(select)}`, {
                headers: {
                    'apikey': this.key,
                    'Authorization': `Bearer ${this.key}`
                }
            }, 15000);
            if (!resp.ok) return null;
            return await resp.json();
        } catch (e) {
            return null;
        }
    }

    // For queries needing filters/order/limit beyond plain `get` -- pass the
    // full PostgREST path+query, e.g. "sales?select=price&timestamp=gte.2026-01-01"
    async rawGet(pathAndQuery) {
        if (!this.url || !this.key) return null;
        try {
            const resp = await fetchWithTimeout(`${this.url}/rest/v1/${pathAndQuery}`, {
                headers: {
                    'apikey': this.key,
                    'Authorization': `Bearer ${this.key}`
                }
            }, 15000);
            if (!resp.ok) return null;
            return await resp.json();
        } catch (e) {
            return null;
        }
    }

    // PostgREST caps every response at 1000 rows. `rawGet` on an ascending
    // ordered query therefore loses its NEWEST rows once the table passes that
    // mark, silently and with no error -- which is how the nightly report came
    // to omit the most recent days entirely. Use this for any unbounded read.
    // Caller supplies the query WITHOUT limit/offset.
    async rawGetAll(pathAndQuery, pageSize = 1000, maxPages = 100) {
        const rows = [];
        const joiner = pathAndQuery.includes('?') ? '&' : '?';
        for (let page = 0; page < maxPages; page++) {
            const chunk = await this.rawGet(`${pathAndQuery}${joiner}limit=${pageSize}&offset=${page * pageSize}`);
            if (chunk === null) return page === 0 ? null : rows; // hard failure on the first page
            if (chunk.length === 0) break;
            rows.push(...chunk);
            if (chunk.length < pageSize) break;
        }
        return rows;
    }

    async patch(table, filterCol, filterVal, data) {
        if (!this.url || !this.key) return false;
        try {
            const resp = await fetchWithTimeout(`${this.url}/rest/v1/${table}?${filterCol}=eq.${encodeURIComponent(filterVal)}`, {
                method: 'PATCH',
                headers: {
                    'apikey': this.key,
                    'Authorization': `Bearer ${this.key}`,
                    'Content-Type': 'application/json',
                    'Prefer': 'return=minimal'
                },
                body: JSON.stringify(data)
            }, 15000);
            return resp.ok;
        } catch (e) {
            return false;
        }
    }

    async post(table, data, prefer = 'return=minimal') {
        if (!this.url || !this.key) return false;
        try {
            const resp = await fetchWithTimeout(`${this.url}/rest/v1/${table}`, {
                method: 'POST',
                headers: {
                    'apikey': this.key,
                    'Authorization': `Bearer ${this.key}`,
                    'Content-Type': 'application/json',
                    'Prefer': prefer
                },
                body: JSON.stringify(data)
            }, 15000);
            return resp.ok;
        } catch (e) {
            return false;
        }
    }
}

/**
 * Determines what a Telegram user id is allowed to do via the bot:
 *   'admin'  -- full access (TELEGRAM_ADMIN_ID env whitelist)
 *   'viewer' -- read-only queries (TELEGRAM_VIEWER_ID env whitelist)
 *   null     -- not authorized
 * @param {string|number} telegramUserId
 * @returns {'admin'|'viewer'|null}
 */
function getTelegramAuthorizationLevel(telegramUserId) {
    const idStr = String(telegramUserId || '');
    if (!idStr) return null;

    const adminIds = (process.env.TELEGRAM_ADMIN_ID || '').split(',').map(s => s.trim()).filter(Boolean);
    if (adminIds.includes(idStr)) return 'admin';

    const viewerIds = (process.env.TELEGRAM_VIEWER_ID || '').split(',').map(s => s.trim()).filter(Boolean);
    if (viewerIds.includes(idStr)) return 'viewer';

    return null;
}

/**
 * Fetches the last `limit` conversation turns for a given conversation key, oldest
 * first. The key is a WhatsApp phone number or a synthetic per-channel id like
 * `tg:123456789` for Telegram -- it's just an opaque text identifier to this table.
 * @param {SupabaseRest|null} db
 * @param {string} conversationKey
 * @param {number} limit
 * @returns {Promise<Array<{role: string, content: string}>>}
 */
async function getConversationHistory(db, conversationKey, limit = 16) {
    if (!db) return [];
    const key = String(conversationKey || '');
    const rows = await db.rawGet(`whatsapp_conversations?phone=eq.${encodeURIComponent(key)}&select=role,content,created_at&order=created_at.desc&limit=${limit}`);
    if (!rows) return [];
    return rows.reverse();
}

/**
 * Appends one turn (user or assistant) to a conversation's history.
 * @param {SupabaseRest|null} db
 * @param {string} conversationKey
 * @param {'user'|'assistant'} role
 * @param {string} content
 */
async function appendConversationTurn(db, conversationKey, role, content) {
    if (!db || !content) return;
    const key = String(conversationKey || '');
    await db.post('whatsapp_conversations', { phone: key, role, content });
}

/**
 * Builds a compact day-by-day sales/expenses summary for the last N days, so the
 * bot can answer questions like "¿cómo estuvo la semana pasada?" and not just "hoy".
 * @param {SupabaseRest|null} db
 * @param {number} days
 * @returns {Promise<string>}
 */
async function fetchHistoricalDailySummary(db, days = 14) {
    if (!db) return 'Sin datos históricos disponibles.';

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);
    startDate.setHours(0, 0, 0, 0);
    const startIso = startDate.toISOString();

    const sales = await db.rawGetAll(`sales?select=timestamp,price&timestamp=gte.${encodeURIComponent(startIso)}&voided_at=is.null&order=timestamp.asc`);
    const expenses = await db.rawGetAll(`expenses?select=timestamp,amount,currency&timestamp=gte.${encodeURIComponent(startIso)}&order=timestamp.asc`);

    if (!sales && !expenses) return 'Sin datos históricos disponibles (no se pudo conectar a la base de datos).';

    const byDay = {};
    (sales || []).forEach(s => {
        const day = s.timestamp ? caracasDate(new Date(s.timestamp)) : '';
        if (!day) return;
        if (!byDay[day]) byDay[day] = { salesUsd: 0, salesCount: 0, expensesUsd: 0, expensesBs: 0 };
        byDay[day].salesUsd += parseFloat(s.price) || 0;
        byDay[day].salesCount += 1;
    });
    (expenses || []).forEach(e => {
        const day = e.timestamp ? caracasDate(new Date(e.timestamp)) : '';
        if (!day) return;
        if (!byDay[day]) byDay[day] = { salesUsd: 0, salesCount: 0, expensesUsd: 0, expensesBs: 0 };
        if (String(e.currency || 'USD').toUpperCase() === 'VES') {
            byDay[day].expensesBs += parseFloat(e.amount) || 0;
        } else {
            byDay[day].expensesUsd += parseFloat(e.amount) || 0;
        }
    });

    const sortedDays = Object.keys(byDay).sort();
    if (sortedDays.length === 0) return `Sin ventas ni gastos registrados en los últimos ${days} días.`;

    return sortedDays.map(day => {
        const d = byDay[day];
        const net = d.salesUsd - d.expensesUsd;
        const expText = d.expensesBs > 0
            ? `Gastos $${d.expensesUsd.toFixed(2)} + Bs.${d.expensesBs.toFixed(2)}`
            : `Gastos $${d.expensesUsd.toFixed(2)}`;
        return `${day}: Ventas $${d.salesUsd.toFixed(2)} (${d.salesCount} ops) | ${expText} | Neto $${net.toFixed(2)}`;
    }).join('\n');
}

const APP_KNOWLEDGE = `Casa Lucenzo es un sistema POS (punto de venta) y control de inventario web/PWA para una panadería/pastelería. Así funciona, por si te preguntan cómo usarlo:
- Roles: "admin" (control total: métricas, inventario, usuarios, tasa BCV, cierre de caja), "venta" (vitrina, registrar ventas, historial, cobro de fiados/deudas), "cocina" (comandas, despachos, recetas e ingredientes).
- Vitrina/Ventas: se registran ventas por producto, cada una queda con su hora y la tasa BCV del momento.
- Inventario: cada producto tiene stock actual, mínimo y máximo; cuando el stock baja del mínimo se marca como "bajo stock".
- Cierre de caja: el admin cierra la caja del día, quedando un corte con ventas totales, gastos y caja neta; desde ahí arranca el conteo del día siguiente.
- Deudas/Fiados: se puede anotar una venta fiada a un cliente y luego registrar su pago (abono).
- Tasa BCV: el precio en bolívares se calcula con una tasa de cambio que se actualiza manual o automáticamente.
- Cocina: ve las comandas pendientes, marca despachos y reposiciones de vitrina, gestiona ingredientes y recetas.
- Modo offline: si se cae la conexión, las operaciones quedan en una cola local y se sincronizan solas al volver internet.`;

/**
 * Call Gemini 2.5 Flash API for Conversational NLU & Natural Language Generation.
 * Holds a real back-and-forth conversation (via conversationHistory) instead of
 * treating every message in isolation, and can chat naturally about anything --
 * the business, how the app works, historical data, or general conversation --
 * not just the handful of stock/BCV actions it can actually execute.
 */
async function processIntentWithGemini(userText, catalog, liveContext, conversationHistory = []) {
    const apiKey = process.env.GEMINI_API_KEY;
    const catalogText = catalog.map(p => `- ID: "${p.id}" | Nombre: "${p.name}" | Categoría: "${p.category}" | Stock Actual en Vitrina: ${p.stock}`).join('\n');

    const fallback = () => ({
        intent: 'conversational_chat',
        reply_text: `🤖 ¡Hola ${liveContext.senderName}! Hoy en Casa Lucenzo llevamos **$${liveContext.totalSalesUsd.toFixed(2)} USD** en ventas (${liveContext.salesCount} operaciones).\n\n🏆 *Productos más vendidos hoy:*\n${liveContext.topProductsText}`
    });

    if (!apiKey) return fallback();

    const isAdmin = liveContext.authLevel === 'admin';
    const permissionNote = isAdmin
        ? 'Esta persona es administradora: puede pedirte cargar stock, fijar stock, o cambiar la tasa BCV, y vos ejecutás esa acción.'
        : 'Esta persona tiene acceso de SOLO CONSULTA: puede preguntar lo que quiera (ventas, histórico, cómo funciona la app, charla), pero NO puede cargar stock, fijar stock, ni cambiar la tasa BCV. Si te pide algo de eso, explicale con buena onda que esa acción solo la puede hacer un administrador, y NO uses los intents de acción -- respondé siempre con "conversational_chat" para esta persona.';

    const systemPrompt = `Eres el asistente de Casa Lucenzo (panadería/pastelería), hablando con ${liveContext.senderName}.

${permissionNote}

Tu forma de hablar: natural, cercana y directa, como charlar con un asistente de confianza -- no como un bot que solo entiende comandos fijos. Recordás lo que ya hablaron en la conversación (te paso el historial reciente) y podés seguir el hilo, hacer preguntas de vuelta, o simplemente charlar de lo que sea, no solo de números del negocio.

CÓMO FUNCIONA LA APP (por si te preguntan cómo usar algo):
${APP_KNOWLEDGE}

DATOS EN TIEMPO REAL DEL NEGOCIO (HOY):
- Resumen de Caja: ${liveContext.salesSummaryText}
- Productos Más Vendidos Hoy:
${liveContext.topProductsText}

HISTÓRICO DE LOS ÚLTIMOS DÍAS (para preguntas tipo "¿cómo estuvo la semana pasada?" o comparar días):
${liveContext.historicalSummaryText || 'No disponible.'}

CATÁLOGO E INVENTARIO ACTUAL EN VITRINA:
${catalogText}

INSTRUCCIONES:
1. Respondé como en una charla real: si preguntan algo del negocio (ventas, histórico, inventario), respondé con los datos de arriba de forma natural. Si preguntan cómo usar la app, explicá con la info de arriba. Si quieren charlar de otra cosa, charlá nomás -- no hace falta forzar todo a ser sobre el negocio.
2. Solo cuando el usuario pida explícitamente cargar stock, fijar stock, o cambiar la tasa BCV, identificá esa intención ("add_stock", "set_stock", "update_bcv") y extraé los parámetros -- eso es lo único que puede ejecutar acciones reales en el sistema. Para cualquier otra cosa (preguntas, charla, histórico, dudas de uso) usá "conversational_chat".
3. No fuerces el JSON de acción si no corresponde -- en duda, es "conversational_chat" con una respuesta natural.

RESPONDE ÚNICAMENTE CON UN OBJETO JSON VÁLIDO SIN BLOQUES MARKDOWN:
{
  "intent": "add_stock" | "set_stock" | "update_bcv" | "conversational_chat",
  "target_product_id": "ID del producto si aplica",
  "product_name": "Nombre detectado del producto si aplica",
  "quantity": numero_entero_si_aplica,
  "bcv_rate": numero_decimal_si_aplica,
  "reply_text": "Tu respuesta conversacional en español, natural, formateada con emojis elegantes"
}`;

    try {
        const fallbackModels = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-flash-latest'];
        const contents = [
            ...conversationHistory.map(turn => ({
                role: turn.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: turn.content }]
            })),
            { role: 'user', parts: [{ text: userText }] }
        ];
        const bodyStr = JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents
        });

        let data = null;
        let lastStatus = 503;
        for (const model of fallbackModels) {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 25000);
            let resp;
            try {
                resp = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-goog-api-key': apiKey
                    },
                    body: bodyStr,
                    signal: controller.signal
                });
            } catch (fetchErr) {
                if (fetchErr && fetchErr.name === 'AbortError') {
                    lastStatus = 504;
                    continue;
                }
                throw fetchErr;
            } finally {
                clearTimeout(timer);
            }
            if (resp.ok) {
                data = await resp.json();
                break;
            }
            lastStatus = resp.status;
            if (![404, 429, 500, 502, 503, 504].includes(resp.status)) break;
        }
        if (!data) throw new Error(`Gemini API Error ${lastStatus}`);
        let rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        rawText = rawText.replace(/```json/g, '').replace(/```/g, '').trim();
        return JSON.parse(rawText);
    } catch (e) {
        return fallback();
    }
}

/**
 * The single shared brain for every channel: fetches live catalog/sales context,
 * runs the AI, and executes any authorized mutation (stock/BCV). Channel-specific
 * files (webhook signature checks, sending the reply over WhatsApp/Telegram/etc.)
 * stay in their own files; everything about *what the bot does* lives here once.
 *
 * @param {Object} params
 * @param {SupabaseRest} params.db
 * @param {string} params.conversationKey - phone number, or `tg:<id>` etc.
 * @param {string} params.senderName
 * @param {string} params.messageText
 * @param {'admin'|'viewer'} params.authLevel
 * @param {string} params.channelLabel - e.g. "WhatsApp", "Telegram" (for activity logs)
 * @returns {Promise<{replyMessage: string, intent: string}>}
 */
async function handleIncomingMessage({ db, conversationKey, senderName, messageText, authLevel, channelLabel }) {
    let currentProducts = DEFAULT_PRODUCTS;
    const dbProducts = await db.get('products');
    if (dbProducts && dbProducts.length > 0) {
        currentProducts = dbProducts;
    }

    let salesSummaryText = 'No hay ventas registradas hoy todavía.';
    let topProductsText = 'Sin datos de ventas aún.';
    let totalSalesUsd = 0;
    let salesCount = 0;

    const todayCaracas = caracasDate();
    const { from, to } = dayRangeUtc(todayCaracas);
    const hasRawGetAll = typeof db.rawGetAll === 'function';
    const dbSales = hasRawGetAll
        ? await db.rawGetAll(`sales?select=name,price,timestamp,voided_at&timestamp=gte.${encodeURIComponent(from)}&timestamp=lt.${encodeURIComponent(to)}&voided_at=is.null&order=timestamp.asc`)
        : await db.get('sales');
    if (dbSales && Array.isArray(dbSales)) {
        const todaySales = dbSales.filter(s => {
            if (!s || s.voided_at) return false;
            if (hasRawGetAll) return true;
            return s.timestamp ? caracasDate(new Date(s.timestamp)) === todayCaracas : false;
        });
        salesCount = todaySales.length;
        totalSalesUsd = todaySales.reduce((sum, item) => sum + (parseFloat(item.price) || 0), 0);

        const counts = {};
        todaySales.forEach(s => {
            const name = s.name || s.product_name || 'Producto';
            counts[name] = (counts[name] || 0) + (parseInt(s.quantity, 10) || 1);
        });

        const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
        if (sorted.length > 0) {
            topProductsText = sorted.map(([name, qty], idx) => `${idx + 1}. ${name}: ${qty} unidades`).join('\n');
        }
        salesSummaryText = `Ventas Totales Hoy: $${totalSalesUsd.toFixed(2)} USD | Operaciones: ${salesCount}`;
    }

    const historicalSummaryText = await fetchHistoricalDailySummary(db, 14);
    const conversationHistory = await getConversationHistory(db, conversationKey);

    const aiResult = await processIntentWithGemini(messageText, currentProducts, {
        salesSummaryText,
        topProductsText,
        totalSalesUsd,
        salesCount,
        senderName,
        historicalSummaryText,
        authLevel
    }, conversationHistory);

    await appendConversationTurn(db, conversationKey, 'user', messageText);

    const { intent, target_product_id, quantity, bcv_rate, reply_text } = aiResult;
    const isMutationIntent = intent === 'add_stock' || intent === 'set_stock' || intent === 'update_bcv';
    let replyMessage = reply_text || '';

    if (isMutationIntent && authLevel !== 'admin') {
        replyMessage = `🙅 Esa acción (cambiar stock o tasa) solo la puede hacer un administrador. Puedo ayudarte con consultas: ventas, inventario, cómo funciona la app, lo que necesites.`;
    } else if (intent === 'add_stock' || intent === 'set_stock') {
        const normalizedQuery = normalizeText(aiResult.product_name || '');
        const targetProduct = currentProducts.find(p => p.id === target_product_id) ||
                              (normalizedQuery ? currentProducts.find(p => normalizeText(p.name).includes(normalizedQuery)) : null);

        if (targetProduct) {
            const qtyVal = parseInt(quantity, 10) || 0;
            const oldStock = Number(targetProduct.stock) || 0;
            const newStock = intent === 'add_stock' ? oldStock + qtyVal : Math.max(0, qtyVal);
            const delta = newStock - oldStock;
            const movementType = delta >= 0 ? 'load' : 'count_down';

            // Regla de arquitectura (migraciones 030/053): nunca escribir
            // products.stock a mano. Insertamos el movimiento en stock_movements
            // y el trigger recompute_product_stock() recalcula stock,
            // initial_stock y max en Postgres para todas las cajas.
            let ok = true;
            if (delta !== 0) {
                ok = await db.post('stock_movements', {
                    id: crypto.randomUUID(),
                    product_id: targetProduct.id,
                    delta,
                    type: movementType,
                    device_id: `bot-${String(channelLabel || 'telegram').toLowerCase()}`,
                    created_at: new Date().toISOString(),
                    note: `${intent === 'add_stock' ? 'Carga' : 'Conteo'} vía ${channelLabel} (${senderName})`
                });
            }

            if (ok) {
                targetProduct.stock = newStock;
                await db.post('activity_logs', {
                    actor_name: `${channelLabel} (${senderName})`,
                    role: 'admin',
                    action: `Ajuste de Stock vía ${channelLabel}`,
                    details: `${intent === 'add_stock' ? 'Cargados' : 'Establecido'} ${qtyVal} ud de ${targetProduct.name} (delta ${delta >= 0 ? '+' : ''}${delta}). Nuevo stock: ${newStock}`,
                    timestamp: new Date().toISOString()
                });

                if (!replyMessage || replyMessage.includes('⚠️')) {
                    replyMessage = `✅ *¡Stock Actualizado Exitosamente!*\n\n` +
                                   `📦 *Producto:* ${targetProduct.name}\n` +
                                   `➕ *Movimiento:* ${delta >= 0 ? '+' : ''}${delta}\n` +
                                   `📊 *Nuevo Stock en Vitrina:* ${newStock} unidades\n\n` +
                                   `*Casa Lucenzo Bot* 🥖`;
                }
            } else {
                replyMessage = `⚠️ No se pudo registrar el movimiento de stock de *${targetProduct.name}* en la base de datos. Intenta de nuevo o hazlo desde el POS.`;
            }
        }
    } else if (intent === 'update_bcv') {
        const newRate = parseFloat(bcv_rate) || 0;
        if (newRate > 0) {
            // Must write to `app_config` (id=1, column bcv_rate) -- that's the
            // single source of truth the POS actually reads (fetchAppConfig /
            // upsertAppConfig in js/supabase.js) and gets pushed via realtime.
            // A prior version posted into a standalone `exchange_rates` table
            // nothing ever read, so the bot claimed success while the storefront
            // kept selling at the old rate.
            const ok = await db.patch('app_config', 'id', 1, {
                bcv_rate: newRate,
                use_auto_bcv: false
            });

            if (ok) {
                await db.post('activity_logs', {
                    actor_name: `${channelLabel} (${senderName})`,
                    role: 'admin',
                    action: `Tasa BCV actualizada vía ${channelLabel}`,
                    details: `Nueva tasa: ${newRate.toFixed(2)} VES/USD`,
                    timestamp: new Date().toISOString()
                });
            }

            if (!replyMessage || replyMessage.includes('⚠️')) {
                replyMessage = ok
                    ? `💵 *Tasa BCV Actualizada Exitosamente*\n\n` +
                      `📈 *Nueva Tasa:* ${newRate.toFixed(2)} VES/USD\n` +
                      `👤 *Actualizado por:* ${senderName}\n\n` +
                      `Todos los precios en Bolívares se han recargado en el POS.`
                    : `⚠️ No se pudo actualizar la tasa BCV en el sistema. Probá de nuevo o cambiala desde el POS.`;
            }
        }
    }

    await appendConversationTurn(db, conversationKey, 'assistant', replyMessage);

    return { replyMessage, intent };
}

module.exports = {
    normalizeText,
    fetchWithTimeout,
    sendTelegramMessage,
    getTelegramAdminChatIds,
    DEFAULT_PRODUCTS,
    SupabaseRest,
    getTelegramAuthorizationLevel,
    getConversationHistory,
    appendConversationTurn,
    fetchHistoricalDailySummary,
    processIntentWithGemini,
    handleIncomingMessage
};

// @ts-check
// Alerta de ventas: avisa por Telegram si los pasteles marcados no cuadran con
// los vendidos o si la caja deja de enviar. Reglas en lib/sales-alert.js.
// La llaman los crons de Vercel (vercel.json) una vez por hora con la tienda
// abierta; el plan Hobby solo permite un disparo diario por cron, por eso hay
// uno por hora. Se atiende desde api/watchdog.js porque Hobby admite 12
// funciones por despliegue y api/ ya las usa todas. Solo lee ventas; lo único que escribe es la constancia en
// activity_logs, que también evita repetir el mismo aviso.
process.env.TZ = 'America/Caracas';

const { secretsMatch } = require('./api-auth');
const { SupabaseRest, sendTelegramMessage, getTelegramAdminChatIds } = require('./bot-shared');
const { caracasDate, dayRangeUtc } = require('./day-report');
const { evaluateSalesAlerts, formatSalesAlertMessage } = require('./sales-alert');

const LOG_ACTION = 'Alerta de ventas';
const LOCATION = 'location_id=eq.00000000-0000-0000-0000-000000000001';
const DAY_MS = 24 * 3600 * 1000;

module.exports = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = String((req.headers && req.headers['authorization']) || '');
    if (!cronSecret || !secretsMatch(authHeader, `Bearer ${cronSecret}`)) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceKey) {
        return res.status(500).json({ error: 'Supabase not configured' });
    }

    const db = new SupabaseRest(supabaseUrl, serviceKey);
    const now = new Date();
    const enc = d => encodeURIComponent(d);
    const from = enc(dayRangeUtc(caracasDate(new Date(now.getTime() - DAY_MS))).from);
    const weekAgo = enc(new Date(now.getTime() - 7 * DAY_MS).toISOString());

    const [products, movements, salesByDate, voidedLater, sessions, logs] = await Promise.all([
        db.rawGet(`products?select=id&category=eq.pastelitos&${LOCATION}`),
        // Más nuevos primero: si una página fallara, faltarían los viejos, no los de hoy.
        db.rawGetAll(`stock_movements?select=product_id,delta,type,device_id,created_at&type=in.(sale,sale_return)&${LOCATION}&created_at=gte.${weekAgo}&order=created_at.desc,id.desc`),
        db.rawGetAll(`sales?select=product_id,timestamp,voided_at&${LOCATION}&timestamp=gte.${from}&order=timestamp.desc,uuid.desc`),
        // Cuentas más viejas anuladas ayer u hoy: su devolución al stock es de ese día.
        db.rawGet(`sales?select=product_id,timestamp,voided_at&${LOCATION}&timestamp=lt.${from}&voided_at=gte.${from}`),
        db.rawGet(`active_sessions?select=device_id,device_name,last_active_at&${LOCATION}`),
        db.rawGet(`activity_logs?select=details&action=eq.${enc(LOG_ACTION)}&${LOCATION}&timestamp=gte.${enc(new Date(now.getTime() - 3 * DAY_MS).toISOString())}`)
    ]);
    // Con datos a medias saldría un descuadre falso: mejor no avisar. La caída
    // de Supabase ya la avisa el Centinela.
    if (!products || !products.length || !movements || !salesByDate || !voidedLater || !sessions || !logs) {
        console.error('❌ Alerta de ventas: no se pudieron leer los datos de Supabase');
        return res.status(502).json({ ok: false, error: 'No se pudieron leer los datos de Supabase' });
    }

    const sales = [...salesByDate, ...voidedLater];
    const alerts = evaluateSalesAlerts({ now, pastelIds: products.map(p => p.id), movements, sales, sessions });
    const alreadySent = logs.map(l => String(l.details || '')).join('\n');
    const fresh = alerts.filter(a => !alreadySent.includes(`[${a.key}]`));

    // ?notify=false: revisar sin avisar ni dejar constancia.
    const dryRun = String((req.query && req.query.notify) || '').toLowerCase() === 'false';
    let notified = 0;
    if (fresh.length && !dryRun) {
        const message = formatSalesAlertMessage(fresh);
        const results = await Promise.all(getTelegramAdminChatIds().map(id => sendTelegramMessage(id, message)));
        notified = results.filter(Boolean).length;
        // Si Telegram falló no se anota: la próxima corrida lo intenta de nuevo.
        if (notified > 0) {
            await Promise.all(fresh.map(a => db.post('activity_logs', {
                role: 'sistema', action: LOG_ACTION, details: `${a.title}: ${a.detail} [${a.key}]`
            })));
        } else {
            console.error('❌ Alerta de ventas: ningún aviso de Telegram salió');
        }
    }
    const failed = fresh.length > 0 && !dryRun && notified === 0;
    return res.status(failed ? 502 : 200).json({ ok: !failed, checkedAt: now.toISOString(), alerts, new: fresh.length, notified });
};

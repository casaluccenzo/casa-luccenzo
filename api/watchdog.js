// @ts-check
// Centinela 24/7 de Casa Lucenzo:
// Vigila web/API, El Puño, Supabase, webhook de Telegram y último respaldo diario.
// Invocado por .github/workflows/centinela.yml cada 30 min (0 tokens de IA).
process.env.TZ = 'America/Caracas';

const pkg = require('../package.json');
const { secretsMatch } = require('../lib/api-auth');
const {
    SupabaseRest,
    fetchWithTimeout,
    sendTelegramMessage,
    getTelegramAdminChatIds
} = require('../lib/bot-shared');
const salesAlertHandler = require('../lib/sales-alert-handler');
const { evaluateWatchdogReport, shouldNotifyWatchdog, formatWatchdogTelegramMessage } = require('../lib/watchdog');

const ENDPOINTS = [
    { label: 'Casa Lucenzo /sistema/', url: 'https://www.casalucenzo.com/sistema/', type: 'html' },
    { label: 'Pedido online /pedido.html', url: 'https://www.casalucenzo.com/pedido.html', type: 'html' },
    { label: 'API /api/hora', url: 'https://www.casalucenzo.com/api/hora', type: 'hora' },
    { label: 'El Puño /el-puno/', url: 'https://el-puno-guayanes-casa-luccenzo.vercel.app/el-puno/', type: 'elpuno' }
];

async function checkEndpoint(ep) {
    try {
        const resp = await fetchWithTimeout(ep.url, { headers: { 'Cache-Control': 'no-cache' } }, 5000);
        if (!resp.ok) {
            return { label: ep.label, ok: false, status: resp.status, detail: `HTTP ${resp.status}` };
        }
        if (ep.type === 'hora') {
            const data = await resp.json().catch(() => null);
            const ok = !!(data && (data.now || data.iso || data.ms || data.serverTime));
            return { label: ep.label, ok, status: resp.status, detail: ok ? '' : 'JSON sin hora del servidor' };
        }
        if (ep.type === 'elpuno') {
            const body = await resp.text();
            const ok = body.includes('EL_PUNO_MODE');
            return { label: ep.label, ok, status: resp.status, detail: ok ? '' : 'Falta marcador EL_PUNO_MODE' };
        }
        return { label: ep.label, ok: true, status: resp.status, detail: '' };
    } catch (e) {
        return { label: ep.label, ok: false, status: 0, detail: e.name === 'TimeoutError' ? 'timeout (5s)' : e.message };
    }
}

async function checkSupabase() {
    const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceKey) {
        return { ok: false, error: 'SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY no configurada' };
    }
    const started = Date.now();
    const db = new SupabaseRest(supabaseUrl, serviceKey);
    try {
        const [negProducts, negIngredients, priceAlerts] = await Promise.all([
            db.rawGet('products?select=name,stock,hidden&hidden=is.false&stock=lt.0&limit=20'),
            db.rawGet('ingredients?select=name,stock&stock=lt.0&limit=20'),
            db.rawGet('sale_price_alerts?select=sale_uuid&reviewed_at=is.null&limit=50')
        ]);
        const latencyMs = Date.now() - started;
        if (!Array.isArray(negProducts)) {
            return { ok: false, latencyMs, error: 'No se pudo consultar products en Supabase' };
        }
        return {
            ok: true,
            latencyMs,
            negativeStock: negProducts,
            negativeIngredients: Array.isArray(negIngredients) ? negIngredients : [],
            priceAlertsCount: Array.isArray(priceAlerts) ? priceAlerts.length : 0
        };
    } catch (e) {
        return { ok: false, latencyMs: Date.now() - started, error: e.message };
    }
}

async function checkTelegram() {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) return { configured: false, webhookOk: true, pendingUpdates: 0, lastError: null };
    try {
        const resp = await fetchWithTimeout(`https://api.telegram.org/bot${token}/getWebhookInfo`, {}, 5000);
        const data = await resp.json().catch(() => null);
        const wh = resp.ok && data && data.ok ? data.result : null;
        if (!wh) return { configured: true, webhookOk: false, pendingUpdates: 0, lastError: 'Sin respuesta de getWebhookInfo' };
        const pendingUpdates = Number(wh.pending_update_count) || 0;
        const lastErrDate = Number(wh.last_error_date) || 0;
        const recentError = Boolean(wh.last_error_message) && (
            pendingUpdates > 0 || (lastErrDate > 0 && (Math.floor(Date.now() / 1000) - lastErrDate) < 900)
        );
        return {
            configured: true,
            webhookOk: Boolean(wh.url) && !recentError,
            pendingUpdates,
            lastError: recentError ? wh.last_error_message : null
        };
    } catch (e) {
        return { configured: true, webhookOk: false, pendingUpdates: 0, lastError: e.message };
    }
}

async function checkBackup() {
    const headers = { 'Accept': 'application/vnd.github+json', 'User-Agent': 'Casa-Lucenzo-Watchdog' };
    if (process.env.GITHUB_TOKEN) headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN}`;
    try {
        const resp = await fetchWithTimeout(
            'https://api.github.com/repos/casaluccenzo/casa-luccenzo/actions/workflows/backup.yml/runs?status=completed&per_page=1',
            { headers },
            5000
        );
        if (!resp.ok) return { checked: false, conclusion: null, ageHours: null };
        const data = await resp.json().catch(() => null);
        const run = data && Array.isArray(data.workflow_runs) ? data.workflow_runs[0] : null;
        if (!run) return { checked: false, conclusion: null, ageHours: null };
        const updatedMs = new Date(run.updated_at || run.created_at).getTime();
        const ageHours = Number.isFinite(updatedMs) ? (Date.now() - updatedMs) / 3600000 : null;
        return {
            checked: true,
            conclusion: run.conclusion || null,
            ageHours
        };
    } catch (e) {
        return { checked: false, conclusion: null, ageHours: null };
    }
}

module.exports = async (req, res) => {
    // Los crons de Vercel traen este encabezado; GitHub (Centinela) no.
    if ((req.headers && req.headers['x-vercel-cron-schedule']) || (req.query && req.query.check === 'ventas')) {
        return salesAlertHandler(req, res);
    }
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const authHeader = String((req.headers && req.headers['authorization']) || '');
    const cronSecret = process.env.CRON_SECRET || '';
    const watchdogSecret = process.env.WATCHDOG_SECRET || '';
    const authorized = (cronSecret && secretsMatch(authHeader, `Bearer ${cronSecret}`))
        || (watchdogSecret && secretsMatch(authHeader, `Bearer ${watchdogSecret}`));
    if (!authorized) {
        return res.status(401).json({ error: 'Unauthorized' });
    }

    const [endpoints, supabase, telegram, backup] = await Promise.all([
        Promise.all(ENDPOINTS.map(checkEndpoint)),
        checkSupabase(),
        checkTelegram(),
        checkBackup()
    ]);

    const report = evaluateWatchdogReport({
        endpoints,
        supabase,
        telegram,
        backup,
        version: pkg.version,
        checkedAt: new Date().toISOString()
    });

    const reportParam = String((req.query && req.query.report) || '').toLowerCase();
    const notifyParam = String((req.query && req.query.notify) || '').toLowerCase();
    const reportMode = reportParam === 'always' ? 'always' : 'alert';
    let notified = 0;

    if (notifyParam !== 'false' && shouldNotifyWatchdog(report, { reportMode })) {
        const chats = getTelegramAdminChatIds();
        if (chats.length > 0) {
            const msg = formatWatchdogTelegramMessage(report, {
                kind: reportMode === 'always' ? 'daily' : 'alert'
            });
            const results = await Promise.all(chats.map(id => sendTelegramMessage(id, msg)));
            notified = results.filter(Boolean).length;
        }
    }

    return res.status(200).json({
        ok: report.ok,
        version: pkg.version,
        checkedAt: report.checkedAt,
        notified,
        report
    });
};

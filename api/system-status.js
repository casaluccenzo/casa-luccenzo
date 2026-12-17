process.env.TZ = 'America/Caracas';

const pkg = require('../package.json');
const { SupabaseRest } = require('../lib/bot-shared');
const { caracasDate, dayRangeUtc } = require('../lib/day-report');

const CRONS = [
    { path: '/api/cierre-pdf', hour: 0, minute: 15, scheduleVe: '12:15 am VE', label: 'PDF de cierre nocturno' },
    { path: '/api/daily-restock', hour: 2, minute: 0, scheduleVe: '2:00 am VE', label: 'Cierre de caja olvidada' },
    { path: '/api/keepalive', hour: 4, minute: 0, scheduleVe: '4:00 am VE', label: 'Keepalive Supabase' },
    { path: '/api/sales-monitor', hour: 21, minute: 0, scheduleVe: '9:00 pm VE', label: 'Resumen diario Telegram' }
];

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 4000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const resp = await fetch(url, { ...options, signal: controller.signal });
        const text = await resp.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        return { ok: resp.ok, status: resp.status, data };
    } catch (e) {
        return { ok: false, status: 0, error: e.name === 'AbortError' ? 'timeout' : e.message, data: null };
    } finally {
        clearTimeout(timer);
    }
}

async function getAuthenticatedAdmin(req) {
    const authHeader = req.headers['authorization'] || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) return null;

    const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !anonKey) return null;

    const userRes = await fetchJsonWithTimeout(`${supabaseUrl}/auth/v1/user`, {
        headers: { 'Authorization': `Bearer ${token}`, 'apikey': anonKey }
    }, 4000);
    if (!userRes.ok || !userRes.data?.id) return null;

    const profileRes = await fetchJsonWithTimeout(
        `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userRes.data.id)}&select=role,active`,
        { headers: { 'Authorization': `Bearer ${token}`, 'apikey': anonKey } },
        4000
    );
    const profile = Array.isArray(profileRes.data) ? profileRes.data[0] : null;
    if (!profileRes.ok || profile?.role !== 'admin' || profile?.active === false) return null;

    return { id: userRes.data.id, email: userRes.data.email || null, role: 'admin' };
}

async function checkSupabaseStatus(supabaseUrl, serviceKey) {
    if (!supabaseUrl || !serviceKey) {
        return { ok: false, configured: false, error: 'Variables de Supabase no configuradas' };
    }
    const start = Date.now();
    const db = new SupabaseRest(supabaseUrl, serviceKey);
    const today = caracasDate();
    const { from, to } = dayRangeUtc(today);
    const range = col => `${col}=gte.${encodeURIComponent(from)}&${col}=lt.${encodeURIComponent(to)}`;

    try {
        const [products, ingredients, todaySales, todayInvoices, priceAlerts] = await Promise.all([
            db.rawGet('products?select=id,name,category,stock,cost,cost_usd,hidden&order=stock.asc'),
            db.rawGet('ingredients?select=id,name,stock,unit,count_pending&order=name.asc'),
            db.rawGetAll(`sales?select=price,voided_at&${range('timestamp')}&voided_at=is.null`),
            db.rawGet(`invoices?select=number,status,total_usd&${range('issued_at')}`),
            db.rawGet('sale_price_alerts?select=id&limit=50')
        ]);

        const latencyMs = Date.now() - start;
        if (!Array.isArray(products)) {
            return { ok: false, configured: true, latencyMs, error: 'No se pudo consultar products' };
        }

        const visibleProducts = products.filter(p => !p.hidden);
        const negativeStock = visibleProducts
            .filter(p => Number(p.stock) < 0)
            .map(p => ({
                id: p.id,
                name: p.name,
                category: p.category || 'general',
                stock: Number(p.stock),
                hasCost: (Number(p.cost) > 0) || (Number(p.cost_usd) > 0)
            }));

        const zeroCostCount = visibleProducts.filter(
            p => !(Number(p.cost) > 0) && !(Number(p.cost_usd) > 0)
        ).length;

        const pendingKitchen = Array.isArray(ingredients)
            ? ingredients.filter(i => i.count_pending === true).map(i => i.name)
            : [];

        const salesArr = Array.isArray(todaySales) ? todaySales : [];
        const todaySalesUsd = salesArr.reduce((sum, s) => sum + (Number(s.price) || 0), 0);
        const invoicesArr = Array.isArray(todayInvoices) ? todayInvoices : [];
        const activeInvoicesToday = invoicesArr.filter(i => i.status !== 'anulada').length;

        return {
            ok: true,
            configured: true,
            latencyMs,
            todayDate: today,
            todaySalesCount: salesArr.length,
            todaySalesUsd: Math.round(todaySalesUsd * 100) / 100,
            todayInvoicesCount: activeInvoicesToday,
            priceAlertsCount: Array.isArray(priceAlerts) ? priceAlerts.length : 0,
            negativeStockCount: negativeStock.length,
            negativeStock: negativeStock.slice(0, 20),
            zeroCostCount,
            pendingKitchenCount: pendingKitchen.length,
            pendingKitchen: pendingKitchen.slice(0, 12)
        };
    } catch (e) {
        return { ok: false, configured: true, latencyMs: Date.now() - start, error: e.message };
    }
}

async function checkGithubStatus(deployedSha) {
    const owner = process.env.VERCEL_GIT_REPO_OWNER || 'casaluccenzo';
    const repo = process.env.VERCEL_GIT_REPO_SLUG || 'casa-luccenzo';
    const headers = { 'Accept': 'application/vnd.github+json', 'User-Agent': 'Casa-Lucenzo-POS' };
    if (process.env.GITHUB_TOKEN) headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN}`;

    const res = await fetchJsonWithTimeout(
        `https://api.github.com/repos/${owner}/${repo}/commits/main`,
        { headers },
        3500
    );

    if (!res.ok || !res.data?.sha) {
        return {
            ok: false,
            repo: `${owner}/${repo}`,
            branch: 'main',
            latestSha: deployedSha ? deployedSha.slice(0, 7) : null,
            inSync: null,
            note: 'Sin respuesta en vivo de GitHub API (mostrando commit desplegado)'
        };
    }

    const latestFull = res.data.sha;
    const latestShort = latestFull.slice(0, 7);
    const inSync = deployedSha ? latestFull.startsWith(deployedSha) || deployedSha.startsWith(latestShort) : null;
    const firstLine = (res.data.commit?.message || '').split('\n')[0];

    return {
        ok: true,
        repo: `${owner}/${repo}`,
        branch: 'main',
        latestSha: latestShort,
        latestMessage: firstLine,
        latestDate: res.data.commit?.committer?.date || null,
        inSync
    };
}

async function checkTelegramStatus() {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const enabled = process.env.TELEGRAM_BOT_ENABLED === 'true';
    const hasSecret = Boolean(process.env.TELEGRAM_WEBHOOK_SECRET);
    const hasAdmin = Boolean(process.env.TELEGRAM_ADMIN_ID);

    if (!token) {
        return { ok: false, configured: false, enabled, hasSecret, hasAdmin, username: null, webhookOk: false };
    }

    const [meRes, whRes] = await Promise.all([
        fetchJsonWithTimeout(`https://api.telegram.org/bot${token}/getMe`, {}, 3500),
        fetchJsonWithTimeout(`https://api.telegram.org/bot${token}/getWebhookInfo`, {}, 3500)
    ]);

    const me = meRes.ok && meRes.data?.ok ? meRes.data.result : null;
    const wh = whRes.ok && whRes.data?.ok ? whRes.data.result : null;
    const webhookUrl = wh?.url || '';
    const pendingUpdates = wh?.pending_update_count ?? 0;
    const lastErrDate = Number(wh?.last_error_date || 0);
    const recentError = Boolean(wh?.last_error_message) && (
        pendingUpdates > 0 || (lastErrDate > 0 && (Math.floor(Date.now() / 1000) - lastErrDate) < 900)
    );
    const webhookOk = Boolean(webhookUrl) && !recentError;

    return {
        ok: Boolean(me) && webhookOk && enabled,
        configured: true,
        enabled,
        hasSecret,
        hasAdmin,
        username: me?.username ? `@${me.username}` : null,
        botName: me?.first_name || null,
        webhookUrl: webhookUrl || null,
        webhookOk,
        pendingUpdates,
        lastError: recentError ? wh.last_error_message : null,
        lastHistoricalError: !recentError && wh?.last_error_message ? wh.last_error_message : null
    };
}

function buildVercelStatus() {
    const shaFull = process.env.VERCEL_GIT_COMMIT_SHA || null;
    return {
        ok: true,
        env: process.env.VERCEL_ENV || 'local',
        region: process.env.VERCEL_REGION || 'local',
        branch: process.env.VERCEL_GIT_COMMIT_REF || 'main',
        commitSha: shaFull ? shaFull.slice(0, 7) : null,
        commitMessage: (process.env.VERCEL_GIT_COMMIT_MESSAGE || '').split('\n')[0] || null,
        crons: CRONS
    };
}

module.exports = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

    const admin = await getAuthenticatedAdmin(req);
    if (!admin) {
        return res.status(401).json({ error: 'Unauthorized: solo administradores pueden ver el estado del sistema.' });
    }

    const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const vercel = buildVercelStatus();

    const [supabase, github, telegram] = await Promise.all([
        checkSupabaseStatus(supabaseUrl, serviceKey),
        checkGithubStatus(process.env.VERCEL_GIT_COMMIT_SHA || null),
        checkTelegramStatus()
    ]);

    const flags = {
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
        telegramEnabled: process.env.TELEGRAM_BOT_ENABLED === 'true',
        pedidosOnlineEnabled: process.env.PEDIDOS_ONLINE_ENABLED === 'true',
        salesMonitorEnabled: process.env.SALES_MONITOR_ENABLED === 'true',
        cronSecretConfigured: Boolean(process.env.CRON_SECRET),
        sentryConfigured: Boolean(process.env.SENTRY_DSN)
    };

    const overallOk = Boolean(supabase.ok && vercel.ok && (!telegram.configured || telegram.ok));

    return res.status(200).json({
        ok: overallOk,
        version: pkg.version,
        checkedAt: new Date().toISOString(),
        supabase,
        vercel,
        github,
        telegram,
        flags
    });
};

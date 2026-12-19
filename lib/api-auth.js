// @ts-check
const crypto = require('crypto');

/**
 * Compara dos secretos en tiempo constante para evitar ataques por timing.
 */
function secretsMatch(received, expected) {
    if (typeof received !== 'string' || typeof expected !== 'string') return false;
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Lee JSON de una respuesta fetch (compatible con mocks que solo exponen .json() o .text()).
 */
async function readJson(resp) {
    if (resp && typeof resp.json === 'function') {
        return await resp.json();
    }
    if (resp && typeof resp.text === 'function') {
        const text = await resp.text();
        return text ? JSON.parse(text) : null;
    }
    return null;
}

/**
 * fetch con AbortController para evitar peticiones colgadas en funciones serverless.
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = 4000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Verifica el JWT Bearer de Supabase Auth y que el perfil del usuario esté activo
 * y tenga uno de los roles permitidos.
 *
 * @param {{headers?: Record<string, string | undefined>}} req Request HTTP con headers.authorization
 * @param {string[]} allowedRoles Roles autorizados (por defecto ['admin'])
 * @returns {Promise<{id: string, email: string|null, role: string}|null>}
 */
async function verifySupabaseUser(req, allowedRoles = ['admin']) {
    const authHeader = (req && req.headers && req.headers['authorization']) || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) return null;

    const supabaseUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
    const anonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !anonKey) return null;

    try {
        const userResp = await fetchWithTimeout(`${supabaseUrl}/auth/v1/user`, {
            headers: { 'Authorization': `Bearer ${token}`, 'apikey': anonKey }
        }, 4000);
        if (!userResp || !userResp.ok) return null;
        const user = await readJson(userResp);
        if (!user || !user.id) return null;

        const profileResp = await fetchWithTimeout(
            `${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role,active`,
            { headers: { 'Authorization': `Bearer ${token}`, 'apikey': anonKey } },
            4000
        );
        if (!profileResp || !profileResp.ok) return null;
        const rows = await readJson(profileResp);
        const profile = Array.isArray(rows) ? rows[0] : null;
        if (!profile || profile.active === false || !allowedRoles.includes(profile.role)) {
            return null;
        }

        return { id: user.id, email: user.email || null, role: profile.role };
    } catch (e) {
        return null;
    }
}

module.exports = {
    secretsMatch,
    verifySupabaseUser
};

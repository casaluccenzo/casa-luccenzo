// @ts-check
// Ruteo seguro del protocolo app:// y validación de enlaces externos para Electron (desktop/).
// Módulo puro sin dependencias de Electron para poder probarlo directo en Node.
const path = require('node:path');

const VIRTUAL_ROUTES = new Map([
    ['', 'sistema/index.html'],
    ['/', 'sistema/index.html'],
    ['/sistema', 'sistema/index.html'],
    ['/admin', 'sistema/index.html'],
    ['/el-puno', 'sistema/index.html'],
    ['/personal', 'sistema/index.html'],
    ['/centro-control', 'sistema/centro-control.html'],
    ['/factura', 'factura/index.html'],
    ['/wifi', 'wifi/index.html']
]);

/**
 * Permite abrir únicamente enlaces http/https en el navegador del sistema.
 * Rechaza file:, javascript:, data: y URLs malformadas.
 * @param {string} rawUrl
 * @returns {boolean}
 */
function isSafeExternalUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
    try {
        const parsed = new URL(rawUrl);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch (_) {
        return false;
    }
}

/**
 * Resuelve un pathname del esquema app://bundle/... a un archivo real dentro de `wwwDir`.
 * Devuelve `null` si el pathname es inválido, contiene bytes nulos o intenta salir de `wwwDir`.
 * @param {string} wwwDir
 * @param {string} urlPathname
 * @returns {string | null}
 */
function resolveAppFilePath(wwwDir, urlPathname) {
    let decoded;
    try {
        decoded = decodeURIComponent(String(urlPathname || ''));
    } catch (_) {
        return null;
    }
    if (decoded.includes('\0')) return null;

    const cleanPath = decoded.replace(/\\/g, '/');
    const trimmed = cleanPath.replace(/\/+$/, '');
    const mapped = VIRTUAL_ROUTES.get(trimmed);

    let rel;
    if (mapped) {
        rel = mapped;
    } else {
        rel = cleanPath.replace(/^\/+/, '');
        if (!rel || rel.endsWith('/')) rel += 'index.html';
    }

    const root = path.resolve(wwwDir);
    const filePath = path.resolve(root, rel);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
        return null;
    }
    return filePath;
}

module.exports = { resolveAppFilePath, isSafeExternalUrl };

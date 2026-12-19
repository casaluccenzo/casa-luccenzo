// @ts-check
// Resolutor mínimo de parciales HTML (`<!-- @include ruta/relativa.html -->`)
// para scripts/build.js y scripts/devserver.js sin depender de un bundler.
const fs = require('node:fs');
const path = require('node:path');

const INCLUDE_RE = /<!--\s*@include\s+([^\s]+)\s*-->/g;

/**
 * Resuelve directivas `<!-- @include rel/path.html -->` dentro de `html`,
 * garantizando que cada parcial viva estrictamente dentro de `baseDir`.
 * @param {string} html
 * @param {string} baseDir
 * @param {number} [depth]
 * @returns {string}
 */
function resolveHtmlPartialsString(html, baseDir, depth = 0) {
    if (depth > 8) {
        throw new Error('Se superó la profundidad máxima de @include HTML (posible ciclo).');
    }
    const resolvedBase = path.resolve(baseDir);
    return String(html).replace(INCLUDE_RE, (_match, relPath) => {
        const targetPath = path.resolve(resolvedBase, relPath);
        const relCheck = path.relative(resolvedBase, targetPath);
        if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
            throw new Error(`Ruta @include no permitida fuera de ${resolvedBase}: ${relPath}`);
        }
        if (!fs.existsSync(targetPath)) {
            throw new Error(`Parcial HTML no encontrado: ${relPath} (en ${targetPath})`);
        }
        const partial = fs.readFileSync(targetPath, 'utf8');
        return resolveHtmlPartialsString(partial, path.dirname(targetPath), depth + 1);
    });
}

/**
 * Lee un archivo HTML desde disco y devuelve su contenido con parciales resueltos.
 * @param {string} filePath
 * @returns {string}
 */
function resolveHtmlPartialsFile(filePath) {
    const absPath = path.resolve(filePath);
    const html = fs.readFileSync(absPath, 'utf8');
    return resolveHtmlPartialsString(html, path.dirname(absPath));
}

module.exports = { resolveHtmlPartialsString, resolveHtmlPartialsFile };

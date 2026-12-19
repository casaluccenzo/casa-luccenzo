// @ts-check
// Minificador seguro de JS para scripts/build.js usando esbuild.
// minifyIdentifiers: false conserva todos los nombres globales compartidos
// entre scripts clásicos (js/app/*.js y js/ui/*.js).
const esbuild = require('esbuild');

/**
 * @param {string} source
 * @param {string} [filename]
 * @returns {string}
 */
function minifyJs(source, filename = 'script.js') {
    const result = esbuild.transformSync(source, {
        loader: 'js',
        minifyWhitespace: true,
        minifySyntax: true,
        minifyIdentifiers: false,
        legalComments: 'none',
        target: ['es2020'],
        sourcefile: filename
    });
    return result.code;
}

module.exports = { minifyJs };

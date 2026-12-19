// @ts-check
// Minificador ligero y conservador de CSS para scripts/build.js.
// Preserva cadenas entre comillas (content, url, data URIs), calc(...) y
// selectores descendientes con pseudo-clases (`.a :hover`).

function minifyCss(source) {
    // 1. Eliminar comentarios /* ... */ respetando cadenas "..." y '...'.
    let out = '';
    let i = 0;
    const len = source.length;
    while (i < len) {
        const ch = source[i];
        if (ch === '"' || ch === "'") {
            const quote = ch;
            out += ch;
            i++;
            while (i < len) {
                const c = source[i];
                out += c;
                i++;
                if (c === '\\' && i < len) {
                    out += source[i];
                    i++;
                    continue;
                }
                if (c === quote) break;
            }
            continue;
        }
        if (ch === '/' && source[i + 1] === '*') {
            i += 2;
            while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
                i++;
            }
            i += 2;
            out += ' ';
            continue;
        }
        out += ch;
        i++;
    }

    // 2. Separar cadenas para no tocar nada dentro de comillas al compactar espacios.
    const strings = [];
    const masked = out.replace(/(["'])(?:\\.|(?!\1).)*\1/g, (m) => {
        const idx = strings.push(m) - 1;
        return `__CSS_STR_${idx}__`;
    });

    const compact = masked
        .replace(/\s+/g, ' ')
        .replace(/\s*([{}:;,])\s*/g, (m, sym) => (sym === ':' ? m.replace(/:\s+/, ':') : sym))
        .replace(/;}/g, '}')
        .trim();

    return compact.replace(/__CSS_STR_(\d+)__/g, (_, idx) => strings[Number(idx)]);
}

module.exports = { minifyCss };

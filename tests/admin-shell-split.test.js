// Regresión: separación del panel admin (sistema/partials/admin-dashboard.html),
// helper html-partials (seguridad contra path traversal), ruta /admin en vercel.json
// y soporte de deep-link ?tab=... en js/app/sesion.js.
const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');
const { resolveHtmlPartialsFile, resolveHtmlPartialsString } = require('../scripts/html-partials');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

const partial = read('sistema/partials/admin-dashboard.html');
assert.ok(partial.includes('id="view-admin-dashboard"'), 'El parcial admin debe contener #view-admin-dashboard');
const adminTabs = [
    'summary', 'analytics', 'products', 'costs', 'expenses',
    'pnl', 'rent', 'system-health', 'devices', 'logs', 'agent', 'preferences'
];
for (const tab of adminTabs) {
    assert.ok(partial.includes(`id="admin-tab-btn-${tab}"`), `Falta #admin-tab-btn-${tab} en el parcial admin`);
}

const sistemaSrc = read('sistema/index.html');
assert.ok(
    sistemaSrc.includes('<!-- @include partials/admin-dashboard.html -->'),
    'sistema/index.html debe incluir el parcial admin mediante @include'
);
assert.ok(
    !sistemaSrc.includes('id="view-admin-dashboard"'),
    'sistema/index.html no debe contener #view-admin-dashboard inline'
);
const lineCount = sistemaSrc.split(/\r?\n/).length;
assert.ok(lineCount < 1250, `sistema/index.html debería tener < 1250 líneas (tiene ${lineCount})`);

const composed = resolveHtmlPartialsFile(path.join(root, 'sistema/index.html'));
assert.ok(composed.includes('id="view-admin-dashboard"'), 'HTML compuesto debe incluir #view-admin-dashboard');
assert.ok(composed.includes('id="admin-categories-manager"'), 'HTML compuesto debe incluir #admin-categories-manager');
assert.ok(!composed.includes('<!-- @include'), 'HTML compuesto no debe dejar directivas @include sin resolver');

assert.throws(
    () => resolveHtmlPartialsString('<!-- @include ../package.json -->', path.join(root, 'sistema')),
    /no permitida/i,
    'resolveHtmlPartialsString debe rechazar path traversal'
);

const vercel = JSON.parse(read('vercel.json'));
for (const route of ['/admin', '/admin/']) {
    assert.ok(
        vercel.rewrites.some(r => r.source === route && r.destination === '/sistema/index.html'),
        `vercel.json debe tener rewrite para ${route}`
    );
    assert.ok(
        vercel.headers.some(h => h.source === route && h.headers.some(kv => kv.key === 'Cache-Control' && kv.value === 'no-cache')),
        `vercel.json debe tener Cache-Control: no-cache para ${route}`
    );
}

const sesion = read('js/app/sesion.js');
assert.ok(sesion.includes('isAdminEntryRoute'), 'js/app/sesion.js debe definir isAdminEntryRoute');
assert.ok(sesion.includes('getRequestedAdminTab'), 'js/app/sesion.js debe definir getRequestedAdminTab');

console.log('admin-shell-split.test.js: OK');

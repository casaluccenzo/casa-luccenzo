// Verificaciones de regresión para la auditoría reforzada de ventas (migración 078),
// etiquetas legibles en Resumen y consulta real de alertas en Centro de Control.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const sql = fs.readFileSync(
    path.join(__dirname, '../supabase/migrations/078_sale_audit_hardening.sql'),
    'utf8'
);
assert.ok(/SET\s+search_path\s*=\s*''/i.test(sql), '078 debe usar SET search_path = \'\'');
assert.ok(/EXCEPTION\s+WHEN\s+OTHERS/i.test(sql), '078 nunca debe bloquear ventas (EXCEPTION WHEN OTHERS)');
assert.ok(/idx_sale_price_alerts_unreviewed/.test(sql), '078 debe crear el índice parcial idx_sale_price_alerts_unreviewed');
assert.ok(/WHERE\s+reviewed_at\s+IS\s+NULL/i.test(sql), 'índice debe ser parcial WHERE reviewed_at IS NULL');
assert.ok(/TG_OP\s*=\s*'INSERT'/.test(sql), 'fecha_desfasada debe evaluarse solo en TG_OP = \'INSERT\'');
assert.ok(/REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.check_sale_price\(\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i.test(sql), '078 debe revocar ejecución pública del trigger');

for (const code of ['precio_invalido', 'tasa_bcv_invalida', 'tasa_bcv_desfasada', 'fecha_desfasada']) {
    assert.ok(sql.includes(`'${code}'`), `078 debe emitir el motivo ${code}`);
}

const ui = fs.readFileSync(path.join(__dirname, '../js/ui/estadisticas.js'), 'utf8');
const expectedReasons = [
    'precio_distinto',
    'combo_precio',
    'consumo_personal_precio',
    'delivery_fuera_de_rango',
    'extra_fuera_de_rango',
    'descuento_fuera_de_rango',
    'producto_desconocido',
    'precio_invalido',
    'tasa_bcv_invalida',
    'tasa_bcv_desfasada',
    'fecha_desfasada'
];
for (const code of expectedReasons) {
    assert.ok(new RegExp(`\\b${code}\\s*:`).test(ui), `SALE_PRICE_ALERT_REASONS debe incluir etiqueta para ${code}`);
}

const statusApi = fs.readFileSync(path.join(__dirname, '../api/system-status.js'), 'utf8');
assert.ok(
    statusApi.includes('sale_price_alerts?select=sale_uuid&reviewed_at=is.null'),
    'api/system-status.js debe consultar sale_price_alerts por sale_uuid y reviewed_at=is.null'
);
assert.ok(
    !statusApi.includes('sale_price_alerts?select=id'),
    'api/system-status.js no debe pedir la columna inexistente id en sale_price_alerts'
);

console.log('sale-audit-hardening.test.js: OK');

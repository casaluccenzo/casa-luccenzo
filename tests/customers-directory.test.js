// Directorio unificado de clientes (migración 073): compatibilidad con la RPC
// cl_customer_directory() y fusión sin duplicados con ventas locales del día.
const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');

const ClientesFrecuentes = require('../js/clientes-frecuentes');

(async () => {
    // 1. entriesFrom + buildDirectory usando registros de public.customers (cl_customer_directory)
    const remoteCustomers = [
        {
            id: 'cust-1',
            name: 'Gina España',
            document: 'V20172306',
            phone: '04121234567',
            email: 'gina@example.com',
            address: 'El Tigre',
            visits: 9,
            last_ts: '2026-12-18T15:00:00.000Z'
        },
        {
            id: 'cust-2',
            name: 'Inversiones Norte',
            document: 'J413022826',
            phone: '',
            visits: 3,
            last_ts: '2026-12-10T10:00:00.000Z'
        }
    ];
    const localSales = [
        { name: 'Pastel [Gina España - V-20172306] (Pagado - Pago Móvil)', timestamp: '2026-12-19T12:00:00.000Z' },
        { name: 'Malta [Carlos Pérez - V-15555666] (Pagado - Efectivo $)', timestamp: '2026-12-19T12:10:00.000Z' }
    ];

    const entries = ClientesFrecuentes.entriesFrom([], localSales, remoteCustomers);
    const dir = ClientesFrecuentes.buildDirectory(entries);

    assert.strictEqual(dir.length, 3, 'Debe fusionar Gina sin duplicarla y añadir a Carlos');
    assert.strictEqual(dir[0].name, 'Gina España', 'Ordenado por mayor cantidad de visitas');
    assert.strictEqual(dir[0].rif, 'V-20172306', 'Debe normalizar documento sin guión a V-20172306');
    assert.strictEqual(dir[0].visits, 9, 'Debe conservar el conteo real de visitas del servidor');
    assert.strictEqual(dir[0].phone, '04121234567', 'Debe preservar phone de public.customers');
    assert.strictEqual(dir[0].customerId, 'cust-1', 'Debe preservar customerId');
    assert.strictEqual(dir[1].rif, 'J-413022826');
    assert.strictEqual(dir[2].name, 'Carlos Pérez');

    // 2. ClientesFrecuentes.load usa remote.customers cuando fetchKnownClients lo entrega
    const prevSM = globalThis.SupabaseManager;
    const prevLS = globalThis.localStorage;
    const mem = {};
    globalThis.localStorage = {
        getItem: k => (k in mem ? mem[k] : null),
        setItem: (k, v) => { mem[k] = String(v); }
    };
    globalThis.SupabaseManager = {
        isConfigured: () => true,
        fetchKnownClients: async () => ({ customers: remoteCustomers, invoices: [], sales: [] })
    };
    try {
        const loaded = await ClientesFrecuentes.load(localSales);
        assert.strictEqual(loaded.length, 3);
        assert.strictEqual(loaded[0].customerId, 'cust-1');
    } finally {
        globalThis.SupabaseManager = prevSM;
        globalThis.localStorage = prevLS;
    }

    // 3. Verificación estática de migración 073_customers_directory_and_links.sql
    const migPath = path.join(__dirname, '..', 'supabase/migrations/073_customers_directory_and_links.sql');
    assert.ok(fs.existsSync(migPath), 'Debe existir supabase/migrations/073_customers_directory_and_links.sql');
    const mig = fs.readFileSync(migPath, 'utf8');
    assert.ok(mig.includes('EXCEPTION WHEN OTHERS'), '073 debe atrapar errores en sync_invoice_customer');
    assert.ok(mig.includes("SET search_path = ''"), '073 debe usar search_path vacío');
    assert.ok(mig.includes('cl_customer_directory'), '073 debe definir RPC cl_customer_directory');
    assert.ok(mig.includes('trg_invoices_sync_customer'), '073 debe crear trigger trg_invoices_sync_customer');
    assert.ok(mig.includes('idx_invoices_location_customer'), '073 debe crear idx_invoices_location_customer');
    assert.ok(mig.includes('idx_sales_location_customer'), '073 debe crear idx_sales_location_customer');

    // 4. Exportación CSV de clientes (BOM UTF-8, escape de comillas y protección contra inyección de fórmulas)
    assert.strictEqual(ClientesFrecuentes.formatCsvCell('Gina "España"'), '"Gina ""España"""');
    assert.strictEqual(ClientesFrecuentes.formatCsvCell('=SUM(A1:A2)'), '"\'=SUM(A1:A2)"');
    assert.strictEqual(ClientesFrecuentes.formatCsvCell('+584121234567'), '"\'+584121234567"');
    assert.strictEqual(ClientesFrecuentes.formatCsvCell('-100'), '"\'-100"');
    assert.strictEqual(ClientesFrecuentes.formatCsvCell('@cmd'), '"\'@cmd"');
    assert.strictEqual(ClientesFrecuentes.formatCsvCell(null), '""');

    const csv = ClientesFrecuentes.buildCustomersCsv([
        {
            name: 'Gina España',
            rif: 'V-20172306',
            phone: '+584121234567',
            email: 'gina@example.com',
            address: 'El Tigre, Anzoátegui',
            visits: 9,
            lastTs: '2026-12-18T15:00:00.000Z'
        },
        {
            name: '=HYPERLINK("http://x")',
            document: 'J-413022826',
            visits: 0,
            last_ts: '2026-12-10T10:00:00.000Z'
        }
    ]);
    assert.ok(csv.startsWith('\uFEFF'), 'CSV debe iniciar con BOM UTF-8 para Excel');
    const lines = csv.slice(1).split('\r\n');
    assert.strictEqual(lines.length, 3, 'CSV debe tener cabecera + 2 filas');
    assert.strictEqual(lines[0], '"Nombre","Cédula/RIF","Teléfono","Correo","Dirección","Visitas","Última Visita"');
    assert.strictEqual(lines[1], '"Gina España","V-20172306","\'+584121234567","gina@example.com","El Tigre, Anzoátegui","9","2026-12-18"');
    assert.ok(lines[2].startsWith('"\'=HYPERLINK(""http://x"")","J-413022826"'), 'Debe neutralizar fórmulas y usar fallback document');
    assert.ok(lines[2].endsWith('"1","2026-12-10"'));

    // 5. Cableado en panel admin y sincronización de ?tab= en /admin
    const adminHtml = fs.readFileSync(path.join(__dirname, '..', 'sistema/partials/admin-dashboard.html'), 'utf8');
    assert.ok(adminHtml.includes('id="btn-export-customers-csv"'), 'admin-dashboard.html debe incluir #btn-export-customers-csv');
    const adminJs = fs.readFileSync(path.join(__dirname, '..', 'js/app/admin.js'), 'utf8');
    assert.ok(adminJs.includes("getElementById('btn-export-customers-csv')"), 'admin.js debe escuchar #btn-export-customers-csv');
    assert.ok(adminJs.includes('buildCustomersCsv'), 'admin.js debe usar ClientesFrecuentes.buildCustomersCsv');
    assert.ok(adminJs.includes('function syncAdminTabUrl('), 'admin.js debe sincronizar ?tab= al cambiar de pestaña');
    assert.ok(adminJs.includes('replaceState'), 'admin.js debe usar history.replaceState');
    const wifiJs = fs.readFileSync(path.join(__dirname, '..', 'js/wifi.js'), 'utf8');
    assert.ok(wifiJs.includes('/^[=+\\-@\\t\\r]/'), 'wifi.js exportCsv debe neutralizar fórmulas CSV');

    console.log('customers-directory.test.js: OK');
})().catch(e => {
    console.error(e);
    process.exit(1);
});

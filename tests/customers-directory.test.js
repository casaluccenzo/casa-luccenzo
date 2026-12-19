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

    console.log('customers-directory.test.js: OK');
})().catch(e => {
    console.error(e);
    process.exit(1);
});

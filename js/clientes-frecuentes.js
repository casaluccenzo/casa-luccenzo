// @ts-check
// Clientes frecuentes: al cobrar, la caja puede buscar a un cliente que ya
// compró antes (por nombre o cédula) y llenar su nombre y cédula con un toque.
// La lista sale de los datos que la caja ya guardó: las facturas con cédula
// real y las cuentas que llevan "[Nombre - V-123]". Solo lee; no guarda nada
// nuevo en la base. Sin dependencias, para poder probarlo en Node.
(function (root) {
    const CACHE_KEY = 'casa_lucenzo_clientes_frecuentes';
    const CACHE_AT_KEY = 'casa_lucenzo_clientes_frecuentes_at';
    const FRESH_MS = 10 * 60 * 1000;

    /** Quita acentos y pasa a minúsculas, para buscar sin importar cómo se escribió. */
    function fold(text) {
        return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
    }

    /**
     * Clave de la cédula/RIF para no repetir al mismo cliente: letra + solo dígitos
     * ("V- 20.172.306" y "V-20172306" son la misma). null si no sirve (vacía o
     * puros ceros, como el V-00000000 de Consumidor final).
     */
    function rifKey(rif) {
        const text = String(rif || '').trim().toUpperCase();
        const m = text.match(/^([VJEGP])\s*-?\s*([\d.\-\s]+)$/);
        if (!m) return null;
        const digits = m[2].replace(/\D/g, '');
        if (!digits || /^0+$/.test(digits) || digits.length < 5) return null;
        return `${m[1]}${digits}`;
    }

    /** La cédula/RIF escrita de forma pareja: "V-20172306", "J-41302282-6" se deja como J-413022826. */
    function prettyRif(rif) {
        const key = rifKey(rif);
        return key ? `${key[0]}-${key.slice(1)}` : '';
    }

    /** Nombres que no identifican a nadie (no se sugieren como nombre del cliente). */
    function isGenericName(name) {
        const n = fold(name);
        return !n || n === 'consumidor final' || n === 'cliente' || /^cliente\s*#?\s*\d*$/.test(n);
    }

    /**
     * Saca el cliente del nombre de una venta: "Pollo [Gina España - V-20172306] (Pagado - Pago Móvil)"
     * → { name: 'Gina España', rif: 'V-20172306' }. null si la venta no trae cédula.
     */
    function parseSaleClient(saleName) {
        const m = String(saleName || '').match(/\[([^\]]*?)\s+-\s+([VJEGP]\s*-\s*[\d.\-\s]+?)\s*\]/i);
        if (!m) return null;
        return { name: m[1].trim(), rif: m[2].trim() };
    }

    /**
     * Arma la lista sin repetidos. `entries`: [{ name, rif, ts }] (de facturas y ventas).
     * Una entrada por cédula, con el nombre más reciente que no sea genérico,
     * cuántas veces vino (cuentas distintas) y la última visita. Ordenada por
     * los que más vienen.
     */
    function buildDirectory(entries) {
        const byKey = new Map();
        (entries || []).forEach(e => {
            const key = rifKey(e && e.rif);
            if (!key) return;
            const ts = String(e.ts || '');
            let c = byKey.get(key);
            if (!c) {
                c = {
                    key, rif: prettyRif(e.rif), name: '', nameTs: '',
                    visits: new Set(), explicitVisits: 0, lastTs: '',
                    phone: '', email: '', address: '', customerId: null
                };
                byKey.set(key, c);
            }
            if (Number(e.visits) > 0) {
                c.explicitVisits = Math.max(c.explicitVisits, Number(e.visits));
            } else if (ts) {
                c.visits.add(ts.slice(0, 19));
            }
            if (ts > c.lastTs) c.lastTs = ts;
            const name = String(e.name || '').replace(/\s+/g, ' ').trim();
            if (name && !isGenericName(name) && (!c.name || ts >= c.nameTs)) { c.name = name; c.nameTs = ts; }
            if (e.phone && !c.phone) c.phone = String(e.phone);
            if (e.email && !c.email) c.email = String(e.email);
            if (e.address && !c.address) c.address = String(e.address);
            if (e.customerId && !c.customerId) c.customerId = e.customerId;
        });
        return [...byKey.values()]
            .filter(c => c.name)
            .map(c => {
                const base = {
                    name: c.name,
                    rif: c.rif,
                    visits: Math.max(1, c.explicitVisits, c.visits.size),
                    lastTs: c.lastTs
                };
                if (c.phone) base.phone = c.phone;
                if (c.email) base.email = c.email;
                if (c.address) base.address = c.address;
                if (c.customerId) base.customerId = c.customerId;
                return base;
            })
            .sort((a, b) => (b.visits - a.visits) || (b.lastTs > a.lastTs ? 1 : b.lastTs < a.lastTs ? -1 : 0));
    }

    /** Busca por nombre (sin acentos, cualquier palabra) o por números de la cédula. */
    function search(directory, query, limit = 8) {
        const q = fold(query);
        const list = directory || [];
        if (!q) return list.slice(0, limit);
        const digits = q.replace(/\D/g, '');
        const words = q.split(/\s+/).filter(Boolean);
        return list.filter(c => {
            if (digits.length >= 3 && c.rif.replace(/\D/g, '').includes(digits)) return true;
            const name = fold(c.name);
            return words.every(w => name.includes(w));
        }).slice(0, limit);
    }

    /** Entradas a partir de facturas ({client_name, client_rif, sale_timestamp}), ventas ({name, timestamp}) y directorio `customers`. */
    function entriesFrom(invoices, sales, customers) {
        const out = [];
        (customers || []).forEach(c => {
            if (!c) return;
            out.push({
                name: c.name,
                rif: c.document || c.rif,
                ts: c.last_ts || c.created_at || '',
                visits: Number(c.visits) || 1,
                phone: c.phone || '',
                email: c.email || '',
                address: c.address || '',
                customerId: c.id || null
            });
        });
        (invoices || []).forEach(inv => out.push({ name: inv.client_name, rif: inv.client_rif, ts: inv.sale_timestamp }));
        (sales || []).forEach(s => {
            const c = parseSaleClient(s.name);
            if (c) out.push({ name: c.name, rif: c.rif, ts: s.timestamp });
        });
        return out;
    }

    function readCache() {
        try {
            const raw = root.localStorage && root.localStorage.getItem(CACHE_KEY);
            const list = raw ? JSON.parse(raw) : null;
            return Array.isArray(list) ? list : [];
        } catch (e) { return []; }
    }

    function writeCache(list) {
        try {
            if (root.localStorage) {
                root.localStorage.setItem(CACHE_KEY, JSON.stringify(list));
                root.localStorage.setItem(CACHE_AT_KEY, String(Date.now()));
            }
        } catch (e) { /* sin espacio: no pasa nada */ }
    }

    function cacheAgeMs() {
        try {
            const at = Number(root.localStorage && root.localStorage.getItem(CACHE_AT_KEY));
            return at > 0 ? Date.now() - at : Infinity;
        } catch (e) { return Infinity; }
    }

    function fromCache(local) {
        const cached = readCache().filter(c => c && rifKey(c.rif) && c.name);
        const known = new Set(cached.map(c => rifKey(c.rif)));
        const extra = buildDirectory(local).filter(c => !known.has(rifKey(c.rif)));
        return [...cached, ...extra];
    }

    /**
     * La lista para la caja: lo que diga la base (si hay conexión) más las
     * cuentas de hoy que están en memoria. Si no hay internet, la última lista
     * guardada en este equipo.
     */
    async function load(localSales) {
        const local = entriesFrom([], localSales || []);
        // Velocidad (2026-12-09): desde el modo simple esta ventana sale en
        // CADA cobro, y bajar todas las facturas + buscar en todas las ventas
        // tarda (la consulta más pesada del día en la base). Si la lista
        // guardada tiene menos de FRESH_MS se usa tal cual (más los clientes
        // de hoy que estén en memoria) y no se pregunta al servidor.
        if (cacheAgeMs() < FRESH_MS && readCache().length > 0) {
            return fromCache(local);
        }
        let remote = null;
        const sm = root.SupabaseManager;
        if (sm && sm.isConfigured && sm.isConfigured() && sm.fetchKnownClients) {
            remote = await sm.fetchKnownClients();
        }
        if (remote) {
            const list = buildDirectory([...entriesFrom(remote.invoices, remote.sales, remote.customers), ...local]);
            writeCache(list);
            return list;
        }
        // Sin conexión: la lista guardada, más los de hoy que no estén en ella.
        return fromCache(local);
    }

    /**
     * Formatea una celda CSV compatible con Excel y segura frente a inyección de
     * fórmulas (`=`, `+`, `-`, `@`, `\t`, `\r`).
     * @param {unknown} value
     * @returns {string}
     */
    function formatCsvCell(value) {
        let s = value == null ? '' : String(value);
        if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
        return `"${s.replace(/"/g, '""')}"`;
    }

    /**
     * Genera un CSV UTF-8 (con BOM para Excel) del directorio de clientes.
     * @param {Array<Record<string, any>>} directory
     * @returns {string}
     */
    function buildCustomersCsv(directory) {
        const headers = ['Nombre', 'Cédula/RIF', 'Teléfono', 'Correo', 'Dirección', 'Visitas', 'Última Visita'];
        const rows = (directory || []).map(c => [
            c.name || '',
            c.rif || c.document || '',
            c.phone || '',
            c.email || '',
            c.address || '',
            Number(c.visits) > 0 ? Number(c.visits) : 1,
            String(c.lastTs || c.last_ts || '').slice(0, 10)
        ]);
        return '\uFEFF' + [headers, ...rows].map(r => r.map(formatCsvCell).join(',')).join('\r\n');
    }

    root.ClientesFrecuentes = { fold, rifKey, prettyRif, isGenericName, parseSaleClient, buildDirectory, search, entriesFrom, load, formatCsvCell, buildCustomersCsv, CACHE_KEY };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.ClientesFrecuentes;
})(typeof window !== 'undefined' ? window : globalThis);

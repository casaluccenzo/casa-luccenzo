// Service Worker for offline operations -- scoped to /sistema/ (the internal
// POS tool), registered from js/app/init.js. The public landing page at / is a
// plain static page and isn't part of this PWA/offline experience.
// Must match the ?v= query string used by sistema/index.html. The cache is keyed
// by the full request URL, so precaching '/js/app/estado.js' while the page asks for
// '/js/app/estado.js?v=NNN' (mismatched) would store two unrelated entries and never serve the
// precached one. Bump both together on every release.
const APP_VERSION = '__APP_VERSION__';
const CACHE_NAME = `casa-lucenzo-v${APP_VERSION}`;

// Every script sistema/index.html loads, in the same order, with the same ?v=.
const SCRIPTS = [
  'server-clock.js',
  'temas.js',
  'intl-cache.js',
  'ui/shared.js',
  'storage.js',
  'supabase.js',
  'auth.js',
  'sales.js',
  'analytics.js',
  'inventory.js',
  'recipes.js',
  'audio.js',
  'share.js',
  'agent.js',
  'combos.js',
  'invoice.js',
  'delivery-note.js',
  'clientes-frecuentes.js',
  'supervisor.js',
  'ui/navegacion.js',
  'ui/caja.js',
  'ui/cocina.js',
  'ui/finanzas.js',
  'ui/fiados-pedidos.js',
  'ui/cierre.js',
  'ui/ajustes.js',
  'ui/resumen.js',
  'ui/carrito.js',
  'ui/mesas-clientes.js',
  'ui/historial.js',
  'ui/cobro-facturas.js',
  'ui/notas-entrega.js',
  'ui/sistema.js',
  'ui/estadisticas.js',
  'ui/reportes-pdf.js',
  'ui/costos-usuarios.js',
  'ui/centro-control.js',
  'ui/ui-manager.js',
  'wifi.js',
  'app/estado.js',
  'app/carrito.js',
  'app/ventas.js',
  'app/inventario.js',
  'app/finanzas.js',
  'app/fiados-pedidos.js',
  'app/cierre.js',
  'app/productos.js',
  'app/datos.js',
  'app/sesion.js',
  'app/bcv.js',
  'app/init.js',
  'app/admin.js',
  'desktop.js',
  'el-puno.js' // EL PUÑO: página oculta /el-puno/, aparte del sistema normal
].map(file => `/js/${file}?v=${APP_VERSION}`);

const ASSETS_TO_CACHE = [
  '/sistema/',
  '/sistema/index.html',
  '/manifest.json',
  // main.css y los tres que importa van con ?v= (css/main.css), así una
  // versión nueva nunca mezcla JS nuevo con CSS viejo.
  `/css/main.css?v=${APP_VERSION}`,
  `/css/variables.css?v=${APP_VERSION}`,
  `/css/layout.css?v=${APP_VERSION}`,
  `/css/components.css?v=${APP_VERSION}`,
  ...SCRIPTS,
  '/img/logo-192.png',
  '/img/logo-512.png',
  `/img/logo-512.png?v=${APP_VERSION}`,
  '/img/logo-factura.png'
];

// Install Event - cache assets
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => {
        console.log('Caching offline assets');
        return cache.addAll(ASSETS_TO_CACHE);
      })
      .then(() => self.skipWaiting())
  );
});

// Activate Event - clean old caches
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(cacheNames => {
      const cleanupPromises = cacheNames
        .filter(name => name !== CACHE_NAME)
        .map(name => {
          console.log('Clearing old cache:', name);
          return caches.delete(name);
        });
      return Promise.all(cleanupPromises);
    }).then(() => self.clients.claim())
  );
});

// Fetch Event - Stale-While-Revalidate caching strategy
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  if (event.request.url.includes('supabase.co')) return;
  // /api/ nunca desde caché (p. ej. /api/hora debe ser la hora real).
  if (/^https?:\/\/[^/]+\/api\//.test(event.request.url)) return;
  // Las tasas BCV siempre deben consultarse frescas en la red.
  if (event.request.url.includes('rates.dolarvzla.com') || event.request.url.includes('ve.dolarapi.com')) return;

  event.respondWith(
    caches.match(event.request)
      .then(cachedResponse => {
        if (cachedResponse) {
          // Velocidad (2026-12-09): los archivos con ?v=<versión> nunca
          // cambian dentro de una versión (una versión nueva trae otra URL y
          // otro sw.js). Antes, cada vez que se abría el sistema se volvían a
          // pedir los ~60 archivos por detrás, compitiendo con las consultas
          // a la base justo al arrancar (con datos móviles se nota).
          if (event.request.url.includes(`v=${APP_VERSION}`)) {
            return cachedResponse;
          }
          // background fetch to update the cache (stale-while-revalidate)
          fetch(event.request)
            .then(networkResponse => {
              if (networkResponse.status === 200) {
                caches.open(CACHE_NAME).then(cache => {
                  cache.put(event.request, networkResponse.clone());
                });
              }
            })
            .catch(() => {});
          return cachedResponse;
        }

        // Cache miss: request from network
        return fetch(event.request)
          .then(networkResponse => {
            if (networkResponse.status === 200) {
              const responseClone = networkResponse.clone();
              caches.open(CACHE_NAME).then(cache => {
                cache.put(event.request, responseClone);
              });
            }
            return networkResponse;
          })
          .catch(() => {
            // Offline fallback for navigation requests
            if (event.request.mode === 'navigate') {
              return caches.match('/sistema/index.html');
            }
            return self.Response.error();
          });
      })
  );
});

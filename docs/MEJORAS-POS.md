# Hoja de ruta de mejoras del POS

Origen: comparación con PosVen (posven.io) del 18/11/2026 y revisión del código en v1.0.51 (actualizado a v1.0.113).
Regla: todo se prueba primero en el proyecto Supabase `casa-lucenzo-dev` antes de producción.

## Lo que ya tenemos (no hace falta copiarlo de PosVen)

- Lectura y escritura directa en Supabase (PowerSync fue retirado en v1.0.65) con cola local de ventas pendientes si falla la red (`v1.0.68`).
- Facturas con numeración en el servidor (RPC `issue_invoice`, `void_invoice`, `renumber_invoice`…) y notas de entrega (`v1.0.67`).
- Recetas (`js/recipes.js`) con descuento de ingredientes al despachar tanda desde Cocina (`062_despacho_receta.sql`), primer pesaje (`069_ingredient_first_count.sql`) y aviso de recetas faltantes (`v1.0.102`).
- Combos, clientes frecuentes, supervisor, tabla `customers` para créditos (`068_customer_credit.sql`).
- Registro de pagos y referencia de Pago Móvil con cuadre en cierre (`065_payment_review.sql`, `066_optional_mobile_reference.sql`, `067_optional_tenders.sql`).
- Productos ocultables (`057_products_hidden.sql`) y margen bruto visible al crear/editar (`v1.0.101`).
- Tasa BCV automática (`js/app/bcv.js`) con historial, cierres y reportes diarios en PDF (crons de Vercel) y avisos por Telegram (`#112`).
- App de escritorio (Electron, `desktop/`) y Android (`android/`).
- CI con ESLint, tests, build y `npm audit`; workflow de respaldo (`backup.yml`).
- 65+ migraciones SQL versionadas, RLS en todas las tablas y alertas de precios en servidor (`050_sale_price_checks.sql`).
- `js/app.js` y `js/ui.js` ya separados por módulos en `js/app/*.js` y `js/ui/*.js`.
- Minificación de CSS en build (`scripts/minify-css.js`) y vista independiente `/centro-control` (`v1.0.108`).
- Limpieza de scripts obsoletos en `tools/` y módulos JS sin uso (`exchange-rate.js`, `export.js`, `pin-management.js`).

## Mejoras de datos (por prioridad)

1. **Ventas por ticket (`public.orders`).** Implementada en `074_orders_tickets.sql` (aplicada en producción con **1.818 tickets** y **7.903/7.903** ventas enlazadas). Incluye triggers a prueba de fallos, RLS multi-sede y RPC `cl_orders_summary(p_from, p_to)`. En `v1.0.118` se integró el ticket promedio, el desglose por método de pago por ticket, el desplegable de últimos tickets en Análisis de Ventas y el contador/promedio diario de tickets en Centro de Control.
2. **Columna `payment_method` dedicada en `sales`.** El registro de referencias y el cuadre en el cierre ya están implementados (`065`–`067`). La migración `072_sales_payment_method.sql` ya está aplicada en producción y dev, y cableada en caja, cola offline y reportes PDF.
3. **Tabla `customers` unificada.** Enlazada a créditos (`068_customer_credit.sql`), facturas y ventas (`073_customers_directory_and_links.sql`, aplicada en producción) con trigger automático en facturas y RPC rápida `cl_customer_directory()`. Desde `v1.0.137` se puede descargar como CSV compatible con Excel desde **Análisis de Ventas → Clientes CSV**.
4. **Recetas por venta directa (opcional).** Hoy ya descuentan `ingredients` al despachar tanda desde Cocina (`062_despacho_receta.sql`). La migración `079_direct_sale_recipes.sql` (opt-in por producto con `deduct_recipe_on_sale = false` por defecto, tablas `product_recipes` y `sale_recipe_deductions`, reversión al anular y trigger a prueba de fallos) ya fue **probada y validada en `casa-lucenzo-dev`** (`TEST_079_OK`, `v1.0.140`). Pendiente de aprobación de Gustavo para aplicarla en producción.
5. **Ficha de producto:** ocultar/publicar y margen visible (`v1.0.101`), **SKU / código de barras**, **foto** y **Exento de IVA** (`v1.0.120`, migración `075` en producción), y **categorías editables como tabla** (`v1.0.123`, migración `077` aplicada en producción).
6. **Descuentos/promociones** con registro propio (quién, cuánto, cuándo). Implementado en `v1.0.122` (`076_discounts_audit.sql`, aplicada en producción): tabla `public.sale_discounts`, botón **Descuento / Cortesía** en caja, categoría propia en cierre y bloque auditable en Análisis de Ventas.
7. **Catálogo digital público** desde los productos publicados en `pedido.html` y WhatsApp (desde `v1.0.120` muestra fotos reales cuando el producto tiene `image_url`, con fallback al ícono).
8. ~~Detalles: tasa EUR además de USD, buscador de menú (Ctrl+K), aviso claro cuando el rol no tiene acceso.~~ — Implementado en `v1.0.119` (tasa EUR BCV oficial en cabecera/conversor/tabla rápida, paleta rápida `Ctrl+K` con salto a vistas/pestañas y productos, y `checkViewAccess` con avisos claros por rol).
9. ~~`expenses` y `replenishments` vacías~~ — ya están activamente integradas (P&L/Rentabilidad, `fixed_expenses`, `insumo_purchases`, despachos con receta y mermas).

## Mejoras de código

1. **Migrar `js/app/*.js` y `js/ui/*.js` a módulos ES (`import`/`export`)** (ya fueron partidos por pantalla, falta sacarlos del ámbito global compartido).
2. **Bundler y minificación:** CSS y JS ya se minifican y empaquetan con hash por contenido en `scripts/build.js` (`scripts/bundle-assets.js`, `v1.0.130`): `/sistema/` pasó de **56 requests locales (4 CSS en 2 cascadas + 52 JS) a 3 requests** (`main.<hash>.css`, `server-clock.js`, `pos.bundle.<hash>.js`), precache del Service Worker de ~62 a 10 entradas y `Cache-Control: immutable` en Vercel. CDNs con SRI SHA-384 en el 100% de las páginas (`sistema/`, `centro-control`, `index.html`, `pedido.html`, `factura/index.html`, `v1.0.139`). Pendiente futuro: migración gradual a ES modules/Vite.
3. **Reforzar validación de ventas en el servidor:** migración `078_sale_audit_hardening.sql` (aplicada en `casa-lucenzo-dev` y **producción**) amplía `check_sale_price()` sin bloquear ventas (`precio_invalido`, `tasa_bcv_invalida`, `tasa_bcv_desfasada` ±15%, `fecha_desfasada` en `INSERT`) + índice parcial de pendientes + fix de columna `sale_uuid` en `api/system-status.js` (`v1.0.128`).
4. **Componentes gradualmente** (Vue 3, como PosVen, o React), empezando por la pantalla de caja, una vez hechos 1 y 2.
5. **TypeScript o JSDoc con `// @ts-check`:** activo en CI (`jsconfig.json`, `npm run typecheck`) cubriendo **85 módulos (100% del código JS del repo: `api/`, `lib/`, `scripts/*.js`, `js/*.js`, `js/ui/` y `js/app/`, incl. `js/el-puno.js`, `api/historial-socios.js` y `lib/historial-socios.js`)**. Verificación automática de build (`npm run verify:build`) y smoke test en vivo (`npm run smoke`) integrados en `v1.0.134`.
6. **Separar caja y panel de administración:** `/centro-control` ya es vista independiente (`v1.0.108`), el panel admin fue extraído a `sistema/partials/admin-dashboard.html` (`sistema/index.html` bajó ~42% de 1.969 a 1.135 líneas) y cuenta con ruta dedicada `/admin` con soporte de deep-link `?tab=...` (`v1.0.129`) sincronizado al cambiar de pestaña (`v1.0.137`).
7. **Repositorio público:** valorar pasarlo a privado (`tools/` ya fue eliminado). La anon key es pública por diseño, pero el esquema y la lógica de negocio quedan a la vista de cualquiera.

Orden sugerido: código 1–3 y datos 1–3 primero; luego componentes junto con el rediseño de la caja.

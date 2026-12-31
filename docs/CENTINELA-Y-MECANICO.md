# Centinela 24/7 + Mecánico Diario

Protocolo compartido para **Antigravity**, **Claude** y **Astra** sobre la vigilancia y auto-reparación segura de Casa Lucenzo y El Puño.

## 1. Arquitectura en 2 capas

1. **Capa 1 — Centinela 24/7 (nube, 0 tokens de IA):**
   - Endpoint: `api/watchdog.js` (lógica pura en `lib/watchdog.js`, pruebas en `tests/watchdog.test.js`).
   - Disparador: `.github/workflows/centinela.yml` cada 30 min (solo avisa a Telegram por incidencias urgentes: caídas, Supabase, alertas de precio, Telegram o respaldo; los avisos de stock negativo se envían en el pulso diario para evitar spam) y todos los días a las **8:00 a.m. Caracas** (`12:00 UTC`) con `?report=always` para enviar el pulso matutino.
   - Vigila: `/sistema/`, `/pedido.html`, `/api/hora`, `/el-puno/` (`EL_PUNO_MODE`), Supabase (latencia, `sale_price_alerts` sin revisar, productos e insumos en negativo), webhook de Telegram y último respaldo diario (`backup.yml`).
   - Auth: `Authorization: Bearer <WATCHDOG_SECRET>` (también acepta `CRON_SECRET`).

   - **Alerta de ventas** (`lib/sales-alert-handler.js`, atendida por `api/watchdog.js` porque Vercel Hobby admite 12 funciones; reglas en `lib/sales-alert.js`, pruebas en `tests/sales-alert.test.js`): crons de Vercel, uno por hora de 8 am a 1 pm y de 6 pm a 10 pm (Caracas; Vercel Hobby puede dispararlos en cualquier minuto de esa hora). Avisa por Telegram si los pasteles marcados (`stock_movements`) no cuadran con los vendidos (`sales`) por más de 45 min o al revisar el día anterior, si la caja que vendió hoy pierde la conexión sin cerrar sesión, o si está conectada y no llegan ventas. Cada aviso sale una vez y queda en `activity_logs` ("Alerta de ventas"). No detecta pasteles entregados sin marcar, ni bebidas ni extras, ni una caja que nunca se conectó ese día. Con `?check=ventas&notify=false` revisa sin avisar.

2. **Capa 2 — Mecánico Diario (agente IA, con freno de seguridad):**
   - Revisa: estado de `git`, PRs abiertos (`gh pr list`), últimas corridas de `centinela.yml` y `backup.yml` (`gh run list`), salud en vivo (`npm run smoke`), `npm test` y `npx eslint .`.
   - Si detecta un fallo real o toma una mejora segura de la cola prioritaria:
     1. Crea rama nueva desde `origin/main`.
     2. Implementa el arreglo o mejora con prueba de regresión.
     3. Verifica `npm run typecheck`, `npx eslint .`, `npm test`, `npm run build` y `npm run verify:build`.
     4. Abre un **Pull Request** con vista previa de Vercel.
     5. Resume de forma concisa en español para que Gustavo apruebe.

## 2. Reglas de oro inviolables

- **Nunca hacer merge automático a `main` sin aprobación de Gustavo.**
- **Nunca aplicar migraciones SQL en producción** sin aprobación explícita (primero `casa-lucenzo-dev`).
- **Nunca commitear secretos**, tokens, `.env` ni datos de clientes (el repo es público).
- **Nunca tocar reglas de precios/combos sin actualizar migraciones y tests.**

## 3. Cola priorizada de mejoras seguras (sin migración SQL)

Cuando el Centinela esté 100% en verde, el Mecánico puede tomar **una** tarea por corrida:

1. **Lista de compras automática de insumos:** vista/botón que resume `ingredients` con stock bajo/mínimo, costo estimado en `$` y Bs, y texto listo para copiar a WhatsApp (más comando `/compras` en Telegram).
2. **Reactivación de clientes frecuentes por WhatsApp:** sobre el directorio `customers`, listar clientes con +15/+30 días sin comprar y botón de 1 clic para mensaje personalizado.
3. **Modo escáner de código de barras / SKU en Caja:** al escribir SKU + `Enter` en el buscador de Caja, agregar al carrito directo y limpiar el campo.

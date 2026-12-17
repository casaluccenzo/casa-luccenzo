# Ventas simultáneas en el POS

Rama de trabajo: `feature/ventas-simultaneas`. No publicar ni fusionar a main sin autorización.

## Uso

- En Local, pulsar **Nueva venta** para empezar otro pedido sin cobrar el actual.
- Cada pestaña muestra la identificación, cantidad y total en bolívares.
- **Nombre** permite poner una referencia propia; el nombre se propone al cobrar.
- **Cobrar** o **Abrir cuenta (paga después)** actúa solo sobre la pestaña seleccionada.
- **Cancelar** pide confirmación y devuelve solo las unidades de ese pedido.
- El cierre de jornada se bloquea si quedan borradores con productos o una corrección en curso, o movimientos de stock sin sincronizar. Las cuentas ya registradas sin pago generan una confirmación adicional.

## Persistencia e inventario

Los borradores se conservan en `localStorage` en el navegador de la caja. Se recuperan tras recargar, incluido el carrito único de versiones anteriores; el stock no se vuelve a descontar al restaurar, seleccionar o cobrar. Los movimientos de reserva y devolución usan el esquema existente de Supabase (`stock_movements`) y su trigger. Se guardan junto a los borradores antes de transmitirlos, con un id estable para reintentar sin duplicar una reserva. La cola se reintenta al reconectar y cada 15 segundos mientras haya movimientos pendientes.

No se introduce una tabla nueva ni se cambia el esquema de producción. Los borradores son de una sola caja/navegador, no se comparten entre dispositivos ni se recuperan si se borra el almacenamiento del sitio. No hay bloqueo de inventario distribuido entre cajas: se conserva la política actual de permitir stock negativo por diferencias físicas cuando no hay otras cuentas del dispositivo reservando el producto. Las reservas de este dispositivo sí impiden asignar más unidades a otro borrador si ya no quedan disponibles. En caso de operar sin conexión, otras cajas solo conocerán el descuento cuando se sincronice.

El despliegue automático de **esta rama** está deshabilitado en `vercel.json`; no afecta a main. Antes de publicar, decidir si se conserva esa regla y subir la versión por el flujo habitual de lanzamiento.

## Verificación

- `npm test`, `npm run lint`, `npm run build`.
- `node tests/open-sales.test.js` prueba dos ventas, nombres, cantidad, stock, cancelación, cobro, recarga, movimientos pendientes e idempotencia de reintentos.
- `supabase/tests/open-sales-stock.sql` comprueba el trigger real y `ON CONFLICT DO NOTHING` en **casa-lucenzo-dev**. La prueba revierte todos sus datos ficticios.
- Prueba manual del POS local: `npm run dev` y `/sistema/?test=true` para no conectar con producción.
- El cobro se verifica en modo de pruebas local; la emisión fiscal/impresión y el pago real requieren validación del negocio antes de publicar.

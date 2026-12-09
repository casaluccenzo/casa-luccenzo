-- 058: índice para leer la actividad reciente sin recorrer toda la tabla.
--
-- Velocidad (2026-12-09): el Resumen del admin pide las últimas 50 filas de
-- activity_logs ordenadas por fecha (fetchActivityLogs). Sin índice en
-- "timestamp", Postgres recorre y ordena las ~6.000 filas cada vez: era la
-- tabla con más lecturas completas de la base (27 millones de filas leídas).
-- Solo agrega un índice; no cambia datos. Se puede correr más de una vez.
create index if not exists idx_activity_logs_timestamp
    on public.activity_logs ("timestamp" desc);

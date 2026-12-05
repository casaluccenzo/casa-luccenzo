-- 056_missing_fk_indexes.sql
-- Agrega índices de cobertura para las 4 llaves foráneas reportadas por el
-- Performance Advisor de Supabase (lint 0001_unindexed_foreign_keys).
-- Evita escaneos secuenciales al hacer JOINs, borrados en cascada o filtros
-- RLS por location_id.

CREATE INDEX IF NOT EXISTS idx_delivery_notes_pedido_id
    ON public.delivery_notes (pedido_id);

CREATE INDEX IF NOT EXISTS idx_invoice_client_changes_location_id
    ON public.invoice_client_changes (location_id);

CREATE INDEX IF NOT EXISTS idx_invoice_number_changes_invoice_id
    ON public.invoice_number_changes (invoice_id);

CREATE INDEX IF NOT EXISTS idx_invoice_number_changes_location_id
    ON public.invoice_number_changes (location_id);

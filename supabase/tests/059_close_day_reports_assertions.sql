-- Pruebas de la migración 059. Correr SOLO en casa-lucenzo-dev, después de
-- aplicarla. Termina con un error a propósito para deshacer el dato de prueba:
-- el mensaje final debe ser "OK 059: ...".
DO $$
DECLARE
    n int;
    blocked boolean;
BEGIN
    INSERT INTO public.day_reports (report_date, storage_path, total_bs)
    VALUES ('1999-01-01', 'prueba/059.pdf', 123.45)
    ON CONFLICT (report_date) DO NOTHING;

    -- anon: sin acceso a day_reports
    SET LOCAL ROLE anon;
    blocked := false;
    BEGIN
        PERFORM 1 FROM public.day_reports LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN blocked := true;
    END;
    IF NOT blocked THEN RAISE EXCEPTION 'FALLO 059: anon todavía puede leer day_reports'; END IF;

    -- anon: app_config sigue legible con select * y ya sin columnas TOTP
    PERFORM * FROM public.app_config;
    RESET ROLE;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'app_config'
                 AND column_name IN ('totp_secret', 'totp_enabled')) THEN
        RAISE EXCEPTION 'FALLO 059: app_config todavía tiene columnas TOTP';
    END IF;

    -- authenticated: lee day_reports, no escribe
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO n FROM public.day_reports WHERE report_date = '1999-01-01';
    IF n <> 1 THEN RAISE EXCEPTION 'FALLO 059: authenticated no ve day_reports'; END IF;
    blocked := false;
    BEGIN
        UPDATE public.day_reports SET total_bs = 0 WHERE report_date = '1999-01-01';
    EXCEPTION WHEN insufficient_privilege THEN blocked := true;
    END;
    IF NOT blocked THEN RAISE EXCEPTION 'FALLO 059: authenticated puede escribir day_reports'; END IF;
    RESET ROLE;

    RAISE EXCEPTION 'OK 059: anon sin day_reports ni TOTP, authenticated solo lee';
END $$;

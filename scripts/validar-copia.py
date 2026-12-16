import re
import sys
tabla = None
tablas = set()
for linea in sys.stdin:
    if tabla is None:
        if not linea.startswith("COPY public."):
            continue
        m = re.fullmatch(r"COPY public\.([a-z_][a-z0-9_]*) \(.*\) FROM stdin;", linea.strip())
        if not m:
            raise ValueError("Formato de tabla no previsto")
        tabla = m[1]
        filas = 0
    elif linea.strip("\r\n") == r"\.":
        print(f'DO $$ BEGIN IF (SELECT count(*) FROM public."{tabla}") <> {filas} THEN RAISE EXCEPTION \'Diferencia de filas\'; END IF; END $$;')
        tablas.add(tabla)
        tabla = None
    else:
        filas += 1
if tabla or not {"products", "sales", "debts", "day_closes", "stock_movements"}.issubset(tablas):
    raise ValueError("Copia incompleta")

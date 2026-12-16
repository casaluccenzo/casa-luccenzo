"""Reconstruye filas de COPY en tablas de texto desechables. No ejecuta el SQL del respaldo."""
import re
import sys

ESPERADAS = {"products", "sales", "app_config", "debts", "debt_payments", "day_closes", "stock_movements"}
cabecera = re.compile(r'^COPY public\.([a-z_][a-z_0-9]*) \((.+)\) FROM stdin;$')
vistas = set()
tabla = None
print("BEGIN;")
for linea in sys.stdin:
    if tabla is None:
        m = cabecera.fullmatch(linea.rstrip("\r\n"))
        if not m or m[1] not in ESPERADAS:
            continue
        tabla = m[1]
        if tabla in vistas:
            raise ValueError("Bloque duplicado")
        vistas.add(tabla)
        columnas = m[2].split(", ")
        if len(set(columnas)) != len(columnas):
            raise ValueError("Columna duplicada")
        nombres = [f"c{i} text" for i in range(len(columnas))]
        print(f"CREATE TEMP TABLE prueba_{tabla} ({','.join(nombres)});")
        print(f"COPY prueba_{tabla} FROM stdin;")
        filas = 0
    elif linea.rstrip("\r\n") == r"\.":
        print(r"\.")
        print(f"DO $$ BEGIN IF (SELECT count(*) FROM prueba_{tabla}) <> {filas} THEN RAISE EXCEPTION 'Conteo incorrecto'; END IF; END $$;")
        if tabla in {"products", "sales", "app_config"} and filas == 0:
            raise ValueError("Tabla esencial vacía")
        tabla = None
    else:
        if linea.count("\t") != len(columnas)-1:
            raise ValueError("Fila incompleta")
        sys.stdout.write(linea)
        filas += 1
if tabla or vistas != ESPERADAS:
    raise ValueError("Respaldo incompleto")
print("ROLLBACK;")

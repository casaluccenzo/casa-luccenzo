#!/usr/bin/env bash
# Solo PostgreSQL desechable, sin red, sin montar archivos ni reenviar variables de producción.
set -euo pipefail
db=$(docker run -d --rm --network none --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD=temporal postgres:17)
trap 'docker stop "$db" >/dev/null' EXIT
for intento in {1..60}; do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
python3 scripts/ensayo-respaldo.py | docker exec -i "$db" psql -X -q -U postgres -v ON_ERROR_STOP=1 >/dev/null 2>&1
echo 'Recuperación de filas de las siete tablas esenciales verificada.'

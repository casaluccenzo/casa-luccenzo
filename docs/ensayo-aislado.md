# Ensayo de recuperación

Esta rama de verificación usa la última copia programada de main. Solo se descarga el archivo cifrado dentro del ejecutor temporal. No conecta a Supabase. La copia se verifica y se recupera en PostgreSQL sin red. Los conteos se comparan con las filas incluidas en cada bloque COPY, no con el estado actual de la tienda. No se instalan servicios externos de Supabase ni se activan tareas programadas. Los datos se descartan al terminar.

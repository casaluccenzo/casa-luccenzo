# Fotos reales de productos

Esta carpeta está vacía a propósito. Mientras no haya fotos, cada tarjeta
de producto usa una ilustración propia (ver `src/features/vender/illustrations/`).

Para poner una foto real de un producto:

1. Nombrá el archivo igual al `id` del producto en la base (por ejemplo
   `malta.jpg`, `seed-past-a.png`). El `id` es el que aparece en la tabla
   `products` de Supabase.
2. Soltalo acá. Formatos: `.jpg`, `.jpeg`, `.png`, `.webp`.
3. Listo — la próxima vez que se compile la app, esa foto reemplaza la
   ilustración de ese producto. No hace falta tocar código.

Nada acá viene de bancos de imágenes: o es una foto real de Casa Lucenzo,
o se queda la ilustración.

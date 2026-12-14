# Ruflo (opcional, apagado por defecto)

Ruflo agrega "equipos de agentes" a Claude Code. Aquí queda SOLO una configuración
aislada y opcional. Nada de esto se activa solo: Claude Code no lee esta carpeta.

## Qué NO se instaló (a propósito)
- Sin `npx ruflo init` (ese comando mete cientos de archivos, hooks que bloquean Bash
  y plugins sin firma que descargan código de GitHub al abrir el proyecto).
- No se tocó `.claude/settings.json`, ni el POS, ni Supabase, ni Vercel.
- Versión fija 3.85.1 (no `@latest`), hooks apagados, sin claves.

## Cómo probarlo (en una sesión local, cuando se quiera)
    claude --mcp-config tools/ruflo/mcp.ruflo.json

## Cómo quitarlo
Borrar la carpeta `tools/ruflo/`. No deja nada más.

## Para otros proyectos
Copiar `tools/ruflo/` al otro repositorio y usar el mismo comando.
Antes de subir la versión, revisar el changelog de ruflo.

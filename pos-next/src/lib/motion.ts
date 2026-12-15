/** Única fuente de verdad para "¿animamos?": WAAPI no obedece la media
    query global de index.css, así que cada animación por JS la consulta. */
export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

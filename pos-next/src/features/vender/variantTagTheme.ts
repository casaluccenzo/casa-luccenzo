import type { VariantKind } from '../../lib/variantTags'

interface TagTheme {
  color: string
  soft: string
}

const THEMES: Record<VariantKind, TagTheme> = {
  // Retornable y desechable con colores opuestos: es la confusión más común al vender rápido.
  retornable: { color: 'var(--color-success)', soft: 'var(--color-success-soft)' },
  desechable: { color: 'var(--color-danger)', soft: 'var(--color-danger-soft)' },
  grande: { color: 'var(--color-accent-strong)', soft: 'var(--color-accent-soft)' },
  chica: { color: 'var(--color-accent-strong)', soft: 'var(--color-accent-soft)' },
  size: { color: 'var(--color-text-muted)', soft: 'transparent' },
}

export function variantTagTheme(kind: VariantKind): TagTheme {
  return THEMES[kind]
}

interface CategoryTheme {
  accent: string
  soft: string
}

const THEMES: Record<string, CategoryTheme> = {
  pastelitos: { accent: 'var(--color-cat-pastelitos)', soft: 'var(--color-cat-pastelitos-soft)' },
  bebidas: { accent: 'var(--color-cat-bebidas)', soft: 'var(--color-cat-bebidas-soft)' },
  dulces: { accent: 'var(--color-cat-dulces)', soft: 'var(--color-cat-dulces-soft)' },
}

const FALLBACK: CategoryTheme = { accent: 'var(--color-accent-strong)', soft: 'var(--color-accent-soft)' }

export function categoryTheme(category: string): CategoryTheme {
  return THEMES[category] ?? FALLBACK
}

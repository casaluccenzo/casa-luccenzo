import { categoryIcon } from './categoryIcons'
import { categoryLabel } from './categoryLabels'
import { categoryTheme } from './categoryTheme'

interface Props {
  categories: string[]
  active: string
  onSelect: (category: string) => void
}

export function CategoryRail({ categories, active, onSelect }: Props) {
  return (
    <nav aria-label="Categorías" className="flex gap-2 overflow-x-auto px-3 py-2 md:flex-col md:overflow-visible md:px-2">
      {categories.map((category) => {
        const Icon = categoryIcon(category)
        const isActive = category === active
        const theme = categoryTheme(category)
        return (
          <button
            key={category}
            type="button"
            onClick={() => onSelect(category)}
            aria-current={isActive}
            style={isActive ? { background: theme.soft, color: theme.accent } : undefined}
            className={`flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors md:w-full ${
              isActive ? '' : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-raised)]'
            }`}
          >
            <Icon size={18} aria-hidden weight={isActive ? 'fill' : 'regular'} />
            {categoryLabel(category)}
          </button>
        )
      })}
    </nav>
  )
}

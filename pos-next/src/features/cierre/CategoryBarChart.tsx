import { formatUsd } from '../../lib/money'
import { categoryLabel } from '../vender/categoryLabels'
import { categoryTheme } from '../vender/categoryTheme'
import type { CategorySlice } from './useDayCategoryBreakdown'

interface Props {
  slices: CategorySlice[]
}

/** Barras horizontales simples por categoría: el color ya significa algo
    (es el mismo de Vender), así que no hace falta leyenda aparte. */
export function CategoryBarChart({ slices }: Props) {
  if (slices.length === 0) {
    return <p className="text-sm text-[var(--color-text-muted)]">Sin ventas hoy todavía.</p>
  }

  const max = Math.max(...slices.map((s) => s.usd))

  return (
    <ul className="space-y-2.5">
      {slices.map((slice) => {
        const theme = categoryTheme(slice.category)
        const widthPct = max > 0 ? Math.max((slice.usd / max) * 100, 4) : 0
        return (
          <li key={slice.category}>
            <div className="mb-1 flex items-baseline justify-between text-xs">
              <span className="text-[var(--color-text-secondary)]">{categoryLabel(slice.category)}</span>
              <span className="font-[family-name:var(--font-mono)] tabular-nums text-[var(--color-text-muted)]">
                {formatUsd(slice.usd)}
              </span>
            </div>
            <div className="h-2 rounded-full" style={{ background: theme.soft }}>
              <div className="h-2 rounded-full" style={{ width: `${widthPct}%`, background: theme.accent }} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}

import { formatUsd } from '../../lib/money'

export interface BarSlice {
  key: string
  label: string
  usd: number
  accent: string
  soft: string
}

/** Barras horizontales simples: usada por categoría y por forma de pago. */
export function BarChart({ slices }: { slices: BarSlice[] }) {
  if (slices.length === 0) {
    return <p className="text-sm text-[var(--color-text-muted)]">Sin ventas hoy todavía.</p>
  }

  const max = Math.max(...slices.map((s) => s.usd))

  return (
    <ul className="space-y-2.5">
      {slices.map((slice) => {
        const widthPct = max > 0 ? Math.max((slice.usd / max) * 100, 4) : 0
        return (
          <li key={slice.key}>
            <div className="mb-1 flex items-baseline justify-between text-xs">
              <span className="text-[var(--color-text-secondary)]">{slice.label}</span>
              <span className="font-[family-name:var(--font-mono)] tabular-nums text-[var(--color-text-muted)]">
                {formatUsd(slice.usd)}
              </span>
            </div>
            <div className="h-2 rounded-full" style={{ background: slice.soft }}>
              <div className="h-2 rounded-full" style={{ width: `${widthPct}%`, background: slice.accent }} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}

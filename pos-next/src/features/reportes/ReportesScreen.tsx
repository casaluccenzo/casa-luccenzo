import { useState } from 'react'
import { formatUsd } from '../../lib/money'
import { categoryLabel } from '../vender/categoryLabels'
import { categoryTheme } from '../vender/categoryTheme'
import { useProducts } from '../vender/useProducts'
import { BarChart } from '../cierre/BarChart'
import { useRangeReport } from './useRangeReport'

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}

export default function ReportesScreen() {
  const [today] = useState(() => isoDate(new Date()))
  const [from, setFrom] = useState(() => isoDate(new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)))
  const [to, setTo] = useState(() => isoDate(new Date()))
  const { data: products } = useProducts()
  const { data: report, isLoading } = useRangeReport(from, to, products)

  return (
    <div className="h-full overflow-y-auto p-3">
      <div className="mx-auto max-w-md rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
        <h2 className="font-[family-name:var(--font-display)] text-lg font-medium text-[var(--color-text)]">
          Reportes
        </h2>

        <div className="mt-3 flex gap-2">
          <div className="flex-1">
            <label className="block text-xs text-[var(--color-text-secondary)]">Desde</label>
            <input
              type="date"
              value={from}
              max={to}
              onChange={(e) => setFrom(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1.5 text-sm text-[var(--color-text)] outline-none"
            />
          </div>
          <div className="flex-1">
            <label className="block text-xs text-[var(--color-text-secondary)]">Hasta</label>
            <input
              type="date"
              value={to}
              min={from}
              max={today}
              onChange={(e) => setTo(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1.5 text-sm text-[var(--color-text)] outline-none"
            />
          </div>
        </div>

        {isLoading || !report ? (
          <p className="mt-4 text-sm text-[var(--color-text-muted)]">Calculando…</p>
        ) : (
          <>
            <div className="mt-4 grid grid-cols-2 gap-2 border-y border-dashed border-[var(--color-border)] py-3">
              <div>
                <p className="text-xs text-[var(--color-text-muted)]">Artículos vendidos</p>
                <p className="font-[family-name:var(--font-mono)] text-xl font-bold tabular-nums text-[var(--color-text)]">
                  {report.itemsCount}
                </p>
              </div>
              <div>
                <p className="text-xs text-[var(--color-text-muted)]">Total</p>
                <p className="font-[family-name:var(--font-mono)] text-xl font-bold tabular-nums text-[var(--color-success)]">
                  {formatUsd(report.totalUsd)}
                </p>
              </div>
            </div>

            <div className="mt-4">
              <p className="mb-2.5 text-xs font-medium text-[var(--color-text-muted)]">Por categoría</p>
              <BarChart
                slices={report.byCategory.map((s) => ({
                  key: s.category,
                  label: categoryLabel(s.category),
                  usd: s.usd,
                  ...categoryTheme(s.category),
                }))}
              />
            </div>
          </>
        )}
      </div>
    </div>
  )
}

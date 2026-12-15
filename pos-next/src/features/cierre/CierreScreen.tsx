import { useState } from 'react'
import { formatBs, formatUsd } from '../../lib/money'
import { useBcvRate } from '../vender/useBcvRate'
import { useProducts } from '../vender/useProducts'
import { CategoryBarChart } from './CategoryBarChart'
import { useCloseDay } from './useCloseDay'
import { useDayCategoryBreakdown } from './useDayCategoryBreakdown'
import { useDayTotals } from './useDayTotals'

export default function CierreScreen() {
  const { data: totals, isLoading, error } = useDayTotals()
  const { data: bcvRate } = useBcvRate()
  const { data: products } = useProducts()
  const { data: categoryBreakdown } = useDayCategoryBreakdown(products)
  const closeDay = useCloseDay()
  const [declaredCash, setDeclaredCash] = useState('')
  const [result, setResult] = useState<string | null>(null)
  const [closeError, setError] = useState<string | null>(null)

  const declaredNum = Number(declaredCash.replace(',', '.')) || 0
  const difference = totals ? declaredNum - totals.totalBs : 0

  async function handleClose() {
    if (!totals || !bcvRate) return
    try {
      const outcome = await closeDay.mutateAsync({ totals, bcvRate, declaredCashBs: declaredNum })
      setResult(outcome.synced ? 'Jornada cerrada.' : 'Jornada cerrada — se sincroniza cuando vuelva la conexión.')
    } catch {
      setError('No se pudo cerrar la jornada. Intentá de nuevo.')
    }
  }

  if (isLoading) return <p className="p-6 text-sm text-[var(--color-text-muted)]">Calculando el día…</p>
  if (error || !totals) {
    return <p className="p-6 text-sm text-[var(--color-danger)]">No se pudo calcular el cierre. Revisá la conexión.</p>
  }

  return (
    <div className="flex h-full items-start justify-center overflow-y-auto p-4 md:p-8">
      <div className="w-full max-w-sm overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]">
        <div
          aria-hidden
          className="h-3 bg-[var(--color-bg)]"
          style={{
            backgroundImage:
              'radial-gradient(circle at 10px 6px, var(--color-surface) 7px, transparent 7.5px)',
            backgroundSize: '20px 12px',
            backgroundRepeat: 'repeat-x',
            backgroundPosition: 'top',
          }}
        />

        <div className="px-5 pb-5 pt-1">
          <h2 className="font-[family-name:var(--font-display)] text-lg font-medium text-[var(--color-text)]">
            Cierre de jornada
          </h2>
          <p className="mt-0.5 text-xs text-[var(--color-text-muted)]">
            {new Date().toLocaleDateString('es-VE', { weekday: 'long', day: 'numeric', month: 'long' })}
          </p>

          <dl className="mt-4 space-y-2 border-y border-dashed border-[var(--color-border)] py-3">
            <Row label="Artículos vendidos" value={String(totals.itemsCount)} />
            <Row label="Total en $" value={formatUsd(totals.totalUsd)} />
            <Row label="Total en Bs" value={formatBs(totals.totalBs)} />
          </dl>

          {categoryBreakdown && categoryBreakdown.length > 0 && (
            <div className="border-b border-dashed border-[var(--color-border)] py-3">
              <p className="mb-2 text-xs text-[var(--color-text-muted)]">Por categoría</p>
              <CategoryBarChart slices={categoryBreakdown} />
            </div>
          )}

          <label htmlFor="declared-cash" className="mt-4 block text-sm text-[var(--color-text-secondary)]">
            Efectivo contado (Bs)
          </label>
          <input
            id="declared-cash"
            inputMode="decimal"
            value={declaredCash}
            onChange={(e) => setDeclaredCash(e.target.value)}
            placeholder="0"
            className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2.5 font-[family-name:var(--font-mono)] text-[var(--color-text)] tabular-nums outline-none focus-visible:border-[var(--color-accent)]"
          />

          {declaredCash !== '' && (
            <p
              className={`mt-2 text-sm ${Math.abs(difference) < 1 ? 'text-[var(--color-success)]' : 'text-[var(--color-danger)]'}`}
            >
              Diferencia: {formatBs(difference)}
            </p>
          )}

          {result ? (
            <p role="status" className="mt-4 text-sm text-[var(--color-success)]">
              {result}
            </p>
          ) : (
            <>
              {closeError && (
                <p role="alert" className="mt-4 text-sm text-[var(--color-danger)]">
                  {closeError}
                </p>
              )}
              <button
                type="button"
                disabled={closeDay.isPending}
                onClick={handleClose}
                className="mt-4 w-full rounded-xl bg-[var(--color-accent)] py-3 text-base font-medium text-[var(--color-on-accent)] transition-colors hover:bg-[var(--color-accent-strong)] disabled:opacity-50"
              >
                {closeDay.isPending ? 'Cerrando…' : 'Cerrar jornada'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between">
      <dt className="text-sm text-[var(--color-text-secondary)]">{label}</dt>
      <dd className="font-[family-name:var(--font-mono)] text-sm tabular-nums text-[var(--color-text)]">{value}</dd>
    </div>
  )
}

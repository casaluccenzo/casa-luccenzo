import { Calculator, CurrencyDollar, Receipt } from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import { useState } from 'react'
import { formatBs, formatUsd } from '../../lib/money'
import { useBcvRate } from '../vender/useBcvRate'
import { categoryTheme } from '../vender/categoryTheme'
import { categoryLabel } from '../vender/categoryLabels'
import { useProducts } from '../vender/useProducts'
import { BarChart } from './BarChart'
import { useCloseDay } from './useCloseDay'
import { useDayCategoryBreakdown } from './useDayCategoryBreakdown'
import { methodLabel, methodTheme, useDayPaymentBreakdown } from './useDayPaymentBreakdown'
import { useDayTotals } from './useDayTotals'

export default function CierreScreen() {
  const { data: totals, isLoading, error } = useDayTotals()
  const { data: bcvRate } = useBcvRate()
  const { data: products } = useProducts()
  const { data: categoryBreakdown } = useDayCategoryBreakdown(products)
  const { data: paymentBreakdown } = useDayPaymentBreakdown()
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
      <div className="w-full max-w-md overflow-hidden rounded-3xl border border-[var(--color-border)] bg-[var(--color-surface)]">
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

        <div className="px-5 pb-6 pt-1">
          <div className="flex items-center gap-2.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent-strong)]">
              <Calculator size={20} aria-hidden weight="fill" />
            </span>
            <div>
              <h2 className="font-[family-name:var(--font-display)] text-xl font-semibold text-[var(--color-text)]">
                Cierre de jornada
              </h2>
              <p className="text-xs text-[var(--color-text-muted)]">
                {new Date().toLocaleDateString('es-VE', { weekday: 'long', day: 'numeric', month: 'long' })}
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-2 border-y border-dashed border-[var(--color-border)] py-4">
            <StatTile icon={<Receipt size={16} aria-hidden weight="fill" />} color="var(--color-accent-strong)" label="Artículos">
              {totals.itemsCount}
            </StatTile>
            <StatTile icon={<CurrencyDollar size={16} aria-hidden weight="fill" />} color="var(--color-success)" label="Total $">
              {formatUsd(totals.totalUsd)}
            </StatTile>
            <StatTile icon={<CurrencyDollar size={16} aria-hidden weight="fill" />} color="var(--color-cat-bebidas)" label="Total Bs">
              {formatBs(totals.totalBs)}
            </StatTile>
          </div>

          {categoryBreakdown && categoryBreakdown.length > 0 && (
            <div className="border-b border-dashed border-[var(--color-border)] py-4">
              <p className="mb-2.5 text-xs font-medium text-[var(--color-text-muted)]">Por categoría</p>
              <BarChart
                slices={categoryBreakdown.map((s) => ({
                  key: s.category,
                  label: categoryLabel(s.category),
                  usd: s.usd,
                  ...categoryTheme(s.category),
                }))}
              />
            </div>
          )}

          {paymentBreakdown && paymentBreakdown.length > 0 && (
            <div className="border-b border-dashed border-[var(--color-border)] py-4">
              <p className="mb-2.5 text-xs font-medium text-[var(--color-text-muted)]">Por forma de pago</p>
              <BarChart
                slices={paymentBreakdown.map((s) => ({
                  key: s.method,
                  label: methodLabel(s.method),
                  usd: s.usd,
                  ...methodTheme(s.method),
                }))}
              />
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
                className="mt-4 w-full rounded-xl bg-[var(--color-accent)] py-3 text-base font-semibold text-[var(--color-on-accent)] transition-colors hover:bg-[var(--color-accent-strong)] disabled:opacity-50"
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

function StatTile({ icon, color, label, children }: { icon: ReactNode; color: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1.5 rounded-2xl bg-[var(--color-surface-raised)] py-3 text-center">
      <span className="flex h-7 w-7 items-center justify-center rounded-full" style={{ background: color, color: 'var(--color-on-accent)' }}>
        {icon}
      </span>
      <span className="font-[family-name:var(--font-mono)] text-sm font-semibold tabular-nums text-[var(--color-text)]">
        {children}
      </span>
      <span className="text-[10px] text-[var(--color-text-muted)]">{label}</span>
    </div>
  )
}

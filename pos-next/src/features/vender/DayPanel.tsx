import { ChartLineUp, Package, Trophy } from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import { formatBs, formatUsd } from '../../lib/money'
import type { ProductRow } from '../../lib/types'
import type { DaySummary } from './useDaySummary'

interface Props {
  summary: DaySummary
  bestSeller: ProductRow | undefined
}

/** Franja de hoy arriba de Vender: ventas del día, lo más vendido y el
    stock que le queda a ese producto. Solo lectura, no bloquea cobrar. */
export function DayPanel({ summary, bestSeller }: Props) {
  return (
    <div className="grid shrink-0 grid-cols-3 divide-x divide-[var(--color-border)] border-b border-[var(--color-border)] bg-[var(--color-surface)] text-sm">
      <Stat icon={<ChartLineUp size={16} aria-hidden />} label="Ventas hoy">
        <span className="font-[family-name:var(--font-mono)] tabular-nums">{formatUsd(summary.totalUsd)}</span>
        <span className="ml-1.5 font-[family-name:var(--font-mono)] text-xs tabular-nums text-[var(--color-text-muted)]">
          {formatBs(summary.totalBs)}
        </span>
      </Stat>

      <Stat icon={<Trophy size={16} aria-hidden />} label="Más vendido">
        {bestSeller ? (
          <>
            <span className="truncate">{bestSeller.name}</span>
            <span className="ml-1.5 shrink-0 font-[family-name:var(--font-mono)] text-xs tabular-nums text-[var(--color-text-muted)]">
              x{summary.bestSellerCount}
            </span>
          </>
        ) : (
          <span className="text-[var(--color-text-muted)]">Sin ventas aún</span>
        )}
      </Stat>

      <Stat icon={<Package size={16} aria-hidden />} label="Stock de ese producto">
        {bestSeller ? (
          <span className="font-[family-name:var(--font-mono)] tabular-nums">
            {bestSeller.stock < 0 ? 'Sin límite' : bestSeller.stock}
          </span>
        ) : (
          <span className="text-[var(--color-text-muted)]">—</span>
        )}
      </Stat>
    </div>
  )
}

function Stat({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2 px-3 py-2">
      <span className="shrink-0 text-[var(--color-text-muted)]">{icon}</span>
      <div className="min-w-0">
        <p className="text-xs text-[var(--color-text-muted)]">{label}</p>
        <p className="flex items-baseline truncate text-[var(--color-text)]">{children}</p>
      </div>
    </div>
  )
}

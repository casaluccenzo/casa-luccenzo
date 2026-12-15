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
    <div className="flex shrink-0 gap-2 overflow-x-auto border-b border-[var(--color-border)] bg-[var(--color-surface-raised)] p-2.5 sm:grid sm:grid-cols-3 sm:overflow-visible">
      <Stat icon={<ChartLineUp size={18} aria-hidden weight="fill" />} color="var(--color-success)" label="Ventas hoy">
        <span className="font-[family-name:var(--font-mono)] text-lg font-bold tabular-nums">
          {formatUsd(summary.totalUsd)}
        </span>
        <span className="font-[family-name:var(--font-mono)] text-[11px] tabular-nums text-[var(--color-text-muted)]">
          {formatBs(summary.totalBs)}
        </span>
      </Stat>

      <Stat icon={<Trophy size={18} aria-hidden weight="fill" />} color="var(--color-accent-strong)" label="Más vendido">
        {bestSeller ? (
          <>
            <span className="truncate text-sm font-semibold">{bestSeller.name}</span>
            <span className="font-[family-name:var(--font-mono)] text-[11px] tabular-nums text-[var(--color-text-muted)]">
              {summary.bestSellerCount} vendidos hoy
            </span>
          </>
        ) : (
          <span className="text-sm text-[var(--color-text-muted)]">Sin ventas aún</span>
        )}
      </Stat>

      <Stat icon={<Package size={18} aria-hidden weight="fill" />} color="var(--color-cat-bebidas)" label="Queda en stock">
        {bestSeller ? (
          <span className="font-[family-name:var(--font-mono)] text-lg font-bold tabular-nums">
            {bestSeller.stock < 0 ? 'Sin límite' : bestSeller.stock}
          </span>
        ) : (
          <span className="text-sm text-[var(--color-text-muted)]">—</span>
        )}
      </Stat>
    </div>
  )
}

function Stat({ icon, color, label, children }: { icon: ReactNode; color: string; label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-[200px] shrink-0 items-center gap-2.5 rounded-2xl bg-[var(--color-surface)] px-3 py-2.5 sm:min-w-0">
      <span
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
        style={{ background: color, color: 'var(--color-on-accent)' }}
      >
        {icon}
      </span>
      <div className="flex min-w-0 flex-col">
        <p className="truncate text-xs text-[var(--color-text-muted)]">{label}</p>
        <div className="flex flex-col text-[var(--color-text)]">{children}</div>
      </div>
    </div>
  )
}

import { useEffect } from 'react'
import { formatBs, formatUsd } from '../../lib/money'
import type { CartLine } from '../../lib/types'

interface Props {
  lines: CartLine[]
  totalUsd: number
  totalBs: number
  synced: boolean
  onDone: () => void
}

/** Confirmación de cobro con forma de recibo que "se imprime" cayendo
    desde arriba (clip-path, no height, para que sea liviano). La media
    query global en index.css ya deja esto instantáneo con reduced-motion. */
export function ReceiptConfirmation({ lines, totalUsd, totalBs, synced, onDone }: Props) {
  useEffect(() => {
    const timer = setTimeout(onDone, 3500)
    return () => clearTimeout(timer)
  }, [onDone])

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center px-3">
      <div
        role="status"
        className="receipt-print pointer-events-auto w-full max-w-xs overflow-hidden rounded-b-2xl border border-t-0 border-[var(--color-border)] bg-[var(--color-surface)] px-4 pb-3 pt-2 shadow-lg"
      >
        <p className="text-center font-[family-name:var(--font-display)] text-base font-medium text-[var(--color-text)]">
          Cobrado
        </p>
        <ul className="mt-2 space-y-0.5 border-t border-dashed border-[var(--color-border)] pt-2">
          {lines.map((line) => (
            <li key={line.productId} className="flex justify-between text-xs text-[var(--color-text-secondary)]">
              <span className="truncate">
                {line.quantity}× {line.name}
              </span>
              <span className="font-[family-name:var(--font-mono)] tabular-nums">
                {formatUsd(line.unitPriceUsd * line.quantity)}
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex items-baseline justify-between border-t border-dashed border-[var(--color-border)] pt-2">
          <span className="text-sm text-[var(--color-text-secondary)]">Total</span>
          <span className="font-[family-name:var(--font-mono)] text-base font-medium tabular-nums text-[var(--color-text)]">
            {formatUsd(totalUsd)}
          </span>
        </div>
        <p className="text-right font-[family-name:var(--font-mono)] text-xs tabular-nums text-[var(--color-text-muted)]">
          {formatBs(totalBs)}
        </p>
        {!synced && (
          <p className="mt-1.5 text-center text-xs text-[var(--color-accent-strong)]">
            Se sincroniza cuando vuelva la conexión
          </p>
        )}
      </div>
    </div>
  )
}

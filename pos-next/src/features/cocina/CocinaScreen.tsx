import { Trophy, Warning } from '@phosphor-icons/react'
import { useMemo } from 'react'
import { useDaySummary } from '../vender/useDaySummary'
import { useInventoryProducts, useReceiveReplenishment, useReplenishments } from '../inventario/useInventory'

export default function CocinaScreen() {
  const { data: products } = useInventoryProducts()
  const { data: summary } = useDaySummary()
  const { data: pending } = useReplenishments()
  const receive = useReceiveReplenishment()

  const lowStock = useMemo(() => (products ?? []).filter((p) => p.max > 0 && p.stock <= p.min), [products])
  const enCamino = (pending ?? []).filter((r) => r.status === 'en_camino')

  return (
    <div className="h-full overflow-y-auto p-3">
      {lowStock.length > 0 && (
        <div className="mb-3 flex items-center gap-2 rounded-xl bg-[var(--color-danger-soft)] px-3 py-2.5 text-sm text-[var(--color-danger)]">
          <Warning size={18} aria-hidden weight="fill" />
          {lowStock.length === 1 && lowStock[0]
            ? `${lowStock[0].name} está por debajo del mínimo.`
            : `${lowStock.length} productos están por debajo del mínimo.`}
        </div>
      )}

      {summary && summary.bestSellerCount > 0 && (
        <div className="mb-3 flex items-center gap-2.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-strong)] text-[var(--color-on-accent)]">
            <Trophy size={16} aria-hidden weight="fill" />
          </span>
          <p className="text-sm text-[var(--color-text)]">
            Más vendido hoy: <span className="font-semibold">{summary.bestSellerCount} unidades</span>
          </p>
        </div>
      )}

      <h2 className="mb-2 font-[family-name:var(--font-display)] text-lg font-medium text-[var(--color-text)]">
        Mercancía en camino
      </h2>
      {enCamino.length === 0 && (
        <p className="text-sm text-[var(--color-text-muted)]">Nada en camino hacia la vitrina.</p>
      )}
      <ul className="space-y-2">
        {enCamino.map((r) => (
          <li
            key={r.uuid}
            className="flex items-center justify-between gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
          >
            <div>
              <p className="text-sm font-medium text-[var(--color-text)]">{r.name}</p>
              <p className="text-xs text-[var(--color-text-muted)]">
                {r.amount} {r.unit}
              </p>
            </div>
            <button
              type="button"
              disabled={receive.isPending}
              onClick={() => receive.mutate(r)}
              className="rounded-lg bg-[var(--color-success)] px-3 py-2 text-sm font-semibold text-[var(--color-on-accent)]"
            >
              Recibí esto
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

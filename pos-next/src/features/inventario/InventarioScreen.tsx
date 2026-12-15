import { Truck, Warning } from '@phosphor-icons/react'
import { useState } from 'react'
import { categoryTheme } from '../vender/categoryTheme'
import {
  useCreateReplenishment,
  useDispatchReplenishment,
  useInventoryProducts,
  useReplenishments,
  type InventoryProduct,
} from './useInventory'

export default function InventarioScreen() {
  const { data: products, isLoading, error } = useInventoryProducts()
  const { data: pending } = useReplenishments()
  const create = useCreateReplenishment()
  const dispatch = useDispatchReplenishment()
  const [requesting, setRequesting] = useState<InventoryProduct | null>(null)
  const [amount, setAmount] = useState('')

  if (isLoading) return <p className="p-6 text-sm text-[var(--color-text-muted)]">Cargando inventario…</p>
  if (error || !products) {
    return <p className="p-6 text-sm text-[var(--color-danger)]">No se pudo cargar el inventario.</p>
  }

  const pendingByProduct = new Map((pending ?? []).map((r) => [r.product_id, r]))

  async function handleRequest() {
    const n = Number(amount)
    if (!requesting || !n || n <= 0) return
    await create.mutateAsync({ product: requesting, amount: n })
    setRequesting(null)
    setAmount('')
  }

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-3 md:flex-row">
      <div className="flex-1 overflow-y-auto rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
        <h2 className="mb-2 font-[family-name:var(--font-display)] text-lg font-medium text-[var(--color-text)]">
          Vitrina
        </h2>
        <ul className="space-y-2">
          {products.map((p) => {
            const theme = categoryTheme(p.category)
            const pct = p.max > 0 ? Math.min((p.stock / p.max) * 100, 100) : 0
            const low = p.max > 0 && p.stock <= p.min
            const existing = pendingByProduct.get(p.id)
            return (
              <li
                key={p.id}
                className="flex items-center gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-[var(--color-text)]">{p.name}</span>
                    <span className="shrink-0 font-[family-name:var(--font-mono)] text-xs tabular-nums text-[var(--color-text-muted)]">
                      {p.stock}/{p.max} {p.unit}
                    </span>
                  </div>
                  <div className="mt-1 h-2 rounded-full" style={{ background: theme.soft }}>
                    <div
                      className="h-2 rounded-full"
                      style={{ width: `${pct}%`, background: low ? 'var(--color-danger)' : theme.accent }}
                    />
                  </div>
                </div>
                {existing ? (
                  <span className="shrink-0 rounded-full bg-[var(--color-accent-soft)] px-2 py-1 text-[11px] font-medium text-[var(--color-accent-strong)]">
                    {existing.status === 'en_camino' ? 'En camino' : 'Pedido'}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setRequesting(p)}
                    className="flex h-8 shrink-0 items-center gap-1 rounded-lg bg-[var(--color-surface-raised)] px-2.5 text-xs font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-accent-soft)] hover:text-[var(--color-accent-strong)]"
                  >
                    {low && <Warning size={13} aria-hidden weight="fill" className="text-[var(--color-danger)]" />}
                    Pedir
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      </div>

      <div className="w-full shrink-0 overflow-y-auto rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 md:w-96">
        <h2 className="mb-2 flex items-center gap-1.5 font-[family-name:var(--font-display)] text-lg font-medium text-[var(--color-text)]">
          <Truck size={18} aria-hidden /> Pedidos a vitrina
        </h2>
        {(pending ?? []).length === 0 && (
          <p className="text-sm text-[var(--color-text-muted)]">Sin pedidos pendientes.</p>
        )}
        <ul className="space-y-2">
          {(pending ?? []).map((r) => (
            <li
              key={r.uuid}
              className="flex items-center justify-between gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-2.5"
            >
              <div className="min-w-0">
                <p className="truncate text-sm text-[var(--color-text)]">{r.name}</p>
                <p className="text-xs text-[var(--color-text-muted)]">
                  {r.amount} {r.unit}
                </p>
              </div>
              {r.status === 'pendiente' ? (
                <button
                  type="button"
                  disabled={dispatch.isPending}
                  onClick={() => dispatch.mutate(r.uuid)}
                  className="shrink-0 rounded-lg bg-[var(--color-accent)] px-2.5 py-1.5 text-xs font-semibold text-[var(--color-on-accent)]"
                >
                  Despachar
                </button>
              ) : (
                <span className="shrink-0 rounded-full bg-[var(--color-success-soft)] px-2 py-1 text-[11px] font-medium text-[var(--color-success)]">
                  En camino
                </span>
              )}
            </li>
          ))}
        </ul>
      </div>

      {requesting && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-xs rounded-2xl bg-[var(--color-surface)] p-4">
            <h3 className="font-medium text-[var(--color-text)]">Pedir {requesting.name}</h3>
            <label htmlFor="replenish-amount" className="mt-3 block text-xs text-[var(--color-text-secondary)]">
              Cantidad ({requesting.unit})
            </label>
            <input
              id="replenish-amount"
              type="number"
              min={1}
              autoFocus
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-[var(--color-text)] outline-none"
            />
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => setRequesting(null)}
                className="flex-1 rounded-lg bg-[var(--color-surface-raised)] py-2 text-sm text-[var(--color-text-secondary)]"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={create.isPending}
                onClick={handleRequest}
                className="flex-1 rounded-lg bg-[var(--color-accent)] py-2 text-sm font-semibold text-[var(--color-on-accent)]"
              >
                Pedir
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

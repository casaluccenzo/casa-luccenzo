import { formatBs, formatUsd, lineBs } from '../../lib/money'
import type { ProductRow } from '../../lib/types'

interface Props {
  products: ProductRow[]
  bcvRate: number
  onAdd: (product: ProductRow) => void
}

export function ProductGrid({ products, bcvRate, onAdd }: Props) {
  if (products.length === 0) {
    return <p className="p-6 text-sm text-[var(--color-text-muted)]">Sin productos en esta categoría.</p>
  }

  return (
    <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 lg:grid-cols-4">
      {products.map((product) => (
        <button
          key={product.id}
          type="button"
          onClick={() => onAdd(product)}
          className="flex min-h-24 flex-col justify-between rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 text-left transition-colors hover:border-[var(--color-accent)] active:scale-[0.98]"
        >
          <span className="text-sm font-medium text-[var(--color-text)]">{product.name}</span>
          <span className="mt-2 flex flex-col font-[family-name:var(--font-mono)] text-sm tabular-nums">
            <span className="text-[var(--color-text-secondary)]">{formatUsd(product.price)}</span>
            <span className="text-xs text-[var(--color-text-muted)]">
              {formatBs(lineBs(product.price, product.price_bs, bcvRate))}
            </span>
          </span>
        </button>
      ))}
    </div>
  )
}

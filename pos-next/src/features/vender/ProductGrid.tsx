import { formatUsd, lineBs, splitBs } from '../../lib/money'
import type { ProductRow } from '../../lib/types'
import { parseVariantTags } from '../../lib/variantTags'
import { categoryTheme } from './categoryTheme'
import { ProductIllustration } from './illustrations/ProductIllustration'
import { productPhoto } from './productPhotos'
import { variantTagTheme } from './variantTagTheme'

interface Props {
  products: ProductRow[]
  bcvRate: number
  onAdd: (product: ProductRow, originRect: DOMRect) => void
}

export function ProductGrid({ products, bcvRate, onAdd }: Props) {
  if (products.length === 0) {
    return <p className="p-6 text-sm text-[var(--color-text-muted)]">Sin productos en esta categoría.</p>
  }

  return (
    <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 lg:grid-cols-4">
      {products.map((product) => (
        <ProductCard key={product.id} product={product} bcvRate={bcvRate} onAdd={onAdd} />
      ))}
    </div>
  )
}

function ProductCard({ product, bcvRate, onAdd }: { product: ProductRow; bcvRate: number } & Pick<Props, 'onAdd'>) {
  const theme = categoryTheme(product.category)
  const { base, tags } = parseVariantTags(product.name)
  const photo = productPhoto(product.id)
  const { whole, cents } = splitBs(lineBs(product.price, product.price_bs, bcvRate))

  return (
    <button
      type="button"
      onClick={(e) => onAdd(product, e.currentTarget.getBoundingClientRect())}
      className="group flex min-h-36 flex-col overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] text-left transition-transform active:scale-[0.97]"
    >
      <div className="flex h-20 shrink-0 items-center justify-center" style={{ background: theme.soft }}>
        {photo ? (
          <img src={photo} alt="" className="h-full w-full object-cover" />
        ) : (
          <ProductIllustration category={product.category} name={product.name} accent={theme.accent} className="h-14 w-14" />
        )}
      </div>

      <div className="flex flex-1 flex-col gap-1.5 p-3">
        <span className="text-sm font-medium leading-tight text-[var(--color-text)]">{base}</span>

        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {tags.map((tag) => {
              const tagTheme = variantTagTheme(tag.kind)
              return (
                <span
                  key={tag.kind}
                  className="rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none"
                  style={{ background: tagTheme.soft, color: tagTheme.color }}
                >
                  {tag.label}
                </span>
              )
            })}
          </div>
        )}

        <div className="mt-auto flex items-baseline justify-between pt-1">
          <span className="flex items-baseline font-[family-name:var(--font-mono)] tabular-nums text-[var(--color-text)]">
            <span className="mr-0.5 text-xs font-medium opacity-80">Bs</span>
            <span className="text-base font-semibold">{whole}</span>
            <span className="text-[10px] opacity-80">{cents}</span>
          </span>
          <span className="shrink-0 font-[family-name:var(--font-mono)] text-xs tabular-nums text-[var(--color-success)]">
            {formatUsd(product.price)}
          </span>
        </div>
      </div>
    </button>
  )
}

import { useMemo, useRef, useState } from 'react'
import { lineBs } from '../../lib/money'
import { CartPanel } from './CartPanel'
import { CategoryRail } from './CategoryRail'
import { categoryTheme } from './categoryTheme'
import { DayPanel } from './DayPanel'
import { FlyToCart } from './FlyToCart'
import { ProductGrid } from './ProductGrid'
import { ReceiptConfirmation } from './ReceiptConfirmation'
import { useBcvRate } from './useBcvRate'
import { useCart } from './useCart'
import { useCheckout } from './useCheckout'
import { useDaySummary } from './useDaySummary'
import { groupByCategory, useProducts } from './useProducts'
import type { CartLine, PaymentMethod, ProductRow } from '../../lib/types'

interface Flight {
  id: number
  from: DOMRect
  color: string
}

interface Receipt {
  lines: CartLine[]
  totalUsd: number
  totalBs: number
  synced: boolean
}

export default function VenderScreen() {
  const { data: products, isLoading, error } = useProducts()
  const { data: bcvRate } = useBcvRate()
  const { data: daySummary } = useDaySummary()
  const cart = useCart()
  const checkout = useCheckout()
  const [activeCategory, setActiveCategory] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [flights, setFlights] = useState<Flight[]>([])
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('efectivo')
  const flightId = useRef(0)

  const byCategory = useMemo(() => groupByCategory(products ?? []), [products])
  const categories = useMemo(() => [...byCategory.keys()], [byCategory])
  const category = activeCategory ?? categories[0] ?? ''
  const visible = byCategory.get(category) ?? []
  const productById = useMemo(() => new Map((products ?? []).map((p) => [p.id, p])), [products])
  const bestSeller = daySummary?.bestSellerProductId ? productById.get(daySummary.bestSellerProductId) : undefined

  const totalBs = useMemo(() => {
    if (!bcvRate) return 0
    return cart.lines.reduce((sum, line) => {
      const product = productById.get(line.productId)
      return sum + lineBs(line.unitPriceUsd, product?.price_bs ?? null, bcvRate) * line.quantity
    }, 0)
  }, [cart.lines, productById, bcvRate])

  function handleAdd(product: ProductRow, originRect: DOMRect) {
    cart.add(product)
    const id = ++flightId.current
    setFlights((f) => [...f, { id, from: originRect, color: categoryTheme(product.category).accent }])
  }

  function removeFlight(id: number) {
    setFlights((f) => f.filter((flight) => flight.id !== id))
  }

  async function handleCheckout() {
    if (!bcvRate) return
    const snapshot: Receipt = { lines: cart.lines, totalUsd: cart.totalUsd, totalBs, synced: true }
    try {
      const result = await checkout.mutateAsync({ lines: cart.lines, bcvRate, paymentMethod })
      cart.clear()
      setReceipt({ ...snapshot, synced: result.synced })
    } catch {
      setToast('No se pudo cobrar. El carrito sigue intacto, intentá de nuevo.')
      setTimeout(() => setToast(null), 3500)
    }
  }

  if (isLoading) {
    return <p className="p-6 text-sm text-[var(--color-text-muted)]">Cargando productos…</p>
  }
  if (error || !bcvRate) {
    return (
      <p className="p-6 text-sm text-[var(--color-danger)]">
        No se pudo cargar {error ? 'los productos' : 'la tasa del día'}. Revisá la conexión.
      </p>
    )
  }

  return (
    <div className="flex h-full flex-col gap-3 p-3 md:flex-row">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]">
        {daySummary && <DayPanel summary={daySummary} bestSeller={bestSeller} />}
        <CategoryRail categories={categories} active={category} onSelect={setActiveCategory} />
        <div className="flex-1 overflow-y-auto">
          <ProductGrid products={visible} bcvRate={bcvRate} onAdd={handleAdd} />
        </div>
      </div>

      <CartPanel
        lines={cart.lines}
        totalUsd={cart.totalUsd}
        totalBs={totalBs}
        bcvRate={bcvRate}
        onAdd={(id) => {
          const product = productById.get(id)
          if (product) cart.add(product)
        }}
        onDecrement={cart.decrement}
        onRemove={cart.remove}
        onClear={cart.clear}
        onCheckout={handleCheckout}
        checkingOut={checkout.isPending}
        paymentMethod={paymentMethod}
        onPaymentMethodChange={setPaymentMethod}
      />

      {flights.map((flight) => (
        <FlyToCart key={flight.id} from={flight.from} color={flight.color} onDone={() => removeFlight(flight.id)} />
      ))}

      {receipt && (
        <ReceiptConfirmation
          lines={receipt.lines}
          totalUsd={receipt.totalUsd}
          totalBs={receipt.totalBs}
          synced={receipt.synced}
          onDone={() => setReceipt(null)}
        />
      )}

      {toast && (
        <div
          role="status"
          className="fixed bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-[var(--color-text)] px-4 py-2 text-sm text-[var(--color-bg)] shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  )
}

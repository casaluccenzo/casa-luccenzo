import { Minus, Plus, Receipt, Trash, X } from '@phosphor-icons/react'
import { formatBs, formatUsd } from '../../lib/money'
import type { CartLine, PaymentMethod } from '../../lib/types'
import { categoryTheme } from './categoryTheme'

const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'efectivo', label: 'Efectivo' },
  { value: 'pago_movil', label: 'Pago móvil' },
  { value: 'divisas', label: 'Divisas' },
  { value: 'tarjeta', label: 'Tarjeta' },
]

interface Props {
  lines: CartLine[]
  totalUsd: number
  totalBs: number
  bcvRate: number
  onAdd: (productId: string) => void
  onDecrement: (productId: string) => void
  onRemove: (productId: string) => void
  onClear: () => void
  onCheckout: () => void
  checkingOut: boolean
  paymentMethod: PaymentMethod
  onPaymentMethodChange: (method: PaymentMethod) => void
}

/** El ticket: la pieza "rica" de esta pantalla — el resto queda en gris cálido en reposo. */
export function CartPanel({
  lines,
  totalUsd,
  totalBs,
  bcvRate,
  onAdd,
  onDecrement,
  onRemove,
  onClear,
  onCheckout,
  checkingOut,
  paymentMethod,
  onPaymentMethodChange,
}: Props) {
  return (
    <aside
      id="cart-target"
      className="flex max-h-[46vh] w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] md:h-full md:max-h-none md:w-96"
    >
      <div
        aria-hidden
        className="h-3 shrink-0 bg-[var(--color-bg)]"
        style={{
          backgroundImage:
            'radial-gradient(circle at 10px 6px, var(--color-surface) 7px, transparent 7.5px)',
          backgroundSize: '20px 12px',
          backgroundRepeat: 'repeat-x',
          backgroundPosition: 'top',
        }}
      />

      <div className="flex items-center justify-between px-4 pt-1">
        <h2 className="font-[family-name:var(--font-display)] text-lg font-medium text-[var(--color-text)]">
          Cuenta
        </h2>
        {lines.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-danger)]"
          >
            <Trash size={14} aria-hidden /> Vaciar
          </button>
        )}
      </div>

      <ul className="flex-1 overflow-y-auto px-4 py-2">
        {lines.length === 0 && (
          <li className="py-10 text-center text-sm text-[var(--color-text-muted)]">
            Tocá un producto para agregarlo
          </li>
        )}
        {lines.map((line) => (
          <li
            key={line.productId}
            className="flex items-center gap-2 border-b border-dashed border-[var(--color-border)] py-2.5 last:border-none"
          >
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 truncate text-sm text-[var(--color-text)]">
                <span
                  aria-hidden
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: categoryTheme(line.category).accent }}
                />
                {line.name}
              </p>
              <p className="font-[family-name:var(--font-mono)] text-xs text-[var(--color-text-muted)] tabular-nums">
                {formatUsd(line.unitPriceUsd)} c/u
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onDecrement(line.productId)}
                aria-label={`Quitar una unidad de ${line.name}`}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-raised)]"
              >
                <Minus size={14} aria-hidden />
              </button>
              <span
                key={line.quantity}
                className="animate-bump w-5 text-center font-[family-name:var(--font-mono)] text-sm tabular-nums"
              >
                {line.quantity}
              </span>
              <button
                type="button"
                onClick={() => onAdd(line.productId)}
                aria-label={`Agregar una unidad de ${line.name}`}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-raised)]"
              >
                <Plus size={14} aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => onRemove(line.productId)}
                aria-label={`Quitar ${line.name} de la cuenta`}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-danger)]"
              >
                <X size={14} aria-hidden />
              </button>
            </div>
          </li>
        ))}
      </ul>

      <div className="border-t border-dashed border-[var(--color-border)] px-4 py-3">
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-[var(--color-text-secondary)]">Total</span>
          <span className="font-[family-name:var(--font-mono)] text-xl font-medium tabular-nums text-[var(--color-text)]">
            {formatUsd(totalUsd)}
          </span>
        </div>
        <div className="mt-0.5 flex items-baseline justify-between">
          <span className="text-xs text-[var(--color-text-muted)]">Tasa Bs {bcvRate.toFixed(2)}</span>
          <span className="font-[family-name:var(--font-mono)] text-sm tabular-nums text-[var(--color-text-secondary)]">
            {formatBs(totalBs)}
          </span>
        </div>

        <div className="mt-3 grid grid-cols-4 gap-1">
          {PAYMENT_METHODS.map((m) => (
            <button
              key={m.value}
              type="button"
              onClick={() => onPaymentMethodChange(m.value)}
              aria-pressed={paymentMethod === m.value}
              className={`rounded-lg py-1.5 text-[11px] font-medium transition-colors ${
                paymentMethod === m.value
                  ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent-strong)]'
                  : 'bg-[var(--color-surface-raised)] text-[var(--color-text-secondary)]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          disabled={lines.length === 0 || checkingOut}
          onClick={onCheckout}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--color-accent)] py-3.5 text-base font-semibold text-[var(--color-on-accent)] transition-colors hover:bg-[var(--color-accent-strong)] disabled:opacity-50"
        >
          <Receipt size={18} aria-hidden weight="fill" />
          {checkingOut ? 'Cobrando…' : 'Cobrar'}
        </button>
      </div>
    </aside>
  )
}

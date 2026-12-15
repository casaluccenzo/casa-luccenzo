import { Plus } from '@phosphor-icons/react'
import { useState } from 'react'
import { formatUsd } from '../../lib/money'
import { useCreateDebt, useDebts, useRegisterDebtPayment, type Debt } from './useDebts'

export default function ClientesScreen() {
  const { data: debts, isLoading, error } = useDebts()
  const createDebt = useCreateDebt()
  const registerPayment = useRegisterDebtPayment()
  const [newOpen, setNewOpen] = useState(false)
  const [payingDebt, setPayingDebt] = useState<Debt | null>(null)
  const [clientName, setClientName] = useState('')
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')
  const [payAmount, setPayAmount] = useState('')

  if (isLoading) return <p className="p-6 text-sm text-[var(--color-text-muted)]">Cargando clientes…</p>
  if (error) return <p className="p-6 text-sm text-[var(--color-danger)]">No se pudo cargar fiados.</p>

  async function handleCreate() {
    const n = Number(amount)
    if (!clientName.trim() || !n || n <= 0) return
    await createDebt.mutateAsync({ clientName: clientName.trim(), amount: n, description })
    setNewOpen(false)
    setClientName('')
    setAmount('')
    setDescription('')
  }

  async function handlePay() {
    const n = Number(payAmount)
    if (!payingDebt || !n || n <= 0) return
    await registerPayment.mutateAsync({ debtUuid: payingDebt.uuid, amount: n })
    setPayingDebt(null)
    setPayAmount('')
  }

  return (
    <div className="h-full overflow-y-auto p-3">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-[family-name:var(--font-display)] text-lg font-medium text-[var(--color-text)]">
          Fiados pendientes
        </h2>
        <button
          type="button"
          onClick={() => setNewOpen(true)}
          className="flex items-center gap-1 rounded-lg bg-[var(--color-accent)] px-3 py-2 text-sm font-semibold text-[var(--color-on-accent)]"
        >
          <Plus size={16} aria-hidden /> Nuevo
        </button>
      </div>

      {(debts ?? []).length === 0 && <p className="text-sm text-[var(--color-text-muted)]">Sin fiados pendientes.</p>}

      <ul className="space-y-2">
        {(debts ?? []).map((d) => {
          const remaining = d.amount - d.paid
          return (
            <li
              key={d.uuid}
              className="flex items-center justify-between gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-[var(--color-text)]">{d.client_name}</p>
                {d.description && <p className="truncate text-xs text-[var(--color-text-muted)]">{d.description}</p>}
                <p className="font-[family-name:var(--font-mono)] text-sm tabular-nums text-[var(--color-danger)]">
                  Debe {formatUsd(remaining)}
                  {d.paid > 0 && <span className="text-[var(--color-text-muted)]"> (abonó {formatUsd(d.paid)})</span>}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPayingDebt(d)}
                className="shrink-0 rounded-lg bg-[var(--color-success)] px-3 py-2 text-sm font-semibold text-[var(--color-on-accent)]"
              >
                Abonar
              </button>
            </li>
          )
        })}
      </ul>

      {newOpen && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-xs rounded-2xl bg-[var(--color-surface)] p-4">
            <h3 className="font-medium text-[var(--color-text)]">Nuevo fiado</h3>
            <label className="mt-3 block text-xs text-[var(--color-text-secondary)]">Cliente</label>
            <input
              autoFocus
              value={clientName}
              onChange={(e) => setClientName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-[var(--color-text)] outline-none"
            />
            <label className="mt-3 block text-xs text-[var(--color-text-secondary)]">Monto (USD)</label>
            <input
              type="number"
              min={0.01}
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-[var(--color-text)] outline-none"
            />
            <label className="mt-3 block text-xs text-[var(--color-text-secondary)]">Detalle (opcional)</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-[var(--color-text)] outline-none"
            />
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => setNewOpen(false)}
                className="flex-1 rounded-lg bg-[var(--color-surface-raised)] py-2 text-sm text-[var(--color-text-secondary)]"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={createDebt.isPending}
                onClick={handleCreate}
                className="flex-1 rounded-lg bg-[var(--color-accent)] py-2 text-sm font-semibold text-[var(--color-on-accent)]"
              >
                Guardar
              </button>
            </div>
          </div>
        </div>
      )}

      {payingDebt && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-xs rounded-2xl bg-[var(--color-surface)] p-4">
            <h3 className="font-medium text-[var(--color-text)]">Abono de {payingDebt.client_name}</h3>
            <p className="mt-1 text-xs text-[var(--color-text-muted)]">
              Debe {formatUsd(payingDebt.amount - payingDebt.paid)}
            </p>
            <label className="mt-3 block text-xs text-[var(--color-text-secondary)]">Monto (USD)</label>
            <input
              type="number"
              min={0.01}
              step="0.01"
              autoFocus
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-[var(--color-text)] outline-none"
            />
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => setPayingDebt(null)}
                className="flex-1 rounded-lg bg-[var(--color-surface-raised)] py-2 text-sm text-[var(--color-text-secondary)]"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={registerPayment.isPending}
                onClick={handlePay}
                className="flex-1 rounded-lg bg-[var(--color-success)] py-2 text-sm font-semibold text-[var(--color-on-accent)]"
              >
                Abonar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

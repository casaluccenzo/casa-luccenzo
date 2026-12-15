import { formatBs } from '../../lib/money'
import { useAppConfig, useProfiles, useToggleAutoBcv, useToggleProfileActive } from './useAdmin'

const ROLE_LABELS: Record<string, string> = {
  admin: 'Admin',
  venta: 'Venta',
  cocina: 'Cocina',
}

export default function AdminScreen() {
  const { data: profiles, isLoading } = useProfiles()
  const { data: config } = useAppConfig()
  const toggleActive = useToggleProfileActive()
  const toggleAuto = useToggleAutoBcv()

  return (
    <div className="h-full overflow-y-auto p-3">
      <div className="mx-auto max-w-md space-y-2">
        <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
          <h2 className="font-[family-name:var(--font-display)] text-lg font-medium text-[var(--color-text)]">
            Tasa BCV
          </h2>
          {config ? (
            <div className="mt-2 flex items-center justify-between">
              <span className="font-[family-name:var(--font-mono)] text-xl font-bold tabular-nums text-[var(--color-text)]">
                {formatBs(config.bcv_rate)}
              </span>
              <button
                type="button"
                onClick={() => toggleAuto.mutate({ id: config.id, useAuto: !config.use_auto_bcv })}
                className={`rounded-full px-3 py-1.5 text-xs font-medium ${
                  config.use_auto_bcv
                    ? 'bg-[var(--color-success-soft)] text-[var(--color-success)]'
                    : 'bg-[var(--color-surface-raised)] text-[var(--color-text-secondary)]'
                }`}
              >
                {config.use_auto_bcv ? 'Automática' : 'Manual'}
              </button>
            </div>
          ) : (
            <p className="mt-2 text-sm text-[var(--color-text-muted)]">Cargando…</p>
          )}
        </div>

        <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
          <h2 className="font-[family-name:var(--font-display)] text-lg font-medium text-[var(--color-text)]">
            Usuarios
          </h2>
          {isLoading && <p className="mt-2 text-sm text-[var(--color-text-muted)]">Cargando…</p>}
          <ul className="mt-2 space-y-2">
            {(profiles ?? []).map((p) => (
              <li
                key={p.id}
                className="flex items-center justify-between gap-2 rounded-xl bg-[var(--color-surface-raised)] px-3 py-2.5"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-[var(--color-text)]">{p.name}</p>
                  <p className="text-xs text-[var(--color-text-muted)]">
                    {p.username} · {ROLE_LABELS[p.role] ?? p.role}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => toggleActive.mutate({ id: p.id, active: !p.active })}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium ${
                    p.active
                      ? 'bg-[var(--color-success-soft)] text-[var(--color-success)]'
                      : 'bg-[var(--color-danger-soft)] text-[var(--color-danger)]'
                  }`}
                >
                  {p.active ? 'Activo' : 'Inactivo'}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}

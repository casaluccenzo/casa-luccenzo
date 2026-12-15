import { Calculator, Moon, ShoppingCart, SignOut, Sun, WifiHigh, WifiSlash } from '@phosphor-icons/react'
import { type ReactNode } from 'react'
import { useAuth } from '../features/auth/useAuth'
import { useOnlineStatus } from '../lib/useOnlineStatus'
import { useTheme } from '../lib/useTheme'

export type Screen = 'vender' | 'cierre'

interface Props {
  screen: Screen
  onScreenChange: (screen: Screen) => void
  children: ReactNode
}

export function Shell({ screen, onScreenChange, children }: Props) {
  const { profile, signOut } = useAuth()
  const online = useOnlineStatus()
  const { theme, toggle } = useTheme()

  return (
    <div className="flex h-dvh flex-col bg-[var(--color-bg)]">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <div className="flex shrink-0 items-center gap-2">
            <img src="/logo-192.png" alt="" className="h-8 w-8 rounded-full" />
            <span className="hidden font-[family-name:var(--font-display)] text-base font-medium text-[var(--color-text)] sm:inline">
              Casa Lucenzo
            </span>
          </div>
          <nav className="flex gap-1" aria-label="Pantallas">
            <TabButton
              active={screen === 'vender'}
              onClick={() => onScreenChange('vender')}
              icon={<ShoppingCart size={16} aria-hidden />}
              label="Vender"
            />
            <TabButton
              active={screen === 'cierre'}
              onClick={() => onScreenChange('cierre')}
              icon={<Calculator size={16} aria-hidden />}
              label="Cierre"
            />
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <span
            title={online ? 'Conectado' : 'Sin conexión — las ventas se guardan en este equipo'}
            className={`flex items-center gap-1 rounded-full px-2 py-1 text-xs ${
              online ? 'text-[var(--color-text-muted)]' : 'bg-[var(--color-accent-soft)] text-[var(--color-accent-strong)]'
            }`}
          >
            {online ? <WifiHigh size={14} aria-hidden /> : <WifiSlash size={14} aria-hidden />}
            <span className="hidden sm:inline">{online ? 'En línea' : 'Sin conexión'}</span>
          </span>
          <button
            type="button"
            onClick={toggle}
            aria-label={theme === 'dark' ? 'Cambiar a modo día' : 'Cambiar a modo noche'}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-raised)]"
          >
            {theme === 'dark' ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}
          </button>
          {profile && (
            <button
              type="button"
              onClick={signOut}
              aria-label={`Salir (${profile.name})`}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-raised)]"
            >
              <SignOut size={18} aria-hidden />
            </button>
          )}
        </div>
      </header>

      <main className="min-h-0 flex-1">{children}</main>
    </div>
  )
}

function TabButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean
  onClick: () => void
  icon: ReactNode
  label: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active}
      className={`flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium transition-colors sm:px-3 ${
        active
          ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent-strong)]'
          : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-raised)]'
      }`}
    >
      {icon}
      <span className="hidden sm:inline">{label}</span>
    </button>
  )
}

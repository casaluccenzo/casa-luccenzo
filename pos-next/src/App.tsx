import { lazy, Suspense, useEffect, useState } from 'react'
import { Shell, type Screen } from './app/Shell'
import { LoginScreen } from './features/auth/LoginScreen'
import { useAuth } from './features/auth/useAuth'
import { watchConnectivity } from './lib/sync'

const VenderScreen = lazy(() => import('./features/vender/VenderScreen'))
const CierreScreen = lazy(() => import('./features/cierre/CierreScreen'))
const CocinaScreen = lazy(() => import('./features/cocina/CocinaScreen'))
const InventarioScreen = lazy(() => import('./features/inventario/InventarioScreen'))
const ClientesScreen = lazy(() => import('./features/clientes/ClientesScreen'))
const ReportesScreen = lazy(() => import('./features/reportes/ReportesScreen'))
const AdminScreen = lazy(() => import('./features/admin/AdminScreen'))

const SCREENS = {
  vender: VenderScreen,
  cierre: CierreScreen,
  cocina: CocinaScreen,
  inventario: InventarioScreen,
  clientes: ClientesScreen,
  reportes: ReportesScreen,
  admin: AdminScreen,
}

export default function App() {
  const { session, loading } = useAuth()
  const [screen, setScreen] = useState<Screen>('vender')

  useEffect(() => watchConnectivity(), [])

  if (loading) return null
  if (!session) return <LoginScreen />

  const ActiveScreen = SCREENS[screen]

  return (
    <Shell screen={screen} onScreenChange={setScreen}>
      <Suspense fallback={<p className="p-6 text-sm text-[var(--color-text-muted)]">Cargando…</p>}>
        <ActiveScreen />
      </Suspense>
    </Shell>
  )
}

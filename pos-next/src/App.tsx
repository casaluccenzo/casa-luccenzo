import { lazy, Suspense, useEffect, useState } from 'react'
import { Shell, type Screen } from './app/Shell'
import { LoginScreen } from './features/auth/LoginScreen'
import { useAuth } from './features/auth/useAuth'
import { watchConnectivity } from './lib/sync'

const VenderScreen = lazy(() => import('./features/vender/VenderScreen'))
const CierreScreen = lazy(() => import('./features/cierre/CierreScreen'))

export default function App() {
  const { session, loading } = useAuth()
  const [screen, setScreen] = useState<Screen>('vender')

  useEffect(() => watchConnectivity(), [])

  if (loading) return null
  if (!session) return <LoginScreen />

  return (
    <Shell screen={screen} onScreenChange={setScreen}>
      <Suspense fallback={<p className="p-6 text-sm text-[var(--color-text-muted)]">Cargando…</p>}>
        {screen === 'vender' ? <VenderScreen /> : <CierreScreen />}
      </Suspense>
    </Shell>
  )
}

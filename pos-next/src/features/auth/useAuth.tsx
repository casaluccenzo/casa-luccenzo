import type { Session } from '@supabase/supabase-js'
import { useQueryClient } from '@tanstack/react-query'
import { createContext, use, useEffect, useState, type ReactNode } from 'react'
import { supabase } from '../../lib/supabase'
import type { Profile } from '../../lib/types'

interface AuthState {
  session: Session | null
  profile: Profile | null
  loading: boolean
  signIn: (email: string, password: string) => Promise<string | null>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)
  const queryClient = useQueryClient()

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!session) {
      setProfile(null)
      return
    }
    const cacheKey = `cl_profile_${session.user.id}`
    const cached = localStorage.getItem(cacheKey)
    if (cached) setProfile(JSON.parse(cached) as Profile)

    let cancelled = false
    supabase
      .from('profiles')
      .select('id, username, name, role, active, location_id')
      .eq('id', session.user.id)
      .single()
      .then(({ data }) => {
        if (cancelled || !data) return
        setProfile(data as Profile)
        localStorage.setItem(cacheKey, JSON.stringify(data))
      })
    return () => {
      cancelled = true
    }
  }, [session])

  async function signIn(email: string, password: string): Promise<string | null> {
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    return error?.message ?? null
  }

  async function signOut() {
    await supabase.auth.signOut()
    // Caja compartida: otro cajero no debe heredar el cache (costos, etc.)
    // del usuario anterior en localStorage hasta el próximo refetch.
    queryClient.clear()
  }

  return (
    <AuthContext value={{ session, profile, loading, signIn, signOut }}>{children}</AuthContext>
  )
}

export function useAuth(): AuthState {
  const ctx = use(AuthContext)
  if (!ctx) throw new Error('useAuth debe usarse dentro de <AuthProvider>')
  return ctx
}

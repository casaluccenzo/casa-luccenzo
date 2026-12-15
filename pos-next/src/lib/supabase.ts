import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!url || !anonKey) {
  throw new Error(
    'Falta VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. Copiá .env.example a .env y completalo.',
  )
}

export const supabase = createClient(url, anonKey, {
  auth: { persistSession: true, autoRefreshToken: true },
})

// Un error de red (fetch falló, sin respuesta del servidor) no trae "code"
// de Postgres. Un error con "code" es una respuesta real del backend (RLS,
// constraint, datos inválidos): es permanente, no hay que encolarlo como si
// fuera un problema de conexión.
export function isTransientSupabaseError(error: { code?: string | null }): boolean {
  return !error.code
}

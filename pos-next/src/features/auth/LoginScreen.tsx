import { useId, useState } from 'react'
import { useAuth } from './useAuth'

export function LoginScreen() {
  const { signIn } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const emailId = useId()
  const passwordId = useId()

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    setError(null)
    const message = await signIn(email, password)
    setPending(false)
    if (message) setError(message)
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-[var(--color-bg)] px-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm overflow-hidden rounded-3xl border border-[var(--color-border)] bg-[var(--color-surface)] shadow-sm"
      >
        <div
          aria-hidden
          className="h-3 bg-[var(--color-bg)]"
          style={{
            backgroundImage: 'radial-gradient(circle at 10px 6px, var(--color-surface) 7px, transparent 7.5px)',
            backgroundSize: '20px 12px',
            backgroundRepeat: 'repeat-x',
            backgroundPosition: 'top',
          }}
        />

        <div className="flex flex-col items-center px-8 pb-8 pt-2">
          <img src="/logo-512.png" alt="Casa Lucenzo" className="h-20 w-20 rounded-full" />
          <h1 className="mt-3 font-[family-name:var(--font-display)] text-2xl font-semibold text-[var(--color-text)]">
            Casa Lucenzo
          </h1>
          <p className="mt-1 text-sm text-[var(--color-text-muted)]">Entrar a la caja</p>

          <div className="mt-6 w-full">
            <label htmlFor={emailId} className="block text-sm text-[var(--color-text-secondary)]">
              Correo
            </label>
            <input
              id={emailId}
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-3 text-[var(--color-text)] outline-none focus-visible:border-[var(--color-accent)]"
            />
          </div>

          <div className="mt-4 w-full">
            <label htmlFor={passwordId} className="block text-sm text-[var(--color-text-secondary)]">
              Contraseña
            </label>
            <input
              id={passwordId}
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-3 text-[var(--color-text)] outline-none focus-visible:border-[var(--color-accent)]"
            />
          </div>

          {error && (
            <p role="alert" className="mt-4 w-full text-sm text-[var(--color-danger)]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={pending}
            className="mt-6 w-full rounded-xl bg-[var(--color-accent)] px-4 py-3 font-semibold text-[var(--color-on-accent)] transition-colors hover:bg-[var(--color-accent-strong)] disabled:opacity-60"
          >
            {pending ? 'Entrando…' : 'Entrar'}
          </button>
        </div>
      </form>
    </div>
  )
}

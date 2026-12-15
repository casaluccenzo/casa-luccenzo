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
        className="w-full max-w-sm rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-8"
      >
        <h1 className="font-[family-name:var(--font-display)] text-2xl font-medium text-[var(--color-text)]">
          Casa Lucenzo
        </h1>
        <p className="mt-1 text-sm text-[var(--color-text-muted)]">Entrar a la caja</p>

        <label htmlFor={emailId} className="mt-6 block text-sm text-[var(--color-text-secondary)]">
          Correo
        </label>
        <input
          id={emailId}
          type="email"
          required
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2.5 text-[var(--color-text)] outline-none focus-visible:border-[var(--color-accent)]"
        />

        <label htmlFor={passwordId} className="mt-4 block text-sm text-[var(--color-text-secondary)]">
          Contraseña
        </label>
        <input
          id={passwordId}
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2.5 text-[var(--color-text)] outline-none focus-visible:border-[var(--color-accent)]"
        />

        {error && (
          <p role="alert" className="mt-4 text-sm text-[var(--color-danger)]">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={pending}
          className="mt-6 w-full rounded-lg bg-[var(--color-accent)] px-4 py-2.5 font-medium text-[var(--color-on-accent)] transition-colors hover:bg-[var(--color-accent-strong)] disabled:opacity-60"
        >
          {pending ? 'Entrando…' : 'Entrar'}
        </button>
      </form>
    </div>
  )
}

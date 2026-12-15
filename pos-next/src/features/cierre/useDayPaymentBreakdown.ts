import { useQuery } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { supabase } from '../../lib/supabase'
import { startOfTodayIso } from './useDayTotals'

export interface PaymentSlice {
  method: string
  usd: number
}

const METHOD_LABELS: Record<string, string> = {
  efectivo: 'Efectivo',
  pago_movil: 'Pago móvil',
  divisas: 'Divisas',
  tarjeta: 'Tarjeta',
}

export function methodLabel(method: string): string {
  return METHOD_LABELS[method] ?? method
}

const METHOD_COLORS: Record<string, { accent: string; soft: string }> = {
  efectivo: { accent: 'var(--color-success)', soft: 'var(--color-success-soft)' },
  pago_movil: { accent: 'var(--color-cat-bebidas)', soft: 'var(--color-cat-bebidas-soft)' },
  divisas: { accent: 'var(--color-accent-strong)', soft: 'var(--color-accent-soft)' },
  tarjeta: { accent: 'var(--color-cat-dulces)', soft: 'var(--color-cat-dulces-soft)' },
}

export function methodTheme(method: string): { accent: string; soft: string } {
  return METHOD_COLORS[method] ?? { accent: 'var(--color-text-muted)', soft: 'var(--color-surface-raised)' }
}

export function useDayPaymentBreakdown() {
  const { profile } = useAuth()

  return useQuery({
    queryKey: ['day-payment-breakdown', profile?.location_id],
    enabled: !!profile,
    queryFn: async (): Promise<PaymentSlice[]> => {
      const { data, error } = await supabase
        .from('sales')
        .select('price, payment_method')
        .eq('location_id', profile!.location_id)
        .is('voided_at', null)
        .gte('timestamp', startOfTodayIso())
      if (error) throw error

      const byMethod = new Map<string, number>()
      for (const row of data) {
        const method = row.payment_method ?? 'sin_registrar'
        byMethod.set(method, (byMethod.get(method) ?? 0) + row.price)
      }
      return [...byMethod.entries()].map(([method, usd]) => ({ method, usd })).sort((a, b) => b.usd - a.usd)
    },
  })
}

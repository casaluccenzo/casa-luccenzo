import { useMutation } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { isTransientSupabaseError, supabase } from '../../lib/supabase'
import { queueDayClose } from '../../lib/offlineQueue'
import type { DayCloseRow, DayCloseTotals } from '../../lib/types'
import type { DayTotals } from './useDayTotals'

interface CloseDayInput {
  totals: DayTotals
  bcvRate: number
  declaredCashBs: number
}

export function useCloseDay() {
  const { profile } = useAuth()

  return useMutation({
    // Igual que useCheckout: sin esto, TanStack Query pausa la mutación
    // sin llamar mutationFn mientras navigator.onLine sea false.
    networkMode: 'always',
    mutationFn: async ({ totals, bcvRate, declaredCashBs }: CloseDayInput) => {
      if (!profile) throw new Error('Sin sesión: no se puede cerrar la jornada.')

      const dayTotals: DayCloseTotals = {
        items_count: totals.itemsCount,
        total_usd: totals.totalUsd,
        total_bs: totals.totalBs,
        bcv_rate: bcvRate,
        declared_cash_bs: declaredCashBs,
        difference_bs: declaredCashBs - totals.totalBs,
      }
      const row: DayCloseRow = {
        id: crypto.randomUUID(),
        closed_at: new Date().toISOString(),
        device_id: 'pos-next-web',
        location_id: profile.location_id,
        totals: dayTotals,
      }

      if (navigator.onLine) {
        const { error } = await supabase.from('day_closes').insert(row)
        if (error) {
          if (!isTransientSupabaseError(error)) throw error
          await queueDayClose(row)
          return { synced: false }
        }
        return { synced: true }
      }
      await queueDayClose(row)
      return { synced: false }
    },
  })
}

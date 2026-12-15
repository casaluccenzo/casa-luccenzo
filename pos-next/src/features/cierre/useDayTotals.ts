import { useQuery } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { supabase } from '../../lib/supabase'

export interface DayTotals {
  itemsCount: number
  totalUsd: number
  totalBs: number
}

export function startOfTodayIso(): string {
  const now = new Date()
  now.setHours(0, 0, 0, 0)
  return now.toISOString()
}

export function useDayTotals() {
  const { profile } = useAuth()

  return useQuery({
    queryKey: ['day-sales', profile?.location_id],
    enabled: !!profile,
    queryFn: async (): Promise<DayTotals> => {
      const { data, error } = await supabase
        .from('sales')
        .select('price, bcv_rate')
        .eq('location_id', profile!.location_id)
        .is('voided_at', null)
        .gte('timestamp', startOfTodayIso())
      if (error) throw error

      let totalUsd = 0
      let totalBs = 0
      for (const row of data) {
        totalUsd += row.price
        totalBs += row.price * row.bcv_rate
      }
      return { itemsCount: data.length, totalUsd, totalBs }
    },
    refetchInterval: 30_000,
  })
}

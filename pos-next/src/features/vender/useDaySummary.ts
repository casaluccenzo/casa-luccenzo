import { useQuery } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { startOfTodayIso } from '../cierre/useDayTotals'
import { supabase } from '../../lib/supabase'

export interface DaySummary {
  totalUsd: number
  totalBs: number
  itemsCount: number
  bestSellerProductId: string | null
  bestSellerCount: number
}

/** Mismo criterio de "hoy" que el cierre (useDayTotals), pero agregado
    por producto para saber qué se vendió más. */
export function useDaySummary() {
  const { profile } = useAuth()

  return useQuery({
    queryKey: ['day-summary', profile?.location_id],
    enabled: !!profile,
    queryFn: async (): Promise<DaySummary> => {
      const { data, error } = await supabase
        .from('sales')
        .select('product_id, price, bcv_rate')
        .eq('location_id', profile!.location_id)
        .is('voided_at', null)
        .gte('timestamp', startOfTodayIso())
      if (error) throw error

      let totalUsd = 0
      let totalBs = 0
      const countByProduct = new Map<string, number>()
      for (const row of data) {
        totalUsd += row.price
        totalBs += row.price * row.bcv_rate
        countByProduct.set(row.product_id, (countByProduct.get(row.product_id) ?? 0) + 1)
      }

      let bestSellerProductId: string | null = null
      let bestSellerCount = 0
      for (const [productId, count] of countByProduct) {
        if (count > bestSellerCount) {
          bestSellerProductId = productId
          bestSellerCount = count
        }
      }

      return { totalUsd, totalBs, itemsCount: data.length, bestSellerProductId, bestSellerCount }
    },
    refetchInterval: 30_000,
  })
}

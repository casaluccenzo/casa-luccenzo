import { useQuery } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { supabase } from '../../lib/supabase'
import type { ProductRow } from '../../lib/types'

export interface RangeReport {
  itemsCount: number
  totalUsd: number
  byCategory: { category: string; usd: number }[]
}

export function useRangeReport(from: string, to: string, products: ProductRow[] | undefined) {
  const { profile } = useAuth()
  return useQuery({
    queryKey: ['range-report', profile?.location_id, from, to, products?.length],
    enabled: !!profile && !!products,
    queryFn: async (): Promise<RangeReport> => {
      const { data, error } = await supabase
        .from('sales')
        .select('product_id, price')
        .eq('location_id', profile!.location_id)
        .is('voided_at', null)
        .gte('timestamp', `${from}T00:00:00`)
        .lt('timestamp', `${to}T23:59:59.999`)
      if (error) throw error

      const categoryById = new Map(products!.map((p) => [p.id, p.category]))
      const byCategory = new Map<string, number>()
      let totalUsd = 0
      for (const row of data) {
        totalUsd += row.price
        const category = categoryById.get(row.product_id) ?? 'otros'
        byCategory.set(category, (byCategory.get(category) ?? 0) + row.price)
      }
      return {
        itemsCount: data.length,
        totalUsd,
        byCategory: [...byCategory.entries()].map(([category, usd]) => ({ category, usd })).sort((a, b) => b.usd - a.usd),
      }
    },
  })
}

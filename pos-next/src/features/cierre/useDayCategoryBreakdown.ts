import { useQuery } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { supabase } from '../../lib/supabase'
import type { ProductRow } from '../../lib/types'
import { startOfTodayIso } from './useDayTotals'

export interface CategorySlice {
  category: string
  usd: number
}

/** `sales` no guarda la categoría: se arma acá con el `products` ya
    cargado por Vender (sin tocar el esquema de Supabase). */
export function useDayCategoryBreakdown(products: ProductRow[] | undefined) {
  const { profile } = useAuth()

  return useQuery({
    queryKey: ['day-category-breakdown', profile?.location_id, products?.map((p) => `${p.id}:${p.category}`).join(',')],
    enabled: !!profile && !!products,
    queryFn: async (): Promise<CategorySlice[]> => {
      const { data, error } = await supabase
        .from('sales')
        .select('product_id, price')
        .eq('location_id', profile!.location_id)
        .is('voided_at', null)
        .gte('timestamp', startOfTodayIso())
      if (error) throw error

      const categoryById = new Map(products!.map((p) => [p.id, p.category]))
      const byCategory = new Map<string, number>()
      for (const row of data) {
        const category = categoryById.get(row.product_id) ?? 'otros'
        byCategory.set(category, (byCategory.get(category) ?? 0) + row.price)
      }
      return [...byCategory.entries()].map(([category, usd]) => ({ category, usd })).sort((a, b) => b.usd - a.usd)
    },
  })
}

import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import type { ProductRow } from '../../lib/types'

export function useProducts() {
  return useQuery({
    queryKey: ['products'],
    queryFn: async (): Promise<ProductRow[]> => {
      const { data, error } = await supabase
        .from('products')
        .select('id, name, category, price, price_bs, cost, stock, hidden')
        .eq('hidden', false)
        .order('category')
        .order('name')
      if (error) throw error
      return data
    },
  })
}

export function groupByCategory(products: ProductRow[]): Map<string, ProductRow[]> {
  const byCategory = new Map<string, ProductRow[]>()
  for (const product of products) {
    const list = byCategory.get(product.category)
    if (list) list.push(product)
    else byCategory.set(product.category, [product])
  }
  return byCategory
}

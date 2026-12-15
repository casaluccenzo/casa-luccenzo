import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'

const FALLBACK_KEY = 'cl_last_bcv_rate'

export function useBcvRate() {
  return useQuery({
    queryKey: ['bcv-rate'],
    queryFn: async (): Promise<number> => {
      const { data, error } = await supabase.from('app_config').select('bcv_rate').eq('id', 1).single()
      if (error || !data) {
        const cached = localStorage.getItem(FALLBACK_KEY)
        if (cached) return Number(cached)
        throw error ?? new Error('Sin tasa BCV')
      }
      localStorage.setItem(FALLBACK_KEY, String(data.bcv_rate))
      return data.bcv_rate
    },
    staleTime: 5 * 60_000,
  })
}

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { isTransientSupabaseError, supabase } from '../../lib/supabase'
import { queueSaleBatch } from '../../lib/offlineQueue'
import type { CartLine, PaymentMethod, SaleRow } from '../../lib/types'

interface CheckoutInput {
  lines: CartLine[]
  bcvRate: number
  paymentMethod: PaymentMethod
}

function toSaleRows(
  lines: CartLine[],
  bcvRate: number,
  locationId: string,
  timestamp: string,
  paymentMethod: PaymentMethod,
): SaleRow[] {
  const rows: SaleRow[] = []
  for (const line of lines) {
    for (let i = 0; i < line.quantity; i++) {
      rows.push({
        uuid: crypto.randomUUID(),
        product_id: line.productId,
        name: line.name,
        price: line.unitPriceUsd,
        timestamp,
        bcv_rate: bcvRate,
        cost_at_sale: null,
        location_id: locationId,
        payment_method: paymentMethod,
      })
    }
  }
  return rows
}

export function useCheckout() {
  const { profile } = useAuth()
  const queryClient = useQueryClient()

  return useMutation({
    // 'always': si no, TanStack Query pausa la mutación entera (nunca llega
    // a llamar mutationFn) cuando navigator.onLine es false, antes de que
    // la rama offline de más abajo tenga oportunidad de correr.
    networkMode: 'always',
    mutationFn: async ({ lines, bcvRate, paymentMethod }: CheckoutInput) => {
      if (!profile) throw new Error('Sin sesión: no se puede cobrar.')
      const timestamp = new Date().toISOString()
      const rows = toSaleRows(lines, bcvRate, profile.location_id, timestamp, paymentMethod)

      if (navigator.onLine) {
        const { error } = await supabase.from('sales').insert(rows)
        if (error) {
          if (!isTransientSupabaseError(error)) throw error
          await queueSaleBatch({ timestamp, rows })
          return { timestamp, synced: false }
        }
        return { timestamp, synced: true }
      }
      await queueSaleBatch({ timestamp, rows })
      return { timestamp, synced: false }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['day-sales'] })
      queryClient.invalidateQueries({ queryKey: ['day-summary'] })
      queryClient.invalidateQueries({ queryKey: ['day-category-breakdown'] })
      queryClient.invalidateQueries({ queryKey: ['day-payment-breakdown'] })
    },
  })
}

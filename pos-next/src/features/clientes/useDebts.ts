import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { supabase } from '../../lib/supabase'

export interface Debt {
  uuid: string
  client_name: string
  amount: number
  description: string | null
  timestamp: string
  paid: number
}

export function useDebts() {
  const { profile } = useAuth()
  return useQuery({
    queryKey: ['debts', profile?.location_id],
    enabled: !!profile,
    queryFn: async (): Promise<Debt[]> => {
      const { data: debts, error } = await supabase
        .from('debts')
        .select('uuid, client_name, amount, description, timestamp')
        .eq('location_id', profile!.location_id)
        .order('timestamp', { ascending: false })
      if (error) throw error

      const { data: payments, error: payError } = await supabase
        .from('debt_payments')
        .select('debt_uuid, amount')
        .eq('location_id', profile!.location_id)
      if (payError) throw payError

      const paidByDebt = new Map<string, number>()
      for (const p of payments) {
        paidByDebt.set(p.debt_uuid, (paidByDebt.get(p.debt_uuid) ?? 0) + p.amount)
      }
      return debts
        .map((d) => ({ ...d, paid: paidByDebt.get(d.uuid) ?? 0 }))
        .filter((d) => d.paid < d.amount)
    },
  })
}

export function useCreateDebt() {
  const { profile } = useAuth()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ clientName, amount, description }: { clientName: string; amount: number; description: string }) => {
      if (!profile) throw new Error('Sin sesión.')
      const { error } = await supabase.from('debts').insert({
        uuid: crypto.randomUUID(),
        client_name: clientName,
        amount,
        description: description || null,
        timestamp: new Date().toISOString(),
        location_id: profile.location_id,
      })
      if (error) throw error
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['debts'] }),
  })
}

export function useRegisterDebtPayment() {
  const { profile } = useAuth()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ debtUuid, amount }: { debtUuid: string; amount: number }) => {
      if (!profile) throw new Error('Sin sesión.')
      const { error } = await supabase.from('debt_payments').insert({
        id: crypto.randomUUID(),
        debt_uuid: debtUuid,
        amount,
        method: 'efectivo',
        location_id: profile.location_id,
      })
      if (error) throw error
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['debts'] }),
  })
}

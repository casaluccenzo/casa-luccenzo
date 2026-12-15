import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { supabase } from '../../lib/supabase'

export interface InventoryProduct {
  id: string
  name: string
  category: string
  stock: number
  min: number
  max: number
  unit: string
}

export function useInventoryProducts() {
  const { profile } = useAuth()
  return useQuery({
    queryKey: ['inventory-products', profile?.location_id],
    enabled: !!profile,
    queryFn: async (): Promise<InventoryProduct[]> => {
      const { data, error } = await supabase
        .from('products')
        .select('id, name, category, stock, min, max, unit')
        .eq('hidden', false)
        .eq('location_id', profile!.location_id)
        .order('category')
        .order('name')
      if (error) throw error
      return data
    },
  })
}

export interface Replenishment {
  uuid: string
  product_id: string
  name: string
  amount: number
  unit: string
  status: string
  timestamp: string
}

export function useReplenishments() {
  const { profile } = useAuth()
  return useQuery({
    queryKey: ['replenishments', profile?.location_id],
    enabled: !!profile,
    refetchInterval: 30_000,
    queryFn: async (): Promise<Replenishment[]> => {
      const { data, error } = await supabase
        .from('replenishments')
        .select('uuid, product_id, name, amount, unit, status, timestamp')
        .eq('location_id', profile!.location_id)
        .in('status', ['pendiente', 'en_camino'])
        .order('timestamp')
      if (error) throw error
      return data
    },
  })
}

function invalidateInventory(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: ['replenishments'] })
  queryClient.invalidateQueries({ queryKey: ['inventory-products'] })
  queryClient.invalidateQueries({ queryKey: ['products'] })
}

export function useCreateReplenishment() {
  const { profile } = useAuth()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ product, amount }: { product: InventoryProduct; amount: number }) => {
      if (!profile) throw new Error('Sin sesión.')
      const { error } = await supabase.from('replenishments').insert({
        uuid: crypto.randomUUID(),
        product_id: product.id,
        name: product.name,
        amount,
        unit: product.unit,
        status: 'pendiente',
        timestamp: new Date().toISOString(),
        location_id: profile.location_id,
      })
      if (error) throw error
    },
    onSuccess: () => invalidateInventory(queryClient),
  })
}

export function useDispatchReplenishment() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (uuid: string) => {
      const { error } = await supabase.from('replenishments').update({ status: 'en_camino' }).eq('uuid', uuid)
      if (error) throw error
    },
    onSuccess: () => invalidateInventory(queryClient),
  })
}

export function useReceiveReplenishment() {
  const { profile } = useAuth()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (dispatch: Replenishment) => {
      if (!profile) throw new Error('Sin sesión.')
      const { error: moveError } = await supabase.from('stock_movements').insert({
        id: crypto.randomUUID(),
        product_id: dispatch.product_id,
        delta: dispatch.amount,
        type: 'load',
        source_uuid: dispatch.uuid,
        location_id: profile.location_id,
        note: 'Recepción desde Cocina',
      })
      if (moveError) throw moveError
      const { error: delError } = await supabase.from('replenishments').delete().eq('uuid', dispatch.uuid)
      if (delError) throw delError
    },
    onSuccess: () => invalidateInventory(queryClient),
  })
}

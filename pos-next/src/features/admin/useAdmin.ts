import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { supabase } from '../../lib/supabase'
import type { AppConfigRow } from '../../lib/types'

export interface AdminProfile {
  id: string
  username: string
  name: string
  role: string
  active: boolean
}

export function useProfiles() {
  const { profile } = useAuth()
  return useQuery({
    queryKey: ['admin-profiles', profile?.location_id],
    enabled: !!profile,
    queryFn: async (): Promise<AdminProfile[]> => {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, username, name, role, active')
        .eq('location_id', profile!.location_id)
        .order('name')
      if (error) throw error
      return data
    },
  })
}

export function useToggleProfileActive() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await supabase.from('profiles').update({ active }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin-profiles'] }),
  })
}

export function useAppConfig() {
  const { profile } = useAuth()
  return useQuery({
    queryKey: ['app-config', profile?.location_id],
    enabled: !!profile,
    queryFn: async (): Promise<AppConfigRow> => {
      const { data, error } = await supabase
        .from('app_config')
        .select('id, bcv_rate, use_auto_bcv, location_id')
        .eq('location_id', profile!.location_id)
        .single()
      if (error) throw error
      return data
    },
  })
}

export function useToggleAutoBcv() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, useAuto }: { id: number; useAuto: boolean }) => {
      const { error } = await supabase.from('app_config').update({ use_auto_bcv: useAuto }).eq('id', id)
      if (error) throw error
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['app-config'] }),
  })
}

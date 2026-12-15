import { supabase } from './supabase'
import {
  getPendingDayCloses,
  getPendingSaleBatches,
  removeDayClose,
  removeSaleBatch,
} from './offlineQueue'

let flushing = false

/** Sube lo que quedó pendiente offline. Si una tanda falla queda en cola para el próximo intento. */
export async function flushPendingWrites(): Promise<void> {
  if (flushing || !navigator.onLine) return
  flushing = true
  try {
    for (const batch of await getPendingSaleBatches()) {
      const { error } = await supabase.from('sales').insert(batch.rows)
      if (!error) await removeSaleBatch(batch.timestamp)
    }
    for (const close of await getPendingDayCloses()) {
      const { error } = await supabase.from('day_closes').insert(close)
      if (!error) await removeDayClose(close.id)
    }
  } finally {
    flushing = false
  }
}

export function watchConnectivity(): () => void {
  flushPendingWrites()
  window.addEventListener('online', flushPendingWrites)
  return () => window.removeEventListener('online', flushPendingWrites)
}

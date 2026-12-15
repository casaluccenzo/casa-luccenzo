import { get, set } from 'idb-keyval'
import type { DayCloseRow, SaleRow } from './types'

// Sales and day-closes made without internet wait here, keyed by the id
// they'll carry in Supabase, so a flush retry can never double-insert.
const SALES_KEY = 'cl_pending_sales'
const CLOSES_KEY = 'cl_pending_closes'

interface PendingSaleBatch {
  timestamp: string
  rows: SaleRow[]
}

export async function queueSaleBatch(batch: PendingSaleBatch): Promise<void> {
  const pending = (await get<PendingSaleBatch[]>(SALES_KEY)) ?? []
  pending.push(batch)
  await set(SALES_KEY, pending)
}

export async function getPendingSaleBatches(): Promise<PendingSaleBatch[]> {
  return (await get<PendingSaleBatch[]>(SALES_KEY)) ?? []
}

export async function removeSaleBatch(timestamp: string): Promise<void> {
  const pending = (await get<PendingSaleBatch[]>(SALES_KEY)) ?? []
  await set(
    SALES_KEY,
    pending.filter((b) => b.timestamp !== timestamp),
  )
}

export async function queueDayClose(row: DayCloseRow): Promise<void> {
  const pending = (await get<DayCloseRow[]>(CLOSES_KEY)) ?? []
  pending.push(row)
  await set(CLOSES_KEY, pending)
}

export async function getPendingDayCloses(): Promise<DayCloseRow[]> {
  return (await get<DayCloseRow[]>(CLOSES_KEY)) ?? []
}

export async function removeDayClose(id: string): Promise<void> {
  const pending = (await get<DayCloseRow[]>(CLOSES_KEY)) ?? []
  await set(
    CLOSES_KEY,
    pending.filter((c) => c.id !== id),
  )
}

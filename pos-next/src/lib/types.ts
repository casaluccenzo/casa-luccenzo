// Shape of the public schema columns this app actually reads or writes.
// Read from the live Supabase project (casa-lucenzo-dev / Casa Lucenzo), not
// from a migration file — see the PR description for how it was checked.
// No column here is invented; nothing is added to the real tables.

export interface ProductRow {
  id: string
  name: string
  category: string
  price: number // USD, precio base
  price_bs: number | null // Bs fijo del día (pisa la conversión por tasa si está)
  cost: number | null
  stock: number
  hidden: boolean
}

export type PaymentMethod = 'efectivo' | 'pago_movil' | 'divisas' | 'tarjeta'

export interface SaleRow {
  uuid: string
  product_id: string
  name: string
  price: number // USD cobrado
  timestamp: string // ISO; agrupa las líneas de una misma cuenta
  bcv_rate: number
  cost_at_sale: number | null
  location_id: string
  payment_method: PaymentMethod | null
}

export interface BcvRateRow {
  rate_date: string
  bcv_rate: number
}

export interface AppConfigRow {
  id: number
  bcv_rate: number
  use_auto_bcv: boolean
  location_id: string
}

export interface DayCloseTotals {
  items_count: number
  total_usd: number
  total_bs: number
  bcv_rate: number
  declared_cash_bs: number
  difference_bs: number
}

export interface DayCloseRow {
  id: string
  closed_at: string
  device_id: string
  location_id: string
  totals: DayCloseTotals
}

export interface Profile {
  id: string
  username: string
  name: string
  role: 'admin' | 'venta' | 'cocina'
  active: boolean
  location_id: string
}

export interface CartLine {
  productId: string
  name: string
  category: string
  unitPriceUsd: number
  quantity: number
}

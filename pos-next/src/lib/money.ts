const usdFmt = new Intl.NumberFormat('es-VE', {
  style: 'currency',
  currency: 'USD',
  currencyDisplay: 'narrowSymbol',
})
const bsFmt = new Intl.NumberFormat('es-VE', { maximumFractionDigits: 2 })

export function formatUsd(amount: number): string {
  return usdFmt.format(amount)
}

export function formatBs(amount: number): string {
  return `Bs ${bsFmt.format(amount)}`
}

/** Bs por una línea: el precio fijo del día del producto manda sobre la tasa. */
export function lineBs(unitPriceUsd: number, fixedPriceBs: number | null, bcvRate: number): number {
  return fixedPriceBs ?? unitPriceUsd * bcvRate
}

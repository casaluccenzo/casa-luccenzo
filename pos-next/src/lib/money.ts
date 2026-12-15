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

/** Bolívares enteros y céntimos por separado, para mostrar el precio como
    etiqueta de vitrina (entero grande, céntimos chicos). */
export function splitBs(amount: number): { whole: string; cents: string } {
  let whole = Math.trunc(amount)
  let cents = Math.round(Math.abs(amount - whole) * 100)
  if (cents === 100) {
    whole += 1
    cents = 0
  }
  return { whole: bsFmt.format(whole), cents: String(cents).padStart(2, '0') }
}

/** Bs por una línea: el precio fijo del día del producto manda sobre la tasa. */
export function lineBs(unitPriceUsd: number, fixedPriceBs: number | null, bcvRate: number): number {
  return fixedPriceBs ?? unitPriceUsd * bcvRate
}

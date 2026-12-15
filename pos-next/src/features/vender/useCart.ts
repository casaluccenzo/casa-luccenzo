import { useMemo, useReducer } from 'react'
import type { CartLine, ProductRow } from '../../lib/types'

type CartAction =
  | { type: 'add'; product: ProductRow }
  | { type: 'decrement'; productId: string }
  | { type: 'remove'; productId: string }
  | { type: 'clear' }

function reducer(state: CartLine[], action: CartAction): CartLine[] {
  switch (action.type) {
    case 'add': {
      const existing = state.find((l) => l.productId === action.product.id)
      if (existing) {
        return state.map((l) =>
          l.productId === action.product.id ? { ...l, quantity: l.quantity + 1 } : l,
        )
      }
      return [
        ...state,
        {
          productId: action.product.id,
          name: action.product.name,
          category: action.product.category,
          unitPriceUsd: action.product.price,
          quantity: 1,
        },
      ]
    }
    case 'decrement':
      return state
        .map((l) => (l.productId === action.productId ? { ...l, quantity: l.quantity - 1 } : l))
        .filter((l) => l.quantity > 0)
    case 'remove':
      return state.filter((l) => l.productId !== action.productId)
    case 'clear':
      return []
  }
}

export function useCart() {
  const [lines, dispatch] = useReducer(reducer, [])

  const totalUsd = useMemo(
    () => lines.reduce((sum, l) => sum + l.unitPriceUsd * l.quantity, 0),
    [lines],
  )
  const itemCount = useMemo(() => lines.reduce((sum, l) => sum + l.quantity, 0), [lines])

  return {
    lines,
    totalUsd,
    itemCount,
    add: (product: ProductRow) => dispatch({ type: 'add', product }),
    decrement: (productId: string) => dispatch({ type: 'decrement', productId }),
    remove: (productId: string) => dispatch({ type: 'remove', productId }),
    clear: () => dispatch({ type: 'clear' }),
  }
}

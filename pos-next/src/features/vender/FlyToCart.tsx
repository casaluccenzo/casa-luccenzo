import { useEffect, useRef } from 'react'
import { prefersReducedMotion } from '../../lib/motion'

interface Props {
  from: DOMRect
  color: string
  onDone: () => void
}

/** El producto "vuela" de la tarjeta al panel de la cuenta (id="cart-target").
    Usa Web Animations API porque el destino se calcula en runtime; por eso
    chequea prefers-reduced-motion a mano en vez de depender del CSS global. */
export function FlyToCart({ from, color, onDone }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const doneRef = useRef(onDone)

  useEffect(() => {
    doneRef.current = onDone
  })

  useEffect(() => {
    if (prefersReducedMotion()) {
      doneRef.current()
      return
    }
    const el = ref.current
    const target = document.getElementById('cart-target')
    if (!el || !target) {
      doneRef.current()
      return
    }

    const to = target.getBoundingClientRect()
    const dx = to.left + to.width / 2 - (from.left + from.width / 2)
    const dy = to.top + to.height / 2 - (from.top + from.height / 2)

    const anim = el.animate(
      [
        { transform: 'translate(0, 0) scale(1)', opacity: 1 },
        { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 36}px) scale(0.75)`, opacity: 1, offset: 0.6 },
        { transform: `translate(${dx}px, ${dy}px) scale(0.15)`, opacity: 0 },
      ],
      { duration: 480, easing: 'cubic-bezier(.22,.8,.3,1)' },
    )
    anim.onfinish = () => doneRef.current()
    return () => anim.cancel()
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- corre una sola vez: cada vuelo es una instancia nueva (key={flight.id})
  }, [])

  return (
    <div
      ref={ref}
      aria-hidden
      className="pointer-events-none fixed z-50 h-4 w-4 rounded-full shadow-md"
      style={{ left: from.left + from.width / 2 - 8, top: from.top + from.height / 2 - 8, background: color }}
    />
  )
}

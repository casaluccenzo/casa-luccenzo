import type { CSSProperties } from 'react'

interface Props {
  category: string
  name: string
  accent: string
  className?: string
}

/** Ilustración propia del producto (no hay fotos reales todavía). Ver
    productPhotos.ts: en cuanto Gustavo ponga una foto real con el nombre
    del producto, esta ilustración se deja de usar para ese producto. */
export function ProductIllustration({ category, name, accent, className }: Props) {
  const style = { '--ill-accent': accent } as CSSProperties
  return (
    <div className={className} style={style}>
      {pickIllustration(category, name)}
    </div>
  )
}

function pickIllustration(category: string, name: string) {
  const n = name.toLowerCase()
  if (category === 'bebidas') {
    if (n.includes('agua')) return <BottlePlastic />
    if (n.includes('retornable')) return <BottleGlass />
    return <Can />
  }
  if (category === 'dulces') {
    if (n.includes('chocolate') || n.includes('cocosette')) return <ChocolateBar />
    if (n.includes('pirulin')) return <Lollipop />
    return <CandyTwist />
  }
  if (n.includes('especial') || n.includes('4 estaciones') || n.includes('primavera')) {
    return <PastrySpecial />
  }
  return <Pastry />
}

const SHARED = {
  viewBox: '0 0 64 64',
  'aria-hidden': true,
  focusable: false,
} as const

function Pastry() {
  return (
    <svg {...SHARED}>
      <path
        d="M10 34c0-13 10-22 22-22s22 9 22 22-12 18-22 18-22-5-22-18Z"
        fill="var(--ill-accent)"
      />
      <path
        d="M14 35c6 3 10 4 18 4s12-1 18-4"
        fill="none"
        stroke="var(--color-surface)"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray="1 7"
      />
      <path d="M12 32c4-12 12-19 20-19" fill="none" stroke="var(--color-surface)" strokeOpacity="0.4" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

function PastrySpecial() {
  return (
    <svg {...SHARED}>
      <path
        d="M8 36c0-14 10-24 24-24s24 10 24 24-13 19-24 19S8 50 8 36Z"
        fill="var(--ill-accent)"
      />
      <path
        d="M13 37c6 3 11 4 19 4s13-1 19-4"
        fill="none"
        stroke="var(--color-surface)"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray="1 6"
      />
      <circle cx="20" cy="22" r="2" fill="var(--color-surface)" fillOpacity="0.7" />
      <circle cx="30" cy="17" r="2" fill="var(--color-surface)" fillOpacity="0.7" />
      <circle cx="41" cy="19" r="2" fill="var(--color-surface)" fillOpacity="0.7" />
    </svg>
  )
}

function Can() {
  return (
    <svg {...SHARED}>
      <rect x="20" y="10" width="24" height="44" rx="4" fill="var(--ill-accent)" />
      <rect x="20" y="20" width="24" height="10" fill="var(--color-surface)" fillOpacity="0.25" />
      <ellipse cx="32" cy="10" rx="12" ry="3" fill="var(--color-surface)" fillOpacity="0.55" />
    </svg>
  )
}

function BottlePlastic() {
  return (
    <svg {...SHARED}>
      <path d="M26 8h12v8l4 6v32a4 4 0 0 1-4 4H26a4 4 0 0 1-4-4V22l4-6Z" fill="var(--ill-accent)" />
      <rect x="26" y="4" width="12" height="6" rx="2" fill="var(--color-surface)" fillOpacity="0.8" />
      <rect x="22" y="34" width="20" height="8" fill="var(--color-surface)" fillOpacity="0.25" />
    </svg>
  )
}

function BottleGlass() {
  return (
    <svg {...SHARED}>
      <path d="M28 6h8v10l6 8v28a4 4 0 0 1-4 4H26a4 4 0 0 1-4-4V24l6-8Z" fill="var(--ill-accent)" />
      <rect x="28" y="2" width="8" height="6" rx="1.5" fill="var(--color-surface)" fillOpacity="0.8" />
      <path d="M24 30c3 2 13 2 16 0" stroke="var(--color-surface)" strokeOpacity="0.5" strokeWidth="2" fill="none" strokeLinecap="round" />
    </svg>
  )
}

function ChocolateBar() {
  return (
    <svg {...SHARED}>
      <rect x="10" y="18" width="44" height="28" rx="3" fill="var(--ill-accent)" />
      <g stroke="var(--color-surface)" strokeOpacity="0.45" strokeWidth="2">
        <line x1="24" y1="18" x2="24" y2="46" />
        <line x1="40" y1="18" x2="40" y2="46" />
        <line x1="10" y1="32" x2="54" y2="32" />
      </g>
    </svg>
  )
}

function Lollipop() {
  return (
    <svg {...SHARED}>
      <circle cx="32" cy="22" r="16" fill="var(--ill-accent)" />
      <path
        d="M32 22 m-12 0 a12 12 0 0 1 24 0"
        fill="none"
        stroke="var(--color-surface)"
        strokeOpacity="0.5"
        strokeWidth="2.5"
      />
      <path d="M32 38v20" stroke="var(--ill-accent)" strokeWidth="4" strokeLinecap="round" />
    </svg>
  )
}

function CandyTwist() {
  return (
    <svg {...SHARED}>
      <rect x="18" y="22" width="28" height="20" rx="8" fill="var(--ill-accent)" />
      <path d="M18 26 8 20v8l10 4Z" fill="var(--ill-accent)" />
      <path d="M46 26l10-6v8l-10 4Z" fill="var(--ill-accent)" />
    </svg>
  )
}

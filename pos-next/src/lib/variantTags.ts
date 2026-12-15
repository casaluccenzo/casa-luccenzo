// Variantes que se confunden al vender rápido (Malta Retornable vs
// Desechable, Café vs Café Grande). Cada una sale del nombre como etiqueta
// de color, igual que producción v1.0.84. Solo cambia cómo se ve: el
// nombre guardado y lo que se cobra siguen siendo los mismos.
export type VariantKind = 'retornable' | 'desechable' | 'grande' | 'chica' | 'size'

export interface VariantTag {
  kind: VariantKind
  label: string
}

const WORD_TAGS: { kind: VariantKind; re: RegExp; label: string }[] = [
  { kind: 'retornable', re: /\bretornables?\b/gi, label: 'Retornable' },
  { kind: 'desechable', re: /\bdesechables?\b/gi, label: 'Desechable' },
  { kind: 'grande', re: /\bgrandes?\b/gi, label: 'Grande' },
  { kind: 'chica', re: /\b(chicas?|chicos?|minis?)\b/gi, label: 'Chica' },
]

const SIZE_RE = /\b(\d+(?:[.,]\d+)?)\s?(ml|lt|l|gr|g|kg)\b/i

export interface ParsedProductName {
  base: string
  tags: VariantTag[]
}

export function parseVariantTags(name: string): ParsedProductName {
  let base = name
  const tags: VariantTag[] = []

  for (const t of WORD_TAGS) {
    if (t.re.test(base)) {
      tags.push({ kind: t.kind, label: t.label })
      base = base.replace(t.re, '')
    }
  }

  const sizeMatch = base.match(SIZE_RE)
  if (sizeMatch) {
    tags.push({ kind: 'size', label: `${sizeMatch[1]} ${sizeMatch[2]}` })
    base = base.replace(SIZE_RE, '')
  }

  base = base.replace(/\s{2,}/g, ' ').trim()
  return { base: base || name, tags }
}

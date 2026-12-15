const LABELS: Record<string, string> = {
  bebidas: 'Bebidas',
  dulces: 'Dulces',
  empanadas: 'Empanadas',
  minis: 'Minis',
  pastelitos: 'Pastelitos',
}

export function categoryLabel(category: string): string {
  return LABELS[category] ?? category
}

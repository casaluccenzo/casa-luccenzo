import {
  Bread,
  Cake,
  Coffee,
  Cookie,
  BowlFood,
  Tag,
  type IconProps,
} from '@phosphor-icons/react'
import type { ComponentType } from 'react'

const ICONS: Record<string, ComponentType<IconProps>> = {
  bebidas: Coffee,
  dulces: Cake,
  empanadas: Bread,
  minis: BowlFood,
  pastelitos: Cookie,
}

export function categoryIcon(category: string): ComponentType<IconProps> {
  return ICONS[category] ?? Tag
}

// Fotos reales de productos (opcional). Gustavo pone un archivo nombrado
// con el id del producto en src/assets/products/ (ver README ahí) y esta
// foto reemplaza la ilustración para ese producto, sin tocar código.
const modules = import.meta.glob<string>('/src/assets/products/*.{jpg,jpeg,png,webp}', {
  eager: true,
  query: '?url',
  import: 'default',
})

const photos = new Map<string, string>()
for (const [path, url] of Object.entries(modules)) {
  const id = path.split('/').pop()!.replace(/\.[^.]+$/, '')
  photos.set(id, url)
}

export function productPhoto(productId: string): string | undefined {
  return photos.get(productId)
}

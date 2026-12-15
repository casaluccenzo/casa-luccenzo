import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['logo-192.png', 'logo-512.png'],
      manifest: {
        id: 'com.casaluccenzo.pos-next',
        name: 'Casa Lucenzo POS',
        short_name: 'CL POS',
        description: 'Punto de venta de Casa Lucenzo',
        start_url: '/',
        display: 'standalone',
        background_color: '#faf8f5',
        theme_color: '#92400e',
        icons: [
          { src: 'logo-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'logo-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: 'logo-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'logo-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // App shell + JS/CSS/fonts are precached; Supabase calls are never
        // cached here — offline sales go through offlineQueue.ts instead,
        // so a stale cached response can never look like a real server ack.
        globPatterns: ['**/*.{js,css,html,png,jpg,jpeg,webp,svg,woff2}'],
        navigateFallbackDenylist: [/^\/api/],
      },
      devOptions: { enabled: false },
    }),
  ],
})

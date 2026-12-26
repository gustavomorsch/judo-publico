import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

export default defineConfig({
  define: { __COMMIT__: JSON.stringify(commit) },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Rahz Escola',
        short_name: 'Rahz Escola',
        lang: 'pt-BR',
        start_url: '/hoje',
        scope: '/',
        display: 'standalone',
        theme_color: '#172554',
        background_color: '#ffffff',
        icons: [
          { src: '/icons/icone-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icone-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/icone-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,webmanifest}'],
        navigateFallbackDenylist: [/^\/api(?:\/|$)/, /^\/l(?:\/|$)/, /^\/e(?:\/|$)/],
        runtimeCaching: [],
      },
    }),
  ],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: { outDir: 'dist/web', manifest: true },
})

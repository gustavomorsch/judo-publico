import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

export default defineConfig({
  plugins: [react()],
  define: { __COMMIT__: JSON.stringify(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()) },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    projects: [
      { extends: true, test: { name: 'unidade', environment: 'node', testTimeout: 15_000, include: ['src/**/*.test.ts', 'tests/**/*.test.{ts,mjs}'], exclude: ['tests/isolamento/**'] } },
      { extends: true, test: { name: 'isolamento', environment: 'node', testTimeout: 15_000, include: ['tests/isolamento/**/*.test.ts'] } },
      { extends: true, test: { name: 'componente', environment: 'jsdom', include: ['src/**/*.test.tsx'], setupFiles: ['./tests/preparar-telas.ts'] } },
    ],
  },
})

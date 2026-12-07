import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/servidor/esquema.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
})

import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import globals from 'globals'
import hooks from 'eslint-plugin-react-hooks'
import fronteira from './scripts/fronteira-blocos.mjs'
import checarTermos from './scripts/checar-termos.mjs'

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', '.cache/**', '.wrangler/**', 'playwright-report/**', 'test-results/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { languageOptions: { globals: { ...globals.browser, ...globals.node } }, plugins: { blocos: { rules: { 'entrada-publica': fronteira } } }, rules: { 'blocos/entrada-publica': 'error' } },
  {
    files: ['src/blocos/**/*.{ts,tsx,js,mjs}', 'src/encaixes/**/*.{ts,tsx,js,mjs}'],
    ignores: ['**/*.test.ts', '**/*.test.tsx'],
    plugins: { termos: { rules: { 'sem-vocabulario-de-nicho': checarTermos } } },
    rules: { 'termos/sem-vocabulario-de-nicho': 'error' },
  },
  { files: ['**/*.{ts,tsx}'], plugins: { 'react-hooks': hooks }, rules: hooks.configs.recommended.rules },
)

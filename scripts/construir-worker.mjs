import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { builtinModules } from 'node:module'

const modulosNode = new Set(builtinModules.map((nome) => nome.replace(/^node:/, '')))

const pluginWorkersNode = {
  name: 'workers-nodejs-compat',
  setup(esbuild) {
    // O driver pg (CJS) usa require() em módulos do Node e tenta carregar pg-native opcionalmente.
    // Converter require() de built-ins em import ESM estático de node:* evita __require dinâmico no workerd.
    esbuild.onResolve({ filter: /^pg-native$/ }, () => ({ path: 'pg-native', namespace: 'vazio' }))
    esbuild.onLoad({ filter: /.*/, namespace: 'vazio' }, () => ({ contents: 'export default null', loader: 'js' }))
    esbuild.onResolve({ filter: /.*/ }, (args) => {
      if (args.namespace === 'node-cjs-para-esm') {
        return { path: args.path, external: true }
      }
      if (args.path.startsWith('cloudflare:')) {
        return { path: args.path, external: true }
      }
      const nome = args.path.startsWith('node:') ? args.path.slice(5) : args.path
      if (modulosNode.has(nome)) {
        if (args.kind === 'require-call') {
          return { path: nome, namespace: 'node-cjs-para-esm' }
        }
        return { path: `node:${nome}`, external: true }
      }
      return null
    })
    esbuild.onLoad({ filter: /.*/, namespace: 'node-cjs-para-esm' }, (args) => ({
      contents: `import mod from 'node:${args.path}'; module.exports = mod;`,
      loader: 'js',
    }))
  },
}

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
await build({
  entryPoints: ['src/servidor/worker.ts'],
  outfile: 'dist/worker/app.js',
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'browser', 'node'],
  target: 'es2022',
  plugins: [pluginWorkersNode],
  define: { __COMMIT__: JSON.stringify(commit) },
})

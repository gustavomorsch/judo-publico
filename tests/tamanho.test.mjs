import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { execFileSync, spawnSync } from 'node:child_process'
import { medirPacote } from '../scripts/tamanho.mjs'

const pastas = []
afterEach(() => pastas.splice(0).forEach((pasta) => rmSync(pasta, { recursive: true, force: true })))
function preparar(conteudo) {
  const pasta = mkdtempSync(join(tmpdir(), 'rahz-tamanho-'))
  pastas.push(pasta)
  mkdirSync(join(pasta, '.vite'))
  writeFileSync(join(pasta, 'index.html'), '<script type="module" src="/main.js"></script>')
  writeFileSync(join(pasta, 'main.js'), conteudo)
  writeFileSync(join(pasta, 'base.js'), 'export const base = 1')
  writeFileSync(join(pasta, 'tema.css'), 'body { margin: 0 }')
  writeFileSync(join(pasta, '.vite/manifest.json'), JSON.stringify({
    'index.html': { file: 'main.js', isEntry: true, imports: ['base'], css: ['tema.css'], dynamicImports: ['tardia'] },
    base: { file: 'base.js', css: ['tema.css'] },
    tardia: { file: 'tardia.js', isDynamicEntry: true },
  }))
  return pasta
}

describe('teto do pacote inicial', () => {
  it('soma HTML, JS estático e CSS uma vez, sem incluir tela tardia', () => {
    const pasta = preparar('console.info("app")')
    const relatorio = medirPacote(pasta)
    expect(relatorio.arquivos.map((a) => a.arquivo).sort()).toEqual(['base.js', 'index.html', 'main.js', 'tema.css'])
    expect(relatorio.total).toBe(relatorio.arquivos.reduce((soma, a) => soma + a.gzip, 0))
    expect(relatorio.arquivos.find((a) => a.arquivo === 'main.js').gzip).toBe(gzipSync('console.info("app")').length)
    expect(relatorio.aprovado).toBe(true)
    expect(execFileSync('node', ['scripts/tamanho.mjs', pasta], { encoding: 'utf8' })).toContain('APROVADO')
  })

  it('o comando recusa acima de 250 KB gzip com saída não zero', () => {
    // Sequência pseudoaleatória determinística, pouco compressível.
    let estado = 42
    const bytes = Buffer.alloc(300 * 1024)
    for (let i = 0; i < bytes.length; i++) {
      estado ^= estado << 13; estado ^= estado >>> 17; estado ^= estado << 5
      bytes[i] = estado & 255
    }
    const pasta = preparar(bytes)
    expect(medirPacote(pasta).total).toBeGreaterThan(250 * 1024)
    expect(medirPacote(pasta).aprovado).toBe(false)
    const comando = spawnSync('node', ['scripts/tamanho.mjs', pasta], { encoding: 'utf8' })
    expect(comando.status).toBe(1)
    expect(comando.stdout).toContain('REPROVADO')
  })

  it('falha se um recurso do pacote não existe, sem subestimar o total', () => {
    const pasta = preparar('app')
    rmSync(join(pasta, 'tema.css'))
    expect(() => medirPacote(pasta)).toThrow()
  })
})

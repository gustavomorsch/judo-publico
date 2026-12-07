import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'

// Teto temporário de 250 KB durante a fase de teste com o professor (decisão do Gustavo em 28/11/2026).
// Voltar a 200 KB antes de usuários reais, junto com o card de enxugar o pacote inicial.
const teto = 250 * 1024
export function medirPacote(pasta = 'dist/web') {
  const manifest = JSON.parse(readFileSync(resolve(pasta, '.vite/manifest.json'), 'utf8'))
  const recursos = new Set(['index.html'])
  const visitados = new Set()
  function visitar(chave) {
    if (visitados.has(chave)) return
    visitados.add(chave)
    const item = manifest[chave]
    if (!item) throw new Error(`Entrada ausente no manifest: ${chave}`)
    recursos.add(item.file)
    for (const arquivo of [...(item.css ?? []), ...(item.assets ?? [])]) recursos.add(arquivo)
    for (const dependencia of item.imports ?? []) visitar(dependencia)
  }
  visitar('index.html')
  // Inclui também recursos injetados por plugins depois do manifest do Vite.
  const html = readFileSync(resolve(pasta, 'index.html'), 'utf8')
  for (const correspondencia of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
    const url = correspondencia[1]
    if (!/^(?:https?:|data:|#|\/\/)/.test(url)) recursos.add(url.replace(/^\//, '').split('?')[0])
  }
  const arquivos = [...recursos].sort().map((arquivo) => ({
    arquivo,
    gzip: gzipSync(readFileSync(resolve(pasta, arquivo)), { level: 9 }).length,
  }))
  const total = arquivos.reduce((soma, arquivo) => soma + arquivo.gzip, 0)
  return { arquivos, total, teto, aprovado: total <= teto }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const relatorio = medirPacote(process.argv[2])
    for (const item of relatorio.arquivos) console.info(`${item.arquivo}: ${item.gzip} bytes gzip`)
    console.info(`${relatorio.aprovado ? 'APROVADO' : 'REPROVADO'}: ${(relatorio.total / 1024).toFixed(2)} KB gzip, teto de 250 KB (${teto} bytes).`)
    process.exitCode = relatorio.aprovado ? 0 : 1
  } catch (erro) {
    console.error(`Não foi possível medir o pacote: ${erro.message}`)
    process.exitCode = 1
  }
}

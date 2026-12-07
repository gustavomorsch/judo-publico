import { readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

function ciclos(arquivos: Array<{ caminho: string; codigo: string }>) {
  const grafo = new Map<string, Set<string>>()
  for (const { caminho, codigo } of arquivos) {
    const origem = caminho.match(/\/blocos\/([^/]+)\//)?.[1]
    if (!origem) continue
    const blocoOrigem = origem
    const ast = ts.createSourceFile(caminho, codigo, ts.ScriptTarget.Latest, true)
    function visitar(no: ts.Node) {
      let modulo: ts.Node | undefined
      if (ts.isImportDeclaration(no) || ts.isExportDeclaration(no)) modulo = no.moduleSpecifier
      if (ts.isCallExpression(no) && no.expression.kind === ts.SyntaxKind.ImportKeyword) modulo = no.arguments[0]
      if (ts.isImportTypeNode(no) && ts.isLiteralTypeNode(no.argument)) modulo = no.argument.literal
      if (modulo && ts.isStringLiteral(modulo)) {
        const destino = (modulo.text.startsWith('@/')
          ? resolve('src', modulo.text.slice(2))
          : resolve(dirname(caminho), modulo.text)).match(/\/blocos\/([^/]+)(?:\/|$)/)?.[1]
        if (destino && destino !== blocoOrigem) {
          if (!grafo.has(blocoOrigem)) grafo.set(blocoOrigem, new Set())
          grafo.get(blocoOrigem)!.add(destino)
        }
      }
      ts.forEachChild(no, visitar)
    }
    visitar(ast)
  }
  const encontrados: string[] = []
  function percorrer(atual: string, pilha: string[]) {
    if (pilha.includes(atual)) {
      encontrados.push([...pilha, atual].join(' -> '))
      return
    }
    for (const proximo of grafo.get(atual) ?? []) percorrer(proximo, [...pilha, atual])
  }
  for (const bloco of grafo.keys()) percorrer(bloco, [])
  return encontrados
}

function fontes(pasta: string): Array<{ caminho: string; codigo: string }> {
  return readdirSync(pasta, { withFileTypes: true }).flatMap((item) => {
    const caminho = resolve(pasta, item.name)
    if (item.isDirectory()) return fontes(caminho)
    return /\.tsx?$/.test(caminho) && !/\.test\./.test(caminho)
      ? [{ caminho, codigo: readFileSync(caminho, 'utf8') }]
      : []
  })
}

describe('imports entre blocos', () => {
  it('não permite ciclos no código de produção, inclusive imports de tipos', () => {
    expect(ciclos(fontes(resolve('src/blocos')))).toEqual([])
  })
  it.each([
    ["import '../b/index.ts'", "export * from '@/blocos/a'"],
    ["void import('../b')", "import type { A } from '../a'"],
    ["export type B = import('../b').B", "import '../a/index'"],
  ])('detecta dependência circular por AST', (a, b) => {
    expect(ciclos([
      { caminho: resolve('src/blocos/a/prova.ts'), codigo: a },
      { caminho: resolve('src/blocos/b/prova.ts'), codigo: b },
    ])).toContain('a -> b -> a')
  })
})

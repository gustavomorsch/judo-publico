import path from 'node:path'

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { interno: 'Use apenas o index.ts público de outro bloco.' },
  },
  create(context) {
    const raiz = path.resolve('src/blocos') + path.sep
    const origem = path.resolve(context.filename)
    const blocoOrigem = origem.startsWith(raiz) ? origem.slice(raiz.length).split(path.sep)[0] : null
    function conferir(node) {
      const fonte = node.source ?? node.argument
      if (typeof fonte?.value !== 'string') return
      const nome = fonte.value
      const destino = nome.startsWith('@/')
        ? path.resolve('src', nome.slice(2))
        : nome.startsWith('.') ? path.resolve(path.dirname(origem), nome) : null
      if (!destino?.startsWith(raiz)) return
      const [bloco, ...partes] = destino.slice(raiz.length).split(path.sep)
      if (bloco === blocoOrigem) return
      const entrada = partes.join('/')
      if (entrada === '' || /^index(?:\.[cm]?[jt]sx?)?$/.test(entrada)) return
      context.report({ node, messageId: 'interno' })
    }
    return {
      ImportDeclaration: conferir,
      ExportNamedDeclaration: conferir,
      ExportAllDeclaration: conferir,
      ImportExpression: conferir,
      TSImportType: conferir,
    }
  },
}

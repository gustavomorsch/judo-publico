import path from 'node:path'

const PALAVRAS_PROIBIDAS =
  /(?<![a-z0-9])(alunos?|alunas?|turmas?|faixas?|matriculas?|professor(?:es|as?)?|chamadas?)(?![a-z0-9])/i

export function normalizarTextoTermos(texto) {
  return texto
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

export function encontrarTermoProibido(texto) {
  if (typeof texto !== 'string' || !texto) return null
  const encontrado = normalizarTextoTermos(texto).match(PALAVRAS_PROIBIDAS)
  return encontrado ? encontrado[1] : null
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      proibido:
        'Evite vocabulário fixo de nicho ("{{termo}}") em src/blocos/ e src/encaixes/. Use o dicionário de termos (t() ou useTermos()).',
    },
  },
  create(context) {
    const caminhoRelativo = path.relative(process.cwd(), path.resolve(context.filename)).split(path.sep).join('/')

    function reportarSeProibido(node, texto) {
      const termo = encontrarTermoProibido(texto)
      if (termo) {
        context.report({ node, messageId: 'proibido', data: { termo } })
      }
    }

    return {
      Program(node) {
        reportarSeProibido(node, caminhoRelativo)
      },
      Identifier(node) {
        reportarSeProibido(node, node.name)
      },
      JSXIdentifier(node) {
        reportarSeProibido(node, node.name)
      },
      Literal(node) {
        if (typeof node.value === 'string') {
          reportarSeProibido(node, node.value)
        }
      },
      TemplateElement(node) {
        reportarSeProibido(node, node.value?.cooked ?? node.value?.raw ?? '')
      },
      JSXText(node) {
        reportarSeProibido(node, node.value)
      },
    }
  },
}

import { criarTradutorDoEspaco } from '../../src/lib/dicionario.ts'
import { lerParametrosReceita, type ReceitaEspacoDto } from '../../src/lib/receitas.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../src/pacotes/index.ts'

const t = criarTradutorDoEspaco({ pacoteId: PACOTE_ARTES_MARCIAIS.id })
export const receitasDemo: ReceitaEspacoDto[] = PACOTE_ARTES_MARCIAIS.receitas.map((item) => ({
  chave: item.chave, nome: item.nome(t), descricao: item.descricao(t), disponivel: item.disponivel, ligada: false, modo: 'aprovacao',
  campos: item.campos, parametros: lerParametrosReceita(item.campos),
}))
export const receitasUm = receitasDemo.filter((item) => item.chave === 'retencao.cuidado')
// Dicionário de até 40 caracteres, limite aceito pelo núcleo. O catálogo tem oito itens, sem lista livre.
const termoLongo = { singular: 'praticante de artes marciais adaptadas', plural: 'praticantes de artes marciais adaptadas', genero: 'm' as const }
const tLongo = criarTradutorDoEspaco({ pacoteId: PACOTE_ARTES_MARCIAIS.id, dicionario: { cliente: termoLongo, compromisso: termoLongo, vinculo: termoLongo, contato_relacionado: termoLongo } })
export const receitasPiorCaso: ReceitaEspacoDto[] = PACOTE_ARTES_MARCIAIS.receitas.map((item) => ({
  ...receitasDemo.find((receita) => receita.chave === item.chave)!, nome: item.nome(tLongo), descricao: item.descricao(tLongo),
  parametros: Object.fromEntries(item.campos.map((campo) => [campo.chave, campo.maximo])),
}))

export const receitasParaRevisao: ReceitaEspacoDto[] = receitasDemo.map((receita) => receita.chave === 'retencao.cuidado' ? {
  ...receita, parametros: { faltasSeguidas: 3 },
  campos: receita.campos.map((campo) => ({ ...campo, maximo: 2 })),
  revisaoParametros: { faltasSeguidas: 'Informe um número inteiro de 2 a 2.' },
} : receita)

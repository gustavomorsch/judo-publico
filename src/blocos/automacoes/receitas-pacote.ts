import { and, eq, inArray } from 'drizzle-orm'
import {
  esquemaAjusteReceita,
  esquemaParametrosReceita,
  avaliarParametrosReceita,
  type ReceitaEspacoDto,
  type ReceitaPacote,
} from '../../lib/receitas.ts'
import { obterPacote, type Pacote } from '../../pacotes/index.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { criarTradutorDoEspaco, listarMeusEspacosComContextoNoBanco, papelAtendeMinimo } from '../nucleo/index.ts'
import { receitas } from './esquema.ts'

export type ResultadoReceitas<T> = { ok: true; dados: T } | {
  ok: false
  status: 400 | 403 | 404 | 409
  code: string
  message: string
  campos?: Record<string, string>
}

const proibido = { ok: false, status: 403, code: 'FORBIDDEN', message: 'Você não tem permissão para ajustar receitas.' } as const
const naoEncontrada = { ok: false, status: 404, code: 'NOT_FOUND', message: 'Receita não encontrada neste espaço.' } as const

async function catalogoDoEspaco(
  tx: TransacaoNodePg,
  espacoId: string,
  resolverPacote: (id: string) => Pacote | undefined,
) {
  const espaco = (await listarMeusEspacosComContextoNoBanco(tx)).find((item) => item.id === espacoId)
  if (!espaco) return null
  return {
    espaco: { ...espaco, blocosLigados: espaco.blocosLigados ?? [] },
    catalogo: resolverPacote(espaco.pacoteId ?? '')?.receitas ?? [],
  }
}

// A ausência de linha tem significado: padrões do pacote, desligada e em aprovação. Leitura nunca grava.
export async function listarReceitasPacoteNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  resolverPacote = obterPacote,
): Promise<ResultadoReceitas<{ receitas: ReceitaEspacoDto[] }>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return proibido
  const configuracao = await catalogoDoEspaco(tx, contexto.espacoId, resolverPacote)
  if (!configuracao) return naoEncontrada
  const { espaco, catalogo } = configuracao
  const salvas = catalogo.length === 0 ? [] : await tx.select({
    chave: receitas.chave, ligada: receitas.ligada, modo: receitas.modo, parametros: receitas.parametros,
  }).from(receitas).where(and(
    eq(receitas.espacoId, contexto.espacoId), inArray(receitas.chave, catalogo.map((item) => item.chave)),
  )).limit(catalogo.length)
  const t = criarTradutorDoEspaco(espaco)
  return { ok: true, dados: { receitas: catalogo.map((item) => {
    const salva = salvas.find((linha) => linha.chave === item.chave)
    return {
      chave: item.chave, nome: item.nome(t), descricao: item.descricao(t),
      disponivel: item.disponivel && item.blocosNecessarios.every((bloco) => espaco.blocosLigados.includes(bloco)),
      ligada: salva?.ligada ?? false, modo: salva?.modo ?? 'aprovacao',
      ...avaliarParametrosReceita(item.campos, salva?.parametros), campos: item.campos,
    }
  }) } }
}

export async function ajustarReceitaPacoteNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  chave: string,
  entrada: unknown,
  resolverPacote = obterPacote,
): Promise<ResultadoReceitas<{ chave: string }>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return proibido
  const corpo = esquemaAjusteReceita.safeParse(entrada)
  if (!corpo.success) return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Confira os ajustes da receita.' }
  const configuracao = await catalogoDoEspaco(tx, contexto.espacoId, resolverPacote)
  const item: ReceitaPacote | undefined = configuracao?.catalogo.find((receita) => receita.chave === chave)
  if (!item || !configuracao) return naoEncontrada
  const parametros = esquemaParametrosReceita(item.campos).safeParse(corpo.data.parametros)
  if (!parametros.success) {
    const campos: Record<string, string> = {}
    for (const campo of item.campos) {
      if (parametros.error.issues.some((erro) => erro.path[0] === campo.chave)) {
        campos[campo.chave] = `Informe um número inteiro de ${campo.minimo} a ${campo.maximo}.`
      }
    }
    return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Confira os parâmetros da receita. Campos desconhecidos não são aceitos.', campos }
  }
  if (corpo.data.ligada && (!item.disponivel || !item.blocosNecessarios.every((bloco) => configuracao.espaco.blocosLigados.includes(bloco)))) {
    return { ok: false, status: 409, code: 'RECEITA_INDISPONIVEL', message: 'Disponível em breve. Esta receita ainda não pode ser ligada.' }
  }
  // A mudança para automático e a confirmação das receitas de dinheiro ou em massa pertencem à AUT.4.
  if (corpo.data.modo !== 'aprovacao') {
    const [salva] = await tx.select({ modo: receitas.modo }).from(receitas)
      .where(and(eq(receitas.espacoId, contexto.espacoId), eq(receitas.chave, chave))).limit(1).for('update')
    // Desligar preserva um modo já salvo, inclusive numa repetição do pedido; não escolhe automático.
    if (corpo.data.ligada || salva?.modo !== corpo.data.modo) {
      return { ok: false, status: 409, code: 'MODO_INDISPONIVEL', message: 'O modo automático estará disponível com a aprovação de receitas.' }
    }
  }
  const ajuste = { ligada: corpo.data.ligada, modo: corpo.data.modo, parametros: parametros.data }
  await tx.insert(receitas).values({ espacoId: contexto.espacoId, chave, ...ajuste })
    .onConflictDoUpdate({ target: [receitas.espacoId, receitas.chave], set: ajuste })
  return { ok: true, dados: { chave } }
}

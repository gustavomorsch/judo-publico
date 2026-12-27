import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { LIMITE_APROVACOES, type AprovacoesDto, type DecisaoAprovacoes, type DecisoesAprovacoesDto, type ResultadoAprovacoesDto } from '../../lib/aprovacoes.ts'
import { obterPacote } from '../../pacotes/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { criarTradutorDoEspaco, lerConfiguracaoEspacoNoBanco, listarMeusEspacosComContextoNoBanco, obterEventoNoBanco, papelAtendeMinimo } from '../nucleo/index.ts'
import { execucoes, receitas } from './esquema.ts'
import { revisaoPreviaReceita, validarParametros, type DefinicaoReceita } from './receitas.ts'

export async function listarAprovacoesNoBanco(
  tx: TransacaoNodePg, contexto: ContextoSessao, definicoes: readonly DefinicaoReceita[],
): Promise<AprovacoesDto> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) throw new Error('FORBIDDEN')
  const espaco = (await listarMeusEspacosComContextoNoBanco(tx)).find((item) => item.id === contexto.espacoId)
  if (!espaco) throw new Error('FORBIDDEN')
  const t = criarTradutorDoEspaco(espaco)
  const catalogo = obterPacote(espaco.pacoteId ?? '')?.receitas ?? []
  const { fuso } = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
  const linhas = await tx.select({ execucao: execucoes, receita: receitas }).from(execucoes)
    .innerJoin(receitas, and(eq(receitas.espacoId, execucoes.espacoId), eq(receitas.id, execucoes.receitaId)))
    .where(and(eq(execucoes.espacoId, contexto.espacoId), eq(execucoes.situacao, 'aguardando_aprovacao'),
      eq(receitas.ligada, true), sql`${execucoes.criadoEm} >= ${receitas.ligadaEm}`, sql`${execucoes.aguardandoDesde} > clock_timestamp() - interval '48 hours'`,
      definicoes.length ? inArray(receitas.chave, definicoes.map((item) => item.chave)) : sql`false`))
    .orderBy(asc(execucoes.aguardandoDesde), asc(execucoes.id)).limit(LIMITE_APROVACOES + 1)
  const grupos = new Map<string, AprovacoesDto['grupos'][number]>()
  for (const { receita, execucao } of linhas.slice(0, LIMITE_APROVACOES)) {
    let grupo = grupos.get(receita.chave)
    if (!grupo) {
      grupo = { chave: receita.chave, nome: catalogo.find((item) => item.chave === receita.chave)?.nome(t) ?? (receita.chave === 'teste.evento_prepara_mensagem' ? 'Teste de preparação de mensagem' : 'Receita não disponível'), execucoes: [] }
      grupos.set(receita.chave, grupo)
    }
    const definicao = definicoes.find((item) => item.chave === receita.chave)!
    let previa = null
    let revisao = null
    // Savepoint por prévia: erro de uma definição não oculta as outras. A transação da rota é somente leitura.
    try {
      const dados = await tx.transaction(async (subTx) => {
        if (!definicao.previa) return null
        const evento = execucao.gatilhoTipo === 'horario' ? null : await obterEventoNoBanco(subTx, contexto.espacoId, execucao.gatilhoId)
        if (execucao.gatilhoTipo !== 'horario' && (!evento || evento.alvoTipo === 'pedido_titular')) return null
        const ctx = { tx: subTx, espacoId: contexto.espacoId, fuso, agora: new Date(), parametros: validarParametros(definicao, receita.parametros),
          execucaoId: execucao.id, gatilhoId: execucao.gatilhoId, evento }
        const previa = await definicao.previa(ctx)
        return { previa: { destinatario: previa.destinatario, texto: previa.texto }, revisao: await revisaoPreviaReceita(definicao, ctx, receita, previa) }
      })
      previa = dados?.previa ?? null
      revisao = dados?.revisao ?? null
    } catch { /* A tela permite descartar ou tentar carregar novamente, sem expor erro da definição. */ }
    grupo.execucoes.push({ id: execucao.id, previa, revisao,
      expiraEm: new Date(execucao.aguardandoDesde!.getTime() + 48 * 3_600_000).toISOString() })
  }
  return { grupos: [...grupos.values()], haMais: linhas.length > LIMITE_APROVACOES }
}

// Uma transação por item: não mantém travas de receitas diferentes entre decisões do lote.
export async function decidirAprovacoes(
  executar: <T>(fn: (tx: TransacaoNodePg) => Promise<T>) => Promise<T>, entrada: DecisaoAprovacoes,
  contexto: Pick<ContextoSessao, 'espacoId'>,
): Promise<DecisoesAprovacoesDto> {
  const itens: DecisoesAprovacoesDto['itens'] = []
  for (const item of entrada.itens) {
    try {
      const resultado = await executar(async (tx) => {
        const { rows } = await tx.execute(sql`select privado.decidir_execucao_receita(${item.id}::uuid, ${entrada.decisao}, ${item.revisao ?? null}) as resultado`)
        return String((rows[0] as { resultado: string }).resultado)
      })
      itens.push({ id: item.id, resultado })
    } catch (erro) {
      console.error(JSON.stringify({ codigo: extrairCodigoErroBanco(erro), espacoId: contexto.espacoId }))
      itens.push({ id: item.id, resultado: 'FALHOU' })
    }
  }
  const aceitas = itens.filter((item) => ['APROVADA', 'DESCARTADA'].includes(item.resultado)).length
  return { itens, aceitas, falhas: itens.length - aceitas }
}

export async function resultadoAprovacoesNoBanco(tx: TransacaoNodePg, contexto: ContextoSessao, ids: string[]): Promise<ResultadoAprovacoesDto> {
  const linhas = await tx.select({ situacao: execucoes.situacao }).from(execucoes)
    .where(and(eq(execucoes.espacoId, contexto.espacoId), inArray(execucoes.id, ids)))
  return {
    preparadas: linhas.filter((item) => item.situacao === 'executada').length,
    falhas: linhas.filter((item) => item.situacao === 'falhou').length,
    ignoradas: linhas.filter((item) => item.situacao === 'ignorada').length,
    canceladas: linhas.filter((item) => item.situacao === 'cancelada').length,
    pendentes: linhas.filter((item) => item.situacao === 'agendada').length,
    aguardandoAprovacao: linhas.filter((item) => item.situacao === 'aguardando_aprovacao').length,
  }
}

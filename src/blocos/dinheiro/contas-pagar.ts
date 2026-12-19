import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  ESCOPOS_LISTA_CONTAS_PAGAR,
  JANELA_DIAS_CONTAS_PAGAR,
  type ContaPagarDto,
  type EscopoListaContasPagar,
  type ListaContasPagarDto,
  type PagamentoContaPagarDto,
} from '../../lib/contas-pagar.ts'
import { ehDataIsoValida, FORMAS_RECEBIMENTO, obterDiaIsoNoFuso, obterCompetenciaIso, somarDiasIso } from '../../lib/dinheiro.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarId, lerConfiguracaoEspacoNoBanco, registrarEvento, registrarEventosEmLote } from '../nucleo/index.ts'
import { listarNomesPessoasNoBanco, listarOrganizacoesNoBanco } from '../pessoas/index.ts'
import { categorias, contasPagar, pagamentos } from './esquema.ts'
import type { ExecutorTransacaoDinheiro, ResultadoServicoDinheiro } from './servico.ts'

export const esquemaCriarContaPagar = z.object({
  favorecidoPessoaId: z.uuid().optional(),
  favorecidoOrganizacaoId: z.uuid().optional(),
  favorecidoTexto: z.string().trim().min(1).max(160).optional(),
  categoriaId: z.uuid(),
  descricao: z.string().trim().min(1).max(300).optional(),
  valorCentavos: z.number().int().min(1).max(100000000),
  vencimento: z.string().refine(ehDataIsoValida),
  recorrente: z.boolean().default(false),
}).strict().refine((d) => [d.favorecidoPessoaId, d.favorecidoOrganizacaoId, d.favorecidoTexto].filter((v) => v !== undefined).length === 1)
export const esquemaPagarConta = z.object({
  pagoEm: z.iso.datetime({ offset: true }),
  valorCentavos: z.number().int().min(1).max(100000000),
  forma: z.enum(FORMAS_RECEBIMENTO),
}).strict()
export const esquemaIdConta = z.object({ id: z.uuid() })
export const esquemaRecorrenciaConta = z.object({ recorrente: z.boolean() }).strict()
export const esquemaListaContas = z.object({
  pagina: z.coerce.number().int().min(0).max(100000).default(0),
  escopo: z.enum(ESCOPOS_LISTA_CONTAS_PAGAR).default('todas'),
}).strict()
export const esquemaDemoContas = z.object({ data: z.string().refine(ehDataIsoValida).optional() }).strict()
const falha = (status: 400 | 404 | 409, message: string): ResultadoServicoDinheiro<never> => ({
  ok: false, status, code: status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'VALIDATION_FAILED', message,
})
// Mesma trava para gerar, desativar e apagar dados pessoais da série.
async function travarContas(tx: TransacaoNodePg, espacoId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${espacoId}, 1313))`)
}
export async function criarContaPagar(executar: ExecutorTransacaoDinheiro, contexto: ContextoSessao, entrada: unknown): Promise<ResultadoServicoDinheiro<{ id: string }>> {
  const r = esquemaCriarContaPagar.safeParse(entrada)
  if (!r.success) return falha(400, 'Informe favorecido, categoria de despesa, valor positivo e vencimento válido.')
  try {
    return await executar(contexto, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${contexto.espacoId}, 1212))`)
      const [categoria] = await tx.select({ id: categorias.id }).from(categorias).where(and(eq(categorias.espacoId, contexto.espacoId), eq(categorias.id, r.data.categoriaId), eq(categorias.tipo, 'despesa'), eq(categorias.ativa, true))).limit(1)
      if (!categoria) return falha(404, 'Categoria de despesa ativa não encontrada.')
      const [conta] = await tx.insert(contasPagar).values({ ...r.data, espacoId: contexto.espacoId, competencia: obterCompetenciaIso(r.data.vencimento) }).returning({ id: contasPagar.id })
      await registrarEvento(tx, contexto, { tipo: 'dinheiro.conta_criada', alvoTipo: 'conta_pagar', alvoId: conta!.id, dados: { categoriaId: categoria.id, valorCentavos: r.data.valorCentavos, vencimento: r.data.vencimento, recorrente: r.data.recorrente } })
      return { ok: true, dados: conta! }
    })
  } catch (erro) {
    if (extrairCodigoErroBanco(erro) === '23503') return falha(400, 'Favorecido ou categoria inválidos no espaço ativo.')
    throw erro
  }
}
export interface OpcoesListarContasPagar {
  pagina?: number
  escopo?: EscopoListaContasPagar
  agora?: Date
}

export async function listarContasPagar(
  executar: ExecutorTransacaoDinheiro,
  contexto: ContextoSessao,
  opcoes: number | OpcoesListarContasPagar = 0,
): Promise<ListaContasPagarDto> {
  const normalizadas = typeof opcoes === 'number' ? { pagina: opcoes } : opcoes
  const r = esquemaListaContas.parse({
    pagina: normalizadas.pagina ?? 0,
    escopo: normalizadas.escopo ?? 'todas',
  })
  const agora = normalizadas.agora ?? new Date()

  return executar(contexto, async (tx) => {
    const { fuso } = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
    const hoje = obterDiaIsoNoFuso(agora, fuso)
    const ate = somarDiasIso(hoje, JANELA_DIAS_CONTAS_PAGAR)

    const filtroBase = eq(contasPagar.espacoId, contexto.espacoId)
    const filtro =
      r.escopo === 'proximos_30_dias'
        ? and(filtroBase, eq(contasPagar.situacao, 'aberta'), lte(contasPagar.vencimento, ate))
        : r.escopo === 'pagas'
          ? and(filtroBase, eq(contasPagar.situacao, 'paga'))
          : filtroBase

    const ordem =
      r.escopo === 'pagas'
        ? [desc(contasPagar.vencimento), desc(contasPagar.id)]
        : [asc(contasPagar.vencimento), asc(contasPagar.id)]

    const linhas = await tx
      .select({
        conta: contasPagar,
        categoriaNome: categorias.nome,
      })
      .from(contasPagar)
      .innerJoin(
        categorias,
        and(eq(categorias.espacoId, contasPagar.espacoId), eq(categorias.id, contasPagar.categoriaId)),
      )
      .where(filtro)
      .orderBy(...ordem)
      .limit(101)
      .offset(r.pagina * 100)

    const visiveis = linhas.slice(0, 100)
    const contasIds = visiveis.map((l) => l.conta.id)
    const pessoasIds = visiveis
      .map((l) => l.conta.favorecidoPessoaId)
      .filter((id): id is string => id !== null)
    const temOrganizacoes = visiveis.some((l) => l.conta.favorecidoOrganizacaoId !== null)

    const [nomesPessoas, listaOrgs, listaPagamentos] = await Promise.all([
      listarNomesPessoasNoBanco(tx, contexto.espacoId, pessoasIds),
      temOrganizacoes ? listarOrganizacoesNoBanco(tx, contexto.espacoId) : Promise.resolve([]),
      contasIds.length > 0
        ? tx
            .select()
            .from(pagamentos)
            .where(and(eq(pagamentos.espacoId, contexto.espacoId), inArray(pagamentos.contaId, contasIds)))
        : Promise.resolve([]),
    ])

    const nomesOrgs = new Map(listaOrgs.map((org) => [org.id, org.nome]))
    const pagamentosPorConta = new Map<string, PagamentoContaPagarDto>()
    for (const p of listaPagamentos) {
      pagamentosPorConta.set(p.contaId, {
        id: p.id,
        pagoEm: p.pagoEm instanceof Date ? p.pagoEm.toISOString() : String(p.pagoEm),
        valorCentavos: p.valorCentavos,
        forma: p.forma,
      })
    }

    const contas: ContaPagarDto[] = visiveis.map(({ conta, categoriaNome }) => {
      const favorecidoNome =
        conta.favorecidoTexto ??
        (conta.favorecidoPessoaId ? nomesPessoas.get(conta.favorecidoPessoaId) : undefined) ??
        (conta.favorecidoOrganizacaoId ? nomesOrgs.get(conta.favorecidoOrganizacaoId) : undefined) ??
        'Favorecido não identificado'

      return {
        id: conta.id,
        espacoId: conta.espacoId,
        favorecidoPessoaId: conta.favorecidoPessoaId,
        favorecidoOrganizacaoId: conta.favorecidoOrganizacaoId,
        favorecidoTexto: conta.favorecidoTexto,
        favorecidoNome,
        categoriaId: conta.categoriaId,
        categoriaTipo: conta.categoriaTipo,
        categoriaNome,
        descricao: conta.descricao,
        valorCentavos: conta.valorCentavos,
        vencimento: conta.vencimento,
        recorrente: conta.recorrente,
        recorrenciaOrigemId: conta.recorrenciaOrigemId,
        competencia: conta.competencia,
        situacao: conta.situacao,
        criadoEm: conta.criadoEm instanceof Date ? conta.criadoEm.toISOString() : String(conta.criadoEm),
        atualizadoEm:
          conta.atualizadoEm instanceof Date ? conta.atualizadoEm.toISOString() : String(conta.atualizadoEm),
        pagamento: pagamentosPorConta.get(conta.id) ?? null,
      }
    })

    return {
      contas,
      proximaPagina: linhas.length > 100 ? r.pagina + 1 : null,
      hoje,
      ate,
      fuso,
    }
  })
}
export async function alterarRecorrenciaConta(executar: ExecutorTransacaoDinheiro, contexto: ContextoSessao, id: string, recorrente: boolean): Promise<ResultadoServicoDinheiro<{ id: string }>> {
  return executar(contexto, async (tx) => {
    await travarContas(tx, contexto.espacoId)
    const [conta] = await tx.select().from(contasPagar).where(and(eq(contasPagar.espacoId, contexto.espacoId), eq(contasPagar.id, id))).limit(1)
    if (!conta) return falha(404, 'Conta não encontrada.')
    if (conta.recorrenciaOrigemId || conta.situacao === 'cancelada') return falha(409, 'Altere a recorrência na conta original ativa.')
    await tx.update(contasPagar).set({ recorrente }).where(and(eq(contasPagar.espacoId, contexto.espacoId), eq(contasPagar.id, id)))
    await registrarEvento(tx, contexto, { tipo: 'dinheiro.conta_recorrencia_alterada', alvoTipo: 'conta_pagar', alvoId: id, dados: { recorrente } })
    return { ok: true, dados: { id } }
  })
}
export async function pagarConta(executar: ExecutorTransacaoDinheiro, contexto: ContextoSessao, id: string, entrada: unknown): Promise<ResultadoServicoDinheiro<{ id: string }>> {
  const r = esquemaPagarConta.safeParse(entrada)
  if (!r.success) return falha(400, 'Informe data, valor positivo e forma do pagamento.')
  return executar(contexto, async (tx) => {
    const filtro = and(eq(contasPagar.espacoId, contexto.espacoId), eq(contasPagar.id, id))
    const [conta] = await tx.select().from(contasPagar).where(filtro).for('update').limit(1)
    if (!conta) return falha(404, 'Conta não encontrada.')
    if (conta.situacao !== 'aberta') return falha(409, 'A conta já foi paga ou cancelada.')
    if (r.data.valorCentavos !== conta.valorCentavos) return falha(409, 'Informe o valor integral da conta.')
    const [pagamento] = await tx.insert(pagamentos).values({ ...r.data, pagoEm: new Date(r.data.pagoEm), espacoId: contexto.espacoId, contaId: id }).returning({ id: pagamentos.id })
    await tx.update(contasPagar).set({ situacao: 'paga' }).where(filtro)
    await registrarEvento(tx, contexto, { tipo: 'dinheiro.conta_paga', alvoTipo: 'conta_pagar', alvoId: id, dados: { pagamentoId: pagamento!.id, situacao: 'paga', valorCentavos: r.data.valorCentavos, forma: r.data.forma } })
    return { ok: true, dados: pagamento! }
  })
}
export const LIMITE_GERACAO_CONTAS = 100
export async function gerarContasPagarNoBanco(tx: TransacaoNodePg, espacoId: string, opcoes: { agora?: Date; dataReferencia?: string } = {}) {
  if (opcoes.dataReferencia !== undefined && !ehDataIsoValida(opcoes.dataReferencia)) throw new Error('Data inválida.')
  await travarContas(tx, espacoId)
  const { fuso, blocosLigados } = await lerConfiguracaoEspacoNoBanco(tx, espacoId)
  if (!blocosLigados.includes('dinheiro')) return { criadas: 0, limiteAtingido: false }
  const hoje = opcoes.dataReferencia ?? obterDiaIsoNoFuso(opcoes.agora ?? new Date(), fuso)
  // Filtra competências já existentes antes do limite: uma série pronta não bloqueia as seguintes.
  const candidatos = await tx.execute<{ origem: string; vencimento: string; competencia: string }>(sql`
    with meses as (
      select date_trunc('month', ${hoje}::date)::date as mes
      union all select (date_trunc('month', ${hoje}::date) + interval '1 month')::date
    ), candidatos as (
      select c.id as origem, m.mes as competencia,
        (m.mes + (least(extract(day from c.vencimento)::int,
          extract(day from m.mes + interval '1 month - 1 day')::int) - 1))::date as vencimento
      from public.contas_pagar c cross join meses m
      where c.espaco_id = ${espacoId}::uuid and c.recorrente and c.recorrencia_origem_id is null
        and c.situacao <> 'cancelada' and m.mes > date_trunc('month', c.vencimento)
        and not exists (select 1 from public.contas_pagar o where o.espaco_id = c.espaco_id and o.recorrencia_origem_id = c.id and o.competencia = m.mes)
    ) select origem, to_char(vencimento, 'YYYY-MM-DD') as vencimento,
      to_char(competencia, 'YYYY-MM-DD') as competencia from candidatos
      where ${hoje}::date >= vencimento - 15 order by competencia, origem limit ${LIMITE_GERACAO_CONTAS}
  `)
  const criadas: { id: string; origem: string; competencia: string }[] = []
  for (const candidato of candidatos.rows) {
    const id = gerarId()
    const insercao = await tx.execute<{ id: string }>(sql`
      insert into public.contas_pagar (id, espaco_id, favorecido_pessoa_id, favorecido_organizacao_id,
        favorecido_texto, categoria_id, descricao, valor_centavos, vencimento, recorrente, recorrencia_origem_id, competencia)
      select ${id}::uuid, espaco_id, favorecido_pessoa_id, favorecido_organizacao_id, favorecido_texto,
        categoria_id, descricao, valor_centavos, ${candidato.vencimento}::date, false, id, ${candidato.competencia}::date
      from public.contas_pagar where espaco_id = ${espacoId}::uuid and id = ${candidato.origem}::uuid and recorrente
      on conflict (espaco_id, recorrencia_origem_id, competencia) do nothing returning id
    `)
    if (insercao.rows.length) criadas.push({ id, origem: candidato.origem, competencia: candidato.competencia })
  }
  await registrarEventosEmLote(tx, { espacoId }, criadas.map((c) => ({ tipo: 'dinheiro.conta_recorrente_gerada', alvoTipo: 'conta_pagar', alvoId: c.id, dados: { origemId: c.origem, competencia: c.competencia } })))
  return { criadas: criadas.length, limiteAtingido: candidatos.rows.length === LIMITE_GERACAO_CONTAS }
}

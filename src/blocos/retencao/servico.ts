import { and, desc, eq, sql } from 'drizzle-orm'
import type { SituacaoPresenca } from '../../lib/presencas.ts'
import { somarDiasIso } from '../../lib/dinheiro.ts'
import type { PeriodoVinculoCalculo } from '../../lib/frequencia.ts'
import { obterConfiguracaoRetencaoPacote, obterPacote } from '../../pacotes/index.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { listarCompromissosRealizadosNoBanco } from '../agenda/index.ts'
import { obterReferenciasEmAtrasoNoBanco } from '../dinheiro/index.ts'
import { gerarId, lerConfiguracaoEspacoNoBanco, type PapelMembro } from '../nucleo/index.ts'
import { diaNoFuso, listarPessoasDosVinculosSistemaNoBanco } from '../pessoas/index.ts'
import {
  calcularSinaisFrequencia,
  descontarPausas,
  obterPeriodoLeitura,
  somarPontos,
  type PausaCalculo,
  type SinalFinanceiro,
  type SinalFrequencia,
} from './calculo.ts'
import { riscos, riscosFinanceiros } from './esquema.ts'

interface VinculoLido extends PeriodoVinculoCalculo {
  id: string
}

// As três leituras abaixo usam funções estreitas de privado (0122): app_sistema não lê vinculos nem presencas.
async function listarVinculosDosAtivosNoBanco(tx: TransacaoNodePg, hoje: string, desde: string) {
  const { rows } = await tx.execute<{
    vinculo_id: string
    pessoa_id: string
    grupo_id: string
    inicio_em: string
    fim_em: string | null
  }>(sql`
    select vinculo_id::text, pessoa_id::text, grupo_id::text,
      to_char(inicio_em, 'YYYY-MM-DD') as inicio_em, to_char(fim_em, 'YYYY-MM-DD') as fim_em
    from privado.vinculos_ativos_retencao_sistema(${hoje}::date, ${desde}::date)
  `)
  const porPessoa = new Map<string, VinculoLido[]>()
  for (const linha of rows) {
    const lista = porPessoa.get(linha.pessoa_id) ?? []
    lista.push({ id: linha.vinculo_id, grupoId: linha.grupo_id, inicioEm: linha.inicio_em, fimEm: linha.fim_em })
    porPessoa.set(linha.pessoa_id, lista)
  }
  return porPessoa
}

async function listarMarcacoesNoBanco(tx: TransacaoNodePg, inicio: string, fim: string) {
  const { rows } = await tx.execute<{
    pessoa_id: string | null
    marcacoes: Record<string, SituacaoPresenca>
  }>(sql`
    select pessoa_id::text, marcacoes
    from privado.marcacoes_retencao_sistema(${inicio}::date, ${fim}::date)
  `)
  const porPessoa = new Map<string, ReadonlyMap<string, SituacaoPresenca>>()
  let soNaoRegulares: ReadonlySet<string> = new Set()
  for (const linha of rows) {
    if (linha.pessoa_id === null) soNaoRegulares = new Set(Object.keys(linha.marcacoes))
    else porPessoa.set(linha.pessoa_id, new Map(Object.entries(linha.marcacoes)))
  }
  return { porPessoa, soNaoRegulares }
}

async function listarPausasPorVinculoNoBanco(tx: TransacaoNodePg, inicio: string, fim: string) {
  const { rows } = await tx.execute<{ vinculo_id: string; inicio: string; fim: string }>(sql`
    select vinculo_id::text, to_char(inicio, 'YYYY-MM-DD') as inicio, to_char(fim, 'YYYY-MM-DD') as fim
    from privado.pausas_retencao_sistema(${inicio}::date, ${fim}::date)
  `)
  const porVinculo = new Map<string, PausaCalculo[]>()
  for (const linha of rows) {
    const lista = porVinculo.get(linha.vinculo_id) ?? []
    lista.push({ inicio: linha.inicio, fim: linha.fim })
    porVinculo.set(linha.vinculo_id, lista)
  }
  return porVinculo
}

// Quem está com pagamento atrasado: quem é atendido pelo vínculo cobrado e quem paga por si mesmo.
async function listarPessoasEmAtrasoNoBanco(tx: TransacaoNodePg, espacoId: string, vencidasAntesDe: string) {
  const { pagadoresIds, vinculosIds } = await obterReferenciasEmAtrasoNoBanco(
    tx,
    espacoId,
    vencidasAntesDe,
  )
  const atendidas = await listarPessoasDosVinculosSistemaNoBanco(tx, vinculosIds)
  return new Set([...pagadoresIds, ...[...atendidas.values()].map((v) => v.pessoaId)])
}

interface LinhaRisco {
  pessoaId: string
  sinais: readonly { pontos: number }[]
}

async function gravarRiscosNoBanco(
  tx: TransacaoNodePg,
  tabela: 'riscos' | 'riscos_financeiros',
  espacoId: string,
  agora: Date,
  linhas: readonly LinhaRisco[],
) {
  const nome = sql.identifier(tabela)
  const dados = JSON.stringify(
    linhas.map((linha) => ({
      id: gerarId(),
      pessoa_id: linha.pessoaId,
      pontos: somarPontos(linha.sinais),
      sinais: linha.sinais,
    })),
  )
  await tx.execute(sql`
    insert into public.${nome} (id, espaco_id, pessoa_id, calculado_em, pontos, sinais)
    select r.id, ${espacoId}::uuid, r.pessoa_id, ${agora.toISOString()}::timestamptz, r.pontos, r.sinais
    from jsonb_to_recordset(${dados}::jsonb) as r(id uuid, pessoa_id uuid, pontos int, sinais jsonb)
    on conflict (espaco_id, pessoa_id) do update
      set calculado_em = excluded.calculado_em, pontos = excluded.pontos, sinais = excluded.sinais
  `)
  // Quem deixou de ter vínculo ativo sai do alerta: a saída já aconteceu, não há mais o que evitar.
  await tx.execute(sql`
    update public.${nome} r
    set calculado_em = ${agora.toISOString()}::timestamptz, pontos = 0, sinais = '[]'::jsonb
    where r.espaco_id = ${espacoId}::uuid
      and r.sinais <> '[]'::jsonb
      and r.pessoa_id not in (
        select x.pessoa_id from jsonb_to_recordset(${dados}::jsonb) as x(pessoa_id uuid)
      )
  `)
}

// Recalcula o risco de todas as pessoas com vínculo ativo (RET.2). Roda sob app_sistema, uma vez por dia.
// O dia vem de agora, e não da tarefa: uma tentativa atrasada não pode regravar o retrato de ontem.
export async function calcularRiscosDoEspacoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  { agora }: { agora: Date },
): Promise<{ pessoas: number }> {
  const { pacoteId, fuso, blocosLigados } = await lerConfiguracaoEspacoNoBanco(tx, espacoId)
  const configuracao = obterConfiguracaoRetencaoPacote(obterPacote(pacoteId))
  if (!configuracao) return { pessoas: 0 }
  const { pesos, limites } = configuracao

  const hoje = diaNoFuso(agora, fuso)
  const { inicio, fim } = obterPeriodoLeitura(hoje)

  const vinculosPorPessoa = await listarVinculosDosAtivosNoBanco(tx, hoje, inicio)
  const compromissosDesc = await listarCompromissosRealizadosNoBanco(tx, espacoId, { inicio, fim })
  const marcacoes = await listarMarcacoesNoBanco(tx, inicio, fim)
  const pausasPorVinculo = await listarPausasPorVinculoNoBanco(tx, inicio, fim)
  const pessoasEmAtraso =
    pesos.atrasoPagamento > 0 && blocosLigados.includes('dinheiro')
      ? await listarPessoasEmAtrasoNoBanco(tx, espacoId, somarDiasIso(hoje, -limites.diasAtrasoPagamento))
      : new Set<string>()

  const linhasFrequencia: { pessoaId: string; sinais: SinalFrequencia[] }[] = []
  const linhasFinanceiras: { pessoaId: string; sinais: SinalFinanceiro[] }[] = []
  for (const [pessoaId, vinculos] of vinculosPorPessoa) {
    linhasFrequencia.push({
      pessoaId,
      sinais: calcularSinaisFrequencia({
        hoje,
        configuracao,
        compromissosDesc,
        vinculos,
        vinculosSemPausas: vinculos.flatMap((v) => descontarPausas(v, pausasPorVinculo.get(v.id) ?? [])),
        situacaoPorCompromisso: marcacoes.porPessoa.get(pessoaId) ?? new Map(),
        compromissosSoNaoRegulares: marcacoes.soNaoRegulares,
      }),
    })
    linhasFinanceiras.push({
      pessoaId,
      sinais: pessoasEmAtraso.has(pessoaId)
        ? [{ tipo: 'atraso_pagamento', pontos: pesos.atrasoPagamento, dias: limites.diasAtrasoPagamento }]
        : [],
    })
  }

  await gravarRiscosNoBanco(tx, 'riscos', espacoId, agora, linhasFrequencia)
  await gravarRiscosNoBanco(tx, 'riscos_financeiros', espacoId, agora, linhasFinanceiras)
  return { pessoas: linhasFrequencia.length }
}

export interface RiscoAltoBanco {
  pessoaId: string
  sinais: (SinalFrequencia | SinalFinanceiro)[]
}

// Riscos altos visíveis para a sessão, do maior para o menor. Sem verPagamentos, a tabela financeira nem é
// consultada e o total considera só a frequência: quem está em risco apenas por pagamento não aparece.
export async function listarRiscosAltosNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: { pontosRiscoAlto: number; verPagamentos: boolean; limite?: number },
): Promise<{ total: number; itens: RiscoAltoBanco[] }> {
  const pontos = opcoes.verPagamentos
    ? sql<number>`(${riscos.pontos} + coalesce(${riscosFinanceiros.pontos}, 0))`
    : sql<number>`${riscos.pontos}`
  const consulta = tx
    .select({
      pessoaId: riscos.pessoaId,
      sinais: riscos.sinais,
      sinaisFinanceiros: opcoes.verPagamentos ? riscosFinanceiros.sinais : sql<null>`null`,
      total: sql<number>`(count(*) over ())::int`,
    })
    .from(riscos)
    .$dynamic()
  if (opcoes.verPagamentos) {
    consulta.leftJoin(
      riscosFinanceiros,
      and(eq(riscosFinanceiros.espacoId, riscos.espacoId), eq(riscosFinanceiros.pessoaId, riscos.pessoaId)),
    )
  }
  consulta
    .where(and(eq(riscos.espacoId, espacoId), sql`${pontos} >= ${opcoes.pontosRiscoAlto}`))
    .orderBy(desc(pontos), riscos.pessoaId)
  if (opcoes.limite !== undefined) consulta.limit(opcoes.limite)
  const linhas = await consulta

  return {
    total: linhas[0]?.total ?? 0,
    itens: linhas.map((linha) => ({
      pessoaId: linha.pessoaId,
      sinais: [...linha.sinais, ...((linha.sinaisFinanceiros as SinalFinanceiro[] | null) ?? [])],
    })),
  }
}

// Quem está em risco alto para esta sessão. É a única regra: o Hoje e o painel de clientes (GES.3) leem daqui,
// para os dois números nunca divergirem. Devolve null quando o recurso não vale para o espaço.
export async function consultarRiscosAltosNoBanco(
  tx: TransacaoNodePg,
  sessao: { espacoId: string; papel: PapelMembro; blocosLigados: readonly string[] },
  limite?: number,
): Promise<{ total: number; itens: RiscoAltoBanco[] } | null> {
  if (!sessao.blocosLigados.includes('presenca')) return null
  const { pacoteId } = await lerConfiguracaoEspacoNoBanco(tx, sessao.espacoId)
  const configuracao = obterConfiguracaoRetencaoPacote(obterPacote(pacoteId))
  if (!configuracao) return null
  return listarRiscosAltosNoBanco(tx, sessao.espacoId, {
    pontosRiscoAlto: configuracao.pontosRiscoAlto,
    verPagamentos: sessao.papel !== 'equipe' && sessao.blocosLigados.includes('dinheiro'),
    limite,
  })
}

// A rotina é diária e as novas tentativas somam menos de 3 horas: passou disso, o cálculo do dia não rodou.
export const HORAS_CALCULO_VALIDO = 27

// Momento do último cálculo do espaço. Sem nenhuma linha gravada, a rotina ainda não rodou.
export async function obterUltimoCalculoRiscosNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  agora: Date,
): Promise<{ calculadoEm: string; desatualizado: boolean } | null> {
  const [linha] = await tx
    .select({ ultimo: sql<string | Date | null>`max(${riscos.calculadoEm})` })
    .from(riscos)
    .where(eq(riscos.espacoId, espacoId))
  if (!linha?.ultimo) return null
  const calculadoEm = new Date(linha.ultimo)
  return {
    calculadoEm: calculadoEm.toISOString(),
    desatualizado: agora.getTime() - calculadoEm.getTime() > HORAS_CALCULO_VALIDO * 60 * 60 * 1000,
  }
}

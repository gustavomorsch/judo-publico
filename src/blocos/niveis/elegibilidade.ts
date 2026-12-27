import { and, desc, eq, sql, type SQL } from 'drizzle-orm'
import type { z } from 'zod'
import {
  mesesCompletosEntre,
  podeEntrarNaLista,
  somarMesesIso,
  type CandidatoElegibilidadeDto,
  type ConfirmacaoElegibilidadeDto,
  type CriterioNivelDto,
  type EntradaConfirmarElegibilidade,
  type ListaElegibilidadeDto,
  type MotivoSemAvaliacao,
  type NivelResumoDto,
  type RequisitosElegibilidadeDto,
  type ResultadoConfirmacaoDto,
} from '../../lib/elegibilidade.ts'
import type { NivelDto } from '../../lib/niveis.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { idade, listarVinculadosNaDataNoBanco, type PessoaVinculadaNaData } from '../pessoas/index.ts'
import { obterFrequenciaPessoasNoBanco } from '../presenca/index.ts'
import { carregarCriteriosNoBanco } from './criterios.ts'
import { listasElegibilidade, listasElegibilidadeItens } from './esquema.ts'
import { hojeNoEspaco } from './graduacao.ts'
import { progressaoVigenteSql } from './progressao-vigente.ts'
import { erroValidacao, listarNiveis, type ExecutorTransacaoNiveis, type ResultadoServicoNiveis } from './servico.ts'
import { esquemaConfirmarElegibilidade, esquemaMontarElegibilidade, LIMITE_PESSOAS_ELEGIBILIDADE } from './validacao.ts'

const conflito = (message: string) => ({ ok: false, status: 409, code: 'CONFLICT', message }) as const

export interface ProgressaoVigente {
  nivelId: string
  concedidaEm: string
}

export interface FrequenciaApurada {
  presencas: number
  realizadas: number
}

export interface PeriodoApurado {
  inicio: string
  fim: string
}

// A frequência é apurada até hoje, e não até a data da avaliação: o que ainda não aconteceu não conta contra ninguém.
export function periodoDaFrequencia(criterio: CriterioNivelDto, hoje: string): PeriodoApurado {
  return { inicio: somarMesesIso(hoje, -criterio.periodoFrequenciaMeses), fim: hoje }
}

// Regra pura: tempo no nível e idade valem na data da avaliação, nunca hoje.
export function avaliarRequisitos(parametros: {
  criterio: CriterioNivelDto
  dataAvaliacao: string
  concedidaEm: string
  dataNascimento: string | null
  frequencia: FrequenciaApurada
  periodo: PeriodoApurado
}): RequisitosElegibilidadeDto {
  const { criterio, dataAvaliacao, concedidaEm, dataNascimento, frequencia, periodo } = parametros
  const completaEm = somarMesesIso(concedidaEm, criterio.mesesMinimos)
  const anos = idade({ dataNascimento }, dataAvaliacao)
  return {
    tempo: {
      atende: completaEm <= dataAvaliacao,
      minimoMeses: criterio.mesesMinimos,
      meses: mesesCompletosEntre(concedidaEm, dataAvaliacao),
      completaEm,
    },
    // Comparação sem arredondar: 69,6% não alcança 70%, e exatamente 70% alcança. Sem aula, só passa se o mínimo for zero.
    frequencia: {
      atende:
        criterio.frequenciaMinima === 0 ||
        (frequencia.realizadas > 0 && frequencia.presencas * 100 >= criterio.frequenciaMinima * frequencia.realizadas),
      minimo: criterio.frequenciaMinima,
      ...periodo,
      ...frequencia,
    },
    idade:
      criterio.idadeMinima === null
        ? null
        : { atende: anos !== null && anos >= criterio.idadeMinima, minima: criterio.idadeMinima, anos },
  }
}

export function requisitosAtendidos(requisitos: RequisitosElegibilidadeDto): boolean {
  return requisitos.tempo.atende && requisitos.frequencia.atende && requisitos.idade?.atende !== false
}

const resumirNivel = (nivel: NivelDto): NivelResumoDto => ({ id: nivel.id, nome: nivel.nome, cor: nivel.cor })

interface PessoaSituada {
  pessoa: PessoaVinculadaNaData
  progressao: ProgressaoVigente | null
  nivel: NivelDto | null
  proximo: NivelDto | null
  criterio: CriterioNivelDto | null
  // Só existe para quem pode ser avaliado.
  periodo: PeriodoApurado | null
}

function motivoSemAvaliacao(situada: PessoaSituada): MotivoSemAvaliacao {
  if (!situada.nivel) return 'sem_nivel'
  return situada.proximo ? 'sem_criterio' : 'ultimo_nivel'
}

async function progressoesVigentes(tx: TransacaoNodePg, espacoId: string, pessoaIds: string[]) {
  if (pessoaIds.length === 0) return new Map<string, ProgressaoVigente>()
  // Um parâmetro só: com um por pessoa, montar a consulta custaria mais CPU que avaliar a lista.
  const res = await tx.execute<{ pessoa_id: string; nivel_id: string; concedida_em: string }>(sql`
    select distinct on (p.pessoa_id)
      p.pessoa_id::text as pessoa_id,
      p.nivel_id::text as nivel_id,
      to_char(p.concedida_em, 'YYYY-MM-DD') as concedida_em
    from public.progressoes p
    where p.espaco_id = ${espacoId}::uuid
      and p.pessoa_id = any (${`{${pessoaIds.join(',')}}`}::uuid[])
      and ${progressaoVigenteSql('p')}
    order by p.pessoa_id, p.concedida_em desc, p.criado_em desc, p.id desc
  `)
  return new Map(res.rows.map((l) => [l.pessoa_id, { nivelId: l.nivel_id, concedidaEm: l.concedida_em }]))
}

// Identifica o resultado que a pessoa viu na tela. Só entra o que muda a decisão: situação e níveis de cada um.
async function calcularVersao(dataAvaliacao: string, candidatos: readonly CandidatoElegibilidadeDto[]): Promise<string> {
  const linhas = candidatos.map((c) => [c.pessoaId, c.situacao, c.nivel?.id ?? '', c.proximoNivel?.id ?? ''].join(':')).sort()
  const digesto = await crypto.subtle.digest('SHA-256', new TextEncoder().encode([dataAvaliacao, ...linhas].join('\n')))
  return Array.from(new Uint8Array(digesto), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

type ListaCalculada = Pick<ListaElegibilidadeDto, 'versao' | 'criteriosIniciais' | 'candidatos'>

async function calcularLista(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  dataAvaliacao: string,
  agora: Date,
): Promise<ResultadoServicoNiveis<ListaCalculada>> {
  const { espacoId } = contexto
  const hoje = await hojeNoEspaco(tx, contexto, agora)
  if (dataAvaliacao < hoje || dataAvaliacao > somarMesesIso(hoje, 12)) {
    const message = 'Escolha uma data de hoje até um ano à frente.'
    return { ok: false, status: 400, code: 'VALIDATION_FAILED', message, details: { dataAvaliacao: [message] } }
  }
  const pessoas = await listarVinculadosNaDataNoBanco(tx, espacoId, {
    hoje,
    data: dataAvaliacao,
    limite: LIMITE_PESSOAS_ELEGIBILIDADE,
  })
  if (pessoas.length > LIMITE_PESSOAS_ELEGIBILIDADE) {
    return conflito(`A lista passa de ${LIMITE_PESSOAS_ELEGIBILIDADE} pessoas. Fale com a Rahz para montar esta avaliação.`)
  }

  const catalogo = await listarNiveis((_ctx, fn) => fn(tx), contexto, { incluirInativos: true })
  const criterios = await carregarCriteriosNoBanco(tx, espacoId, catalogo)
  const vigentes = await progressoesVigentes(tx, espacoId, pessoas.map((p) => p.pessoaId))

  // O próximo nível e o período são os mesmos para todos do nível: calculados uma vez, e não por pessoa.
  const porNivel = new Map(
    catalogo.map((nivel) => {
      // O catálogo vem em ordem: o primeiro ativo acima, na mesma escala, é o próximo.
      const proximo = catalogo.find((n) => n.ativo && n.escala === nivel.escala && n.ordem > nivel.ordem) ?? null
      const criterio = criterios.get(nivel.id)?.criterio ?? null
      const periodo = proximo && criterio ? periodoDaFrequencia(criterio, hoje) : null
      return [nivel.id, { nivel, proximo, criterio, periodo }] as const
    }),
  )
  const situadas = pessoas.map((pessoa): PessoaSituada => {
    const progressao = vigentes.get(pessoa.pessoaId) ?? null
    const doNivel = progressao ? porNivel.get(progressao.nivelId) : undefined
    return { pessoa, progressao, ...(doNivel ?? { nivel: null, proximo: null, criterio: null, periodo: null }) }
  })
  const avaliaveis = situadas.filter((s) => s.periodo !== null)
  const frequencias = await obterFrequenciaPessoasNoBanco(
    tx,
    espacoId,
    avaliaveis.map((s) => ({ pessoaId: s.pessoa.pessoaId, inicio: s.periodo!.inicio })),
    hoje,
  )

  const candidatos = situadas.map((situada): CandidatoElegibilidadeDto => {
    const { pessoa, progressao, nivel, proximo, criterio, periodo } = situada
    const requisitos = periodo
      ? avaliarRequisitos({
          criterio: criterio!,
          dataAvaliacao,
          concedidaEm: progressao!.concedidaEm,
          dataNascimento: pessoa.dataNascimento,
          frequencia: frequencias.get(pessoa.pessoaId) ?? { presencas: 0, realizadas: 0 },
          periodo,
        })
      : null
    return {
      pessoaId: pessoa.pessoaId,
      nome: pessoa.nome,
      grupos: pessoa.grupos,
      situacao: requisitos === null ? 'sem_avaliacao' : requisitosAtendidos(requisitos) ? 'apto' : 'quase_apto',
      motivoSemAvaliacao: requisitos === null ? motivoSemAvaliacao(situada) : null,
      nivel: nivel ? resumirNivel(nivel) : null,
      proximoNivel: proximo ? resumirNivel(proximo) : null,
      requisitos,
    }
  })
  return {
    ok: true,
    dados: {
      versao: await calcularVersao(dataAvaliacao, candidatos),
      criteriosIniciais: avaliaveis.some((s) => criterios.get(s.nivel!.id)?.inicial === true),
      candidatos,
    },
  }
}

// Confirmar de novo cria outra lista; vale a mais recente de cada pessoa da equipe para a mesma data.
async function ultimaConfirmacao(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  dataAvaliacao: string,
): Promise<ConfirmacaoElegibilidadeDto | null> {
  const [lista] = await tx
    .select({ id: listasElegibilidade.id, confirmadaEm: listasElegibilidade.confirmadaEm })
    .from(listasElegibilidade)
    .where(
      and(
        eq(listasElegibilidade.espacoId, contexto.espacoId),
        eq(listasElegibilidade.dataAvaliacao, dataAvaliacao),
        eq(listasElegibilidade.confirmadaPor, contexto.usuarioId),
      ),
    )
    .orderBy(desc(listasElegibilidade.confirmadaEm), desc(listasElegibilidade.id))
    .limit(1)
  if (!lista) return null
  const decisoes = await tx
    .select({ pessoaId: listasElegibilidadeItens.pessoaId, incluido: listasElegibilidadeItens.incluido })
    .from(listasElegibilidadeItens)
    .where(
      and(eq(listasElegibilidadeItens.espacoId, contexto.espacoId), eq(listasElegibilidadeItens.listaId, lista.id)),
    )
  return { confirmadaEm: lista.confirmadaEm.toISOString(), decisoes }
}

export async function montarElegibilidade(
  executar: ExecutorTransacaoNiveis,
  contexto: ContextoSessao,
  entrada: z.input<typeof esquemaMontarElegibilidade>,
  agora = new Date(),
): Promise<ResultadoServicoNiveis<ListaElegibilidadeDto>> {
  const validado = esquemaMontarElegibilidade.safeParse(entrada)
  if (!validado.success) return erroValidacao(validado.error.issues)
  const { dataAvaliacao } = validado.data
  return executar(contexto, async (tx): Promise<ResultadoServicoNiveis<ListaElegibilidadeDto>> => {
    const lista = await calcularLista(tx, contexto, dataAvaliacao, agora)
    if (!lista.ok) return lista
    const [espaco] = await tx.select({ fuso: espacos.fuso }).from(espacos).where(eq(espacos.id, contexto.espacoId)).limit(1)
    return {
      ok: true,
      dados: {
        dataAvaliacao,
        fuso: espaco!.fuso,
        ...lista.dados,
        ultimaConfirmacao: await ultimaConfirmacao(tx, contexto, dataAvaliacao),
      },
    }
  })
}

// Diz se alguém já confirmou uma lista para a data da avaliação (público de um evento, EVT.1).
export async function existeListaConfirmadaNoBanco(tx: TransacaoNodePg, espacoId: string, dataAvaliacao: string): Promise<boolean> {
  const linhas = await tx
    .select({ id: listasElegibilidade.id })
    .from(listasElegibilidade)
    .where(and(eq(listasElegibilidade.espacoId, espacoId), eq(listasElegibilidade.dataAvaliacao, dataAvaliacao)))
    .limit(1)
  return linhas.length > 0
}

/**
 * Quem ficou marcado nas listas confirmadas. O professor só confere os próprios grupos, então uma data pode ter uma lista
 * por pessoa que confirmou: vale a mais recente de cada uma, e a do dono, que vê todos, dispensa as anteriores a ela.
 */
function incluidosPorData(espacoId: string, filtroData: SQL): SQL {
  return sql`
    with listas as (
      select l.id, l.data_avaliacao, l.confirmada_por, l.confirmada_em, m.papel in ('dono', 'rahz') as completa
      from public.listas_elegibilidade l
      inner join public.membros m on m.espaco_id = l.espaco_id and m.usuario_id = l.confirmada_por
      where l.espaco_id = ${espacoId}::uuid and ${filtroData}
    ),
    valendo as (
      select distinct on (l.data_avaliacao, l.confirmada_por) l.id, l.data_avaliacao, l.confirmada_em
      from listas l
      where not exists (
        select 1 from listas d
        where d.data_avaliacao = l.data_avaliacao and d.completa and d.confirmada_em > l.confirmada_em
      )
      order by l.data_avaliacao, l.confirmada_por, l.confirmada_em desc, l.id desc
    ),
    decisoes as (
      select distinct on (v.data_avaliacao, i.pessoa_id) v.data_avaliacao, i.pessoa_id, i.incluido, i.proximo_nivel_id
      from valendo v
      inner join public.listas_elegibilidade_itens i on i.espaco_id = ${espacoId}::uuid and i.lista_id = v.id
      order by v.data_avaliacao, i.pessoa_id, v.confirmada_em desc, v.id desc
    )
  `
}

export async function listarIncluidosDaListaNoBanco(tx: TransacaoNodePg, espacoId: string, dataAvaliacao: string): Promise<string[]> {
  const res = await tx.execute<{ pessoa_id: string }>(sql`
    ${incluidosPorData(espacoId, sql`l.data_avaliacao = ${dataAvaliacao}::date`)}
    select d.pessoa_id::text as pessoa_id from decisoes d where d.incluido
  `)
  return res.rows.map((linha) => linha.pessoa_id)
}

// Próximo nível de quem ficou marcado, como estava na lista confirmada (EVT.4).
export async function listarProximosDaListaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  dataAvaliacao: string,
): Promise<Map<string, string>> {
  const res = await tx.execute<{ pessoa_id: string; proximo_nivel_id: string }>(sql`
    ${incluidosPorData(espacoId, sql`l.data_avaliacao = ${dataAvaliacao}::date`)}
    select d.pessoa_id::text as pessoa_id, d.proximo_nivel_id::text as proximo_nivel_id
    from decisoes d where d.incluido
  `)
  return new Map(res.rows.map((linha) => [linha.pessoa_id, linha.proximo_nivel_id]))
}

// Datas com lista confirmada a partir de um dia, com quantas pessoas ficaram marcadas. Lista sem ninguém aparece com zero.
export async function listarListasConfirmadasNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  desde: string,
): Promise<{ dataAvaliacao: string; incluidos: number }[]> {
  const res = await tx.execute<{ data_avaliacao: string; incluidos: number }>(sql`
    ${incluidosPorData(espacoId, sql`l.data_avaliacao >= ${desde}::date`)}
    select to_char(v.data_avaliacao, 'YYYY-MM-DD') as data_avaliacao,
      count(distinct d.pessoa_id) filter (where d.incluido)::int as incluidos
    from valendo v
    left join decisoes d on d.data_avaliacao = v.data_avaliacao
    group by v.data_avaliacao
    order by v.data_avaliacao
    limit 50
  `)
  return res.rows.map((linha) => ({ dataAvaliacao: linha.data_avaliacao, incluidos: linha.incluidos }))
}

// Grava a lista conferida. A sugestão é recalculada aqui: o navegador só informa quem ficou marcado e qual lista ele viu.
export async function confirmarElegibilidade(
  executar: ExecutorTransacaoNiveis,
  contexto: ContextoSessao,
  entrada: EntradaConfirmarElegibilidade,
  agora = new Date(),
): Promise<ResultadoServicoNiveis<ResultadoConfirmacaoDto>> {
  const validado = esquemaConfirmarElegibilidade.safeParse(entrada)
  if (!validado.success) return erroValidacao(validado.error.issues)
  const { dataAvaliacao, versao } = validado.data
  const incluidos = new Set(validado.data.incluidos)
  return executar(contexto, async (tx): Promise<ResultadoServicoNiveis<ResultadoConfirmacaoDto>> => {
    const lista = await calcularLista(tx, contexto, dataAvaliacao, agora)
    if (!lista.ok) return lista
    if (lista.dados.versao !== versao) {
      return conflito('Os dados mudaram desde que a lista foi aberta. Atualize a lista e confira de novo.')
    }
    const itens = lista.dados.candidatos
      .filter(podeEntrarNaLista)
      .map((c) => ({ candidato: c, sugerido: c.situacao === 'apto', incluido: incluidos.has(c.pessoaId) }))
      .filter((item) => item.sugerido || item.incluido)
    if (itens.filter((item) => item.incluido).length !== incluidos.size) {
      return conflito('Alguém marcado não pode entrar nesta lista. Atualize a lista e confira de novo.')
    }
    const listaId = gerarId()
    const [gravada] = await tx
      .insert(listasElegibilidade)
      .values({ id: listaId, espacoId: contexto.espacoId, dataAvaliacao, confirmadaPor: contexto.usuarioId })
      .returning({ confirmadaEm: listasElegibilidade.confirmadaEm })
    // Um parâmetro só para todos os itens: com um por coluna, a gravação custa mais CPU que o resto do pedido.
    const linhas = JSON.stringify(
      itens.map(({ candidato, sugerido, incluido }) => ({
        id: gerarId(),
        pessoa_id: candidato.pessoaId,
        nivel_id: candidato.nivel!.id,
        proximo_nivel_id: candidato.proximoNivel!.id,
        sugerido,
        incluido,
      })),
    )
    await tx.execute(sql`
      insert into public.listas_elegibilidade_itens
        (id, espaco_id, lista_id, pessoa_id, nivel_id, proximo_nivel_id, sugerido, incluido)
      select i.id, ${contexto.espacoId}::uuid, ${listaId}::uuid, i.pessoa_id, i.nivel_id, i.proximo_nivel_id, i.sugerido, i.incluido
      from jsonb_to_recordset(${linhas}::jsonb)
        as i(id uuid, pessoa_id uuid, nivel_id uuid, proximo_nivel_id uuid, sugerido boolean, incluido boolean)
    `)
    return {
      ok: true,
      dados: {
        id: listaId,
        confirmadaEm: gravada!.confirmadaEm.toISOString(),
        incluidos: incluidos.size,
        desmarcados: itens.filter((item) => item.sugerido && !item.incluido).length,
        acrescentados: itens.filter((item) => !item.sugerido && item.incluido).length,
      },
    }
  })
}

// Percentual das sugestões mantidas nas listas confirmadas no período. Lista refeita não conta duas vezes.
export async function obterPercentualSugestoesAceitasNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  periodo: { inicio: string; fim: string },
): Promise<number | null> {
  const res = await tx.execute<{ sugeridos: number; aceitos: number }>(sql`
    with vigentes as (
      select distinct on (l.data_avaliacao, l.confirmada_por) l.id
      from public.listas_elegibilidade l
      inner join public.espacos e on e.id = l.espaco_id
      where l.espaco_id = ${espacoId}::uuid
        and (l.confirmada_em at time zone e.fuso)::date between ${periodo.inicio}::date and ${periodo.fim}::date
      order by l.data_avaliacao, l.confirmada_por, l.confirmada_em desc, l.id desc
    )
    select count(*)::int as sugeridos, count(*) filter (where i.incluido)::int as aceitos
    from vigentes v
    inner join public.listas_elegibilidade_itens i on i.espaco_id = ${espacoId}::uuid and i.lista_id = v.id
    where i.sugerido
  `)
  const sugeridos = Number(res.rows[0]?.sugeridos ?? 0)
  return sugeridos === 0 ? null : Math.round((Number(res.rows[0]!.aceitos) / sugeridos) * 100)
}

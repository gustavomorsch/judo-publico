import { eq, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  calcularAusenciasSeguidas,
  calcularPercentualFrequencia,
  calcularResumoFrequenciaPessoa,
  obterPeriodoMes,
  obterPeriodoTresMesesAnteriores,
  validarPeriodoFrequencia,
  type FrequenciaGrupoDto,
  type FrequenciaPessoaDto,
  type FrequenciaPessoaRespostaDto,
  type PeriodoFrequencia,
  type RespostaFrequenciaGruposDto,
} from '../../lib/frequencia.ts'
import type { SituacaoPresenca } from '../../lib/presencas.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  listarCompromissosRealizadosNoBanco,
  listarGruposVisiveisNoBanco,
  type CompromissoRealizadoBanco,
} from '../agenda/index.ts'
import { espacos } from '../nucleo/index.ts'
import {
  listarPeriodosVinculoGrupoNoBanco,
  listarPeriodosVinculoPessoaNoBanco,
} from '../pessoas/index.ts'
import type { ExecutorTransacaoPresenca, ResultadoServicoPresenca } from './servico.ts'

const esquemaUuid = z.string().uuid()

export interface OpcoesFrequencia {
  agora?: () => Date
}

async function obterHojeLocalEspacoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  agoraIso: string,
): Promise<string | null> {
  const linhas = await tx
    .select({
      hojeLocal: sql<string>`to_char((${agoraIso}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
    })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
    .limit(1)
  return linhas[0]?.hojeLocal ?? null
}

function resolverPeriodoInformado(
  periodo: PeriodoFrequencia | undefined,
  hojeLocal: string,
): { ok: true; periodo: PeriodoFrequencia } | { ok: false; message: string } {
  if (!periodo) return { ok: true, periodo: obterPeriodoMes(hojeLocal) }
  return validarPeriodoFrequencia(periodo)
}

// Marcações usadas no cálculo. A visão presenca_atual esconde a "não veio" de um interessado (VND.1); aqui ela entra como
// experimental. Sem isso, a aula só com interessados pareceria uma aula sem marcação, em que todos faltaram.
function marcacoesDosCompromissosSql(espacoId: string, compromissos: SQL): SQL {
  return sql`
    select pa.compromisso_id, pa.pessoa_id, pa.situacao
    from public.presenca_atual pa
    where pa.espaco_id = ${espacoId}::uuid
      and pa.compromisso_id = any (${compromissos})
    union all
    select p.compromisso_id, pl.pessoa_id, 'experimental'
    from public.presencas p
    left join public.presencas_ligacoes pl
      on pl.espaco_id = p.espaco_id
     and pl.presenca_id = p.id
    where p.espaco_id = ${espacoId}::uuid
      and p.compromisso_id = any (${compromissos})
      and p.oportunidade_id is not null
      and p.situacao = 'falta'
  `
}

async function carregarPresencasPessoaNosCompromissos(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
  compromissoIds: readonly string[],
): Promise<{
  situacaoPorCompromisso: Map<string, SituacaoPresenca>
  compromissosSoNaoRegulares: Set<string>
}> {
  const situacaoPorCompromisso = new Map<string, SituacaoPresenca>()
  const compromissosSoNaoRegulares = new Set<string>()
  if (compromissoIds.length === 0) {
    return { situacaoPorCompromisso, compromissosSoNaoRegulares }
  }

  // Consulta por (espaco_id, pessoa_id, compromisso_id), apoiada pelo índice presencas_espaco_pessoa_compromisso_idx.
  const listaIds = sql.join(
    compromissoIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const marcacoesPessoa = await tx.execute<{
    compromisso_id: string
    situacao: SituacaoPresenca
  }>(sql`
    select
      m.compromisso_id::text as compromisso_id,
      m.situacao
    from (${marcacoesDosCompromissosSql(espacoId, sql`array[${listaIds}]`)}) m
    where m.pessoa_id = ${pessoaId}::uuid
    -- Se houver mais de uma, a marcação regular vem por último e vale.
    order by (m.situacao = 'experimental') desc
  `)

  for (const linha of marcacoesPessoa.rows) {
    situacaoPorCompromisso.set(linha.compromisso_id, linha.situacao)
  }

  // Para compromissos em que a pessoa não teve marcação, verifica se existiam apenas registros não regulares
  // (visitante ou experimental), que não devem entrar na base regular.
  const semMarcacao = compromissoIds.filter((id) => !situacaoPorCompromisso.has(id))
  if (semMarcacao.length > 0) {
    const idsSemMarcacao = sql.join(
      semMarcacao.map((id) => sql`${id}::uuid`),
      sql`, `,
    )
    const resumo = await tx.execute<{
      compromisso_id: string
      total_marcacoes: number
      marcacoes_regulares: number
    }>(sql`
      select
        m.compromisso_id::text as compromisso_id,
        count(*)::int as total_marcacoes,
        count(*) filter (where m.situacao in ('presente', 'falta', 'falta_justificada'))::int as marcacoes_regulares
      from (${marcacoesDosCompromissosSql(espacoId, sql`array[${idsSemMarcacao}]`)}) m
      group by m.compromisso_id
    `)
    for (const linha of resumo.rows) {
      if (Number(linha.total_marcacoes) > 0 && Number(linha.marcacoes_regulares) === 0) {
        compromissosSoNaoRegulares.add(linha.compromisso_id)
      }
    }
  }

  return { situacaoPorCompromisso, compromissosSoNaoRegulares }
}

async function carregarPresencasCompromissosNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  compromissoIds: readonly string[],
): Promise<
  Map<
    string,
    {
      totalMarcacoes: number
      marcacoesRegulares: number
      situacaoPorPessoa: Map<string, SituacaoPresenca>
    }
  >
> {
  const mapa = new Map<
    string,
    {
      totalMarcacoes: number
      marcacoesRegulares: number
      situacaoPorPessoa: Map<string, SituacaoPresenca>
    }
  >()
  if (compromissoIds.length === 0) return mapa

  const listaIds = sql.join(
    compromissoIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const res = await tx.execute<{
    compromisso_id: string
    pessoa_id: string | null
    situacao: SituacaoPresenca
  }>(sql`
    select
      m.compromisso_id::text as compromisso_id,
      m.pessoa_id::text as pessoa_id,
      m.situacao
    from (${marcacoesDosCompromissosSql(espacoId, sql`array[${listaIds}]`)}) m
    order by (m.situacao = 'experimental') desc
  `)

  for (const linha of res.rows) {
    let item = mapa.get(linha.compromisso_id)
    if (!item) {
      item = { totalMarcacoes: 0, marcacoesRegulares: 0, situacaoPorPessoa: new Map() }
      mapa.set(linha.compromisso_id, item)
    }
    item.totalMarcacoes += 1
    if (
      linha.situacao === 'presente' ||
      linha.situacao === 'falta' ||
      linha.situacao === 'falta_justificada'
    ) {
      item.marcacoesRegulares += 1
    }
    if (linha.pessoa_id !== null) {
      item.situacaoPorPessoa.set(linha.pessoa_id, linha.situacao)
    }
  }

  return mapa
}

async function calcularResumoPessoaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
  periodoInformado: PeriodoFrequencia | undefined,
  agoraIso: string,
  incluirAusenciasSeguidas: boolean,
): Promise<ResultadoServicoPresenca<FrequenciaPessoaRespostaDto>> {
  const hojeLocal = await obterHojeLocalEspacoNoBanco(tx, espacoId, agoraIso)
  if (!hojeLocal) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Espaço não encontrado.',
    }
  }

  const periodoResolvido = resolverPeriodoInformado(periodoInformado, hojeLocal)
  if (!periodoResolvido.ok) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: periodoResolvido.message,
    }
  }

  const dadosPessoa = await listarPeriodosVinculoPessoaNoBanco(tx, espacoId, pessoaId)
  if (!dadosPessoa) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pessoa não encontrada neste espaço.',
    }
  }

  const periodo = periodoResolvido.periodo
  const periodoTresMeses = obterPeriodoTresMesesAnteriores(periodo.inicio)

  if (dadosPessoa.vinculos.length === 0) {
    return {
      ok: true,
      dados: {
        pessoaId,
        periodo,
        presencas: 0,
        realizadas: 0,
        justificadas: 0,
        faltas: 0,
        percentual: null,
        ausenciasSeguidas: 0,
        mediaTresMesesAnteriores: {
          inicio: periodoTresMeses.inicio,
          fim: periodoTresMeses.fim,
          presencas: 0,
          realizadas: 0,
          justificadas: 0,
          faltas: 0,
          percentual: null,
        },
      },
    }
  }

  const grupoIds = [...new Set(dadosPessoa.vinculos.map((v) => v.grupoId))]
  const inicioMinimo =
    periodoTresMeses.inicio < periodo.inicio ? periodoTresMeses.inicio : periodo.inicio
  const fimPeriodo = periodo.fim > periodoTresMeses.fim ? periodo.fim : periodoTresMeses.fim
  const fimMaximo = incluirAusenciasSeguidas && hojeLocal > fimPeriodo ? hojeLocal : fimPeriodo

  const compromissos = await listarCompromissosRealizadosNoBanco(tx, espacoId, {
    grupoIds,
    inicio: incluirAusenciasSeguidas ? undefined : inicioMinimo,
    fim: fimMaximo,
    incluirSemGrupo: true,
  })

  const { situacaoPorCompromisso, compromissosSoNaoRegulares } =
    await carregarPresencasPessoaNosCompromissos(
      tx,
      espacoId,
      pessoaId,
      compromissos.map((c) => c.id),
    )

  const atual = calcularResumoFrequenciaPessoa({
    compromissos,
    vinculos: dadosPessoa.vinculos,
    situacaoPorCompromisso,
    compromissosSoNaoRegulares,
    periodo,
  })

  const tresMeses = calcularResumoFrequenciaPessoa({
    compromissos,
    vinculos: dadosPessoa.vinculos,
    situacaoPorCompromisso,
    compromissosSoNaoRegulares,
    periodo: periodoTresMeses,
  })

  const seguidas = incluirAusenciasSeguidas
    ? calcularAusenciasSeguidas({
        compromissosDesc: compromissos.filter((c) => c.dia <= hojeLocal),
        vinculos: dadosPessoa.vinculos,
        situacaoPorCompromisso,
        compromissosSoNaoRegulares,
      })
    : 0

  return {
    ok: true,
    dados: {
      pessoaId,
      periodo,
      ...atual,
      ausenciasSeguidas: seguidas,
      mediaTresMesesAnteriores: {
        inicio: periodoTresMeses.inicio,
        fim: periodoTresMeses.fim,
        ...tresMeses,
      },
    },
  }
}

// Serviço presenca.frequencia(pessoaId, periodo) (PRE.7).
export async function frequencia(
  executar: ExecutorTransacaoPresenca,
  contexto: ContextoSessao,
  pessoaId: string,
  periodo?: PeriodoFrequencia,
  opcoes: OpcoesFrequencia = {},
): Promise<ResultadoServicoPresenca<FrequenciaPessoaDto>> {
  if (!esquemaUuid.safeParse(pessoaId).success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador da pessoa inválido.',
    }
  }

  if (periodo) {
    const validado = validarPeriodoFrequencia(periodo)
    if (!validado.ok) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: validado.message,
      }
    }
  }

  const agoraIso = (opcoes.agora ?? (() => new Date()))().toISOString()
  const resultado = await executar(contexto, (tx) =>
    calcularResumoPessoaNoBanco(tx, contexto.espacoId, pessoaId, periodo, agoraIso, false),
  )

  if (!resultado.ok) return resultado
  const { ausenciasSeguidas: _ignorado, ...dadosFrequencia } = resultado.dados
  void _ignorado
  return { ok: true, dados: dadosFrequencia }
}

// Serviço presenca.ausenciasSeguidas(pessoaId) (PRE.7): faltas sem justificativa consecutivas até o último compromisso realizado.
export async function ausenciasSeguidas(
  executar: ExecutorTransacaoPresenca,
  contexto: ContextoSessao,
  pessoaId: string,
  opcoes: OpcoesFrequencia = {},
): Promise<ResultadoServicoPresenca<number>> {
  if (!esquemaUuid.safeParse(pessoaId).success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador da pessoa inválido.',
    }
  }

  const agoraIso = (opcoes.agora ?? (() => new Date()))().toISOString()
  return executar(contexto, async (tx) => {
    const hojeLocal = await obterHojeLocalEspacoNoBanco(tx, contexto.espacoId, agoraIso)
    if (!hojeLocal) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND' as const,
        message: 'Espaço não encontrado.',
      }
    }

    const dadosPessoa = await listarPeriodosVinculoPessoaNoBanco(tx, contexto.espacoId, pessoaId)
    if (!dadosPessoa) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND' as const,
        message: 'Pessoa não encontrada neste espaço.',
      }
    }

    if (dadosPessoa.vinculos.length === 0) {
      return { ok: true as const, dados: 0 }
    }

    const grupoIds = [...new Set(dadosPessoa.vinculos.map((v) => v.grupoId))]
    const compromissos = await listarCompromissosRealizadosNoBanco(tx, contexto.espacoId, {
      grupoIds,
      fim: hojeLocal,
      incluirSemGrupo: true,
    })

    const { situacaoPorCompromisso, compromissosSoNaoRegulares } =
      await carregarPresencasPessoaNosCompromissos(
        tx,
        contexto.espacoId,
        pessoaId,
        compromissos.map((c) => c.id),
      )

    const total = calcularAusenciasSeguidas({
      compromissosDesc: compromissos,
      vinculos: dadosPessoa.vinculos,
      situacaoPorCompromisso,
      compromissosSoNaoRegulares,
    })

    return { ok: true as const, dados: total }
  })
}

// Leitura combinada para a ficha: frequência do mês, média dos 3 meses anteriores e ausências seguidas numa única transação.
export async function obterResumoFrequenciaPessoa(
  executar: ExecutorTransacaoPresenca,
  contexto: ContextoSessao,
  pessoaId: string,
  periodo?: PeriodoFrequencia,
  opcoes: OpcoesFrequencia = {},
): Promise<ResultadoServicoPresenca<FrequenciaPessoaRespostaDto>> {
  if (!esquemaUuid.safeParse(pessoaId).success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador da pessoa inválido.',
    }
  }

  if (periodo) {
    const validado = validarPeriodoFrequencia(periodo)
    if (!validado.ok) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: validado.message,
      }
    }
  }

  const agoraIso = (opcoes.agora ?? (() => new Date()))().toISOString()
  return executar(contexto, (tx) =>
    calcularResumoPessoaNoBanco(tx, contexto.espacoId, pessoaId, periodo, agoraIso, true),
  )
}

async function calcularFrequenciaGruposNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  grupoIds: readonly string[],
  periodo: PeriodoFrequencia,
): Promise<FrequenciaGrupoDto[]> {
  if (grupoIds.length === 0) return []

  const [compromissos, vinculos] = await Promise.all([
    listarCompromissosRealizadosNoBanco(tx, espacoId, {
      grupoIds,
      inicio: periodo.inicio,
      fim: periodo.fim,
    }),
    listarPeriodosVinculoGrupoNoBanco(tx, espacoId, {
      grupoIds,
      inicio: periodo.inicio,
      fim: periodo.fim,
    }),
  ])

  const presencasPorCompromisso = await carregarPresencasCompromissosNoBanco(
    tx,
    espacoId,
    compromissos.map((c) => c.id),
  )

  const compromissosPorGrupo = new Map<string, CompromissoRealizadoBanco[]>()
  for (const c of compromissos) {
    if (!c.grupoId) continue
    const lista = compromissosPorGrupo.get(c.grupoId) ?? []
    lista.push(c)
    compromissosPorGrupo.set(c.grupoId, lista)
  }

  const vinculosPorGrupo = new Map<
    string,
    Array<{ pessoaId: string; inicioEm: string; fimEm: string | null }>
  >()
  for (const v of vinculos) {
    const lista = vinculosPorGrupo.get(v.grupoId) ?? []
    lista.push({ pessoaId: v.pessoaId, inicioEm: v.inicioEm, fimEm: v.fimEm })
    vinculosPorGrupo.set(v.grupoId, lista)
  }

  return grupoIds.map((grupoId) => {
    const compromissosGrupo = compromissosPorGrupo.get(grupoId) ?? []
    const vinculosGrupo = vinculosPorGrupo.get(grupoId) ?? []

    let presencas = 0
    let realizadas = 0
    let justificadas = 0
    let faltas = 0
    let compromissosRealizados = 0

    for (const c of compromissosGrupo) {
      const registroCompromisso = presencasPorCompromisso.get(c.id)
      // Compromisso em que existem apenas marcações de visitante ou experimental não entra na média regular.
      if (
        registroCompromisso &&
        registroCompromisso.totalMarcacoes > 0 &&
        registroCompromisso.marcacoesRegulares === 0
      ) {
        continue
      }

      const pessoasAtivas = new Set<string>()
      for (const v of vinculosGrupo) {
        if (v.inicioEm <= c.dia && (v.fimEm === null || v.fimEm > c.dia)) {
          pessoasAtivas.add(v.pessoaId)
        }
      }

      let elegiveisNoCompromisso = 0
      for (const pessoaId of pessoasAtivas) {
        const situacao = registroCompromisso?.situacaoPorPessoa.get(pessoaId)
        if (situacao === 'experimental' || situacao === 'visitante') continue
        elegiveisNoCompromisso += 1
        realizadas += 1
        if (situacao === 'presente') presencas += 1
        else if (situacao === 'falta_justificada') justificadas += 1
        else if (situacao === 'falta') faltas += 1
      }

      if (elegiveisNoCompromisso > 0) {
        compromissosRealizados += 1
      }
    }

    return {
      grupoId,
      periodo,
      presencas,
      realizadas,
      justificadas,
      faltas,
      percentual: calcularPercentualFrequencia(presencas, realizadas),
      compromissosRealizados,
    }
  })
}

// Serviço presenca.frequenciaGrupo(grupoId, periodo) (PRE.7), sem visitantes.
export async function frequenciaGrupo(
  executar: ExecutorTransacaoPresenca,
  contexto: ContextoSessao,
  grupoId: string,
  periodo?: PeriodoFrequencia,
  opcoes: OpcoesFrequencia = {},
): Promise<ResultadoServicoPresenca<FrequenciaGrupoDto>> {
  if (!esquemaUuid.safeParse(grupoId).success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de grupo inválido.',
    }
  }

  if (periodo) {
    const validado = validarPeriodoFrequencia(periodo)
    if (!validado.ok) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: validado.message,
      }
    }
  }

  const agoraIso = (opcoes.agora ?? (() => new Date()))().toISOString()
  return executar(contexto, async (tx) => {
    const hojeLocal = await obterHojeLocalEspacoNoBanco(tx, contexto.espacoId, agoraIso)
    if (!hojeLocal) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND' as const,
        message: 'Espaço não encontrado.',
      }
    }

    const periodoResolvido = resolverPeriodoInformado(periodo, hojeLocal)
    if (!periodoResolvido.ok) {
      return {
        ok: false as const,
        status: 400 as const,
        code: 'VALIDATION_FAILED' as const,
        message: periodoResolvido.message,
      }
    }

    const gruposVisiveis = await listarGruposVisiveisNoBanco(tx, contexto.espacoId, grupoId)
    if (gruposVisiveis.length === 0) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND' as const,
        message: 'Grupo não encontrado neste espaço.',
      }
    }

    const [item] = await calcularFrequenciaGruposNoBanco(
      tx,
      contexto.espacoId,
      gruposVisiveis,
      periodoResolvido.periodo,
    )
    return { ok: true as const, dados: item! }
  })
}

// Lista a frequência média do período para todos os grupos visíveis ao usuário em uma única transação (sem N+1).
export async function listarFrequenciaGrupos(
  executar: ExecutorTransacaoPresenca,
  contexto: ContextoSessao,
  periodo?: PeriodoFrequencia,
  opcoes: OpcoesFrequencia = {},
): Promise<ResultadoServicoPresenca<RespostaFrequenciaGruposDto>> {
  if (periodo) {
    const validado = validarPeriodoFrequencia(periodo)
    if (!validado.ok) {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: validado.message,
      }
    }
  }

  const agoraIso = (opcoes.agora ?? (() => new Date()))().toISOString()
  return executar(contexto, async (tx) => {
    const hojeLocal = await obterHojeLocalEspacoNoBanco(tx, contexto.espacoId, agoraIso)
    if (!hojeLocal) {
      return {
        ok: false as const,
        status: 404 as const,
        code: 'NOT_FOUND' as const,
        message: 'Espaço não encontrado.',
      }
    }

    const periodoResolvido = resolverPeriodoInformado(periodo, hojeLocal)
    if (!periodoResolvido.ok) {
      return {
        ok: false as const,
        status: 400 as const,
        code: 'VALIDATION_FAILED' as const,
        message: periodoResolvido.message,
      }
    }

    const gruposVisiveis = await listarGruposVisiveisNoBanco(tx, contexto.espacoId)
    const grupos = await calcularFrequenciaGruposNoBanco(
      tx,
      contexto.espacoId,
      gruposVisiveis,
      periodoResolvido.periodo,
    )
    return {
      ok: true as const,
      dados: {
        periodo: periodoResolvido.periodo,
        grupos,
      },
    }
  })
}

// Razão agregada de frequência regular no espaço para o período (SQL agregado, equivalente à regra da PRE.7).
export async function obterFrequenciaMediaEspacoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  periodo: PeriodoFrequencia,
): Promise<number | null> {
  const res = await tx.execute<{
    realizadas: number
    presencas: number
  }>(sql`
    -- Mesmo cuidado de obterFrequenciaPessoasNoBanco: cada tabela é lida uma vez só. Juntar direto com
    -- presenca_atual pode refazer a visão inteira, com as políticas de acesso, para cada par de pessoa e aula.
    with compromissos_do_periodo as materialized (
      select c.id, c.grupo_id, c.dia
      from public.compromissos c
      inner join public.grupos g
        on g.espaco_id = c.espaco_id
       and g.id = c.grupo_id
      where c.espaco_id = ${espacoId}::uuid
        and c.situacao = 'realizada'
        and c.dia >= ${periodo.inicio}::date
        and c.dia <= ${periodo.fim}::date
        and privado.pode_acessar_grupo(g.id)
    ),
    marcacoes as materialized (
      ${marcacoesDosCompromissosSql(espacoId, sql`array(select id from compromissos_do_periodo)`)}
    ),
    vinculos_do_periodo as materialized (
      select v.pessoa_id, v.grupo_id, v.inicio_em, v.fim_em
      from public.vinculos v
      where v.espaco_id = ${espacoId}::uuid
        and v.inicio_em <= ${periodo.fim}::date
        and (v.fim_em is null or v.fim_em > ${periodo.inicio}::date)
    ),
    -- Fica de fora o compromisso que só tem experimental ou visitante.
    compromissos_elegiveis as (
      select c.id, c.grupo_id, c.dia
      from compromissos_do_periodo c
      left join (
        select compromisso_id, bool_or(situacao in ('presente', 'falta', 'falta_justificada')) as regular
        from marcacoes
        group by compromisso_id
      ) m on m.compromisso_id = c.id
      where coalesce(m.regular, true)
    ),
    -- União agrupada no lugar de junção: sem estatísticas do espaço, o banco estima uma linha em marcacoes e
    -- compararia cada par com cada marcação.
    pares_e_marcacoes as (
      select ce.id as compromisso_id, v.pessoa_id, null::text as situacao, true as par
      from compromissos_elegiveis ce
      inner join vinculos_do_periodo v
        on v.grupo_id = ce.grupo_id
       and v.inicio_em <= ce.dia
       and (v.fim_em is null or v.fim_em > ce.dia)
      union all
      select compromisso_id, pessoa_id, situacao, false
      from marcacoes
      where pessoa_id is not null
    ),
    -- max: a marcação regular vale sobre "experimental".
    pares_ativos as (
      select max(situacao) as situacao
      from pares_e_marcacoes
      group by compromisso_id, pessoa_id
      having bool_or(par)
    )
    select
      count(*)::int as realizadas,
      count(*) filter (where situacao = 'presente')::int as presencas
    from pares_ativos
    where situacao is null
       or situacao not in ('experimental', 'visitante')
  `)

  const linha = res.rows[0]
  return calcularPercentualFrequencia(
    Number(linha?.presencas ?? 0),
    Number(linha?.realizadas ?? 0),
  )
}

// Frequência de várias pessoas numa consulta só, com a mesma regra de frequencia() (PRE.7). Cada pessoa tem o seu início.
// Quem não teve compromisso elegível no período não aparece no mapa.
export async function obterFrequenciaPessoasNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pedidos: ReadonlyArray<{ pessoaId: string; inicio: string }>,
  fim: string,
): Promise<Map<string, { presencas: number; realizadas: number }>> {
  if (pedidos.length === 0) return new Map()
  const entrada = JSON.stringify(pedidos.map((p) => ({ pessoa_id: p.pessoaId, inicio: p.inicio })))
  const res = await tx.execute<{ pessoa_id: string; presencas: number; realizadas: number }>(sql`
    with pedidos as (
      select x.pessoa_id, x.inicio
      from jsonb_to_recordset(${entrada}::jsonb) as x(pessoa_id uuid, inicio date)
    ),
    -- Cada tabela é lida uma vez só: as políticas de acesso rodam por linha lida, e juntar direto com
    -- presenca_atual refaria a visão inteira para cada par de pessoa e aula.
    compromissos_do_periodo as materialized (
      select c.id, c.grupo_id, c.dia
      from public.compromissos c
      where c.espaco_id = ${espacoId}::uuid
        and c.situacao = 'realizada'
        and c.dia >= (select min(inicio) from pedidos)
        and c.dia <= ${fim}::date
    ),
    marcacoes as materialized (
      ${marcacoesDosCompromissosSql(espacoId, sql`array(select id from compromissos_do_periodo)`)}
    ),
    vinculos_pedidos as materialized (
      select pd.pessoa_id, pd.inicio, v.grupo_id, v.inicio_em, v.fim_em
      from pedidos pd
      inner join public.vinculos v
        on v.espaco_id = ${espacoId}::uuid
       and v.pessoa_id = pd.pessoa_id
    ),
    -- Fica de fora o compromisso que só tem experimental ou visitante.
    compromissos_elegiveis as (
      select c.id, c.grupo_id, c.dia
      from compromissos_do_periodo c
      left join (
        select compromisso_id, bool_or(situacao in ('presente', 'falta', 'falta_justificada')) as regular
        from marcacoes
        group by compromisso_id
      ) m on m.compromisso_id = c.id
      where coalesce(m.regular, true)
    ),
    -- União agrupada no lugar de junção, como em obterFrequenciaMediaEspacoNoBanco.
    pares_e_marcacoes as (
      select ce.id as compromisso_id, vp.pessoa_id, null::text as situacao, true as par, ce.grupo_id is not null as com_grupo
      from vinculos_pedidos vp
      inner join compromissos_elegiveis ce
        on ce.dia >= vp.inicio
       and vp.inicio_em <= ce.dia
       and (vp.fim_em is null or vp.fim_em > ce.dia)
       and (ce.grupo_id is null or ce.grupo_id = vp.grupo_id)
      union all
      select compromisso_id, pessoa_id, situacao, false, false
      from marcacoes
      where pessoa_id is not null
    ),
    -- max: a marcação regular vale sobre "experimental".
    pares as (
      select pessoa_id, max(situacao) as situacao, bool_or(com_grupo) as com_grupo
      from pares_e_marcacoes
      group by compromisso_id, pessoa_id
      having bool_or(par)
    )
    select
      pessoa_id::text as pessoa_id,
      count(*)::int as realizadas,
      count(*) filter (where situacao = 'presente')::int as presencas
    from pares
    where situacao in ('presente', 'falta', 'falta_justificada')
       or (situacao is null and com_grupo)
    group by pessoa_id
  `)
  return new Map(
    res.rows.map((l) => [l.pessoa_id, { presencas: Number(l.presencas), realizadas: Number(l.realizadas) }]),
  )
}

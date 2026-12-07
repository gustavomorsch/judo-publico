import { and, eq, inArray, sql } from 'drizzle-orm'
import {
  adicionarMesesCompetenciaIso,
  calcularCompetenciasElegiveisNoDia,
  calcularDiaMaximoVencimentoProximoMes,
  calcularValorComDescontoPeriodo,
  ehDataIsoValida,
  montarDescricaoItemCobranca,
  montarDescricaoItemCobrancaComRegra,
  obterCompetenciaIso,
  periodosSeSobrepoem,
  resolverExcecaoCompetencia,
  subtrairDiasIso,
  type RegraPeriodoAplicavel,
  type ResumoGeracaoCobrancasDto,
} from '../../lib/dinheiro.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos } from '../nucleo/index.ts'
import { listarLocaisDosVinculosSistemaNoBanco } from '../pessoas/index.ts'
import { listarAssinaturasACobrarNoBanco, type CursorAssinaturaACobrar } from './assinaturas.ts'
import {
  adquirirTravaGeracaoCobrancasEspaco,
  persistirGrupoItensCobrancaNoBanco,
  type ItemCobrancaGeradoEntrada,
} from './cobrancas.ts'
import { cobrancaItens, ofertas } from './esquema.ts'
import {
  listarPausasAtivasAssinaturasNoBanco,
  listarRegrasPeriodoAtivasNoBanco,
} from './ferias-pausas.ts'

export const LIMITE_PAGINA_ASSINATURAS_GERACAO = 100
export const LIMITE_ITENS_GERACAO_POR_EXECUCAO = 100
export const MAX_PAGINAS_GERACAO_COBRANCAS = 10
const PROFUNDIDADE_MAX_CADEIA_ASSINATURA = 20

interface CandidatoItemGeracao extends ItemCobrancaGeradoEntrada {
  pagadorId: string
  vencimento: string
}

async function lerConfiguracaoGeracaoEspacoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  agoraIso: string,
): Promise<{ hojeEspaco: string; antecedenciaDias: number; blocosLigados: string[] }> {
  const linhas = await tx
    .select({
      hojeEspaco: sql<string>`to_char((${agoraIso}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
      antecedenciaDias: espacos.antecedenciaCobrancaDias,
      blocosLigados: espacos.blocosLigados,
    })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
    .limit(1)

  const linha = linhas[0]
  if (!linha) {
    throw new Error('Espaço ativo não encontrado na transação.')
  }
  return linha
}

function registrarAvisoCorteExecucao(espacoId: string, resumo: ResumoGeracaoCobrancasDto): void {
  // Aviso estruturado sem dado pessoal (padrão do agendador): apenas espacoId e contagens.
  console.warn(
    JSON.stringify({
      rota: 'agendador',
      codigo: 'GERACAO_COBRANCAS_LIMITE_EXECUCAO',
      espacoId,
      assinaturasAvaliadas: resumo.assinaturasAvaliadas,
      itensCriados: resumo.itensCriados,
    }),
  )
}

// Resolve, dentro do próprio bloco dinheiro, a cadeia de assinaturas substituídas cuja competência
// já cobrada impede nova cobrança no mesmo mês:
//   - toda aresta de troca_grupo (mesmo plano transferido entre vínculos);
//   - aresta de troca_oferta apenas quando ambas as ofertas são recorrentes com a mesma periodicidade.
// Troca de periodicidade (ex.: mensal -> anual) interrompe a herança para o novo ciclo começar na troca.
async function listarAncestraisContinuidadeNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  assinaturasIds: readonly string[],
): Promise<Map<string, string[]>> {
  const mapa = new Map<string, string[]>()
  if (assinaturasIds.length === 0) return mapa

  const idsSql = sql.join(
    assinaturasIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )

  const resultado = await tx.execute<{ raiz_id: string; ancestral_id: string }>(sql`
    with recursive cadeia as (
      select
        a.id as raiz_id,
        a.id as atual_id,
        a.assinatura_anterior_id as anterior_id,
        a.origem_criacao,
        o.tipo as oferta_tipo,
        o.periodicidade as oferta_periodicidade,
        1 as profundidade
      from public.assinaturas a
      join public.ofertas o
        on o.espaco_id = a.espaco_id
       and o.id = a.oferta_id
      where a.espaco_id = ${espacoId}::uuid
        and a.id in (${idsSql})
        and a.assinatura_anterior_id is not null

      union all

      select
        c.raiz_id,
        ant.id as atual_id,
        ant.assinatura_anterior_id as anterior_id,
        ant.origem_criacao,
        o_ant.tipo as oferta_tipo,
        o_ant.periodicidade as oferta_periodicidade,
        c.profundidade + 1 as profundidade
      from cadeia c
      join public.assinaturas ant
        on ant.espaco_id = ${espacoId}::uuid
       and ant.id = c.anterior_id
      join public.ofertas o_ant
        on o_ant.espaco_id = ant.espaco_id
       and o_ant.id = ant.oferta_id
      where c.profundidade < ${PROFUNDIDADE_MAX_CADEIA_ASSINATURA}
        and (
          c.origem_criacao = 'troca_grupo'
          or (
            c.origem_criacao = 'troca_oferta'
            and c.oferta_tipo = 'recorrente'
            and o_ant.tipo = 'recorrente'
            and c.oferta_periodicidade is not null
            and c.oferta_periodicidade = o_ant.periodicidade
          )
        )
    )
    select distinct raiz_id::text as raiz_id, atual_id::text as ancestral_id
    from cadeia
    where atual_id <> raiz_id
  `)

  for (const linha of resultado.rows) {
    const lista = mapa.get(linha.raiz_id) ?? []
    lista.push(linha.ancestral_id)
    mapa.set(linha.raiz_id, lista)
  }
  return mapa
}

// Executada sob app_sistema dentro da transação do espaço ativo pela rotina diária (DIN.7).
// Avalia assinaturas vigentes com recebedor = 'espaco' de forma paginada e limitada, pulando no SQL
// as que já possuem todos os itens elegíveis na janela atual, agrupa itens do mesmo pagador e mesmo
// vencimento em uma única cobrança aberta elegível e garante idempotência por (assinatura_id, competencia)
// e pela cadeia de assinatura_anterior_id sob trava por espaço na transação.
export async function gerarCobrancasDoEspacoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: {
    agora?: Date
    dataReferencia?: string
    limitePorPagina?: number
    maxPaginas?: number
    limiteItensPorExecucao?: number
  } = {},
): Promise<ResumoGeracaoCobrancasDto> {
  if (opcoes.dataReferencia !== undefined && !ehDataIsoValida(opcoes.dataReferencia)) {
    throw new RangeError('Data de referência inválida para geração de cobranças.')
  }

  await adquirirTravaGeracaoCobrancasEspaco(tx, espacoId)

  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const configEspaco = await lerConfiguracaoGeracaoEspacoNoBanco(tx, espacoId, agoraIso)
  const dataReferencia = opcoes.dataReferencia ?? configEspaco.hojeEspaco
  const antecedenciaDias = configEspaco.antecedenciaDias

  const limitePorPagina = Math.max(
    Math.trunc(opcoes.limitePorPagina ?? LIMITE_PAGINA_ASSINATURAS_GERACAO),
    1,
  )
  const maxPaginas = Math.max(Math.trunc(opcoes.maxPaginas ?? MAX_PAGINAS_GERACAO_COBRANCAS), 1)
  const limiteItensPorExecucao = Math.max(
    Math.trunc(opcoes.limiteItensPorExecucao ?? LIMITE_ITENS_GERACAO_POR_EXECUCAO),
    1,
  )

  const resumo: ResumoGeracaoCobrancasDto = {
    dataReferencia,
    antecedenciaDias,
    assinaturasAvaliadas: 0,
    assinaturasValorZeroIgnoradas: 0,
    cobrancasCriadas: 0,
    cobrancasAtualizadas: 0,
    itensCriados: 0,
    itensJaExistentes: 0,
    truncado: false,
  }

  // Defesa em profundidade: com o bloco dinheiro desligado no espaço, nada é gerado.
  if (!configEspaco.blocosLigados.includes('dinheiro')) {
    return resumo
  }

  const mesAtual = obterCompetenciaIso(dataReferencia)
  const mesProximo = adicionarMesesCompetenciaIso(mesAtual, 1)
  const fimMesAtual = subtrairDiasIso(mesProximo, 1)
  const fimMesProximo = subtrairDiasIso(adicionarMesesCompetenciaIso(mesProximo, 1), 1)
  const diaMaximoProximoMes = calcularDiaMaximoVencimentoProximoMes(dataReferencia, antecedenciaDias)

  // Carrega em lote uma única vez todas as regras de período ativas do espaço na janela [mesAtual, fimMesProximo].
  const regrasEspaco: RegraPeriodoAplicavel[] = await listarRegrasPeriodoAtivasNoBanco(
    tx,
    espacoId,
    mesAtual,
    fimMesProximo,
  )
  const temRegrasLocais = regrasEspaco.some((r) => r.localId !== null)

  // Só pula recorrentes em SQL por regra geral 'pausar' quando a regra cobre o mês inteiro
  // e não há nenhuma regra de local sobrepondo aquele mês (caso contrário avalia por local).
  const mesCobertoPorPausaGeralSemExcecao = (inicioMes: string, fimMes: string): boolean => {
    const temPausaGeralCompleta = regrasEspaco.some(
      (r) =>
        r.ativa &&
        r.localId === null &&
        r.regra === 'pausar' &&
        r.inicio <= inicioMes &&
        r.fim >= fimMes,
    )
    if (!temPausaGeralCompleta) return false
    return !regrasEspaco.some(
      (r) => r.ativa && r.localId !== null && periodosSeSobrepoem(r, { inicio: inicioMes, fim: fimMes }),
    )
  }

  const pausarGeralMesAtual = mesCobertoPorPausaGeralSemExcecao(mesAtual, fimMesAtual)
  const pausarGeralMesProximo = mesCobertoPorPausaGeralSemExcecao(mesProximo, fimMesProximo)

  let cursor: CursorAssinaturaACobrar | undefined

  for (let pagina = 0; pagina < maxPaginas; pagina += 1) {
    // Solicita 1 registro extra para detectar com precisão se restam mais páginas.
    const loteBruto = await listarAssinaturasACobrarNoBanco(tx, espacoId, dataReferencia, {
      limite: limitePorPagina + 1,
      depois: cursor,
      pularJaCobradas: {
        mesAtual,
        mesProximo,
        diaMaximoProximoMes,
        pausarGeralMesAtual,
        pausarGeralMesProximo,
      },
    })
    if (loteBruto.length === 0) break

    const temProximaPagina = loteBruto.length > limitePorPagina
    const lote = temProximaPagina ? loteBruto.slice(0, limitePorPagina) : loteBruto

    const ofertasIds = [...new Set(lote.map((a) => a.ofertaId))]
    const listaOfertas =
      ofertasIds.length > 0
        ? await tx
            .select({
              id: ofertas.id,
              nome: ofertas.nome,
              tipo: ofertas.tipo,
              periodicidade: ofertas.periodicidade,
            })
            .from(ofertas)
            .where(and(eq(ofertas.espacoId, espacoId), inArray(ofertas.id, ofertasIds)))
        : []
    const mapaOfertas = new Map(listaOfertas.map((o) => [o.id, o]))

    // Carrega pausas e locais dos vínculos das assinaturas recorrentes da página em lote (sem N+1).
    const loteRecorrente = lote.filter(
      (a) => a.pagadorId !== null && a.valorCombinadoCentavos > 0 && mapaOfertas.get(a.ofertaId)?.tipo === 'recorrente',
    )
    const assinaturasRecorrentesIds = loteRecorrente.map((a) => a.id)
    const vinculosRecorrentesIds = loteRecorrente.map((a) => a.vinculoId)

    const [pausasPorAssinatura, locaisPorVinculo] = await Promise.all([
      listarPausasAtivasAssinaturasNoBanco(
        tx,
        espacoId,
        assinaturasRecorrentesIds,
        mesAtual,
        fimMesProximo,
      ),
      temRegrasLocais
        ? listarLocaisDosVinculosSistemaNoBanco(tx, vinculosRecorrentesIds)
        : Promise.resolve(new Map<string, string>()),
    ])

    const candidatosPagina: CandidatoItemGeracao[] = []
    const assinaturasComAnteriorIds: string[] = []

    for (const assinatura of lote) {
      resumo.assinaturasAvaliadas += 1
      if (!assinatura.pagadorId) continue
      if (assinatura.valorCombinadoCentavos <= 0) {
        resumo.assinaturasValorZeroIgnoradas += 1
        continue
      }

      const oferta = mapaOfertas.get(assinatura.ofertaId)
      if (!oferta) continue

      const competenciasElegiveis = calcularCompetenciasElegiveisNoDia({
        tipoOferta: oferta.tipo,
        periodicidade: oferta.periodicidade,
        inicioEm: assinatura.inicioEm,
        fimEm: assinatura.fimEm,
        diaVencimento: assinatura.diaVencimento,
        hoje: dataReferencia,
        antecedenciaDias,
        origemCriacao: assinatura.origemCriacao,
        cicloInicioEm: assinatura.cicloInicioEm,
      })

      let adicionouCandidato = false
      const pausasDaAssinatura = pausasPorAssinatura.get(assinatura.id) ?? []
      const localIdVinculo = locaisPorVinculo.get(assinatura.vinculoId) ?? null

      for (const elegivel of competenciasElegiveis) {
        let valorCentavos = assinatura.valorCombinadoCentavos
        let descricao = montarDescricaoItemCobranca(oferta.nome, elegivel.competencia)

        // Férias, pausas e regras de período valem somente para ofertas recorrentes (créditos não mudam).
        if (oferta.tipo === 'recorrente') {
          const decisao = resolverExcecaoCompetencia({
            vencimento: elegivel.vencimento,
            localId: localIdVinculo,
            pausasAssinatura: pausasDaAssinatura,
            regrasEspaco,
          })
          if (decisao.acao === 'pausar') {
            continue
          }
          if (decisao.acao === 'desconto') {
            valorCentavos = calcularValorComDescontoPeriodo(
              assinatura.valorCombinadoCentavos,
              decisao.percentual,
            )
            descricao = montarDescricaoItemCobrancaComRegra(
              oferta.nome,
              elegivel.competencia,
              decisao.nomeRegra,
            )
          }
        }

        adicionouCandidato = true
        candidatosPagina.push({
          assinaturaId: assinatura.id,
          pagadorId: assinatura.pagadorId,
          vencimento: elegivel.vencimento,
          competencia: elegivel.competencia,
          valorCentavos,
          descricao,
        })
      }

      if (adicionouCandidato && assinatura.assinaturaAnteriorId !== null) {
        assinaturasComAnteriorIds.push(assinatura.id)
      }
    }

    if (candidatosPagina.length > 0) {
      const ancestraisPorAssinatura = await listarAncestraisContinuidadeNoBanco(
        tx,
        espacoId,
        assinaturasComAnteriorIds,
      )

      const assinaturasConsultaSet = new Set<string>(candidatosPagina.map((c) => c.assinaturaId))
      for (const listaAncestrais of ancestraisPorAssinatura.values()) {
        for (const idAncestral of listaAncestrais) {
          assinaturasConsultaSet.add(idAncestral)
        }
      }
      const assinaturasConsultaIds = [...assinaturasConsultaSet]
      const competenciasCandidatas = [...new Set(candidatosPagina.map((c) => c.competencia))]

      const jaExistentes = await tx
        .select({
          assinaturaId: cobrancaItens.assinaturaId,
          competencia: cobrancaItens.competencia,
        })
        .from(cobrancaItens)
        .where(
          and(
            eq(cobrancaItens.espacoId, espacoId),
            inArray(cobrancaItens.assinaturaId, assinaturasConsultaIds),
            inArray(cobrancaItens.competencia, competenciasCandidatas),
          ),
        )

      const chavesExistentes = new Set(
        jaExistentes
          .filter((item): item is { assinaturaId: string; competencia: string } => item.assinaturaId !== null)
          .map((item) => `${item.assinaturaId}:${item.competencia}`),
      )

      const pendentes: CandidatoItemGeracao[] = []
      for (const candidato of candidatosPagina) {
        const chavePropria = `${candidato.assinaturaId}:${candidato.competencia}`
        const ancestrais = ancestraisPorAssinatura.get(candidato.assinaturaId) ?? []
        const jaCobertaPorAncestral = ancestrais.some((idAncestral) =>
          chavesExistentes.has(`${idAncestral}:${candidato.competencia}`),
        )
        if (chavesExistentes.has(chavePropria) || jaCobertaPorAncestral) {
          resumo.itensJaExistentes += 1
          continue
        }
        chavesExistentes.add(chavePropria)
        pendentes.push(candidato)
      }

      const saldoRestante = limiteItensPorExecucao - resumo.itensCriados
      let aPersistir = pendentes
      if (pendentes.length > saldoRestante) {
        aPersistir = pendentes.slice(0, Math.max(saldoRestante, 0))
        resumo.truncado = true
      }

      // Agrupa itens do mesmo pagador e mesmo vencimento numa única cobrança.
      const grupos = new Map<string, { pagadorId: string; vencimento: string; itens: ItemCobrancaGeradoEntrada[] }>()
      for (const item of aPersistir) {
        const chaveGrupo = `${item.pagadorId}:${item.vencimento}`
        const grupo = grupos.get(chaveGrupo) ?? {
          pagadorId: item.pagadorId,
          vencimento: item.vencimento,
          itens: [],
        }
        grupo.itens.push({
          assinaturaId: item.assinaturaId,
          descricao: item.descricao,
          competencia: item.competencia,
          valorCentavos: item.valorCentavos,
        })
        grupos.set(chaveGrupo, grupo)
      }

      for (const grupo of grupos.values()) {
        const resultadoGrupo = await persistirGrupoItensCobrancaNoBanco(tx, {
          espacoId,
          pagadorId: grupo.pagadorId,
          vencimento: grupo.vencimento,
          itens: grupo.itens,
          modo: 'sistema',
          origem: 'rotina_diaria',
          contextoEvento: { espacoId },
        })
        resumo.cobrancasCriadas += resultadoGrupo.cobrancasCriadas
        resumo.cobrancasAtualizadas += resultadoGrupo.cobrancasAtualizadas
        resumo.itensCriados += resultadoGrupo.itensCriados
        resumo.itensJaExistentes += resultadoGrupo.itensJaExistentes
      }
    }

    if (resumo.truncado) {
      registrarAvisoCorteExecucao(espacoId, resumo)
      break
    }

    if (!temProximaPagina) break

    if (resumo.itensCriados >= limiteItensPorExecucao) {
      resumo.truncado = true
      registrarAvisoCorteExecucao(espacoId, resumo)
      break
    }

    if (pagina === maxPaginas - 1) {
      resumo.truncado = true
      registrarAvisoCorteExecucao(espacoId, resumo)
      break
    }

    const ultimo = lote[lote.length - 1]!
    cursor = {
      diaVencimento: ultimo.diaVencimento,
      inicioEm: ultimo.inicioEm,
      id: ultimo.id,
    }
  }

  return resumo
}

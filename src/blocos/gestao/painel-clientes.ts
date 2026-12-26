import { eq, sql } from 'drizzle-orm'
import type { ContextoIndicador, Indicador } from '../../indicadores/tipos.ts'
import { calcularPercentualFrequencia, type FrequenciaGrupoDto } from '../../lib/frequencia.ts'
import { somarDiasIso } from '../../lib/dinheiro.ts'
import { resolverPeriodoIndicador } from '../../lib/indicadores.ts'
import {
  calcularOcupacaoGrupo,
  somarOcupacoes,
  type LocalPainelClientesDto,
  type RespostaPainelClientesDto,
  type RiscoPainelDto,
} from '../../lib/painel-clientes.ts'
import type { BlocoId, MotivoSaidaVinculo } from '../../pacotes/tipos.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { listarGrupos, type GrupoComOcupacao } from '../agenda/index.ts'
import { criarTradutorDoEspaco, espacos, papelAtendeMinimo, sanitizarTrocasDicionario } from '../nucleo/index.ts'
import {
  contarPessoasAtivasNoBanco,
  listarGruposAtivosDasPessoasNoBanco,
  listarMovimentacoesNoBanco,
  listarNomesPessoasNoBanco,
} from '../pessoas/index.ts'
import { listarFrequenciaGrupos } from '../presenca/index.ts'
import { consultarRiscosAltosNoBanco, descreverSinal, obterUltimoCalculoRiscosNoBanco } from '../retencao/index.ts'
import { obterRealizadoContraMetasNoBanco } from './metas.ts'
import type { ExecutorTransacaoGestao, ResultadoServicoGestao } from './servico.ts'

function contarPorMotivo(saidas: readonly { motivo: MotivoSaidaVinculo }[]) {
  const totais = new Map<MotivoSaidaVinculo, number>()
  for (const { motivo } of saidas) totais.set(motivo, (totais.get(motivo) ?? 0) + 1)
  return [...totais]
    .map(([motivo, total]) => ({ motivo, total }))
    .sort((a, b) => b.total - a.total || a.motivo.localeCompare(b.motivo))
}

function montarLocais(
  grupos: readonly GrupoComOcupacao[],
  frequencias: readonly FrequenciaGrupoDto[],
  gruposPorPessoaEmRisco: ReadonlyMap<string, readonly string[]> | null,
): LocalPainelClientesDto[] {
  const frequenciaPorGrupo = new Map(frequencias.map((f) => [f.grupoId, f]))
  // Pessoas distintas: quem está em dois grupos conta em cada linha, e uma vez só no local.
  const contarEmRisco = (ids: readonly string[]) =>
    gruposPorPessoaEmRisco === null
      ? null
      : [...gruposPorPessoaEmRisco.values()].filter((doGrupo) => doGrupo.some((id) => ids.includes(id))).length

  const porLocal = new Map<string, GrupoComOcupacao[]>()
  for (const grupo of grupos) porLocal.set(grupo.localId, [...(porLocal.get(grupo.localId) ?? []), grupo])

  return [...porLocal]
    .map(([localId, doLocal]) => {
      const linhas = doLocal.map((grupo) => ({
        id: grupo.id,
        nome: grupo.nome,
        ocupacao: calcularOcupacaoGrupo(grupo.ativos, grupo.capacidade),
        frequenciaPercentual: frequenciaPorGrupo.get(grupo.id)?.percentual ?? null,
        emRisco: contarEmRisco([grupo.id]),
      }))
      const doMes = doLocal.flatMap((grupo) => frequenciaPorGrupo.get(grupo.id) ?? [])
      return {
        id: localId,
        nome: doLocal[0]!.localNome,
        ocupacao: somarOcupacoes(linhas.map((linha) => linha.ocupacao)),
        // Razão agregada, como na PRE.7: média das médias daria peso igual a grupos de tamanhos diferentes.
        frequenciaPercentual: calcularPercentualFrequencia(
          doMes.reduce((soma, f) => soma + f.presencas, 0),
          doMes.reduce((soma, f) => soma + f.realizadas, 0),
        ),
        emRisco: contarEmRisco(doLocal.map((grupo) => grupo.id)),
        gruposDoLocal: linhas,
      }
    })
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
}

// Painel de clientes do mês atual (GES.3). Cada bloco entrega a sua consulta; aqui só se junta.
export async function obterPainelClientes(
  executar: ExecutorTransacaoGestao,
  contexto: ContextoSessao,
  opcoes: { indicadores?: readonly Indicador[]; agora?: () => Date } = {},
): Promise<ResultadoServicoGestao<RespostaPainelClientesDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para acessar este painel.',
    }
  }

  const agora = (opcoes.agora ?? (() => new Date()))()
  const { espacoId } = contexto

  return executar(contexto, async (tx) => {
    const [espaco] = await tx
      .select({
        fuso: espacos.fuso,
        pacoteId: espacos.pacoteId,
        dicionario: espacos.dicionario,
        blocosLigados: espacos.blocosLigados,
        hoje: sql<string>`to_char((${agora.toISOString()}::timestamptz at time zone ${espacos.fuso})::date, 'YYYY-MM-DD')`,
      })
      .from(espacos)
      .where(eq(espacos.id, espacoId))
      .limit(1)
    if (!espaco) {
      return { ok: false as const, status: 404 as const, code: 'NOT_FOUND', message: 'Espaço não encontrado.' }
    }

    const { hoje, blocosLigados } = espaco
    const resolvido = resolverPeriodoIndicador(undefined, hoje)
    if (!resolvido.ok) throw new Error(resolvido.message)
    const { mes, inicio } = resolvido.periodo
    const t = criarTradutorDoEspaco({
      pacoteId: espaco.pacoteId,
      dicionario: sanitizarTrocasDicionario(espaco.dicionario),
    })
    const naMesmaTransacao = <T,>(_contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) => fn(tx)
    const frequenciaDisponivel = blocosLigados.includes('presenca') && blocosLigados.includes('agenda')

    const ativos = await contarPessoasAtivasNoBanco(tx, espacoId, hoje)
    const ativosNaVespera = await contarPessoasAtivasNoBanco(tx, espacoId, somarDiasIso(inicio, -1))
    const { entradas, saidas } = await listarMovimentacoesNoBanco(tx, espacoId, { inicio, fim: hoje })

    const riscos = await consultarRiscosAltosNoBanco(tx, { espacoId, papel: contexto.papel, blocosLigados })
    const ultimoCalculo = riscos && (await obterUltimoCalculoRiscosNoBanco(tx, espacoId, agora))
    const emRisco = ultimoCalculo ? riscos.itens : []
    const gruposEmRisco = await listarGruposAtivosDasPessoasNoBanco(tx, espacoId, hoje, emRisco.map((r) => r.pessoaId))

    const grupos = blocosLigados.includes('agenda')
      ? await listarGrupos(naMesmaTransacao, contexto, { incluirEncerrados: true, agora })
      : null
    const frequencias = frequenciaDisponivel
      ? await listarFrequenciaGrupos(naMesmaTransacao, contexto, undefined, { agora: () => agora })
      : null
    if (frequencias && !frequencias.ok) throw new Error('Frequência do mês indisponível.')

    const nomes = await listarNomesPessoasNoBanco(
      tx,
      espacoId,
      [...entradas, ...saidas, ...emRisco].map((item) => item.pessoaId),
    )
    const nomesGrupos = new Map(grupos?.map((grupo) => [grupo.id, grupo.nome]))
    const identificar = (pessoaId: string, gruposIds: readonly string[]) => ({
      pessoaId,
      nome: nomes.get(pessoaId) ?? t('cliente', { maiuscula: true }),
      grupos: gruposIds.flatMap((id) => (nomesGrupos.has(id) ? [{ id, nome: nomesGrupos.get(id)! }] : [])),
    })

    const risco: RiscoPainelDto | null = riscos && {
      calculadoEm: ultimoCalculo?.calculadoEm ?? null,
      desatualizado: ultimoCalculo?.desatualizado ?? false,
      pessoas: emRisco.map((item) => ({
        ...identificar(item.pessoaId, gruposEmRisco.get(item.pessoaId) ?? []),
        sinais: item.sinais.map((sinal) => descreverSinal(sinal, t)),
      })),
    }

    const indicadoresDoPainel: string[] = ['pessoas.clientes_ativos', 'pessoas.entradas']
    if (frequenciaDisponivel) {
      indicadoresDoPainel.push('presenca.frequencia_media')
    }
    const contextoIndicador: ContextoIndicador = {
      tx,
      espacoId,
      usuarioId: contexto.usuarioId,
      papel: contexto.papel,
      blocosLigados: blocosLigados as BlocoId[],
      fuso: espaco.fuso,
      agora,
      dataHoje: hoje,
      t,
    }
    const metasPainel = opcoes.indicadores
      ? (
          await obterRealizadoContraMetasNoBanco(contextoIndicador, resolvido.periodo, {
            indicadores: opcoes.indicadores,
            indicadorIds: indicadoresDoPainel,
          })
        ).filter((item) => item.disponibilidade === 'disponivel')
      : []

    return {
      ok: true as const,
      dados: {
        mes,
        hoje,
        fuso: espaco.fuso,
        ativos,
        variacaoNoMes: ativos - ativosNaVespera,
        entradas: entradas.map((e) => ({ ...identificar(e.pessoaId, e.gruposIds), dia: e.dia, retorno: e.retorno })),
        saidas: saidas.map((s) => ({ ...identificar(s.pessoaId, s.gruposIds), dia: s.dia, motivo: s.motivo })),
        saidasPorMotivo: contarPorMotivo(saidas),
        risco,
        frequenciaDisponivel,
        // Grupo encerrado só aparece enquanto ainda tiver alguém ativo, para a tabela explicar todos os ativos.
        locais:
          grupos &&
          montarLocais(
            grupos.filter((grupo) => grupo.ativa || grupo.ativos > 0),
            frequencias?.dados.grupos ?? [],
            ultimoCalculo ? gruposEmRisco : null,
          ),
        metas: metasPainel,
      },
    }
  })
}

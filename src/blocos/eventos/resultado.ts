import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  RESULTADOS_EVENTO,
  type InscritoPresencaDto,
  type PresencaEventoDto,
  type ResultadoEvento,
} from '../../lib/eventos.ts'
import { RecusaItemFila } from '../../lib/fila-recusa.ts'
import { obterPacote, obterTiposEventoPacote } from '../../pacotes/index.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  concederNivelDaAvaliacaoNoBanco,
  corrigirProgressaoNoBanco,
  lerBaseDaAvaliacaoNoBanco,
  listarAlvosDaAvaliacaoNoBanco,
  listarNiveisDasProgressoesVigentesNoBanco,
  travarGraduacaoDaPessoaNoBanco,
  type AlvoAvaliacao,
  type BaseAvaliacao,
} from '../niveis/index.ts'
import { blocoLigado, espacos, listarEventosDoAlvoNoBanco, papelAtendeMinimo, registrarEvento } from '../nucleo/index.ts'
import { listarNomesPessoasNoBanco } from '../pessoas/index.ts'
import { eventosEspaco, inscricoes, type EventoEspaco } from './esquema.ts'
import { TIPOS_EVENTO_EVENTOS } from './eventos.ts'

const PADRAO_UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
// Só quem está confirmado entra na lista do dia. Quem já foi marcado pode ser corrigido.
const SITUACOES_NA_LISTA = ['confirmado', 'compareceu', 'ausente'] as const
const TIPOS_MARCACAO = [TIPOS_EVENTO_EVENTOS.resultado, TIPOS_EVENTO_EVENTOS.resultadoRepetido]

export const esquemaDadosResultadoEvento = z
  .object({
    inscricaoId: z.uuid('Identificador da inscrição inválido.').transform((id) => id.toLowerCase()),
    situacao: z.enum(['compareceu', 'ausente']),
    resultado: z.enum(RESULTADOS_EVENTO).nullable(),
    marcadoEm: z.iso.datetime({ offset: true, message: 'Horário da marcação inválido.' }),
  })
  .strict()
  .refine((dados) => dados.situacao === 'compareceu' || dados.resultado === null, {
    message: 'Quem não veio não tem resultado.',
  })
export type DadosResultadoEvento = z.output<typeof esquemaDadosResultadoEvento>

// O estado de cada marcação fica no histórico: é ele que diz qual é a mais recente e qual progressão ela criou.
interface Marcacao {
  marcacaoId: string
  marcadoEm: string
  progressaoId: string | null
}

async function listarMarcacoes(tx: TransacaoNodePg, espacoId: string, inscricaoIds: readonly string[]): Promise<Map<string, Marcacao[]>> {
  const eventos = await listarEventosDoAlvoNoBanco(tx, espacoId, { alvoTipo: 'inscricao', alvoIds: inscricaoIds, tipos: TIPOS_MARCACAO })
  const porInscricao = new Map<string, Marcacao[]>()
  for (const evento of eventos) {
    const { marcacaoId, marcadoEm, progressaoId } = evento.dados as unknown as Marcacao
    porInscricao.set(evento.alvoId, [...(porInscricao.get(evento.alvoId) ?? []), { marcacaoId, marcadoEm, progressaoId }])
  }
  return porInscricao
}

// Horário em UTC com milissegundos: a ordem do texto é a ordem do tempo. No empate, vale o identificador maior (uuid v7).
const ordem = (marcacao: Pick<Marcacao, 'marcadoEm' | 'marcacaoId'>) => `${marcacao.marcadoEm} ${marcacao.marcacaoId}`
const maisRecente = (marcacoes: readonly Marcacao[] | undefined) =>
  marcacoes?.reduce<Marcacao | undefined>((ultima, m) => (!ultima || ordem(m) > ordem(ultima) ? m : ultima), undefined)

const datasDaAvaliacao = (evento: Pick<EventoEspaco, 'data' | 'publico'>) => ({
  data: evento.data,
  dataLista: evento.publico?.tipo === 'lista_avaliacao' ? evento.publico.dataAvaliacao : evento.data,
})

const tipoTemResultado = (pacoteId: string, tipo: string) =>
  obterTiposEventoPacote(obterPacote(pacoteId)).some((item) => item.chave === tipo && item.comResultado === true)

/**
 * Presença e resultado de um inscrito (POST /api/fila/evento-resultado). Roda no savepoint do item: qualquer recusa
 * desfaz a inscrição, o nível e o histórico juntos. Reenvio e marcação mais antiga que a atual não mudam nada.
 */
export async function gravarResultadoFila(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  item: { id: string },
  dados: DadosResultadoEvento,
  agora: Date,
  // Leituras iguais para o lote inteiro: catálogo de níveis e lista confirmada, por data da lista.
  lote: Map<string, unknown> = new Map(),
): Promise<'aceito' | 'repetido'> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    throw new RecusaItemFila('SEM_PERMISSAO', 'Somente o dono registra presença e resultado de eventos.')
  }
  if (!PADRAO_UUID_V7.test(item.id)) throw new RecusaItemFila('ID_INVALIDO', 'Identificador da marcação inválido.')
  const { espacoId } = contexto
  const daInscricao = and(eq(inscricoes.espacoId, espacoId), eq(inscricoes.id, dados.inscricaoId))

  const [quem] = await tx.select({ pessoaId: inscricoes.pessoaId }).from(inscricoes).where(daInscricao)
  if (!quem) throw new RecusaItemFila('NAO_ENCONTRADA', 'Esta inscrição não existe mais.')
  // Uma marcação por vez para cada pessoa, na mesma trava das graduações. Só depois dela a leitura vale.
  await travarGraduacaoDaPessoaNoBanco(tx, contexto, quem.pessoaId)

  const marcacaoId = item.id.toLowerCase()
  // Celular adiantado: a marcação nunca fica no futuro, senão as próximas correções perderiam para ela.
  const marcadoEm = new Date(Math.min(Date.parse(dados.marcadoEm), agora.getTime())).toISOString()
  const marcacoes = (await listarMarcacoes(tx, espacoId, [dados.inscricaoId])).get(dados.inscricaoId)
  const anterior = maisRecente(marcacoes)
  if (marcacoes?.some((m) => m.marcacaoId === marcacaoId)) return 'repetido'
  if (anterior && ordem(anterior) > ordem({ marcadoEm, marcacaoId })) return 'repetido'

  const [linha] = await tx
    .select({
      situacao: inscricoes.situacao,
      resultado: inscricoes.resultado,
      evento: eventosEspaco,
      pacoteId: espacos.pacoteId,
      blocosLigados: espacos.blocosLigados,
      hoje: sql<string>`to_char(${agora.toISOString()}::timestamptz at time zone ${espacos.fuso}, 'YYYY-MM-DD')`,
    })
    .from(inscricoes)
    .innerJoin(eventosEspaco, and(eq(eventosEspaco.espacoId, inscricoes.espacoId), eq(eventosEspaco.id, inscricoes.eventoId)))
    .innerJoin(espacos, eq(espacos.id, inscricoes.espacoId))
    .where(daInscricao)
  if (!linha) throw new RecusaItemFila('NAO_ENCONTRADA', 'Esta inscrição não existe mais.')
  const { evento } = linha
  if (evento.situacao === 'cancelado') throw new RecusaItemFila('CANCELADO', 'Este evento foi cancelado.')
  if (linha.situacao === 'cancelado') throw new RecusaItemFila('INSCRICAO_CANCELADA', 'A inscrição foi cancelada.')
  if (!(SITUACOES_NA_LISTA as readonly string[]).includes(linha.situacao)) {
    throw new RecusaItemFila('NAO_CONFIRMADA', 'A inscrição não está confirmada.')
  }
  if (linha.hoje < evento.data) throw new RecusaItemFila('FUTURO', 'O evento ainda não aconteceu.')
  if (dados.resultado && !tipoTemResultado(linha.pacoteId, evento.tipo)) {
    throw new RecusaItemFila('SEM_RESULTADO', 'Este evento tem só presença.')
  }

  const registrar = (tipo: string, extras: Record<string, unknown>) =>
    registrarEvento(tx, contexto, {
      tipo,
      pessoaId: quem.pessoaId,
      alvoTipo: 'inscricao',
      alvoId: dados.inscricaoId,
      dados: { eventoId: evento.id, marcacaoId, marcadoEm, ...extras },
    })
  if (linha.situacao === dados.situacao && linha.resultado === dados.resultado) {
    // Nada mudou, mas uma marcação feita antes desta e entregue depois não pode vencer.
    await registrar(TIPOS_EVENTO_EVENTOS.resultadoRepetido, { progressaoId: anterior?.progressaoId ?? null })
    return 'aceito'
  }

  const correcaoId = anterior?.progressaoId ? await corrigirProgressaoNoBanco(tx, contexto, anterior.progressaoId, agora) : null
  let progressaoId: string | null = null
  if (dados.resultado === 'aprovado' && blocoLigado(linha, 'niveis')) {
    const datas = datasDaAvaliacao(evento)
    const base = (lote.get(datas.dataLista) as BaseAvaliacao | undefined) ?? (await lerBaseDaAvaliacaoNoBanco(tx, contexto, datas.dataLista))
    lote.set(datas.dataLista, base)
    const concedido = await concederNivelDaAvaliacaoNoBanco(tx, contexto, quem.pessoaId, datas, agora, base)
    if (!concedido.ok) throw new RecusaItemFila('NIVEL_RECUSADO', concedido.message)
    progressaoId = concedido.dados?.id ?? null
  }

  const [gravada] = await tx
    .update(inscricoes)
    .set({ situacao: dados.situacao, resultado: dados.resultado })
    .where(and(daInscricao, inArray(inscricoes.situacao, [...SITUACOES_NA_LISTA])))
    .returning({ id: inscricoes.id })
  if (!gravada) throw new RecusaItemFila('INSCRICAO_CANCELADA', 'A inscrição foi cancelada.')
  await registrar(TIPOS_EVENTO_EVENTOS.resultado, {
    situacao: dados.situacao,
    resultado: dados.resultado,
    progressaoId,
    ...(correcaoId ? { correcaoId } : {}),
  })
  return 'aceito'
}

function descreverNivel(
  resultado: ResultadoEvento | null,
  nivelRegistrado: string | undefined,
  alvo: AlvoAvaliacao | undefined,
): InscritoPresencaDto['nivel'] {
  if (nivelRegistrado) return { situacao: 'registrado', nome: nivelRegistrado }
  if (!alvo) return null
  // Aprovado sem nível registrado que ainda teria um a receber: a graduação foi desfeita na ficha.
  if (resultado === 'aprovado' && alvo.situacao === 'novo') return { situacao: 'sem_registro', nome: null }
  return { situacao: alvo.situacao, nome: alvo.nivel?.nome ?? null }
}

// Lista do dia de cada evento: só confirmados, só o que a tela precisa. Também é o que o celular guarda para usar sem rede.
async function montarPresencas(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  eventos: readonly EventoEspaco[],
  agora: Date,
): Promise<PresencaEventoDto[]> {
  if (eventos.length === 0) return []
  const { espacoId } = contexto
  const [espaco] = await tx
    .select({
      pacoteId: espacos.pacoteId,
      blocosLigados: espacos.blocosLigados,
      hoje: sql<string>`to_char(${agora.toISOString()}::timestamptz at time zone ${espacos.fuso}, 'YYYY-MM-DD')`,
    })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
  if (!espaco) throw new Error('Espaço ativo não encontrado na transação.')
  const linhas = await tx
    .select({
      id: inscricoes.id,
      eventoId: inscricoes.eventoId,
      pessoaId: inscricoes.pessoaId,
      situacao: inscricoes.situacao,
      resultado: inscricoes.resultado,
    })
    .from(inscricoes)
    .where(
      and(
        eq(inscricoes.espacoId, espacoId),
        inArray(inscricoes.eventoId, eventos.map((evento) => evento.id)),
        inArray(inscricoes.situacao, ['inscrito', ...SITUACOES_NA_LISTA]),
      ),
    )
  const naLista = linhas.filter((linha) => linha.situacao !== 'inscrito')
  const nomes = await listarNomesPessoasNoBanco(tx, espacoId, naLista.map((linha) => linha.pessoaId))
  const marcacoes = await listarMarcacoes(tx, espacoId, naLista.map((linha) => linha.id))
  const ultimas = new Map([...marcacoes].map(([id, lista]) => [id, maisRecente(lista)]))
  const registrados = await listarNiveisDasProgressoesVigentesNoBanco(
    tx,
    espacoId,
    [...ultimas.values()].flatMap((marcacao) => marcacao?.progressaoId ?? []),
  )

  const saida: PresencaEventoDto[] = []
  for (const evento of eventos) {
    const temResultado = tipoTemResultado(espaco.pacoteId, evento.tipo)
    const doEvento = naLista.filter((linha) => linha.eventoId === evento.id)
    const alvos =
      temResultado && blocoLigado(espaco, 'niveis')
        ? await listarAlvosDaAvaliacaoNoBanco(tx, contexto, doEvento.map((linha) => linha.pessoaId), datasDaAvaliacao(evento))
        : new Map<string, AlvoAvaliacao>()
    saida.push({
      eventoId: evento.id,
      nome: evento.nome,
      data: evento.data,
      hora: evento.hora?.slice(0, 5) ?? null,
      cancelado: evento.situacao === 'cancelado',
      chegouODia: espaco.hoje >= evento.data,
      temResultado,
      semConfirmacao: linhas.filter((linha) => linha.eventoId === evento.id && linha.situacao === 'inscrito').length,
      inscritos: doEvento
        .map((linha): InscritoPresencaDto => {
          const marcacao = ultimas.get(linha.id)
          const resultado = linha.resultado as ResultadoEvento | null
          return {
            inscricaoId: linha.id,
            nome: nomes.get(linha.pessoaId) ?? '',
            situacao: linha.situacao as InscritoPresencaDto['situacao'],
            resultado,
            marcadoEm: marcacao?.marcadoEm ?? null,
            nivel: descreverNivel(
              resultado,
              marcacao?.progressaoId ? registrados.get(marcacao.progressaoId) : undefined,
              alvos.get(linha.pessoaId),
            ),
          }
        })
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR') || a.inscricaoId.localeCompare(b.inscricaoId)),
    })
  }
  return saida
}

export async function obterPresencaDoEventoNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  eventoId: string,
  agora: Date,
): Promise<PresencaEventoDto | null> {
  const eventos = await tx
    .select()
    .from(eventosEspaco)
    .where(and(eq(eventosEspaco.espacoId, contexto.espacoId), eq(eventosEspaco.id, eventoId)))
  return (await montarPresencas(tx, contexto, eventos, agora))[0] ?? null
}

// Eventos do dia que o celular do dono guarda junto com as listas de presença, para marcar sem rede.
export async function listarPresencasDoDiaNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  dia: string,
  agora: Date,
): Promise<PresencaEventoDto[]> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return []
  const eventos = await tx
    .select()
    .from(eventosEspaco)
    .where(and(eq(eventosEspaco.espacoId, contexto.espacoId), eq(eventosEspaco.data, dia), inArray(eventosEspaco.situacao, ['aberto', 'encerrado'])))
    .orderBy(asc(eventosEspaco.hora), asc(eventosEspaco.id))
    .limit(20)
  return montarPresencas(tx, contexto, eventos, agora)
}

import { and, asc, count, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm'
import { criarEsquemaCamposExtras } from '../../lib/campos-extras.ts'
import { ROTULOS_PENDENCIA_PROVEDOR_COBRANCA } from '../../lib/dinheiro.ts'
import {
  mensagemInscricoesEncerradas,
  mensagemPendencias,
  type ConvidadosDto,
  type EventoComInscricoesDto,
  type EventoCriadoDto,
  type EventoEspacoDto,
  type InscricaoCanceladaDto,
  type InscricaoDto,
  type ListaEventosDto,
  type OpcoesEventoDto,
  type PendenciaInscricao,
  type PresencaEventoDto,
  type PublicoEvento,
  type SituacaoInscricao,
} from '../../lib/eventos.ts'
import { obterCamposExtrasInscricaoPacote, obterPacote, obterTiposEventoPacote, type Pacote } from '../../pacotes/index.ts'
import type { BlocoId } from '../../pacotes/tipos.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { listarGrupos, listarGruposVisiveisNoBanco, listarLocais, obterLocalNoBanco } from '../agenda/index.ts'
import {
  cancelarCobranca,
  cobrarReferenciaNoBanco,
  encerrarCobrancasDaReferenciaNoBanco,
  listarCobrancasDaReferenciaNoBanco,
  listarOfertas,
  listarReferenciasADecidirNoBanco,
  obterOferta,
  resumirTaxasNoBanco,
  travarCobrancasDaReferenciaNoBanco,
} from '../dinheiro/index.ts'
import { listarComAceiteVigenteNoBanco, listarTermos } from '../documentos/index.ts'
import {
  existeListaConfirmadaNoBanco,
  FILTROS_LISTA_PESSOAS_NIVEIS,
  listarIncluidosDaListaNoBanco,
  listarListasConfirmadasNoBanco,
} from '../niveis/index.ts'
import { espacos, gerarId, papelAtendeMinimo, registrarEvento, registrarEventosEmLote } from '../nucleo/index.ts'
import { listarAtivos, listarNomesPessoasNoBanco, listarSegmentos, membrosDoSegmento, pessoaExisteNoBanco } from '../pessoas/index.ts'
import { eventosEspaco, inscricoes, type EventoEspaco, type Inscricao } from './esquema.ts'
import { TIPOS_EVENTO_EVENTOS } from './eventos.ts'
import { obterPresencaDoEventoNoBanco } from './resultado.ts'
import { confirmarInscricaoPagaNoBanco, lerRecusaDaConfirmacao, referenciaDaInscricao, TIPO_REFERENCIA_INSCRICAO } from './taxa.ts'
import {
  esquemaCriarEvento,
  esquemaInscrever,
  esquemaParametroIdEvento,
  type EntradaCriarEvento,
  type EntradaInscrever,
} from './validacao.ts'

export type ExecutorTransacaoEventosEspaco = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoServicoEventos<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
      message: string
      details?: Record<string, string[]>
    }

const LIMITE_PROXIMOS = 200
const LIMITE_PASSADOS = 50

type Falha = Extract<ResultadoServicoEventos<never>, { ok: false }>

const SEM_PERMISSAO: Falha = { ok: false, status: 403, code: 'FORBIDDEN', message: 'Somente o dono pode organizar eventos.' }
const EVENTO_NAO_ENCONTRADO: Falha = { ok: false, status: 404, code: 'NOT_FOUND', message: 'Evento não encontrado neste espaço.' }
const INSCRICAO_NAO_ENCONTRADA: Falha = { ok: false, status: 404, code: 'NOT_FOUND', message: 'Inscrição não encontrada neste espaço.' }

// Devolver uma falha não desfaz o que a transação já gravou: quem falha depois de gravar lança este erro.
class FalhaComDesfazer extends Error {
  readonly falha: Falha
  constructor(falha: Falha) {
    super('Transação desfeita por uma falha prevista.')
    this.falha = falha
  }
}

async function devolverFalha<T>(executando: Promise<ResultadoServicoEventos<T>>): Promise<ResultadoServicoEventos<T>> {
  try {
    return await executando
  } catch (erro) {
    if (erro instanceof FalhaComDesfazer) return erro.falha
    throw erro
  }
}

const conflito = (message: string, details?: Record<string, string[]>): Falha => ({
  ok: false,
  status: 409,
  code: 'CONFLICT',
  message,
  ...(details ? { details } : {}),
})

const campoInvalido = (campo: string, message: string): Falha => ({
  ok: false,
  status: 400,
  code: 'VALIDATION_FAILED',
  message,
  details: { [campo]: [message] },
})

function validacao(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>, prefixo?: string): Falha {
  const details: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = [...(prefixo ? [prefixo] : []), ...issue.path.map(String)].join('.') || 'corpo'
    ;(details[campo] ??= []).push(issue.message)
  }
  return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: issues[0]?.message ?? 'Verifique os campos informados.', details }
}

// A taxa é informação de dinheiro: a equipe recebe o evento sem o campo.
function paraEventoDto(linha: EventoEspaco, contexto: ContextoSessao): EventoEspacoDto {
  return {
    id: linha.id,
    tipo: linha.tipo,
    nome: linha.nome,
    data: linha.data,
    hora: linha.hora?.slice(0, 5) ?? null,
    localId: linha.localId,
    localTexto: linha.localTexto,
    publico: linha.publico,
    prazoInscricao: linha.prazoInscricao,
    termoExigidoId: linha.termoExigidoId,
    camposInscricao: linha.camposInscricao,
    situacao: linha.situacao,
    ...(papelAtendeMinimo(contexto.papel, 'dono') ? { ofertaTaxaId: linha.ofertaTaxaId } : {}),
  }
}

function paraInscricaoDto(linha: Inscricao): InscricaoDto {
  return {
    id: linha.id,
    eventoId: linha.eventoId,
    pessoaId: linha.pessoaId,
    situacao: linha.situacao,
    resultado: linha.resultado,
    camposExtras: linha.camposExtras,
  }
}

async function lerPacoteEHoje(tx: TransacaoNodePg, espacoId: string, agora: Date): Promise<{ pacote?: Pacote; blocosLigados: BlocoId[]; hoje: string }> {
  const [espaco] = await tx
    .select({
      pacoteId: espacos.pacoteId,
      blocosLigados: espacos.blocosLigados,
      hoje: sql<string>`to_char(${agora.toISOString()}::timestamptz at time zone ${espacos.fuso}, 'YYYY-MM-DD')`,
    })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
  if (!espaco) throw new Error('Espaço ativo não encontrado na transação.')
  return { pacote: obterPacote(espaco.pacoteId), blocosLigados: espaco.blocosLigados, hoje: espaco.hoje }
}

async function obterEventoNoBanco(tx: TransacaoNodePg, espacoId: string, id: string): Promise<EventoEspaco | undefined> {
  const [linha] = await tx
    .select()
    .from(eventosEspaco)
    .where(and(eq(eventosEspaco.espacoId, espacoId), eq(eventosEspaco.id, id)))
  return linha
}

async function conferirPublico(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  publico: PublicoEvento,
  opcoes: { blocosLigados: BlocoId[]; agora: Date },
): Promise<Falha | null> {
  switch (publico.tipo) {
    case 'segmento': {
      const listas = await listarSegmentos((_ctx, fn) => fn(tx), contexto, {
        filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS,
        blocosLigados: opcoes.blocosLigados,
        agora: () => opcoes.agora,
      })
      const lista = listas.find((item) => item.id === publico.segmentoId)
      if (!lista) return campoInvalido('publico', 'Lista salva não encontrada neste espaço.')
      if (lista.problemas.length > 0) return campoInvalido('publico', 'Esta lista usa um filtro que não está mais disponível.')
      return null
    }
    case 'grupo': {
      const [grupo] = await listarGruposVisiveisNoBanco(tx, contexto.espacoId, publico.grupoId)
      return grupo ? null : campoInvalido('publico', 'Grupo não encontrado neste espaço.')
    }
    case 'lista_avaliacao': {
      const existe = await existeListaConfirmadaNoBanco(tx, contexto.espacoId, publico.dataAvaliacao)
      return existe ? null : campoInvalido('publico', 'Ainda não há lista confirmada para esta data.')
    }
  }
}

// Quem o público do evento alcança hoje. Uma lista salva pode ter deixado de valer depois de escolhida.
async function listarPublicoNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  publico: PublicoEvento,
  opcoes: { blocosLigados: BlocoId[]; agora: Date },
): Promise<{ ok: true; ids: string[]; inativos: number } | Falha> {
  const naTransacao = <T>(_ctx: ContextoSessao, fn: (t: TransacaoNodePg) => Promise<T>) => fn(tx)
  const agora = () => opcoes.agora
  switch (publico.tipo) {
    case 'segmento': {
      const lista = await membrosDoSegmento(naTransacao, contexto, publico.segmentoId, {
        filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS,
        blocosLigados: opcoes.blocosLigados,
        agora,
      })
      if (!lista.ok) return conflito('A lista salva deste evento não está mais disponível.')
      return { ok: true, ids: lista.dados.membros.map((membro) => membro.id), inativos: 0 }
    }
    case 'grupo': {
      const ativos = await listarAtivos(naTransacao, contexto, { grupoId: publico.grupoId, agora })
      if (!ativos.ok) throw new Error('Grupo do evento inválido.')
      return { ok: true, ids: ativos.dados.map((pessoa) => pessoa.pessoaId), inativos: 0 }
    }
    case 'lista_avaliacao': {
      const incluidos = await listarIncluidosDaListaNoBanco(tx, contexto.espacoId, publico.dataAvaliacao)
      // A lista guarda quem foi marcado naquele dia: quem saiu depois não é convidado.
      const ativos = await listarAtivos(naTransacao, contexto, { agora })
      if (!ativos.ok) throw new Error('Pessoas ativas indisponíveis.')
      const idsAtivos = new Set(ativos.dados.map((pessoa) => pessoa.pessoaId))
      const ids = incluidos.filter((id) => idsAtivos.has(id))
      return { ok: true, ids, inativos: incluidos.length - ids.length }
    }
  }
}

// Registra o convite de quem ainda não está no evento e devolve quantos foram. Quem cancelou não é convidado de novo.
// Só grava: o envio do convite depende do COM.8.
async function registrarConvidadosNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  eventoId: string,
  pessoasIds: readonly string[],
): Promise<number> {
  if (pessoasIds.length === 0) return 0
  // Um parâmetro só para todas as linhas, como na lista da avaliação: com um por coluna, gravar custa mais CPU.
  const linhas = JSON.stringify(pessoasIds.map((pessoaId) => ({ id: gerarId(), pessoa_id: pessoaId })))
  const novas = await tx.execute<{ id: string; pessoa_id: string }>(sql`
    insert into public.inscricoes (id, espaco_id, evento_id, pessoa_id, situacao)
    select i.id, ${contexto.espacoId}::uuid, ${eventoId}::uuid, i.pessoa_id, 'convidado'
    from jsonb_to_recordset(${linhas}::jsonb) as i(id uuid, pessoa_id uuid)
    on conflict do nothing
    returning id::text as id, pessoa_id::text as pessoa_id
  `)
  await registrarEventosEmLote(
    tx,
    contexto,
    novas.rows.map((linha) => ({
      tipo: TIPOS_EVENTO_EVENTOS.convidado,
      pessoaId: linha.pessoa_id,
      alvoTipo: 'inscricao',
      alvoId: linha.id,
      dados: { eventoId },
    })),
  )
  return novas.rows.length
}

// Cria o evento e já registra como convidado quem o público alcança, na mesma transação.
export async function criarEvento(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  entrada: EntradaCriarEvento,
  agora = new Date(),
): Promise<ResultadoServicoEventos<EventoCriadoDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  const validado = esquemaCriarEvento.safeParse(entrada)
  if (!validado.success) return validacao(validado.error.issues)
  const dados = validado.data

  return devolverFalha(executar(contexto, async (tx): Promise<ResultadoServicoEventos<EventoCriadoDto>> => {
    const naTransacao = <T>(_ctx: ContextoSessao, fn: (t: TransacaoNodePg) => Promise<T>) => fn(tx)
    const { pacote, blocosLigados, hoje } = await lerPacoteEHoje(tx, contexto.espacoId, agora)
    if (!obterTiposEventoPacote(pacote).some((tipo) => tipo.chave === dados.tipo)) {
      return campoInvalido('tipo', 'Escolha um tipo de evento da lista.')
    }
    const camposDoPacote = obterCamposExtrasInscricaoPacote(pacote)
    if (!dados.camposInscricao.every((chave) => camposDoPacote.some((campo) => campo.chave === chave))) {
      return campoInvalido('camposInscricao', 'Escolha só campos da lista.')
    }
    if (dados.localId) {
      const local = await obterLocalNoBanco(tx, contexto.espacoId, dados.localId)
      if (!local?.ativo) return campoInvalido('localId', 'Escolha um local ativo deste espaço.')
    }
    if (dados.ofertaTaxaId) {
      const oferta = await obterOferta(naTransacao, contexto, dados.ofertaTaxaId, { agora })
      if (!oferta.ok || oferta.dados.tipo !== 'avulsa' || !oferta.dados.ativa) {
        return campoInvalido('ofertaTaxaId', 'Escolha uma oferta avulsa ativa para a taxa.')
      }
    }
    if (dados.termoExigidoId) {
      const termos = await listarTermos(naTransacao, contexto)
      const termo = termos.ok ? termos.dados.find((item) => item.id === dados.termoExigidoId) : undefined
      // O termo de mensagens é pessoal de quem recebe: não autoriza a participação de outra pessoa.
      if (!termo || termo.tipo === 'mensagens') {
        return campoInvalido('termoExigidoId', 'Escolha um termo que autorize a participação.')
      }
    }
    if (dados.publico) {
      const falha = await conferirPublico(tx, contexto, dados.publico, { blocosLigados, agora })
      if (falha) return falha
    }

    const [evento] = await tx
      .insert(eventosEspaco)
      .values({ ...dados, prazoInscricao: dados.prazoInscricao ?? dados.data, espacoId: contexto.espacoId })
      .returning()
    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_EVENTOS.criado,
      alvoTipo: 'evento_espaco',
      alvoId: evento!.id,
    })
    let convidados: number | null = null
    let inativos = 0
    if (dados.publico && hoje <= evento!.prazoInscricao) {
      const publico = await listarPublicoNoBanco(tx, contexto, dados.publico, { blocosLigados, agora })
      if (!publico.ok) throw new FalhaComDesfazer(publico)
      convidados = await registrarConvidadosNoBanco(tx, contexto, evento!.id, publico.ids)
      inativos = publico.inativos
    }
    return { ok: true, dados: { ...paraEventoDto(evento!, contexto), convidados, inativos } }
  }))
}

// Convida quem entrou no público depois que o evento foi criado. Repetir não duplica ninguém.
export async function convidarPublico(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  idBruto: string,
  agora = new Date(),
): Promise<ResultadoServicoEventos<ConvidadosDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  const param = esquemaParametroIdEvento.safeParse({ id: idBruto })
  if (!param.success) return EVENTO_NAO_ENCONTRADO
  return executar(contexto, async (tx): Promise<ResultadoServicoEventos<ConvidadosDto>> => {
    const evento = await obterEventoNoBanco(tx, contexto.espacoId, param.data.id)
    if (!evento) return EVENTO_NAO_ENCONTRADO
    if (evento.situacao !== 'aberto') return conflito('Este evento não aceita mais inscrições.')
    if (!evento.publico) return conflito('Este evento não tem um público para convidar.')
    const { blocosLigados, hoje } = await lerPacoteEHoje(tx, contexto.espacoId, agora)
    if (hoje > evento.prazoInscricao) return conflito(mensagemInscricoesEncerradas(evento.prazoInscricao))
    const publico = await listarPublicoNoBanco(tx, contexto, evento.publico, { blocosLigados, agora })
    if (!publico.ok) return publico
    const convidados = await registrarConvidadosNoBanco(tx, contexto, evento.id, publico.ids)
    return { ok: true, dados: { convidados, inativos: publico.inativos } }
  })
}

// O que o formulário de criação oferece, numa leitura só.
export async function listarOpcoesEvento(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  agora = new Date(),
): Promise<ResultadoServicoEventos<OpcoesEventoDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  return executar(contexto, async (tx): Promise<ResultadoServicoEventos<OpcoesEventoDto>> => {
    const naTransacao = <T>(_ctx: ContextoSessao, fn: (t: TransacaoNodePg) => Promise<T>) => fn(tx)
    const { pacote, blocosLigados, hoje } = await lerPacoteEHoje(tx, contexto.espacoId, agora)
    const locais = await listarLocais(naTransacao, contexto, { agora })
    const grupos = await listarGrupos(naTransacao, contexto, { agora })
    const segmentos = await listarSegmentos(naTransacao, contexto, {
      filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS,
      blocosLigados,
      agora: () => agora,
    })
    const ofertas = await listarOfertas(naTransacao, contexto, { agora })
    const termos = await listarTermos(naTransacao, contexto)
    if (!ofertas.ok || !termos.ok) throw new Error('Opções do evento indisponíveis.')
    return {
      ok: true,
      dados: {
        hoje,
        tipos: obterTiposEventoPacote(pacote).map(({ chave, rotulo }) => ({ chave, rotulo })),
        locais: locais.map(({ id, nome }) => ({ id, nome })),
        grupos: grupos.map(({ id, nome }) => ({ id, nome })),
        segmentos: segmentos.filter((lista) => lista.problemas.length === 0).map(({ id, nome }) => ({ id, nome })),
        listasAvaliacao: await listarListasConfirmadasNoBanco(tx, contexto.espacoId, hoje),
        taxas: ofertas.dados
          .filter((oferta) => oferta.tipo === 'avulsa' && oferta.ativa)
          .map(({ id, nome, precoVigente }) => ({ id, nome, precoCentavos: precoVigente?.valorCentavos ?? null })),
        termos: termos.dados.filter((termo) => termo.tipo !== 'mensagens').map(({ id, titulo }) => ({ id, titulo })),
      },
    }
  })
}

// Funil: quem confirmou ou compareceu também foi inscrito e convidado. Cancelado fica fora.
function contarFunil(linhas: readonly { situacao: SituacaoInscricao; total: number }[]) {
  const somar = (situacoes: readonly SituacaoInscricao[]) =>
    linhas.filter((linha) => situacoes.includes(linha.situacao)).reduce((soma, linha) => soma + linha.total, 0)
  const confirmados = somar(['confirmado', 'compareceu', 'ausente'])
  const inscritos = confirmados + somar(['inscrito'])
  return { convidados: inscritos + somar(['convidado']), inscritos, confirmados }
}

// Próximos (do mais perto para o mais longe) e passados (do mais recente). A RLS limita as contagens da equipe a quem é
// dos grupos dela.
export async function listarEventos(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  agora = new Date(),
): Promise<ResultadoServicoEventos<ListaEventosDto>> {
  const ehDono = papelAtendeMinimo(contexto.papel, 'dono')
  return executar(contexto, async (tx): Promise<ResultadoServicoEventos<ListaEventosDto>> => {
    const { hoje } = await lerPacoteEHoje(tx, contexto.espacoId, agora)
    const doEspaco = eq(eventosEspaco.espacoId, contexto.espacoId)
    const proximos = await tx
      .select()
      .from(eventosEspaco)
      .where(and(doEspaco, gte(eventosEspaco.data, hoje)))
      .orderBy(asc(eventosEspaco.data), asc(eventosEspaco.hora), asc(eventosEspaco.id))
      .limit(LIMITE_PROXIMOS)
    const passados = await tx
      .select()
      .from(eventosEspaco)
      .where(and(doEspaco, lt(eventosEspaco.data, hoje)))
      .orderBy(desc(eventosEspaco.data), desc(eventosEspaco.id))
      .limit(LIMITE_PASSADOS + 1)
    const ids = [...proximos, ...passados].map((evento) => evento.id)
    const contagens = ids.length
      ? await tx
          .select({ eventoId: inscricoes.eventoId, situacao: inscricoes.situacao, total: count() })
          .from(inscricoes)
          .where(and(eq(inscricoes.espacoId, contexto.espacoId), inArray(inscricoes.eventoId, ids)))
          .groupBy(inscricoes.eventoId, inscricoes.situacao)
      : []
    const aDecidir = ehDono ? await listarReferenciasADecidirNoBanco(tx, contexto.espacoId, TIPO_REFERENCIA_INSCRICAO) : []
    const devolucoes = aDecidir.length
      ? await tx
          .select({ eventoId: inscricoes.eventoId, total: count() })
          .from(inscricoes)
          .where(and(eq(inscricoes.espacoId, contexto.espacoId), inArray(inscricoes.id, aDecidir)))
          .groupBy(inscricoes.eventoId)
      : []
    const resumir = (evento: EventoEspaco) => ({
      ...paraEventoDto(evento, contexto),
      painel: contarFunil(contagens.filter((linha) => linha.eventoId === evento.id)),
      ...(ehDono ? { devolucoes: devolucoes.find((linha) => linha.eventoId === evento.id)?.total ?? 0 } : {}),
    })
    return {
      ok: true,
      dados: {
        proximos: proximos.map(resumir),
        passados: passados.slice(0, LIMITE_PASSADOS).map(resumir),
        haMaisPassados: passados.length > LIMITE_PASSADOS,
      },
    }
  })
}

// Evento com o painel e os inscritos. A RLS limita a equipe a quem é dos grupos dela, e nada de dinheiro vai para ela:
// nem a taxa, nem a falta de pagamento, nem o total recebido.
export async function obterEvento(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  idBruto: string,
  agora = new Date(),
): Promise<ResultadoServicoEventos<EventoComInscricoesDto>> {
  const param = esquemaParametroIdEvento.safeParse({ id: idBruto })
  if (!param.success) return EVENTO_NAO_ENCONTRADO
  return executar(contexto, async (tx): Promise<ResultadoServicoEventos<EventoComInscricoesDto>> => {
    const { espacoId } = contexto
    const evento = await obterEventoNoBanco(tx, espacoId, param.data.id)
    if (!evento) return EVENTO_NAO_ENCONTRADO
    const { hoje } = await lerPacoteEHoje(tx, espacoId, agora)
    const linhas = await tx
      .select()
      .from(inscricoes)
      .where(and(eq(inscricoes.espacoId, espacoId), eq(inscricoes.eventoId, evento.id)))
    const pessoasIds = linhas.map((linha) => linha.pessoaId)
    const nomes = await listarNomesPessoasNoBanco(tx, espacoId, pessoasIds)
    const local = evento.localId ? await obterLocalNoBanco(tx, espacoId, evento.localId) : null
    const autorizados = evento.termoExigidoId
      ? await listarComAceiteVigenteNoBanco(tx, espacoId, evento.termoExigidoId, pessoasIds)
      : null
    const taxas =
      evento.ofertaTaxaId && papelAtendeMinimo(contexto.papel, 'dono')
        ? await resumirTaxasNoBanco(tx, espacoId, TIPO_REFERENCIA_INSCRICAO, linhas.map((linha) => linha.id))
        : null

    const itens = linhas
      .map((linha) => {
        const pendencias: PendenciaInscricao[] = []
        if (linha.situacao === 'inscrito') {
          if (autorizados && !autorizados.has(linha.pessoaId)) pendencias.push('autorizacao')
          if (taxas && !taxas.get(linha.id)?.emDia) pendencias.push('pagamento')
        }
        const taxa = taxas?.get(linha.id)
        return {
          ...paraInscricaoDto(linha),
          nome: nomes.get(linha.pessoaId) ?? '',
          pendencias,
          ...(taxa?.devolucao ? { devolucao: taxa.devolucao } : {}),
          ...(taxa?.podeIsentar && linha.situacao === 'inscrito' ? { podeIsentar: true } : {}),
        }
      })
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
    const semA = (pendencia: PendenciaInscricao) => itens.filter((item) => item.pendencias.includes(pendencia)).length
    return {
      ok: true,
      dados: {
        ...paraEventoDto(evento, contexto),
        localNome: local?.nome ?? evento.localTexto,
        inscricoesAbertas: evento.situacao === 'aberto' && hoje <= evento.prazoInscricao,
        ...(papelAtendeMinimo(contexto.papel, 'dono')
          ? { podeMarcarPresenca: evento.situacao !== 'cancelado' && hoje >= evento.data }
          : {}),
        painel: {
          ...contarFunil(itens.map((item) => ({ situacao: item.situacao, total: 1 }))),
          semAutorizacao: autorizados ? semA('autorizacao') : null,
          ...(taxas
            ? {
                semPagamento: semA('pagamento'),
                recebidoCentavos: [...taxas.values()].reduce((soma, taxa) => soma + taxa.recebidoCentavos, 0),
              }
            : {}),
        },
        inscricoes: itens,
      },
    }
  })
}

// Lista para marcar presença e resultado no dia. Só o dono marca (EVT.4).
export async function obterPresencaEvento(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  idBruto: string,
  agora = new Date(),
): Promise<ResultadoServicoEventos<PresencaEventoDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  const param = esquemaParametroIdEvento.safeParse({ id: idBruto })
  if (!param.success) return EVENTO_NAO_ENCONTRADO
  const presenca = await executar(contexto, (tx) => obterPresencaDoEventoNoBanco(tx, contexto, param.data.id, agora))
  return presenca ? { ok: true, dados: presenca } : EVENTO_NAO_ENCONTRADO
}

// Convida ou inscreve uma pessoa. Quem já foi convidado passa a inscrito, e quem cancelou pode voltar; qualquer outra
// repetição é recusada. Inscrever num evento com taxa cria a cobrança na mesma transação: ou grava tudo, ou nada (DIN.18).
export async function inscrever(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  eventoIdBruto: string,
  entrada: EntradaInscrever,
  agora = new Date(),
): Promise<ResultadoServicoEventos<InscricaoDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  const param = esquemaParametroIdEvento.safeParse({ id: eventoIdBruto })
  if (!param.success) return EVENTO_NAO_ENCONTRADO
  const validado = esquemaInscrever.safeParse(entrada)
  if (!validado.success) return validacao(validado.error.issues)
  const { pessoaId, situacao } = validado.data

  return devolverFalha(executar(contexto, async (tx): Promise<ResultadoServicoEventos<InscricaoDto>> => {
    const evento = await obterEventoNoBanco(tx, contexto.espacoId, param.data.id)
    if (!evento) return EVENTO_NAO_ENCONTRADO
    if (evento.situacao !== 'aberto') return conflito('Este evento não aceita mais inscrições.')
    const { pacote, hoje } = await lerPacoteEHoje(tx, contexto.espacoId, agora)
    if (hoje > evento.prazoInscricao) return conflito(mensagemInscricoesEncerradas(evento.prazoInscricao))

    const definicoes = obterCamposExtrasInscricaoPacote(pacote).filter((campo) => evento.camposInscricao.includes(campo.chave))
    const campos = criarEsquemaCamposExtras(definicoes).safeParse(validado.data.camposExtras ?? {})
    if (!campos.success) return validacao(campos.error.issues, 'camposExtras')
    if (!(await pessoaExisteNoBanco(tx, contexto.espacoId, pessoaId))) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Pessoa não encontrada neste espaço.' }
    }

    const camposExtras = campos.data.valores
    let [gravada] = await tx
      .update(inscricoes)
      .set({ situacao, camposExtras: sql`${inscricoes.camposExtras} || ${JSON.stringify(camposExtras)}::jsonb` })
      .where(
        and(
          eq(inscricoes.espacoId, contexto.espacoId),
          eq(inscricoes.eventoId, evento.id),
          eq(inscricoes.pessoaId, pessoaId),
          inArray(inscricoes.situacao, situacao === 'inscrito' ? ['convidado', 'cancelado'] : ['cancelado']),
        ),
      )
      .returning()
    if (!gravada) {
      ;[gravada] = await tx
        .insert(inscricoes)
        .values({ espacoId: contexto.espacoId, eventoId: evento.id, pessoaId, situacao, camposExtras })
        .onConflictDoNothing()
        .returning()
    }
    if (!gravada) return conflito('Esta pessoa já está neste evento.')
    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_EVENTOS[situacao],
      pessoaId,
      alvoTipo: 'inscricao',
      alvoId: gravada.id,
      dados: { eventoId: evento.id },
    })
    if (situacao !== 'inscrito' || !evento.ofertaTaxaId) return { ok: true, dados: paraInscricaoDto(gravada) }

    const taxa = await cobrarReferenciaNoBanco(
      tx,
      contexto,
      {
        referencia: referenciaDaInscricao(gravada.id),
        ofertaId: evento.ofertaTaxaId,
        pessoaId,
        vencimento: evento.prazoInscricao,
      },
      { agora },
    )
    if (!taxa.ok) throw new FalhaComDesfazer(taxa)
    if (!taxa.dados.paga) return { ok: true, dados: paraInscricaoDto(gravada) }
    // Quem cancelou depois de pagar e voltou não paga de novo.
    await confirmarInscricaoPagaNoBanco(tx, contexto.espacoId, gravada.id)
    const [atual] = await tx
      .select()
      .from(inscricoes)
      .where(and(eq(inscricoes.espacoId, contexto.espacoId), eq(inscricoes.id, gravada.id)))
    return { ok: true, dados: paraInscricaoDto(atual!) }
  }))
}

// Cancela a inscrição, mesmo depois do prazo. Taxa não paga é cancelada junto; taxa paga (toda ou em parte) fica como
// está e vira aviso para o dono decidir a devolução. Trava a cobrança antes da inscrição, na mesma ordem do pagamento.
export async function cancelarInscricao(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  idBruto: string,
  agora = new Date(),
): Promise<ResultadoServicoEventos<InscricaoCanceladaDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  const param = esquemaParametroIdEvento.safeParse({ id: idBruto })
  if (!param.success) return INSCRICAO_NAO_ENCONTRADA
  const daInscricao = and(eq(inscricoes.espacoId, contexto.espacoId), eq(inscricoes.id, param.data.id))

  return devolverFalha(executar(contexto, async (tx): Promise<ResultadoServicoEventos<InscricaoCanceladaDto>> => {
    const [lida] = await tx.select({ situacao: inscricoes.situacao }).from(inscricoes).where(daInscricao)
    if (!lida) return INSCRICAO_NAO_ENCONTRADA
    if (lida.situacao === 'cancelado') return conflito('Esta inscrição já está cancelada.')
    if (lida.situacao === 'compareceu' || lida.situacao === 'ausente') {
      return conflito('Não dá para cancelar depois de registrar a presença no evento.')
    }

    const { devolucaoPendente } = await encerrarCobrancasDaReferenciaNoBanco(
      tx,
      contexto,
      referenciaDaInscricao(param.data.id),
      { agora },
    )
    // Um pagamento ao mesmo tempo pode ter confirmado a inscrição: isso não impede o cancelamento. Já um convite que
    // virou inscrição pode ter criado uma cobrança que esta transação não viu.
    const [cancelada] = await tx
      .update(inscricoes)
      .set({ situacao: 'cancelado' })
      .where(and(daInscricao, inArray(inscricoes.situacao, lida.situacao === 'convidado' ? ['convidado'] : ['inscrito', 'confirmado'])))
      .returning()
    if (!cancelada) throw new FalhaComDesfazer(conflito('Esta inscrição acabou de mudar. Atualize e tente de novo.'))
    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_EVENTOS.cancelado,
      pessoaId: cancelada.pessoaId,
      alvoTipo: 'inscricao',
      alvoId: cancelada.id,
      dados: { eventoId: cancelada.eventoId },
    })
    return {
      ok: true,
      dados: {
        ...paraInscricaoDto(cancelada),
        avisoTaxa: devolucaoPendente ? ROTULOS_PENDENCIA_PROVEDOR_COBRANCA.devolucao : null,
      },
    }
  }))
}

// Cancela a taxa em aberto como "Isenção ou cortesia", que conta como paga. Não confirma: quem confirma é o dono.
export async function isentarInscricao(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  idBruto: string,
  agora = new Date(),
): Promise<ResultadoServicoEventos<InscricaoDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  const param = esquemaParametroIdEvento.safeParse({ id: idBruto })
  if (!param.success) return INSCRICAO_NAO_ENCONTRADA

  return executar(contexto, async (tx): Promise<ResultadoServicoEventos<InscricaoDto>> => {
    const [inscricao] = await tx
      .select()
      .from(inscricoes)
      .where(and(eq(inscricoes.espacoId, contexto.espacoId), eq(inscricoes.id, param.data.id)))
    if (!inscricao) return INSCRICAO_NAO_ENCONTRADA
    const taxas = await listarCobrancasDaReferenciaNoBanco(tx, contexto.espacoId, referenciaDaInscricao(inscricao.id))
    const emAberto = taxas.find((taxa) => taxa.situacao === 'aberta' || taxa.situacao === 'parcial')
    if (inscricao.situacao !== 'inscrito' || !emAberto) return conflito('Não há taxa em aberto para isentar nesta inscrição.')
    // Trava a cobrança e confere de novo: um pagamento ao mesmo tempo, ou uma parte já paga, impede a isenção.
    const cancelada = await cancelarCobranca((_ctx, fn) => fn(tx), contexto, emAberto.id, { motivo: 'isencao' }, { agora })
    return cancelada.ok ? { ok: true, dados: paraInscricaoDto(inscricao) } : conflito(cancelada.message)
  })
}

// Confirma quem está inscrito. A regra (autorização aceita, taxa em dia e evento não cancelado) é do banco, para valer em
// qualquer caminho. Trava a cobrança antes da inscrição, na mesma ordem do pagamento: assim um recebimento que está sendo
// desfeito termina antes, e a confirmação é recusada, ou espera, e desfaz a confirmação.
export async function confirmarInscricao(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  idBruto: string,
): Promise<ResultadoServicoEventos<InscricaoDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  const param = esquemaParametroIdEvento.safeParse({ id: idBruto })
  if (!param.success) return INSCRICAO_NAO_ENCONTRADA
  const daInscricao = and(eq(inscricoes.espacoId, contexto.espacoId), eq(inscricoes.id, param.data.id))
  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoEventos<InscricaoDto>> => {
      await travarCobrancasDaReferenciaNoBanco(tx, contexto.espacoId, referenciaDaInscricao(param.data.id))
      const [confirmada] = await tx
        .update(inscricoes)
        .set({ situacao: 'confirmado' })
        .where(and(daInscricao, eq(inscricoes.situacao, 'inscrito')))
        .returning()
      if (!confirmada) {
        const [existente] = await tx.select({ id: inscricoes.id }).from(inscricoes).where(daInscricao)
        return existente ? conflito('Só dá para confirmar quem está inscrito.') : INSCRICAO_NAO_ENCONTRADA
      }
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_EVENTOS.confirmado,
        pessoaId: confirmada.pessoaId,
        alvoTipo: 'inscricao',
        alvoId: confirmada.id,
        dados: { eventoId: confirmada.eventoId },
      })
      return { ok: true, dados: paraInscricaoDto(confirmada) }
    })
  } catch (erro) {
    const recusa = lerRecusaDaConfirmacao(erro)
    if (!recusa) throw erro
    if (recusa === 'evento_cancelado') return conflito('Este evento foi cancelado.')
    return conflito(mensagemPendencias(recusa), { pendencias: recusa })
  }
}

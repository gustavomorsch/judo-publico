import { and, eq, sql } from 'drizzle-orm'
import { criarEsquemaCamposExtras } from '../../lib/campos-extras.ts'
import {
  mensagemInscricoesEncerradas,
  mensagemPendencias,
  PENDENCIAS_INSCRICAO,
  type EventoComInscricoesDto,
  type EventoEspacoDto,
  type InscricaoDto,
  type PendenciaInscricao,
  type PublicoEvento,
} from '../../lib/eventos.ts'
import { obterCamposExtrasInscricaoPacote, obterPacote, obterTiposEventoPacote, type Pacote } from '../../pacotes/index.ts'
import type { BlocoId } from '../../pacotes/tipos.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { listarGruposVisiveisNoBanco, obterLocalNoBanco } from '../agenda/index.ts'
import { obterOferta } from '../dinheiro/index.ts'
import { listarTermos } from '../documentos/index.ts'
import { existeListaConfirmadaNoBanco, FILTROS_LISTA_PESSOAS_NIVEIS } from '../niveis/index.ts'
import { espacos, papelAtendeMinimo, registrarEvento } from '../nucleo/index.ts'
import { listarNomesPessoasNoBanco, listarSegmentos, pessoaExisteNoBanco } from '../pessoas/index.ts'
import { eventosEspaco, inscricoes, type EventoEspaco, type Inscricao } from './esquema.ts'
import { TIPOS_EVENTO_EVENTOS } from './eventos.ts'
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

type Falha = Extract<ResultadoServicoEventos<never>, { ok: false }>

const SEM_PERMISSAO: Falha = { ok: false, status: 403, code: 'FORBIDDEN', message: 'Somente o dono pode organizar eventos.' }
const EVENTO_NAO_ENCONTRADO: Falha = { ok: false, status: 404, code: 'NOT_FOUND', message: 'Evento não encontrado neste espaço.' }
const INSCRICAO_NAO_ENCONTRADA: Falha = { ok: false, status: 404, code: 'NOT_FOUND', message: 'Inscrição não encontrada neste espaço.' }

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

export async function criarEvento(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  entrada: EntradaCriarEvento,
  agora = new Date(),
): Promise<ResultadoServicoEventos<EventoEspacoDto>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) return SEM_PERMISSAO
  const validado = esquemaCriarEvento.safeParse(entrada)
  if (!validado.success) return validacao(validado.error.issues)
  const dados = validado.data

  return executar(contexto, async (tx): Promise<ResultadoServicoEventos<EventoEspacoDto>> => {
    const naTransacao = <T>(_ctx: ContextoSessao, fn: (t: TransacaoNodePg) => Promise<T>) => fn(tx)
    const { pacote, blocosLigados } = await lerPacoteEHoje(tx, contexto.espacoId, agora)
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
    return { ok: true, dados: paraEventoDto(evento!, contexto) }
  })
}

// Evento com os inscritos. A RLS limita a equipe a quem é dos grupos dela.
export async function obterEvento(
  executar: ExecutorTransacaoEventosEspaco,
  contexto: ContextoSessao,
  idBruto: string,
): Promise<ResultadoServicoEventos<EventoComInscricoesDto>> {
  const param = esquemaParametroIdEvento.safeParse({ id: idBruto })
  if (!param.success) return EVENTO_NAO_ENCONTRADO
  return executar(contexto, async (tx): Promise<ResultadoServicoEventos<EventoComInscricoesDto>> => {
    const evento = await obterEventoNoBanco(tx, contexto.espacoId, param.data.id)
    if (!evento) return EVENTO_NAO_ENCONTRADO
    const linhas = await tx
      .select()
      .from(inscricoes)
      .where(and(eq(inscricoes.espacoId, contexto.espacoId), eq(inscricoes.eventoId, evento.id)))
    const nomes = await listarNomesPessoasNoBanco(tx, contexto.espacoId, linhas.map((linha) => linha.pessoaId))
    return {
      ok: true,
      dados: {
        ...paraEventoDto(evento, contexto),
        inscricoes: linhas
          .map((linha) => ({ ...paraInscricaoDto(linha), nome: nomes.get(linha.pessoaId) ?? '' }))
          .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
      },
    }
  })
}

// Convida ou inscreve uma pessoa. Quem já foi convidado passa a inscrito; qualquer outra repetição é recusada.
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

  return executar(contexto, async (tx): Promise<ResultadoServicoEventos<InscricaoDto>> => {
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
    let gravada: Inscricao | undefined
    if (situacao === 'inscrito') {
      ;[gravada] = await tx
        .update(inscricoes)
        .set({ situacao, camposExtras: sql`${inscricoes.camposExtras} || ${JSON.stringify(camposExtras)}::jsonb` })
        .where(
          and(
            eq(inscricoes.espacoId, contexto.espacoId),
            eq(inscricoes.eventoId, evento.id),
            eq(inscricoes.pessoaId, pessoaId),
            eq(inscricoes.situacao, 'convidado'),
          ),
        )
        .returning()
    }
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
    return { ok: true, dados: paraInscricaoDto(gravada) }
  })
}

// O gatilho privado.conferir_confirmacao_inscricao recusa a confirmação e diz no DETAIL o que falta.
function lerPendenciasDoErro(erro: unknown): PendenciaInscricao[] | null {
  for (let atual = erro, i = 0; typeof atual === 'object' && atual !== null && i < 4; i++) {
    const { constraint, detail, cause } = atual as { constraint?: unknown; detail?: unknown; cause?: unknown }
    if (constraint === 'inscricoes_confirmacao_em_dia') {
      const faltas = String(detail ?? '').split(',')
      return PENDENCIAS_INSCRICAO.filter((item) => faltas.includes(item))
    }
    atual = cause
  }
  return null
}

// Confirma quem está inscrito. A regra (autorização aceita e taxa paga) é do banco, para valer em qualquer caminho.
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
    const pendencias = lerPendenciasDoErro(erro)
    if (!pendencias) throw erro
    return conflito(mensagemPendencias(pendencias), { pendencias })
  }
}

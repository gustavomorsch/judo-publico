import { and, eq, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  ETAPAS_QUE_MARCAM,
  type AulaDisponivelDto,
  type ContagensInteressadosDto,
  type EtapaOportunidade,
  type InteressadoDto,
  type ListaInteressadosDto,
  type ProximaAcaoOportunidade,
  type SituacaoListaInteressados,
} from '../../lib/interessados.ts'
import { telefoneWhatsappCanonico } from '../../lib/telefone.ts'
import type { TipoRelacao } from '../../pacotes/tipos.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarId, papelAtendeMinimo, registrarEvento } from '../nucleo/index.ts'
import type { FuncaoLigarOportunidadeCadastro } from '../pessoas/index.ts'
import { ligarPresencasDaOportunidadeNaTransacao } from '../presenca/index.ts'
import { oportunidades } from './esquema.ts'
import { TIPOS_EVENTO_VENDAS } from './eventos.ts'
import {
  esquemaCriarInteressado,
  type DadosAtualizarInteressado,
  type EntradaCriarInteressado,
} from './validacao.ts'

export type ExecutorTransacaoVendas = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

type FalhaVendas = {
  ok: false
  status: 400 | 403 | 404 | 409
  code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
  message: string
}
export type ResultadoServicoVendas<T> = { ok: true; dados: T } | FalhaVendas

const LIMITE_LISTA = 200
const LIMITE_AULAS = 300
// Mesma semente usada no ATD.1 e nas funções privado.* para serializar cadastro manual e webhook por telefone.
const SEMENTE_LOCK_TELEFONE = 4101

const NAO_ENCONTRADO: FalhaVendas = {
  ok: false,
  status: 404,
  code: 'NOT_FOUND',
  message: 'Interessado não encontrado neste espaço.',
}
const conflito = (message: string): FalhaVendas => ({ ok: false, status: 409, code: 'CONFLICT', message })
const JA_ABERTO = conflito('Já existe um interessado aberto com este telefone e este nome.')
const JA_CADASTRADO = conflito('Este interessado já virou cadastro.')
const MARCADO_NAO_INTERESSADO = conflito(
  'Este contato está marcado como não interessado. Volte para a lista antes de alterar.',
)

// Desfaz a transação inteira quando uma etapa recusa depois de outra ter gravado.
class ErroDesfazer extends Error {
  readonly falha: FalhaVendas
  constructor(falha: FalhaVendas) {
    super('Operação desfeita.')
    this.falha = falha
  }
}

async function executarComFalha<T>(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
): Promise<ResultadoServicoVendas<T>> {
  try {
    return { ok: true, dados: await executar(contexto, fn) }
  } catch (erro) {
    if (erro instanceof ErroDesfazer) return erro.falha
    // Único índice único além da chave: um interessado aberto por telefone e nome da criança.
    if (extrairCodigoErroBanco(erro) === '23505') return JA_ABERTO
    throw erro
  }
}

type LinhaInteressado = {
  id: string
  etapa: EtapaOportunidade
  responsavel_nome: string | null
  responsavel_nome_a_confirmar: boolean
  telefone: string
  tipo_relacao: TipoRelacao | null
  crianca_nome: string | null
  crianca_idade: number | null
  origem: string
  proxima_acao: ProximaAcaoOportunidade | null
  proxima_acao_em: string | null
  pessoa_id: string | null
  nao_interessado_em: string | null
  criado_em: string
  hoje: string
  compromisso_id: string | null
  compromisso_situacao: string | null
  dia: string | null
  hora_inicio: string | null
  grupo_id: string | null
  grupo_nome: string | null
}

function paraDto(linha: LinhaInteressado): InteressadoDto {
  const aulaValida = linha.compromisso_id !== null && linha.compromisso_situacao !== 'cancelada'
  // Aula cancelada, em feriado ou apagada da agenda: ninguém faltou, só é preciso marcar outra.
  const semAula = linha.etapa === 'experimental_marcada' && !aulaValida
  return {
    id: linha.id,
    etapa: linha.etapa,
    responsavelNome: linha.responsavel_nome,
    responsavelNomeAConfirmar: Boolean(linha.responsavel_nome_a_confirmar),
    telefone: linha.telefone,
    tipoRelacao: linha.tipo_relacao,
    criancaNome: linha.crianca_nome,
    criancaIdade: linha.crianca_idade === null ? null : Number(linha.crianca_idade),
    origem: linha.origem,
    proximaAcao: semAula ? 'remarcar' : linha.proxima_acao,
    proximaAcaoEm: semAula ? linha.hoje : linha.proxima_acao_em,
    experimental: aulaValida
      ? {
          compromissoId: linha.compromisso_id!,
          grupoId: linha.grupo_id,
          grupoNome: linha.grupo_nome,
          dia: linha.dia!,
          horaInicio: linha.hora_inicio!,
          semRegistro: linha.etapa === 'experimental_marcada' && linha.dia! < linha.hoje,
        }
      : null,
    pessoaId: linha.pessoa_id,
    naoInteressadoEm: linha.nao_interessado_em,
    criadoEm: linha.criado_em,
  }
}

async function buscarInteressados(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'>,
  filtro: SQL,
  agora: Date,
  limite: number,
  ordenarPorMarca = false,
): Promise<InteressadoDto[]> {
  const ordem = ordenarPorMarca
    ? sql`o.nao_interessado_em desc, o.criado_em desc, o.id desc`
    : sql`case
        when o.etapa = 'experimental_marcada' and (c.id is null or c.situacao = 'cancelada')
          then (${agora.toISOString()}::timestamptz at time zone e.fuso)::date
        else o.proxima_acao_em
      end asc nulls last, o.criado_em desc, o.id desc`
  const res = await tx.execute<LinhaInteressado>(sql`
    select
      o.id::text as id, o.etapa, o.responsavel_nome, o.responsavel_nome_a_confirmar, o.telefone, o.tipo_relacao, o.crianca_nome, o.crianca_idade,
      o.origem, o.proxima_acao, to_char(o.proxima_acao_em, 'YYYY-MM-DD') as proxima_acao_em,
      o.pessoa_id::text as pessoa_id,
      to_char(o.nao_interessado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as nao_interessado_em,
      to_char(o.criado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as criado_em,
      to_char((${agora.toISOString()}::timestamptz at time zone e.fuso)::date, 'YYYY-MM-DD') as hoje,
      c.id::text as compromisso_id, c.situacao as compromisso_situacao,
      to_char(c.dia, 'YYYY-MM-DD') as dia, to_char(c.hora_inicio, 'HH24:MI') as hora_inicio,
      c.grupo_id::text as grupo_id, g.nome as grupo_nome
    from public.oportunidades o
    join public.espacos e on e.id = o.espaco_id
    left join public.compromissos c on c.espaco_id = o.espaco_id and c.id = o.compromisso_id
    left join public.grupos g on g.espaco_id = c.espaco_id and g.id = c.grupo_id
    where o.espaco_id = ${contexto.espacoId}::uuid and ${filtro}
    -- Experimental sem aula válida: "Remarcar" hoje, como em paraDto.
    order by ${ordem}
    limit ${limite}
  `)
  return res.rows.map(paraDto)
}

async function tempoDoEspaco(tx: TransacaoNodePg, espacoId: string, agora: Date): Promise<{ hoje: string; fuso: string }> {
  const res = await tx.execute<{ hoje: string; fuso: string }>(sql`
    select to_char((${agora.toISOString()}::timestamptz at time zone e.fuso)::date, 'YYYY-MM-DD') as hoje, e.fuso
    from public.espacos e where e.id = ${espacoId}::uuid
  `)
  return res.rows[0]!
}

async function diaDoEspaco(tx: TransacaoNodePg, espacoId: string, agora: Date): Promise<string> {
  return (await tempoDoEspaco(tx, espacoId, agora)).hoje
}

async function contarPorSituacao(
  tx: TransacaoNodePg,
  espacoId: string,
): Promise<ContagensInteressadosDto> {
  const res = await tx.execute<{ abertos: number; encerrados: number; nao_interessados: number }>(sql`
    select
      count(*) filter (where etapa not in ('matriculado', 'perdido') and nao_interessado_em is null)::int as abertos,
      count(*) filter (where etapa in ('matriculado', 'perdido') and nao_interessado_em is null)::int as encerrados,
      count(*) filter (where nao_interessado_em is not null)::int as nao_interessados
    from public.oportunidades
    where espaco_id = ${espacoId}::uuid
  `)
  const linha = res.rows[0]
  return {
    abertos: Number(linha?.abertos ?? 0),
    encerrados: Number(linha?.encerrados ?? 0),
    naoInteressados: Number(linha?.nao_interessados ?? 0),
  }
}

export async function listarInteressados(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  situacao: SituacaoListaInteressados,
  agora: Date = new Date(),
): Promise<ResultadoServicoVendas<ListaInteressadosDto>> {
  const dados = await executar(contexto, async (tx) => {
    const filtro =
      situacao === 'nao_interessados'
        ? sql`o.nao_interessado_em is not null`
        : situacao === 'encerrados'
          ? sql`o.etapa in ('matriculado', 'perdido') and o.nao_interessado_em is null`
          : sql`o.etapa not in ('matriculado', 'perdido') and o.nao_interessado_em is null`
    const [itens, tempo, contagens] = await Promise.all([
      buscarInteressados(tx, contexto, filtro, agora, LIMITE_LISTA + 1, situacao === 'nao_interessados'),
      tempoDoEspaco(tx, contexto.espacoId, agora),
      contarPorSituacao(tx, contexto.espacoId),
    ])
    return {
      hojeLocal: tempo.hoje,
      fuso: tempo.fuso,
      itens: itens.slice(0, LIMITE_LISTA),
      temMais: itens.length > LIMITE_LISTA,
      contagens,
    }
  })
  return { ok: true, dados }
}

async function lerInteressado(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'>,
  id: string,
  agora: Date,
): Promise<InteressadoDto | null> {
  return (await buscarInteressados(tx, contexto, sql`o.id = ${id}::uuid`, agora, 1))[0] ?? null
}

export async function obterInteressado(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  id: string,
  agora: Date = new Date(),
): Promise<ResultadoServicoVendas<InteressadoDto>> {
  if (!z.uuid().safeParse(id).success) return NAO_ENCONTRADO
  const dados = await executar(contexto, (tx) => lerInteressado(tx, contexto, id, agora))
  return dados ? { ok: true, dados } : NAO_ENCONTRADO
}

// Aulas de hoje em diante que ainda podem receber uma experimental.
export async function listarAulasParaExperimental(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  agora: Date = new Date(),
): Promise<ResultadoServicoVendas<AulaDisponivelDto[]>> {
  const dados = await executar(contexto, async (tx) => {
    const res = await tx.execute<{ id: string; grupo_id: string; grupo_nome: string; dia: string; hora: string }>(sql`
      select c.id::text as id, g.id::text as grupo_id, g.nome as grupo_nome,
        to_char(c.dia, 'YYYY-MM-DD') as dia, to_char(c.hora_inicio, 'HH24:MI') as hora
      from public.compromissos c
      join public.espacos e on e.id = c.espaco_id
      join public.grupos g on g.espaco_id = c.espaco_id and g.id = c.grupo_id
      where c.espaco_id = ${contexto.espacoId}::uuid
        and c.situacao <> 'cancelada'
        and c.dia >= (${agora.toISOString()}::timestamptz at time zone e.fuso)::date
      order by c.dia, c.hora_inicio, g.nome, c.id
      limit ${LIMITE_AULAS}
    `)
    return res.rows.map((linha) => ({
      compromissoId: linha.id,
      grupoId: linha.grupo_id,
      grupoNome: linha.grupo_nome,
      dia: linha.dia,
      horaInicio: linha.hora,
    }))
  })
  return { ok: true, dados }
}

// Trava o interessado até o fim da transação: dois pedidos simultâneos não gravam por cima um do outro.
async function travar(tx: TransacaoNodePg, contexto: ContextoSessao, id: string) {
  const [linha] = z.uuid().safeParse(id).success
    ? await tx
        .select()
        .from(oportunidades)
        .where(and(eq(oportunidades.espacoId, contexto.espacoId), eq(oportunidades.id, id)))
        .for('no key update')
    : []
  if (!linha) throw new ErroDesfazer(NAO_ENCONTRADO)
  return linha
}

const chaveDe = (contexto: Pick<ContextoSessao, 'espacoId'>, id: string) =>
  and(eq(oportunidades.espacoId, contexto.espacoId), eq(oportunidades.id, id))

async function travarTelefoneNoEspaco(
  tx: TransacaoNodePg,
  espacoId: string,
  telefoneCanonico: string,
): Promise<void> {
  await tx.execute(sql`
    select pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(${`${espacoId}:${telefoneCanonico}`}, ${SEMENTE_LOCK_TELEFONE})
    )
  `)
}

// Lê o telefone sem travar, pega a trava transacional do telefone canônico ANTES de travar a linha,
// e confere que o telefone não mudou no intervalo (mesma ordem de travas do webhook para evitar deadlock).
async function travarComTelefone(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  id: string,
): Promise<typeof oportunidades.$inferSelect> {
  if (!z.uuid().safeParse(id).success) throw new ErroDesfazer(NAO_ENCONTRADO)
  for (let tentativa = 0; tentativa < 2; tentativa += 1) {
    const [leitura] = await tx
      .select({ telefone: oportunidades.telefone })
      .from(oportunidades)
      .where(chaveDe(contexto, id))
    if (!leitura) throw new ErroDesfazer(NAO_ENCONTRADO)
    const canonico = telefoneWhatsappCanonico(leitura.telefone)
    await travarTelefoneNoEspaco(tx, contexto.espacoId, canonico)
    await tx.execute(sql`savepoint travar_oportunidade_telefone`)
    const atual = await travar(tx, contexto, id)
    if (telefoneWhatsappCanonico(atual.telefone) === canonico) {
      await tx.execute(sql`release savepoint travar_oportunidade_telefone`)
      return atual
    }
    await tx.execute(sql`rollback to savepoint travar_oportunidade_telefone`)
    await tx.execute(sql`release savepoint travar_oportunidade_telefone`)
  }
  throw new ErroDesfazer(conflito('O telefone deste interessado mudou durante a operação. Tente de novo.'))
}

async function marcarNaTransacao(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'>,
  id: string,
  compromissoId: string,
  agora: Date,
): Promise<void> {
  const res = await tx.execute<{ cancelada: boolean; passada: boolean; veio: boolean; dia_seguinte: string }>(sql`
    select c.situacao = 'cancelada' as cancelada,
      c.dia < (${agora.toISOString()}::timestamptz at time zone e.fuso)::date as passada,
      exists (
        select 1 from public.presenca_atual pa
        where pa.espaco_id = c.espaco_id and pa.compromisso_id = c.id
          and pa.oportunidade_id = ${id}::uuid and pa.situacao = 'experimental'
      ) as veio,
      to_char(c.dia + 1, 'YYYY-MM-DD') as dia_seguinte
    from public.compromissos c join public.espacos e on e.id = c.espaco_id
    where c.espaco_id = ${contexto.espacoId}::uuid and c.id = ${compromissoId}::uuid
  `)
  const aula = res.rows[0]
  if (!aula) {
    throw new ErroDesfazer({ ok: false, status: 404, code: 'NOT_FOUND', message: 'Esta data não está mais na agenda. Escolha outra.' })
  }
  if (aula.cancelada) throw new ErroDesfazer(conflito('Esta data foi cancelada na agenda. Escolha outra.'))
  if (aula.passada) throw new ErroDesfazer(conflito('Escolha uma data de hoje em diante.'))
  await tx
    .update(oportunidades)
    .set(
      // A criança já veio a esta aula: o dono a tinha dado como perdida ou remarcado antes de a presença chegar da fila.
      aula.veio
        ? { etapa: 'compareceu', compromissoId, proximaAcao: 'perguntar_como_foi', proximaAcaoEm: aula.dia_seguinte }
        : { etapa: 'experimental_marcada', compromissoId, proximaAcao: null, proximaAcaoEm: null },
    )
    .where(chaveDe(contexto, id))
  await registrarEvento(tx, contexto, {
    tipo: TIPOS_EVENTO_VENDAS.experimentalMarcada,
    alvoTipo: 'oportunidade',
    alvoId: id,
    dados: { compromissoId },
  })
}

// Cria um interessado dentro da transação de quem chama. Entrada já validada por esquemaCriarInteressado.
// Lança 23505 quando já há um aberto com o mesmo telefone e nome.
async function criarNaTransacao(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'>,
  dados: z.output<typeof esquemaCriarInteressado>,
  agora: Date,
): Promise<string> {
  const { compromissoId, ...campos } = dados
  const telefoneCanonico = telefoneWhatsappCanonico(campos.telefone)
  // Serializa com o webhook do WhatsApp (ATD.2) e ações do ATD.8 para o mesmo número no mesmo espaço.
  await travarTelefoneNoEspaco(tx, contexto.espacoId, telefoneCanonico)
  const [criado] = await tx
    .insert(oportunidades)
    .values({
      ...campos,
      espacoId: contexto.espacoId,
      proximaAcao: 'marcar_experimental',
      proximaAcaoEm: await diaDoEspaco(tx, contexto.espacoId, agora),
      criadoEm: agora,
      atualizadoEm: agora,
    })
    .returning({ id: oportunidades.id })
  const id = criado!.id
  await registrarEvento(tx, contexto, { tipo: TIPOS_EVENTO_VENDAS.criado, alvoTipo: 'oportunidade', alvoId: id, dados: {} })
  if (compromissoId) await marcarNaTransacao(tx, contexto, id, compromissoId, agora)
  return id
}

// Porta para o bloco atendimento (ATD.2) na transação de app_sistema: cria interessado de desconhecido
// via função estreita em privado, sem acesso direto de app_sistema à tabela oportunidades.
export async function garantirInteressadoWhatsappNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  entrada: { telefone: string; nomePerfil?: string | null; escritaEm: Date; recebidaEm?: Date },
): Promise<{ oportunidadeId: string; criou: boolean } | null> {
  const novoId = gerarId()
  const recebidaEm = entrada.recebidaEm ?? entrada.escritaEm
  const res = await tx.execute<{ oportunidade_id: string; criou: boolean }>(sql`
    select oportunidade_id::text as oportunidade_id, criou
    from privado.garantir_interessado_whatsapp_sistema(
      ${novoId}::uuid,
      ${entrada.telefone},
      ${entrada.nomePerfil ?? null},
      ${entrada.escritaEm.toISOString()}::timestamptz,
      ${recebidaEm.toISOString()}::timestamptz
    )
  `)
  const linha = res.rows[0]
  if (!linha) return null
  if (linha.criou) {
    await registrarEvento(tx, { espacoId }, {
      tipo: TIPOS_EVENTO_VENDAS.criado,
      alvoTipo: 'oportunidade',
      alvoId: linha.oportunidade_id,
      dados: {},
    })
  }
  return { oportunidadeId: linha.oportunidade_id, criou: Boolean(linha.criou) }
}

// Eco de resposta humana do dono pelo celular (ATD.2): tira a próxima ação "responder" no funil.
export async function marcarInteressadoRespondidoWhatsappNoBanco(
  tx: TransacaoNodePg,
  telefone: string,
  momento: Date,
): Promise<string[]> {
  const res = await tx.execute<{ oportunidade_id: string }>(sql`
    select oportunidade_id::text as oportunidade_id
    from privado.marcar_interessado_respondido_whatsapp_sistema(
      ${telefone},
      ${momento.toISOString()}::timestamptz
    )
  `)
  return res.rows.map((linha) => linha.oportunidade_id)
}

// A linha do interessado só guarda a situação de hoje. A de antes sai do último evento gravado até `ate`.
function consultaInteressadosNaData(espacoId: string, telefonesPg: string, ate: Date) {
  const momento = ate.toISOString()
  return sql`
    with candidatas as (
      select o.id, o.telefone, o.etapa, o.nao_interessado_em, o.criado_em
      from public.oportunidades o
      where o.espaco_id = ${espacoId}::uuid
        and o.telefone = any(${telefonesPg}::text[])
        and o.criado_em <= ${momento}::timestamptz
    ),
    ultimos as (
      select distinct on (ev.alvo_id) ev.alvo_id, ev.tipo
      from public.eventos ev
      where ev.espaco_id = ${espacoId}::uuid
        and ev.alvo_tipo = 'oportunidade'
        and ev.alvo_id in (select c.id from candidatas c)
        and ev.tipo in (
          ${TIPOS_EVENTO_VENDAS.criado}, ${TIPOS_EVENTO_VENDAS.experimentalMarcada},
          ${TIPOS_EVENTO_VENDAS.naoInteressadoDesfeito}, ${TIPOS_EVENTO_VENDAS.naoInteressado},
          ${TIPOS_EVENTO_VENDAS.perdido}, ${TIPOS_EVENTO_VENDAS.matriculado}
        )
        and ev.ocorrido_em <= ${momento}::timestamptz
      order by ev.alvo_id, ev.ocorrido_em desc, ev.id desc
    ),
    na_data as (
      select
        c.id, c.telefone, c.etapa, c.nao_interessado_em, c.criado_em, u.tipo,
        coalesce(c.nao_interessado_em <= ${momento}::timestamptz, false)
          or coalesce(u.tipo = ${TIPOS_EVENTO_VENDAS.naoInteressado}, false) as marcado
      from candidatas c
      left join ultimos u on u.alvo_id = c.id
    )
    select
      n.telefone,
      case
        when n.marcado or n.tipo in (${TIPOS_EVENTO_VENDAS.perdido}, ${TIPOS_EVENTO_VENDAS.matriculado}) then 'perdido'
        -- Só se marca quem está em "novo": a marca posterior prova que o interessado estava aberto.
        when n.tipo is not null or n.nao_interessado_em is not null then 'novo'
        else n.etapa
      end as etapa,
      case when n.marcado then ${momento}::text end as nao_interessado_em
    from na_data n
    order by n.criado_em desc, n.id desc
  `
}

// Porta para o bloco atendimento (ATD.4): devolve os telefones canônicos que estão marcados como
// "Não é interessado" (ATD.8) no espaço ativo (sem interessado aberto e com o registro mais recente marcado),
// cobrindo equivalência com e sem o nono dígito nos dois sentidos.
// Com `ate`, responde como estava naquele momento (GES.6): marca, volta e encerramento posteriores não contam.
export async function listarTelefonesNaoInteressadosAtivosNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  telefonesCanonicos: readonly string[],
  ate?: Date,
): Promise<Set<string>> {
  const unicos = [
    ...new Set(
      telefonesCanonicos
        .map((tel) => telefoneWhatsappCanonico(tel))
        .filter((tel) => /^\+[0-9]{8,20}$/.test(tel)),
    ),
  ]
  if (unicos.length === 0) return new Set()

  const expandidosSet = new Set<string>()
  for (const tel of unicos) {
    expandidosSet.add(tel)
    expandidosSet.add(tel.replace(/^\+55(\d{2})9([6-9]\d{7})$/, '+55$1$2'))
  }
  const listaPg = `{${[...expandidosSet].join(',')}}`

  const res = await tx.execute<{
    telefone: string
    etapa: EtapaOportunidade
    nao_interessado_em: string | null
  }>(ate ? consultaInteressadosNaData(espacoId, listaPg, ate) : sql`
    select o.telefone, o.etapa, o.nao_interessado_em::text as nao_interessado_em
    from public.oportunidades o
    where o.espaco_id = ${espacoId}::uuid
      and o.telefone = any(${listaPg}::text[])
    order by o.criado_em desc, o.id desc
  `)

  const abertos = new Set<string>()
  const maisRecentePorTelefone = new Map<string, { naoInteressado: boolean }>()

  for (const linha of res.rows) {
    const canonico = telefoneWhatsappCanonico(linha.telefone)
    if (linha.etapa !== 'matriculado' && linha.etapa !== 'perdido') {
      abertos.add(canonico)
    }
    if (!maisRecentePorTelefone.has(canonico)) {
      maisRecentePorTelefone.set(canonico, { naoInteressado: linha.nao_interessado_em !== null })
    }
  }

  const bloqueados = new Set<string>()
  for (const [canonico, recente] of maisRecentePorTelefone.entries()) {
    if (recente.naoInteressado && !abertos.has(canonico)) {
      bloqueados.add(canonico)
    }
  }
  return bloqueados
}

// Serviço público do bloco: cria o interessado com a origem informada (a tela usa hoje; a ATD.2 usará para o WhatsApp).
export async function criarInteressado(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  entrada: EntradaCriarInteressado,
  agora: Date = new Date(),
): Promise<ResultadoServicoVendas<InteressadoDto>> {
  const validado = esquemaCriarInteressado.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message ?? 'Verifique os campos informados.',
    }
  }
  if (validado.data.compromissoId && !validado.data.criancaNome) {
    return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Informe o nome da criança.' }
  }
  return executarComFalha(executar, contexto, async (tx) => {
    const id = await criarNaTransacao(tx, contexto, validado.data, agora)
    return (await lerInteressado(tx, contexto, id, agora))!
  })
}

// Ações do dono sobre um interessado: trava, muda e devolve como ficou.
function alterar(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  id: string,
  agora: Date,
  fn: (tx: TransacaoNodePg, atual: typeof oportunidades.$inferSelect) => Promise<void>,
): Promise<ResultadoServicoVendas<InteressadoDto>> {
  return executarComFalha(executar, contexto, async (tx) => {
    const atual = await travar(tx, contexto, id)
    if (atual.etapa === 'matriculado') throw new ErroDesfazer(JA_CADASTRADO)
    await fn(tx, atual)
    return (await lerInteressado(tx, contexto, atual.id, agora))!
  })
}

export function atualizarInteressado(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  id: string,
  dados: DadosAtualizarInteressado,
  agora: Date = new Date(),
) {
  return alterar(executar, contexto, id, agora, async (tx, atual) => {
    if (atual.naoInteressadoEm !== null) throw new ErroDesfazer(MARCADO_NAO_INTERESSADO)
    const nomeMudou =
      dados.responsavelNome !== undefined && dados.responsavelNome !== atual.responsavelNome
    const alteracoes: DadosAtualizarInteressado = nomeMudou
      ? { ...dados, responsavelNomeAConfirmar: false }
      : dados
    await tx.update(oportunidades).set(alteracoes).where(chaveDe(contexto, atual.id))
  })
}

export function marcarExperimental(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  id: string,
  compromissoId: string,
  agora: Date = new Date(),
  opcoes: { criancaNome?: string } = {},
) {
  return alterar(executar, contexto, id, agora, async (tx, atual) => {
    if (atual.naoInteressadoEm !== null) throw new ErroDesfazer(MARCADO_NAO_INTERESSADO)
    if (!ETAPAS_QUE_MARCAM.includes(atual.etapa)) throw new ErroDesfazer(conflito('Este interessado já veio à experimental.'))
    // Só aceita o nome da criança por este caminho quando ele ainda está vazio (evita troca por tela desatualizada).
    const nomeCriancaFinal = atual.criancaNome ?? opcoes.criancaNome
    if (!nomeCriancaFinal) {
      throw new ErroDesfazer({ ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Informe o nome da criança antes de marcar.' })
    }
    if (!atual.criancaNome && opcoes.criancaNome) {
      await tx
        .update(oportunidades)
        .set({ criancaNome: opcoes.criancaNome })
        .where(chaveDe(contexto, atual.id))
    }
    // Repetir o mesmo pedido não grava outro evento.
    if (atual.etapa === 'experimental_marcada' && atual.compromissoId === compromissoId) return
    await marcarNaTransacao(tx, contexto, atual.id, compromissoId, agora)
  })
}

// "Já respondi": tira a próxima ação "responder" de um interessado vindo do WhatsApp (ATD.2).
export function concluirResposta(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  id: string,
  agora: Date = new Date(),
) {
  return alterar(executar, contexto, id, agora, async (tx, atual) => {
    if (atual.proximaAcao !== 'responder') return
    const proxima =
      atual.etapa === 'novo'
        ? { proximaAcao: 'marcar_experimental' as const, proximaAcaoEm: await diaDoEspaco(tx, contexto.espacoId, agora) }
        : { proximaAcao: null, proximaAcaoEm: null }
    await tx.update(oportunidades).set(proxima).where(chaveDe(contexto, atual.id))
  })
}

export function perderInteressado(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  id: string,
  agora: Date = new Date(),
) {
  return alterar(executar, contexto, id, agora, async (tx, atual) => {
    if (atual.naoInteressadoEm !== null) throw new ErroDesfazer(MARCADO_NAO_INTERESSADO)
    if (atual.etapa === 'perdido') return
    await tx
      .update(oportunidades)
      .set({ etapa: 'perdido', proximaAcao: null, proximaAcaoEm: null })
      .where(chaveDe(contexto, atual.id))
    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_VENDAS.perdido,
      alvoTipo: 'oportunidade',
      alvoId: atual.id,
      dados: { etapaAnterior: atual.etapa },
    })
  })
}

// ATD.8: descarta fornecedor, engano ou propaganda vindo do WhatsApp para não voltar quando escrever de novo.
export function marcarNaoInteressado(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  id: string,
  agora: Date = new Date(),
): Promise<ResultadoServicoVendas<InteressadoDto>> {
  return executarComFalha(executar, contexto, async (tx) => {
    const atual = await travarComTelefone(tx, contexto, id)
    // Pedido repetido não grava outro evento nem dá erro.
    if (atual.naoInteressadoEm !== null) {
      return (await lerInteressado(tx, contexto, atual.id, agora))!
    }
    if (atual.etapa === 'matriculado') throw new ErroDesfazer(JA_CADASTRADO)
    if (atual.origem !== 'WhatsApp') {
      throw new ErroDesfazer(conflito('Só contatos vindos do WhatsApp podem ser marcados como não interessados.'))
    }
    if (atual.etapa !== 'novo') {
      throw new ErroDesfazer(conflito('Só interessados novos podem ser marcados como não interessados.'))
    }
    if (atual.criancaNome !== null) {
      throw new ErroDesfazer(conflito('Interessados com o nome da criança preenchido não podem ser marcados como não interessados.'))
    }
    await tx
      .update(oportunidades)
      .set({
        etapa: 'perdido',
        naoInteressadoEm: agora,
        proximaAcao: null,
        proximaAcaoEm: null,
        responsavelNome: null,
        responsavelNomeAConfirmar: false,
        tipoRelacao: null,
        criancaIdade: null,
      })
      .where(chaveDe(contexto, atual.id))
    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_VENDAS.naoInteressado,
      alvoTipo: 'oportunidade',
      alvoId: atual.id,
      dados: {},
    })
    return (await lerInteressado(tx, contexto, atual.id, agora))!
  })
}

// ATD.8: desfaz a marca de "não é interessado" e reabre em "novo" com "Responder" para hoje no fuso do espaço.
export function voltarInteressado(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  id: string,
  agora: Date = new Date(),
): Promise<ResultadoServicoVendas<InteressadoDto>> {
  return executarComFalha(executar, contexto, async (tx) => {
    const atual = await travarComTelefone(tx, contexto, id)
    if (atual.etapa === 'matriculado') throw new ErroDesfazer(JA_CADASTRADO)
    if (atual.naoInteressadoEm === null) {
      // Pedido repetido após já voltar para "novo" não grava outro evento nem dá erro.
      if (atual.etapa === 'novo') {
        return (await lerInteressado(tx, contexto, atual.id, agora))!
      }
      throw new ErroDesfazer(conflito('Este registro não está marcado como não interessado.'))
    }
    const telCanonico = telefoneWhatsappCanonico(atual.telefone)
    const telSemNove = telCanonico.replace(/^\+55(\d{2})9([6-9]\d{7})$/, '+55$1$2')
    const abertoMesmoTelefone = await tx.execute<{ id: string }>(sql`
      select o.id::text as id
      from public.oportunidades o
      where o.espaco_id = ${contexto.espacoId}::uuid
        and o.id <> ${atual.id}::uuid
        and o.etapa not in ('matriculado', 'perdido')
        and o.telefone in (${telCanonico}, ${telSemNove})
      limit 1
    `)
    if (abertoMesmoTelefone.rows.length > 0) {
      throw new ErroDesfazer(
        conflito('Já existe outro interessado aberto com este telefone. Encerre o outro antes de voltar este para a lista.'),
      )
    }
    const hoje = await diaDoEspaco(tx, contexto.espacoId, agora)
    await tx
      .update(oportunidades)
      .set({
        etapa: 'novo',
        naoInteressadoEm: null,
        proximaAcao: 'responder',
        proximaAcaoEm: hoje,
      })
      .where(chaveDe(contexto, atual.id))
    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_VENDAS.naoInteressadoDesfeito,
      alvoTipo: 'oportunidade',
      alvoId: atual.id,
      dados: {},
    })
    return (await lerInteressado(tx, contexto, atual.id, agora))!
  })
}

// "Já falei": tira o lembrete do Hoje sem mudar a etapa.
export function concluirPergunta(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  id: string,
  agora: Date = new Date(),
) {
  return alterar(executar, contexto, id, agora, async (tx, atual) => {
    if (atual.proximaAcao !== 'perguntar_como_foi') return
    await tx
      .update(oportunidades)
      .set({ proximaAcao: null, proximaAcaoEm: null })
      .where(chaveDe(contexto, atual.id))
  })
}

async function concluirCadastroNaTransacao(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  id: string,
  pessoaId: string,
  responsavelId: string | null,
): Promise<void> {
  await tx
    .update(oportunidades)
    .set({
      etapa: 'matriculado',
      naoInteressadoEm: null,
      pessoaId,
      responsavelId,
      responsavelNomeAConfirmar: false,
      proximaAcao: null,
      proximaAcaoEm: null,
    })
    .where(chaveDe(contexto, id))
  await ligarPresencasDaOportunidadeNaTransacao(tx, contexto, id, pessoaId)
  await registrarEvento(tx, contexto, {
    tipo: TIPOS_EVENTO_VENDAS.matriculado,
    alvoTipo: 'oportunidade',
    alvoId: id,
    dados: { pessoaId },
  })
}

// Chamada pelo cadastro rápido (pessoas) na mesma transação, em dois momentos: antes de criar qualquer pessoa, só trava e
// confere (pessoas = null); depois, grava a etapa. Um pedido repetido espera a trava e recebe 409, sem criar outro cadastro.
export const ligarOportunidadeAoCadastroNaTransacao: FuncaoLigarOportunidadeCadastro = async (tx, contexto, id, pessoas) => {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Apenas o dono pode cadastrar um interessado.' }
  }
  try {
    const atual = await travar(tx, contexto, id)
    if (atual.etapa === 'matriculado') return JA_CADASTRADO
    if (pessoas) await concluirCadastroNaTransacao(tx, contexto, atual.id, pessoas.pessoaId, pessoas.responsavelId)
    return { ok: true }
  } catch (erro) {
    if (erro instanceof ErroDesfazer) return erro.falha
    throw erro
  }
}

// A criança já tem cadastro ativo: o dono escolhe usar o que existe, sem criar outro. Nada é unido sozinho.
export function usarCadastroExistente(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  id: string,
  pessoaId: string,
  agora: Date = new Date(),
) {
  return alterar(executar, contexto, id, agora, async (tx, atual) => {
    const res = await tx.execute<{ ativo: boolean; responsavel_id: string | null }>(sql`
      select
        exists (
          select 1 from public.vinculos v
          where v.espaco_id = p.espaco_id and v.pessoa_id = p.id
            and v.inicio_em <= hoje.dia and (v.fim_em is null or v.fim_em > hoje.dia)
        ) as ativo,
        (
          select r.relacionada_id::text from public.relacoes r
          join public.pessoas resp on resp.espaco_id = r.espaco_id and resp.id = r.relacionada_id
          where r.espaco_id = p.espaco_id and r.pessoa_id = p.id and resp.telefone = ${atual.telefone}
          order by r.contato_principal desc, r.criado_em, r.id limit 1
        ) as responsavel_id
      from public.pessoas p
      join public.espacos e on e.id = p.espaco_id
      cross join lateral (select (${agora.toISOString()}::timestamptz at time zone e.fuso)::date as dia) hoje
      where p.espaco_id = ${contexto.espacoId}::uuid and p.id = ${pessoaId}::uuid
    `)
    const pessoa = res.rows[0]
    if (!pessoa) {
      throw new ErroDesfazer({ ok: false, status: 404, code: 'NOT_FOUND', message: 'Cadastro não encontrado neste espaço.' })
    }
    if (!pessoa.ativo) {
      throw new ErroDesfazer(conflito('Este cadastro não está ativo. Reative pela ficha e volte aqui.'))
    }
    await concluirCadastroNaTransacao(tx, contexto, atual.id, pessoaId, pessoa.responsavel_id)
  })
}

// Exclusão a pedido de quem não virou cadastro: apaga o interessado e o nome da criança nas marcações de presença.
export async function apagarInteressado(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  id: string,
): Promise<ResultadoServicoVendas<{ id: string }>> {
  if (contexto.papel !== 'dono') return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Ação restrita ao dono.' }
  return executarComFalha(executar, contexto, async (tx) => {
    const atual = await travar(tx, contexto, id)
    if (atual.etapa === 'matriculado') {
      throw new ErroDesfazer(conflito('Este interessado já virou cadastro. Apague os dados pela ficha.'))
    }
    await tx.execute(sql`select privado.apagar_interessado(${atual.id}::uuid)`)
    await registrarEvento(tx, contexto, {
      tipo: TIPOS_EVENTO_VENDAS.apagado,
      alvoTipo: 'oportunidade',
      alvoId: atual.id,
      dados: {},
    })
    return { id: atual.id }
  })
}

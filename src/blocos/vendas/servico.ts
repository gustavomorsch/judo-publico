import { and, eq, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  ETAPAS_QUE_MARCAM,
  type AulaDisponivelDto,
  type EtapaOportunidade,
  type InteressadoDto,
  type ListaInteressadosDto,
  type ProximaAcaoOportunidade,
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
    criadoEm: linha.criado_em,
  }
}

async function buscarInteressados(
  tx: TransacaoNodePg,
  contexto: Pick<ContextoSessao, 'espacoId'>,
  filtro: SQL,
  agora: Date,
  limite: number,
): Promise<InteressadoDto[]> {
  const res = await tx.execute<LinhaInteressado>(sql`
    select
      o.id::text as id, o.etapa, o.responsavel_nome, o.responsavel_nome_a_confirmar, o.telefone, o.tipo_relacao, o.crianca_nome, o.crianca_idade,
      o.origem, o.proxima_acao, to_char(o.proxima_acao_em, 'YYYY-MM-DD') as proxima_acao_em,
      o.pessoa_id::text as pessoa_id,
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
    order by case
        when o.etapa = 'experimental_marcada' and (c.id is null or c.situacao = 'cancelada')
          then (${agora.toISOString()}::timestamptz at time zone e.fuso)::date
        else o.proxima_acao_em
      end asc nulls last, o.criado_em desc, o.id desc
    limit ${limite}
  `)
  return res.rows.map(paraDto)
}

async function diaDoEspaco(tx: TransacaoNodePg, espacoId: string, agora: Date): Promise<string> {
  const res = await tx.execute<{ hoje: string }>(sql`
    select to_char((${agora.toISOString()}::timestamptz at time zone e.fuso)::date, 'YYYY-MM-DD') as hoje
    from public.espacos e where e.id = ${espacoId}::uuid
  `)
  return res.rows[0]!.hoje
}

export async function listarInteressados(
  executar: ExecutorTransacaoVendas,
  contexto: ContextoSessao,
  situacao: 'abertos' | 'encerrados',
  agora: Date = new Date(),
): Promise<ResultadoServicoVendas<ListaInteressadosDto>> {
  const dados = await executar(contexto, async (tx) => {
    const encerrados = sql`o.etapa in ('matriculado', 'perdido')`
    const itens = await buscarInteressados(
      tx,
      contexto,
      situacao === 'encerrados' ? encerrados : sql`not (${encerrados})`,
      agora,
      LIMITE_LISTA + 1,
    )
    return {
      hojeLocal: await diaDoEspaco(tx, contexto.espacoId, agora),
      itens: itens.slice(0, LIMITE_LISTA),
      temMais: itens.length > LIMITE_LISTA,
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
  // Serializa com o webhook do WhatsApp (ATD.2) para o mesmo número no mesmo espaço.
  await tx.execute(sql`
    select pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(${`${contexto.espacoId}:${telefoneCanonico}`}, ${SEMENTE_LOCK_TELEFONE})
    )
  `)
  const [criado] = await tx
    .insert(oportunidades)
    .values({
      ...campos,
      espacoId: contexto.espacoId,
      proximaAcao: 'marcar_experimental',
      proximaAcaoEm: await diaDoEspaco(tx, contexto.espacoId, agora),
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

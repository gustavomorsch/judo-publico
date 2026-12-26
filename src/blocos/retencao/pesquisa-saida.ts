import { and, desc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { montarVariaveisModelo } from '../../lib/comunicacao.ts'
import { ehDataIsoValida } from '../../lib/dinheiro.ts'
import { extrairPrimeiroNome } from '../../lib/documentos.ts'
import { PRAZO_LINK_PESQUISA_SAIDA_DIAS } from '../../lib/links.ts'
import { gerarLinkWhatsApp } from '../../lib/organizacoes.ts'
import {
  DATA_INICIO_PESQUISA_SAIDA,
  ehMotivoPesquisaSaidaValido,
  LIMITE_COMENTARIO_PESQUISA_SAIDA,
  obterMotivosPesquisaSaidaPacote,
  type ConteudoPesquisaSaidaLinkDto,
  type MotivoPesquisaSaida,
  type RespostaListaSaidasFichaDto,
} from '../../lib/pesquisa-saida.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { prepararMensagemNoBanco } from '../comunicacao/index.ts'
import {
  calcularHashTokenLink,
  gerarId,
  gerarTokenLink,
  lerConfiguracaoEspacoNoBanco,
} from '../nucleo/index.ts'
import {
  diaNoFuso,
  listarVinculosPessoa,
  normalizarTelefoneE164,
  pessoaExisteNoBanco,
} from '../pessoas/index.ts'
import { respostasSaida } from './esquema-pesquisa-saida.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'

export const CHAVE_PESQUISA_SAIDA_PREFIXO = 'retencao.pesquisa_saida'
export const LIMITE_PESQUISAS_SAIDA_POR_EXECUCAO = 200

export function chaveIdempotenciaPesquisaSaida(vinculoId: string): string {
  return `${CHAVE_PESQUISA_SAIDA_PREFIXO}:${vinculoId}`
}

export interface ResumoPreparoPesquisasSaida {
  dataReferencia: string
  saidasAvaliadas: number
  mensagensCriadas: number
  mensagensJaExistentes: number
  ignoradasSemTelefone: number
  ignoradasSemTelefoneVinculosIds: string[]
  ignoradoSemEnderecoPublico: boolean
  truncado: boolean
}

export type ResultadoRegistroPesquisaSaida =
  | { ok: true; respondidoEm: string }
  | { ok: false; motivo: 'link_invalido' | 'ja_respondida' }
  | {
      ok: false
      motivo: 'validacao'
      message: string
      details: Record<string, string[]>
    }

export type ResultadoListaRespostasSaidaFicha =
  | { ok: true; dados: RespostaListaSaidasFichaDto }
  | { ok: false; status: 400 | 404; code: 'VALIDATION_FAILED' | 'NOT_FOUND'; message: string }

type SaidaElegivelLinha = {
  vinculo_id: string
  pessoa_id: string
  pessoa_nome: string
  destinatario_id: string
  destinatario_nome: string
  destinatario_telefone: string | null
}

type ContextoPesquisaLinkLinha = {
  escola_nome: string
  pacote_id: string
  pessoas_ligado: boolean
  pessoa_id: string
  primeiro_nome: string
  ja_respondida: boolean
}

const esquemaRespostaPesquisaSaida = z.object({
  motivo: z
    .string({ error: 'Escolha o motivo da saída.' })
    .refine((valor) => !valor.includes('\u0000'), 'Escolha um motivo válido.')
    .transform((valor) => valor.trim())
    .refine((valor) => valor.length > 0, 'Escolha o motivo da saída.'),
  comentario: z
    .union([z.null(), z.undefined(), z.string()])
    .optional()
    .transform((valor, ctx) => {
      if (valor === undefined || valor === null) return null
      if (valor.includes('\u0000')) {
        ctx.addIssue({
          code: 'custom',
          message: 'O comentário contém caracteres inválidos.',
        })
        return z.NEVER
      }
      const limpo = valor.trim()
      if (!limpo) return null
      if (limpo.length > LIMITE_COMENTARIO_PESQUISA_SAIDA) {
        ctx.addIssue({
          code: 'custom',
          message: `O comentário pode ter no máximo ${LIMITE_COMENTARIO_PESQUISA_SAIDA} caracteres.`,
        })
        return z.NEVER
      }
      return limpo
    }),
})

function normalizarOrigemUrl(origemBruta: string | undefined): string | null {
  if (!origemBruta) return null
  const limpa = origemBruta.trim().replace(/\/+$/g, '')
  if (!limpa) return null
  try {
    const parsed = new URL(limpa)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password || !parsed.host) return null
    return parsed.origin
  } catch {
    return null
  }
}

function registrarAvisoSemEnderecoPublico(espacoId: string): void {
  console.warn(
    JSON.stringify({
      rota: 'agendador',
      codigo: 'PESQUISA_SAIDA_SEM_ENDERECO_PUBLICO',
      espacoId,
    }),
  )
}

function registrarAvisoSemTelefone(espacoId: string, vinculoId: string, destinatarioId: string): void {
  console.warn(
    JSON.stringify({
      rota: 'agendador',
      codigo: 'PESQUISA_SAIDA_SEM_TELEFONE',
      espacoId,
      vinculoId,
      destinatarioId,
    }),
  )
}

function registrarAvisoErroPreparo(
  espacoId: string,
  vinculoId: string,
  destinatarioId: string,
  codigo: string,
): void {
  console.warn(
    JSON.stringify({
      rota: 'agendador',
      codigo: `PESQUISA_SAIDA_${codigo}`,
      espacoId,
      vinculoId,
      destinatarioId,
    }),
  )
}

// Rotina diária (RET.3), executada sob app_sistema no espaço ativo.
// Prepara o envio assistido (COM.2) com link de pesquisa_saida (30 dias) para vínculos encerrados há 2 dias
// no fuso do espaço (a partir de DATA_INICIO_PESQUISA_SAIDA), excluindo troca_de_grupo e pessoas que voltaram
// ou continuam ativas em outro grupo.
export async function prepararPesquisasSaidaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  opcoes: {
    agora?: Date
    dataReferencia?: string
    dataInicioRecurso?: string
    origemUrl?: string
    limite?: number
  } = {},
): Promise<ResumoPreparoPesquisasSaida> {
  if (opcoes.dataReferencia !== undefined && !ehDataIsoValida(opcoes.dataReferencia)) {
    throw new RangeError('Data de referência inválida para pesquisa de saída.')
  }
  const dataInicioRecurso = opcoes.dataInicioRecurso ?? DATA_INICIO_PESQUISA_SAIDA
  if (!ehDataIsoValida(dataInicioRecurso)) {
    throw new RangeError('Data de início inválida para pesquisa de saída.')
  }

  const agora = opcoes.agora ?? new Date()
  const configEspaco = await lerConfiguracaoEspacoNoBanco(tx, espacoId)
  const dataReferencia = opcoes.dataReferencia ?? diaNoFuso(agora, configEspaco.fuso)
  const limite = Math.max(Math.trunc(opcoes.limite ?? LIMITE_PESQUISAS_SAIDA_POR_EXECUCAO), 1)
  const origemUrl = normalizarOrigemUrl(opcoes.origemUrl)

  const resumo: ResumoPreparoPesquisasSaida = {
    dataReferencia,
    saidasAvaliadas: 0,
    mensagensCriadas: 0,
    mensagensJaExistentes: 0,
    ignoradasSemTelefone: 0,
    ignoradasSemTelefoneVinculosIds: [],
    ignoradoSemEnderecoPublico: false,
    truncado: false,
  }

  if (!configEspaco.blocosLigados.includes('pessoas')) {
    return resumo
  }

  if (!origemUrl) {
    resumo.ignoradoSemEnderecoPublico = true
    registrarAvisoSemEnderecoPublico(espacoId)
    return resumo
  }

  const consulta = await tx.execute<SaidaElegivelLinha>(sql`
    select
      vinculo_id::text as vinculo_id,
      pessoa_id::text as pessoa_id,
      pessoa_nome,
      destinatario_id::text as destinatario_id,
      destinatario_nome,
      destinatario_telefone
    from privado.saidas_elegiveis_pesquisa_sistema(
      ${dataReferencia}::date,
      ${dataInicioRecurso}::date,
      ${limite + 1}::integer
    )
  `)

  const linhasBrutas = consulta.rows
  const truncado = linhasBrutas.length > limite
  const elegiveis = truncado ? linhasBrutas.slice(0, limite) : linhasBrutas
  resumo.truncado = truncado
  resumo.saidasAvaliadas = elegiveis.length

  for (const saida of elegiveis) {
    const telefoneNormalizado = saida.destinatario_telefone
      ? normalizarTelefoneE164(saida.destinatario_telefone)
      : null
    if (!telefoneNormalizado || !gerarLinkWhatsApp(telefoneNormalizado)) {
      resumo.ignoradasSemTelefone += 1
      resumo.ignoradasSemTelefoneVinculosIds.push(saida.vinculo_id)
      registrarAvisoSemTelefone(espacoId, saida.vinculo_id, saida.destinatario_id)
      continue
    }

    const token = gerarTokenLink()
    const tokenHash = await calcularHashTokenLink(token)
    const urlLink = `${origemUrl}/l/${token}`
    const chave = chaveIdempotenciaPesquisaSaida(saida.vinculo_id)

    // Savepoint por item: se a mensagem já existir ou falhar, o link recém-criado não fica órfão.
    await tx.execute(sql`savepoint preparo_pesquisa_saida`)
    try {
      await tx.execute(sql`
        select privado.criar_link_pesquisa_saida_sistema(
          ${gerarId()}::uuid,
          ${saida.destinatario_id}::uuid,
          ${saida.vinculo_id}::uuid,
          ${tokenHash},
          ${PRAZO_LINK_PESQUISA_SAIDA_DIAS}::integer
        )
      `)

      const resultado = await prepararMensagemNoBanco(
        tx,
        { espacoId },
        {
          pessoaId: saida.destinatario_id,
          modelo: 'pesquisa_saida',
          variaveis: montarVariaveisModelo({
            contatoRelacionado: extrairPrimeiroNome(saida.destinatario_nome),
            cliente: extrairPrimeiroNome(saida.pessoa_nome),
            link: urlLink,
          }),
          origem: { bloco: 'retencao', id: saida.vinculo_id },
          chave,
        },
        { modo: 'sistema', agora: () => agora },
      )

      if (!resultado.ok) {
        await tx.execute(sql`rollback to savepoint preparo_pesquisa_saida`)
        await tx.execute(sql`release savepoint preparo_pesquisa_saida`)
        if (resultado.code === 'SEM_TELEFONE') {
          resumo.ignoradasSemTelefone += 1
          resumo.ignoradasSemTelefoneVinculosIds.push(saida.vinculo_id)
          registrarAvisoSemTelefone(espacoId, saida.vinculo_id, saida.destinatario_id)
        } else {
          registrarAvisoErroPreparo(espacoId, saida.vinculo_id, saida.destinatario_id, resultado.code)
        }
        continue
      }

      if (!resultado.dados.criada) {
        // Outra execução já gravou a mensagem para este vínculo: desfaz o link extra criado neste savepoint.
        await tx.execute(sql`rollback to savepoint preparo_pesquisa_saida`)
        await tx.execute(sql`release savepoint preparo_pesquisa_saida`)
        resumo.mensagensJaExistentes += 1
        continue
      }

      await tx.execute(sql`release savepoint preparo_pesquisa_saida`)
      resumo.mensagensCriadas += 1
    } catch (erro) {
      await tx.execute(sql`rollback to savepoint preparo_pesquisa_saida`)
      await tx.execute(sql`release savepoint preparo_pesquisa_saida`)
      throw erro
    }
  }

  return resumo
}

async function lerContextoPesquisaLink(
  tx: TransacaoNodePg,
  vinculoId: string | null,
): Promise<ContextoPesquisaLinkLinha | null> {
  if (!vinculoId || !PADRAO_UUID.test(vinculoId)) return null
  const res = await tx.execute<ContextoPesquisaLinkLinha>(sql`
    select
      escola_nome,
      pacote_id,
      pessoas_ligado,
      pessoa_id::text as pessoa_id,
      primeiro_nome,
      ja_respondida
    from privado.contexto_pesquisa_saida_link(${vinculoId}::uuid)
  `)
  const linha = res.rows[0]
  if (!linha || !linha.pessoas_ligado) return null
  return linha
}

// Roda como app_publico após privado.resolver_link ter fixado app.espaco_id e app.link_pessoa_id.
export async function consultarPesquisaSaidaDoLink(
  tx: TransacaoNodePg,
  vinculoId: string | null,
): Promise<ConteudoPesquisaSaidaLinkDto | null> {
  const contexto = await lerContextoPesquisaLink(tx, vinculoId)
  if (!contexto) return null

  return {
    escola: contexto.escola_nome,
    primeiroNome: contexto.primeiro_nome,
    jaRespondida: contexto.ja_respondida,
    motivos: obterMotivosPesquisaSaidaPacote(contexto.pacote_id),
  }
}

// Grava a resposta única da família pelo link público (app_publico).
// A unicidade por vínculo/link é garantida por UNIQUE no banco, inclusive em dois envios simultâneos.
export async function registrarRespostaPesquisaSaidaDoLink(
  tx: TransacaoNodePg,
  vinculoId: string | null,
  entradaBruta: { motivo?: unknown; comentario?: unknown },
): Promise<ResultadoRegistroPesquisaSaida> {
  const contexto = await lerContextoPesquisaLink(tx, vinculoId)
  if (!contexto || !vinculoId) {
    return { ok: false, motivo: 'link_invalido' }
  }

  const validado = esquemaRespostaPesquisaSaida.safeParse(entradaBruta)
  if (!validado.success) {
    const detalhes: Record<string, string[]> = {}
    for (const problema of validado.error.issues) {
      const campo = problema.path.map(String).join('.') || 'corpo'
      const lista = detalhes[campo] ?? []
      lista.push(problema.message)
      detalhes[campo] = lista
    }
    return {
      ok: false,
      motivo: 'validacao',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: detalhes,
    }
  }

  const motivosPermitidos = obterMotivosPesquisaSaidaPacote(contexto.pacote_id).map((m) => m.chave)
  if (
    !ehMotivoPesquisaSaidaValido(validado.data.motivo) ||
    !motivosPermitidos.includes(validado.data.motivo)
  ) {
    return {
      ok: false,
      motivo: 'validacao',
      message: 'Escolha um motivo válido.',
      details: { motivo: ['Escolha um motivo válido.'] },
    }
  }

  const motivo: MotivoPesquisaSaida = validado.data.motivo

  try {
    const inserido = await tx.transaction((sub) =>
      (sub as unknown as TransacaoNodePg).execute<{ respondido_em: string }>(sql`
        insert into public.respostas_saida (id, espaco_id, vinculo_id, pessoa_id, motivo, comentario)
        values (
          ${gerarId()}::uuid,
          nullif(pg_catalog.current_setting('app.espaco_id', true), '')::uuid,
          ${vinculoId}::uuid,
          ${contexto.pessoa_id}::uuid,
          ${motivo},
          ${validado.data.comentario}
        )
        on conflict on constraint respostas_saida_espaco_vinculo_unique do nothing
        returning to_char(respondido_em at time zone 'UTC', ${ISO_UTC}) as respondido_em
      `),
    )

    const linha = inserido.rows[0]
    if (!linha) {
      return { ok: false, motivo: 'ja_respondida' }
    }
    return { ok: true, respondidoEm: linha.respondido_em }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23505') {
      return { ok: false, motivo: 'ja_respondida' }
    }
    if (codigo === '23514' || codigo === '23503') {
      return { ok: false, motivo: 'link_invalido' }
    }
    throw erro
  }
}

// Leitura para a ficha da pessoa (restrita a dono e rahz na rota e na RLS de respostas_saida).
// Devolve o motivo que o dono registrou ao encerrar e o motivo + comentário que a família respondeu.
export async function listarRespostasSaidaPessoaNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
  opcoes: { agora?: () => Date } = {},
): Promise<ResultadoListaRespostasSaidaFicha> {
  const pessoaId = pessoaIdBruto.trim()
  if (!PADRAO_UUID.test(pessoaId)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
    }
  }

  const existe = await pessoaExisteNoBanco(tx, contexto.espacoId, pessoaId)
  if (!existe) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pessoa não encontrada neste espaço.',
    }
  }

  const { fuso } = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
  const linhasRespostas = await tx
    .select({
      id: respostasSaida.id,
      vinculoId: respostasSaida.vinculoId,
      motivo: respostasSaida.motivo,
      comentario: respostasSaida.comentario,
      respondidoEm: respostasSaida.respondidoEm,
    })
    .from(respostasSaida)
    .where(and(eq(respostasSaida.espacoId, contexto.espacoId), eq(respostasSaida.pessoaId, pessoaId)))
    .orderBy(desc(respostasSaida.respondidoEm), desc(respostasSaida.id))
    .limit(50)

  if (linhasRespostas.length === 0) {
    return { ok: true, dados: { fuso, respostas: [] } }
  }

  const vinculosRes = await listarVinculosPessoa(
    (_ctx, fn) => fn(tx),
    contexto,
    pessoaId,
    { agora: opcoes.agora },
  )
  const porVinculo = new Map(
    (vinculosRes.ok ? vinculosRes.dados : []).map((v) => [v.id, v]),
  )

  return {
    ok: true,
    dados: {
      fuso,
      respostas: linhasRespostas.map((linha) => {
        const vinculo = porVinculo.get(linha.vinculoId)
        return {
          id: linha.id,
          vinculoId: linha.vinculoId,
          grupoNome: vinculo?.grupoNome ?? '',
          fimEm: vinculo?.fimEm ?? '',
          motivoDono: vinculo?.motivoSaida ?? 'outro',
          observacaoSaidaDono: vinculo?.observacaoSaida ?? null,
          motivoFamilia: linha.motivo,
          comentario: linha.comentario,
          respondidoEm: linha.respondidoEm.toISOString(),
        }
      }),
    },
  }
}

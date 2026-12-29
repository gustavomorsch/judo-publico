import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  FINALIDADES_LINK,
  PRAZO_LINK_ACEITE_DIAS,
  PRAZO_LINK_AVALIACAO_DIAS,
  PRAZO_LINK_PESQUISA_SAIDA_DIAS,
  PRAZO_MAXIMO_LINK_DIAS,
  PRAZO_PADRAO_LINK_DIAS,
  type FinalidadeLink,
} from '../../lib/links.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { linksAcesso } from './esquema.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MS_POR_DIA = 24 * 60 * 60 * 1000
const codificadorTexto = new TextEncoder()

export type ExecutorTransacaoLinks = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoServicoLinks<T> =
  | { ok: true; dados: T }
  | { ok: false; status: 400 | 404; code: 'VALIDATION_FAILED' | 'NOT_FOUND'; message: string; details?: Record<string, string[]> }

export interface LinkGerado {
  id: string
  token: string
  url: string
  finalidade: FinalidadeLink
  expiraEm: Date | null
  criadoEm: Date
}

export interface LinkRevogado {
  id: string
  revogadoEm: Date
}

export interface LinkListado {
  id: string
  finalidade: FinalidadeLink
  expiraEm: Date | null
  revogadoEm: Date | null
  ultimoUsoEm: Date | null
  criadoEm: Date
}

export interface LinkResolvidoBanco {
  espacoId: string
  pessoaId: string
  finalidade: FinalidadeLink
  alvoId: string | null
}

const esquemaGerarLink = z.object({
  pessoaId: z.string().trim().regex(PADRAO_UUID, 'Identificador de pessoa inválido.'),
  finalidade: z.enum(FINALIDADES_LINK, { error: 'Informe uma finalidade válida.' }),
  alvoId: z
    .union([z.null(), z.string()])
    .optional()
    .transform((valor, ctx) => {
      if (valor === undefined || valor === null) return null
      const limpo = valor.trim()
      if (!limpo) return null
      if (!PADRAO_UUID.test(limpo)) {
        ctx.addIssue({ code: 'custom', message: 'Identificador de alvo inválido.' })
        return z.NEVER
      }
      return limpo
    }),
  expiraEm: z.date().nullable().optional(),
  prazoDias: z.number().int().min(1).max(PRAZO_MAXIMO_LINK_DIAS).optional(),
})

const esquemaIdLink = z.string().trim().regex(PADRAO_UUID, 'Identificador de link inválido.')

export type EntradaGerarLink = z.input<typeof esquemaGerarLink>

function formatarErrosZod(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    const lista = detalhes[campo] ?? []
    lista.push(issue.message)
    detalhes[campo] = lista
  }
  return detalhes
}

function bytesParaBase64Url(bytes: Uint8Array): string {
  let binario = ''
  for (const byte of bytes) {
    binario += String.fromCharCode(byte)
  }
  return btoa(binario).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '')
}

export function gerarTokenLink(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return bytesParaBase64Url(bytes)
}

export async function calcularHashTokenLink(token: string): Promise<string> {
  const digesto = await crypto.subtle.digest('SHA-256', codificadorTexto.encode(token))
  return Array.from(new Uint8Array(digesto), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function gerarLink(
  executar: ExecutorTransacaoLinks,
  contexto: ContextoSessao,
  entrada: EntradaGerarLink & { finalidade: Exclude<FinalidadeLink, 'pagina_responsavel'> },
  opcoes?: { permitirTeste?: boolean; agora?: Date },
): Promise<ResultadoServicoLinks<Omit<LinkGerado, 'expiraEm'> & { expiraEm: Date }>>
export function gerarLink(
  executar: ExecutorTransacaoLinks,
  contexto: ContextoSessao,
  entrada: EntradaGerarLink,
  opcoes?: { permitirTeste?: boolean; agora?: Date },
): Promise<ResultadoServicoLinks<LinkGerado>>
export async function gerarLink(
  executar: ExecutorTransacaoLinks,
  contexto: ContextoSessao,
  entrada: EntradaGerarLink,
  opcoes: { permitirTeste?: boolean; agora?: Date } = {},
): Promise<ResultadoServicoLinks<LinkGerado>> {
  const validado = esquemaGerarLink.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  if (validado.data.finalidade === 'teste' && opcoes.permitirTeste === false) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Finalidade de demonstração indisponível neste ambiente.',
      details: { finalidade: ['Finalidade de demonstração indisponível neste ambiente.'] },
    }
  }

  const semPrazo = validado.data.finalidade === 'pagina_responsavel'
  if ((semPrazo && (validado.data.expiraEm != null || validado.data.prazoDias !== undefined)) ||
      (!semPrazo && validado.data.expiraEm === null)) {
    return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Prazo incompatível com a finalidade do link.' }
  }
  const agora = opcoes.agora ?? new Date()
  // Links de aceite (DOC.2), pesquisa de saída (RET.3) e avaliação (REP.1) valem até 30 dias; os demais, até 90.
  const prazoFinalidadeCurta =
    validado.data.finalidade === 'aceite'
      ? PRAZO_LINK_ACEITE_DIAS
      : validado.data.finalidade === 'pesquisa_saida'
        ? PRAZO_LINK_PESQUISA_SAIDA_DIAS
        : validado.data.finalidade === 'avaliacao'
          ? PRAZO_LINK_AVALIACAO_DIAS
          : null
  const prazoMaximoDias = prazoFinalidadeCurta ?? PRAZO_MAXIMO_LINK_DIAS
  const prazoDias = validado.data.prazoDias ?? (prazoFinalidadeCurta ?? PRAZO_PADRAO_LINK_DIAS)
  if (prazoDias > prazoMaximoDias) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: `O prazo máximo deste link é de ${prazoMaximoDias} dias.`,
      details: { prazoDias: [`O prazo máximo deste link é de ${prazoMaximoDias} dias.`] },
    }
  }
  // Folga de 5 segundos abaixo do teto para acomodar a pequena diferença até clock_timestamp() no banco.
  const maximoMs = agora.getTime() + prazoMaximoDias * MS_POR_DIA - 5_000
  const expiraEm = semPrazo ? null :
    validado.data.expiraEm ??
    new Date(Math.min(agora.getTime() + prazoDias * MS_POR_DIA, maximoMs))

  if (expiraEm && (Number.isNaN(expiraEm.getTime()) || expiraEm.getTime() <= agora.getTime())) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'A data de expiração deve estar no futuro.',
      details: { expiraEm: ['A data de expiração deve estar no futuro.'] },
    }
  }

  if (expiraEm && expiraEm.getTime() > agora.getTime() + prazoMaximoDias * MS_POR_DIA) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: `O prazo máximo de um link é de ${prazoMaximoDias} dias.`,
      details: { expiraEm: [`O prazo máximo de um link é de ${prazoMaximoDias} dias.`] },
    }
  }

  const token = gerarTokenLink()
  const tokenHash = await calcularHashTokenLink(token)

  try {
    const inserido = await executar(contexto, async (tx) => {
      const linhas = await tx
        .insert(linksAcesso)
        .values({
          espacoId: contexto.espacoId,
          pessoaId: validado.data.pessoaId,
          finalidade: validado.data.finalidade,
          alvoId: validado.data.alvoId,
          tokenHash,
          expiraEm,
        })
        .returning({
          id: linksAcesso.id,
          finalidade: linksAcesso.finalidade,
          expiraEm: linksAcesso.expiraEm,
          criadoEm: linksAcesso.criadoEm,
        })
      return linhas[0]!
    })

    return {
      ok: true,
      dados: {
        id: inserido.id,
        token,
        url: `/l/${token}`,
        finalidade: inserido.finalidade,
        expiraEm: inserido.expiraEm,
        criadoEm: inserido.criadoEm,
      },
    }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Pessoa não encontrada neste espaço.',
      }
    }
    if (codigo === '23514') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Prazo ou finalidade inválidos.',
      }
    }
    throw erro
  }
}

export async function revogarLink(
  executar: ExecutorTransacaoLinks,
  contexto: ContextoSessao,
  linkIdBruto: string,
): Promise<ResultadoServicoLinks<LinkRevogado>> {
  const validado = esquemaIdLink.safeParse(linkIdBruto)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de link inválido.',
      details: { id: ['Identificador de link inválido.'] },
    }
  }

  const resultado = await executar(contexto, async (tx) => {
    const atualizados = await tx
      .update(linksAcesso)
      .set({ revogadoEm: sql`pg_catalog.clock_timestamp()` })
      .where(
        and(
          eq(linksAcesso.espacoId, contexto.espacoId),
          eq(linksAcesso.id, validado.data),
          isNull(linksAcesso.revogadoEm),
        ),
      )
      .returning({
        id: linksAcesso.id,
        revogadoEm: linksAcesso.revogadoEm,
      })

    if (atualizados[0]?.revogadoEm) {
      return { id: atualizados[0].id, revogadoEm: atualizados[0].revogadoEm }
    }

    const existente = await tx
      .select({ id: linksAcesso.id, revogadoEm: linksAcesso.revogadoEm })
      .from(linksAcesso)
      .where(and(eq(linksAcesso.espacoId, contexto.espacoId), eq(linksAcesso.id, validado.data)))
      .limit(1)

    if (existente[0]?.revogadoEm) {
      return { id: existente[0].id, revogadoEm: existente[0].revogadoEm }
    }
    return null
  })

  if (!resultado) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Link não encontrado neste espaço.',
    }
  }

  return { ok: true, dados: resultado }
}

export async function listarLinksRecentes(
  executar: ExecutorTransacaoLinks,
  contexto: ContextoSessao,
  limite = 20,
): Promise<LinkListado[]> {
  const teto = Math.min(Math.max(Math.trunc(limite), 1), 50)
  return executar(contexto, (tx) =>
    tx
      .select({
        id: linksAcesso.id,
        finalidade: linksAcesso.finalidade,
        expiraEm: linksAcesso.expiraEm,
        revogadoEm: linksAcesso.revogadoEm,
        ultimoUsoEm: linksAcesso.ultimoUsoEm,
        criadoEm: linksAcesso.criadoEm,
      })
      .from(linksAcesso)
      .where(eq(linksAcesso.espacoId, contexto.espacoId))
      .orderBy(desc(linksAcesso.criadoEm), desc(linksAcesso.id))
      .limit(teto),
  )
}

// Resolve o link pelo hash sob app_publico e já grava app.espaco_id e app.link_pessoa_id na mesma transação.
export async function resolverLinkNaTransacaoPublica(
  tx: TransacaoNodePg,
  tokenHash: string,
): Promise<LinkResolvidoBanco | null> {
  const consulta = await tx.execute<{
    espaco_id: string
    pessoa_id: string
    finalidade: FinalidadeLink
    alvo_id: string | null
  }>(sql`select espaco_id, pessoa_id, finalidade, alvo_id from privado.resolver_link(${tokenHash})`)

  const linha = consulta.rows[0]
  if (!linha) return null

  await tx.execute(sql`select pg_catalog.set_config('app.espaco_id', ${linha.espaco_id}, true)`)
  await tx.execute(sql`select pg_catalog.set_config('app.link_pessoa_id', ${linha.pessoa_id}, true)`)
  await tx.execute(sql`select pg_catalog.set_config('app.link_finalidade', ${linha.finalidade}, true)`)

  return {
    espacoId: linha.espaco_id,
    pessoaId: linha.pessoa_id,
    finalidade: linha.finalidade,
    alvoId: linha.alvo_id,
  }
}

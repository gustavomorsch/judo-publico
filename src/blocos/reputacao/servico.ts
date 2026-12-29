import { desc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { sanitizarTrocasDicionario } from '../../lib/dicionario.ts'
import { PRAZO_LINK_AVALIACAO_DIAS } from '../../lib/links.ts'
import {
  CANAIS_PEDIDO_AVALIACAO,
  ehApelidoEspacoValido,
  LIMITE_COMENTARIO_AVALIACAO,
  MOTIVOS_PEDIDO_AVALIACAO,
  normalizarApelidoEspaco,
  NOTA_MAXIMA_AVALIACAO,
  NOTA_MINIMA_AVALIACAO,
  sanitizarCorMarcaPublica,
  sanitizarLogoMarcaPublica,
  validarUrlAvaliacaoGoogle,
  type ConfiguracaoReputacaoDto,
  type ConteudoAvaliacaoPublicaDto,
  type RespostaCriarPedidoAvaliacaoDto,
  type RespostaListaAvaliacoesDto,
} from '../../lib/reputacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import {
  calcularHashTokenLink,
  espacos,
  gerarId,
  gerarTokenLink,
  lerConfiguracaoEspacoNoBanco,
  linksAcesso,
  registrarEvento,
} from '../nucleo/index.ts'
import { pessoaExisteNoBanco } from '../pessoas/index.ts'
import { avaliacoes, pedidosAvaliacao } from './esquema.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
const MS_POR_DIA = 24 * 60 * 60 * 1000

export const TIPO_EVENTO_PEDIDO_AVALIACAO_CRIADO = 'reputacao.pedido_criado'
export const TIPO_EVENTO_CONFIG_REPUTACAO_ATUALIZADA = 'reputacao.configuracao_atualizada'

export type ExecutorTransacaoReputacao = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoRegistroAvaliacaoLink =
  | { ok: true; respondidoEm: string; urlGoogle: string | null; cliqueToken: string | null }
  | { ok: false; motivo: 'link_invalido' | 'ja_respondida' }
  | { ok: false; motivo: 'validacao'; message: string; details: Record<string, string[]> }

export type ResultadoRegistroAvaliacaoGeral =
  | { ok: true; respondidoEm: string; urlGoogle: string | null; cliqueToken: string | null }
  | { ok: false; motivo: 'nao_encontrado' }
  | { ok: false; motivo: 'validacao'; message: string; details: Record<string, string[]> }

export type ResultadoServicoReputacao<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
      message: string
      details?: Record<string, string[]>
    }

type ContextoAvaliacaoLinkLinha = {
  escola_nome: string
  cor_principal: string | null
  logo: string | null
  pacote_id: string
  dicionario: unknown
  url_avaliacao_google: string | null
  ja_respondida: boolean
}

type ContextoAvaliacaoApelidoLinha = {
  escola_nome: string
  cor_principal: string | null
  logo: string | null
  pacote_id: string
  dicionario: unknown
}

const esquemaEnvioAvaliacao = z.object({
  nota: z
    .number({ error: 'Escolha uma nota de 1 a 5.' })
    .int('Escolha uma nota de 1 a 5.')
    .min(NOTA_MINIMA_AVALIACAO, 'Escolha uma nota de 1 a 5.')
    .max(NOTA_MAXIMA_AVALIACAO, 'Escolha uma nota de 1 a 5.'),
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
      if (limpo.length > LIMITE_COMENTARIO_AVALIACAO) {
        ctx.addIssue({
          code: 'custom',
          message: `O comentário pode ter no máximo ${LIMITE_COMENTARIO_AVALIACAO} caracteres.`,
        })
        return z.NEVER
      }
      return limpo
    }),
})

const esquemaCriarPedido = z.object({
  pessoaId: z.string().trim().regex(PADRAO_UUID, 'Identificador de pessoa inválido.'),
  motivo: z.enum(MOTIVOS_PEDIDO_AVALIACAO, { error: 'Informe um motivo válido.' }).default('manual'),
  canal: z.enum(CANAIS_PEDIDO_AVALIACAO, { error: 'Informe um canal válido.' }).default('link'),
  prazoDias: z
    .number()
    .int('Informe um prazo válido.')
    .min(1, 'O prazo deve ser de pelo menos 1 dia.')
    .max(PRAZO_LINK_AVALIACAO_DIAS, `O prazo máximo do link é de ${PRAZO_LINK_AVALIACAO_DIAS} dias.`)
    .optional(),
})

const esquemaConfiguracaoReputacao = z
  .object({
    apelido: z
      .union([z.null(), z.string()])
      .optional()
      .transform((valor, ctx) => {
        if (valor === undefined) return undefined
        if (valor === null) return null
        const limpo = normalizarApelidoEspaco(valor)
        if (!limpo) return null
        if (!ehApelidoEspacoValido(limpo)) {
          ctx.addIssue({
            code: 'custom',
            message: 'Use entre 3 e 60 caracteres com letras minúsculas, números e hífens.',
          })
          return z.NEVER
        }
        return limpo
      }),
    urlAvaliacaoGoogle: z
      .union([z.null(), z.string()])
      .optional()
      .transform((valor, ctx) => {
        if (valor === undefined) return undefined
        if (valor === null) return null
        const limpo = valor.trim()
        if (!limpo) return null
        const validado = validarUrlAvaliacaoGoogle(limpo)
        if (!validado) {
          ctx.addIssue({
            code: 'custom',
            message: 'Informe um endereço https válido de um domínio do Google.',
          })
          return z.NEVER
        }
        return validado
      }),
  })
  .strict()
  .refine(
    (dados) => dados.apelido !== undefined || dados.urlAvaliacaoGoogle !== undefined,
    'Informe o apelido ou o endereço do Google para atualizar.',
  )

function formatarErrosZod(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const issue of issues) {
    const campo = issue.path.map(String).join('.') || 'corpo'
    const lista = detalhes[campo] ?? []
    lista.push(issue.message)
    detalhes[campo] = lista
  }
  return detalhes
}

async function lerContextoAvaliacaoLink(
  tx: TransacaoNodePg,
  pedidoId: string | null,
): Promise<ContextoAvaliacaoLinkLinha | null> {
  if (!pedidoId || !PADRAO_UUID.test(pedidoId)) return null
  const res = await tx.execute<ContextoAvaliacaoLinkLinha>(sql`
    select
      escola_nome,
      cor_principal,
      logo,
      pacote_id,
      dicionario,
      url_avaliacao_google,
      ja_respondida
    from privado.contexto_avaliacao_link(${pedidoId}::uuid)
  `)
  return res.rows[0] ?? null
}

// Roda como app_publico após privado.resolver_link ter fixado app.espaco_id, app.link_pessoa_id e app.link_finalidade.
export async function consultarAvaliacaoDoLink(
  tx: TransacaoNodePg,
  pedidoId: string | null,
): Promise<ConteudoAvaliacaoPublicaDto | null> {
  const contexto = await lerContextoAvaliacaoLink(tx, pedidoId)
  if (!contexto) return null

  const urlGoogle = contexto.url_avaliacao_google
    ? validarUrlAvaliacaoGoogle(contexto.url_avaliacao_google)
    : null

  return {
    escola: contexto.escola_nome,
    marca: {
      corPrincipal: sanitizarCorMarcaPublica(contexto.cor_principal),
      logo: sanitizarLogoMarcaPublica(contexto.logo),
    },
    pacoteId: contexto.pacote_id,
    dicionario: sanitizarTrocasDicionario(contexto.dicionario),
    jaRespondida: contexto.ja_respondida,
    urlGoogle,
  }
}

// Grava avaliação única pelo link pessoal (app_publico).
// A unicidade por pedido é garantida por índice único parcial no banco, inclusive em envios simultâneos.
export async function registrarAvaliacaoDoLink(
  tx: TransacaoNodePg,
  pedidoId: string | null,
  entradaBruta: { nota?: unknown; comentario?: unknown },
): Promise<ResultadoRegistroAvaliacaoLink> {
  const contexto = await lerContextoAvaliacaoLink(tx, pedidoId)
  if (!contexto || !pedidoId) {
    return { ok: false, motivo: 'link_invalido' }
  }

  const validado = esquemaEnvioAvaliacao.safeParse(entradaBruta)
  if (!validado.success) {
    return {
      ok: false,
      motivo: 'validacao',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const urlGoogle = contexto.url_avaliacao_google
    ? validarUrlAvaliacaoGoogle(contexto.url_avaliacao_google)
    : null
  const cliqueToken = urlGoogle ? gerarTokenLink() : null
  const cliqueTokenHash = cliqueToken ? await calcularHashTokenLink(cliqueToken) : null

  try {
    const inserido = await tx.transaction((sub) =>
      (sub as unknown as TransacaoNodePg).execute<{ respondido_em: string }>(sql`
        insert into public.avaliacoes (id, espaco_id, pedido_id, pessoa_id, nota, comentario, clique_token_hash)
        values (
          ${gerarId()}::uuid,
          nullif(pg_catalog.current_setting('app.espaco_id', true), '')::uuid,
          ${pedidoId}::uuid,
          nullif(pg_catalog.current_setting('app.link_pessoa_id', true), '')::uuid,
          ${validado.data.nota}::smallint,
          ${validado.data.comentario},
          ${cliqueTokenHash}
        )
        on conflict (espaco_id, pedido_id) where pedido_id is not null do nothing
        returning to_char(respondido_em at time zone 'UTC', ${ISO_UTC}) as respondido_em
      `),
    )

    const linha = inserido.rows[0]
    if (!linha) {
      return { ok: false, motivo: 'ja_respondida' }
    }
    return {
      ok: true,
      respondidoEm: linha.respondido_em,
      urlGoogle,
      cliqueToken,
    }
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

// Consulta o contexto mínimo da página geral (/e/<apelido>/avaliar) sob app_publico.
export async function consultarAvaliacaoPorApelido(
  tx: TransacaoNodePg,
  apelidoBruto: string,
): Promise<ConteudoAvaliacaoPublicaDto | null> {
  const apelido = normalizarApelidoEspaco(apelidoBruto)
  if (!ehApelidoEspacoValido(apelido)) return null

  const res = await tx.execute<ContextoAvaliacaoApelidoLinha>(sql`
    select
      escola_nome,
      cor_principal,
      logo,
      pacote_id,
      dicionario
    from privado.contexto_avaliacao_apelido(${apelido}::text)
  `)
  const linha = res.rows[0]
  if (!linha) return null

  return {
    escola: linha.escola_nome,
    marca: {
      corPrincipal: sanitizarCorMarcaPublica(linha.cor_principal),
      logo: sanitizarLogoMarcaPublica(linha.logo),
    },
    pacoteId: linha.pacote_id,
    dicionario: sanitizarTrocasDicionario(linha.dicionario),
    jaRespondida: false,
  }
}

// Registra avaliação sem pessoa pelo link geral (/e/<apelido>/avaliar) sob app_publico.
export async function registrarAvaliacaoPorApelido(
  tx: TransacaoNodePg,
  apelidoBruto: string,
  entradaBruta: { nota?: unknown; comentario?: unknown },
): Promise<ResultadoRegistroAvaliacaoGeral> {
  const apelido = normalizarApelidoEspaco(apelidoBruto)
  if (!ehApelidoEspacoValido(apelido)) {
    return { ok: false, motivo: 'nao_encontrado' }
  }

  const validado = esquemaEnvioAvaliacao.safeParse(entradaBruta)
  if (!validado.success) {
    return {
      ok: false,
      motivo: 'validacao',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const cliqueTokenCandidato = gerarTokenLink()
  const cliqueTokenHash = await calcularHashTokenLink(cliqueTokenCandidato)

  const res = await tx.execute<{ respondido_em_iso: string; url_avaliacao_google: string | null }>(sql`
    select
      respondido_em_iso,
      url_avaliacao_google
    from privado.registrar_avaliacao_geral(
      ${gerarId()}::uuid,
      ${apelido}::text,
      ${validado.data.nota}::smallint,
      ${validado.data.comentario}::text,
      ${cliqueTokenHash}::text
    )
  `)

  const linha = res.rows[0]
  if (!linha) {
    return { ok: false, motivo: 'nao_encontrado' }
  }

  const urlGoogle = linha.url_avaliacao_google
    ? validarUrlAvaliacaoGoogle(linha.url_avaliacao_google)
    : null

  return {
    ok: true,
    respondidoEm: linha.respondido_em_iso,
    urlGoogle,
    cliqueToken: urlGoogle ? cliqueTokenCandidato : null,
  }
}

// Registra o clique no botão "Avaliar no Google" usando exclusivamente o token retornado a quem respondeu.
export async function registrarCliqueGooglePorToken(
  tx: TransacaoNodePg,
  cliqueTokenBruto: string,
): Promise<boolean> {
  const token = cliqueTokenBruto.trim()
  const tokenHash = await calcularHashTokenLink(token || 'clique-token-ausente-invalido')
  const res = await tx.execute<{ ok: boolean }>(sql`
    select privado.registrar_clique_google_avaliacao(${tokenHash}::text) as ok
  `)
  return res.rows[0]?.ok === true
}

export async function obterConfiguracaoReputacaoNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
): Promise<ConfiguracaoReputacaoDto> {
  const [linha] = await tx
    .select({
      apelido: espacos.apelido,
      urlAvaliacaoGoogle: espacos.urlAvaliacaoGoogle,
    })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
    .limit(1)

  if (!linha) {
    throw new Error('Espaço ativo não encontrado na transação.')
  }

  return {
    apelido: linha.apelido,
    urlAvaliacaoGoogle: linha.urlAvaliacaoGoogle,
    caminhoLinkGeral: linha.apelido ? `/e/${linha.apelido}/avaliar` : null,
  }
}

export async function definirConfiguracaoReputacao(
  executar: ExecutorTransacaoReputacao,
  contexto: ContextoSessao,
  entradaBruta: unknown,
): Promise<ResultadoServicoReputacao<ConfiguracaoReputacaoDto>> {
  const validado = esquemaConfiguracaoReputacao.safeParse(entradaBruta)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const definirApelido = validado.data.apelido !== undefined
  const apelido = validado.data.apelido ?? null
  const definirUrlGoogle = validado.data.urlAvaliacaoGoogle !== undefined
  const urlGoogle = validado.data.urlAvaliacaoGoogle ?? null

  const camposAlterados: string[] = []
  if (definirApelido) camposAlterados.push('apelido')
  if (definirUrlGoogle) camposAlterados.push('urlAvaliacaoGoogle')

  try {
    const atualizado = await executar(contexto, async (tx) => {
      const res = await tx.execute<{ apelido: string | null; url_avaliacao_google: string | null }>(sql`
        select apelido, url_avaliacao_google
        from privado.definir_config_reputacao_espaco(
          ${definirApelido}::boolean,
          ${apelido}::text,
          ${definirUrlGoogle}::boolean,
          ${urlGoogle}::text
        )
      `)
      const linha = res.rows[0]
      if (!linha) {
        throw new Error('Falha ao atualizar configuração de reputação.')
      }

      await registrarEvento(tx, contexto, {
        tipo: TIPO_EVENTO_CONFIG_REPUTACAO_ATUALIZADA,
        pessoaId: null,
        alvoTipo: 'espaco',
        alvoId: contexto.espacoId,
        dados: { camposAlterados },
      })

      return {
        apelido: linha.apelido,
        urlAvaliacaoGoogle: linha.url_avaliacao_google,
        caminhoLinkGeral: linha.apelido ? `/e/${linha.apelido}/avaliar` : null,
      }
    })

    return { ok: true, dados: atualizado }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Apenas operadores da Rahz podem configurar o endereço de avaliação.',
      }
    }
    if (codigo === '23505') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Este apelido já está em uso por outro espaço.',
        details: { apelido: ['Este apelido já está em uso por outro espaço.'] },
      }
    }
    if (codigo === '23514' || codigo === '22023') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Verifique os dados informados.',
      }
    }
    throw erro
  }
}

// Leitura de avaliações para dono e rahz (equipe recebe 403 na rota e zero linhas na RLS).
export async function listarAvaliacoesNoBanco(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  limite = 100,
): Promise<RespostaListaAvaliacoesDto> {
  const teto = Math.min(Math.max(Math.trunc(limite), 1), 200)
  const { fuso } = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
  const linhas = await tx
    .select({
      id: avaliacoes.id,
      pedidoId: avaliacoes.pedidoId,
      pessoaId: avaliacoes.pessoaId,
      nota: avaliacoes.nota,
      comentario: avaliacoes.comentario,
      clicouGoogle: avaliacoes.clicouGoogle,
      clicouGoogleEm: avaliacoes.clicouGoogleEm,
      respondidoEm: avaliacoes.respondidoEm,
    })
    .from(avaliacoes)
    .where(eq(avaliacoes.espacoId, contexto.espacoId))
    .orderBy(desc(avaliacoes.respondidoEm), desc(avaliacoes.id))
    .limit(teto)

  return {
    fuso,
    avaliacoes: linhas.map((linha) => ({
      id: linha.id,
      pedidoId: linha.pedidoId,
      pessoaId: linha.pessoaId,
      origem: linha.pedidoId ? 'pessoal' : 'geral',
      nota: linha.nota,
      comentario: linha.comentario,
      clicouGoogle: linha.clicouGoogle,
      clicouGoogleEm: linha.clicouGoogleEm ? linha.clicouGoogleEm.toISOString() : null,
      respondidoEm: linha.respondidoEm.toISOString(),
    })),
  }
}

// Cria pedido de avaliação e o respectivo link pessoal (finalidade 'avaliacao', até 30 dias) na mesma transação.
export async function criarPedidoAvaliacao(
  executar: ExecutorTransacaoReputacao,
  contexto: ContextoSessao,
  entradaBruta: unknown,
  opcoes: { agora?: () => Date } = {},
): Promise<ResultadoServicoReputacao<RespostaCriarPedidoAvaliacaoDto>> {
  const validado = esquemaCriarPedido.safeParse(entradaBruta)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const agora = (opcoes.agora ?? (() => new Date()))()
  const prazoDias = validado.data.prazoDias ?? PRAZO_LINK_AVALIACAO_DIAS
  const maximoMs = agora.getTime() + PRAZO_LINK_AVALIACAO_DIAS * MS_POR_DIA - 5_000
  const expiraEm = new Date(Math.min(agora.getTime() + prazoDias * MS_POR_DIA, maximoMs))
  const token = gerarTokenLink()
  const tokenHash = await calcularHashTokenLink(token)
  const pedidoId = gerarId()
  const linkId = gerarId()

  try {
    const criado = await executar(contexto, async (tx) => {
      const existe = await pessoaExisteNoBanco(tx, contexto.espacoId, validado.data.pessoaId)
      if (!existe) return null

      const [link] = await tx
        .insert(linksAcesso)
        .values({
          id: linkId,
          espacoId: contexto.espacoId,
          pessoaId: validado.data.pessoaId,
          finalidade: 'avaliacao',
          alvoId: pedidoId,
          tokenHash,
          expiraEm,
        })
        .returning({
          id: linksAcesso.id,
          expiraEm: linksAcesso.expiraEm,
        })

      const [pedido] = await tx
        .insert(pedidosAvaliacao)
        .values({
          id: pedidoId,
          espacoId: contexto.espacoId,
          pessoaId: validado.data.pessoaId,
          motivo: validado.data.motivo,
          canal: validado.data.canal,
          linkId: link!.id,
        })
        .returning({
          id: pedidosAvaliacao.id,
          pessoaId: pedidosAvaliacao.pessoaId,
          motivo: pedidosAvaliacao.motivo,
          canal: pedidosAvaliacao.canal,
          linkId: pedidosAvaliacao.linkId,
          enviadoEm: pedidosAvaliacao.enviadoEm,
        })

      await registrarEvento(tx, contexto, {
        tipo: TIPO_EVENTO_PEDIDO_AVALIACAO_CRIADO,
        pessoaId: validado.data.pessoaId,
        alvoTipo: 'pedido_avaliacao',
        alvoId: pedido!.id,
        dados: {
          motivo: pedido!.motivo,
          canal: pedido!.canal,
          linkId: link!.id,
        },
      })

      return {
        pedido: {
          id: pedido!.id,
          pessoaId: pedido!.pessoaId,
          motivo: pedido!.motivo,
          canal: pedido!.canal,
          linkId: pedido!.linkId!,
          enviadoEm: pedido!.enviadoEm.toISOString(),
        },
        link: {
          id: link!.id,
          url: `/l/${token}`,
          expiraEm: link!.expiraEm!.toISOString(),
        },
      }
    })

    if (!criado) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Pessoa não encontrada neste espaço.',
      }
    }

    return { ok: true, dados: criado }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Você não tem permissão para esta ação.',
      }
    }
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
        message: 'Verifique os dados informados.',
      }
    }
    throw erro
  }
}

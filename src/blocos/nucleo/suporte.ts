import { and, desc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  MENSAGEM_MOTIVO_OBRIGATORIO,
  TAMANHO_MAXIMO_MOTIVO_SUPORTE,
  TIPO_EVENTO_SUPORTE_INICIADO,
  type AcessoSuporteAbertoDto,
  type RespostaAcessosSuporte,
} from '../../lib/suporte.ts'
import { PADRAO_UUID_ESPACO } from '../../lib/validacao-espaco.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { acessosSuporte, espacos, membros } from './esquema.ts'
import { gerarId } from './id.ts'
import type { ExecutorTransacaoOperadorNucleo } from './rahz.ts'

export { TIPO_EVENTO_SUPORTE_INICIADO }

export type ResultadoServicoSuporte<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'ACESSO_PERMANENTE'
      message: string
      details?: Record<string, string[]>
    }

export const esquemaAbrirAcessoSuporte = z
  .object({
    motivo: z
      .string({ error: MENSAGEM_MOTIVO_OBRIGATORIO })
      .trim()
      .min(1, MENSAGEM_MOTIVO_OBRIGATORIO)
      .max(
        TAMANHO_MAXIMO_MOTIVO_SUPORTE,
        `Use no máximo ${TAMANHO_MAXIMO_MOTIVO_SUPORTE} caracteres no motivo do acesso.`,
      ),
  })
  .strict()

function detalhesZod(erro: z.ZodError): Record<string, string[]> {
  const detalhes: Record<string, string[]> = {}
  for (const problema of erro.issues) {
    const campo = problema.path.map(String).join('.') || 'motivo'
    const lista = detalhes[campo] ?? []
    lista.push(problema.message)
    detalhes[campo] = lista
  }
  return detalhes
}

export async function abrirAcessoSuporteComoOperador(
  executarComoUsuario: ExecutorTransacaoOperadorNucleo,
  operadorId: string,
  espacoId: string,
  entradaBruta: unknown,
): Promise<ResultadoServicoSuporte<{ acesso: AcessoSuporteAbertoDto }>> {
  if (!PADRAO_UUID_ESPACO.test(espacoId)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de espaço inválido.',
    }
  }

  const validado = esquemaAbrirAcessoSuporte.safeParse(entradaBruta)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message ?? MENSAGEM_MOTIVO_OBRIGATORIO,
      details: detalhesZod(validado.error),
    }
  }

  const acessoId = gerarId()
  const eventoId = gerarId()

  try {
    const aberto = await executarComoUsuario(operadorId, async (tx) => {
      const resultado = await tx.execute<{
        id: string
        espaco_id: string
        espaco_nome: string
        inicio_em: string
        fim_em: string
      }>(sql`
        select
          id::text as id,
          espaco_id::text as espaco_id,
          espaco_nome,
          to_char(inicio_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as inicio_em,
          to_char(fim_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as fim_em
        from privado.abrir_acesso_suporte(
          ${acessoId}::uuid,
          ${espacoId}::uuid,
          ${validado.data.motivo},
          ${eventoId}::uuid
        )
      `)
      return resultado.rows[0]
    })

    if (!aberto) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Acesso restrito a operadores da Rahz.',
      }
    }

    return {
      ok: true,
      dados: {
        acesso: {
          id: aberto.id,
          espacoId: aberto.espaco_id,
          espacoNome: aberto.espaco_nome,
          inicioEm: aberto.inicio_em,
          fimEm: aberto.fim_em,
        },
      },
    }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Acesso restrito a operadores da Rahz.',
      }
    }
    if (codigo === 'P0002') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Espaço não encontrado.',
      }
    }
    if (codigo === '23505') {
      return {
        ok: false,
        status: 409,
        code: 'ACESSO_PERMANENTE',
        message: 'Você já tem acesso permanente a este espaço.',
      }
    }
    if (codigo === '22023' || codigo === '23514') {
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: MENSAGEM_MOTIVO_OBRIGATORIO,
        details: { motivo: [MENSAGEM_MOTIVO_OBRIGATORIO] },
      }
    }
    throw erro
  }
}

// Leitura sob RLS como app_usuario (somente dono e rahz leem public.acessos_suporte).
export async function listarAcessosSuporteNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
): Promise<RespostaAcessosSuporte> {
  const [espaco] = await tx
    .select({ fuso: espacos.fuso })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
    .limit(1)

  const linhas = await tx
    .select({
      id: acessosSuporte.id,
      operadorNome: membros.nome,
      motivo: acessosSuporte.motivo,
      inicioEm: sql<string>`to_char(${acessosSuporte.inicioEm} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      fimEm: sql<string>`to_char(${acessosSuporte.fimEm} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      vigente: sql<boolean>`pg_catalog.now() >= ${acessosSuporte.inicioEm} and pg_catalog.now() < ${acessosSuporte.fimEm}`,
    })
    .from(acessosSuporte)
    .innerJoin(
      membros,
      and(
        eq(membros.espacoId, acessosSuporte.espacoId),
        eq(membros.usuarioId, acessosSuporte.operadorId),
      ),
    )
    .where(eq(acessosSuporte.espacoId, espacoId))
    .orderBy(desc(acessosSuporte.inicioEm), desc(acessosSuporte.id))
    .limit(100)

  return {
    fuso: espaco?.fuso ?? 'America/Sao_Paulo',
    acessos: linhas.map((linha) => ({
      id: linha.id,
      operadorNome: linha.operadorNome,
      motivo: linha.motivo,
      inicioEm: linha.inicioEm,
      fimEm: linha.fimEm,
      vigente: Boolean(linha.vigente),
    })),
  }
}

import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { MapaGanchosCriacaoEspaco } from '../../ganchos/tipos.ts'
import {
  COR_PRINCIPAL_PADRAO,
  FUSO_PADRAO,
  NOME_DONO_PADRAO,
  type EntradaCriarEspacoRahz,
  type EspacoListaRahz,
  type RespostaCriarEspacoRahz,
} from '../../lib/rahz.ts'
import { normalizarTelefoneE164 } from '../../lib/telefone.ts'
import { obterPacote } from '../../pacotes/index.ts'
import type { Pacote } from '../../pacotes/tipos.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import type { ExecutorSqlNucleo } from './contexto.ts'
import { registrarEvento } from './eventos.ts'
import { gerarId } from './id.ts'

export const TIPO_EVENTO_ESPACO_CRIADO = 'nucleo.espaco_criado'

const PADRAO_COR_HEX = /^#[0-9A-Fa-f]{6}$/
const esquemaEmailInterno = z.string().email('Informe um e-mail válido para o dono.')

export const esquemaCriarEspaco = z.object({
  nome: z
    .string()
    .trim()
    .min(1, 'Informe o nome do espaço.')
    .max(120, 'O nome do espaço pode ter no máximo 120 caracteres.'),
  pacoteId: z
    .string()
    .trim()
    .min(1, 'Selecione um pacote.')
    .max(60, 'Selecione um pacote válido.'),
  corPrincipal: z
    .union([z.null(), z.string()])
    .optional()
    .transform((valor, ctx) => {
      if (valor === undefined || valor === null) return COR_PRINCIPAL_PADRAO
      const limpo = valor.trim()
      if (!limpo) return COR_PRINCIPAL_PADRAO
      if (!PADRAO_COR_HEX.test(limpo)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Informe uma cor principal válida no formato #RRGGBB.',
        })
        return z.NEVER
      }
      return limpo.toUpperCase()
    }),
  telefone: z
    .union([z.null(), z.string()])
    .optional()
    .transform((valor, ctx) => {
      if (valor === undefined || valor === null) return null
      const limpo = valor.trim()
      if (!limpo) return null
      const normalizado = normalizarTelefoneE164(limpo)
      if (!normalizado) {
        ctx.addIssue({ code: 'custom', message: 'Informe um telefone válido.' })
        return z.NEVER
      }
      return normalizado
    }),
  donoEmail: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, 'Informe o e-mail do dono.')
    .max(254, 'O e-mail do dono pode ter no máximo 254 caracteres.')
    .refine((valor) => esquemaEmailInterno.safeParse(valor).success, {
      message: 'Informe um e-mail válido para o dono.',
    }),
  donoNome: z
    .union([z.null(), z.string()])
    .optional()
    .transform((valor, ctx) => {
      if (valor === undefined || valor === null) return NOME_DONO_PADRAO
      const limpo = valor.trim()
      if (!limpo) return NOME_DONO_PADRAO
      if (limpo.length > 200) {
        ctx.addIssue({
          code: 'custom',
          message: 'O nome do dono pode ter no máximo 200 caracteres.',
        })
        return z.NEVER
      }
      return limpo
    }),
  fuso: z
    .string()
    .optional()
    .transform((valor) => {
      const limpo = valor?.trim()
      return limpo || FUSO_PADRAO
    })
    .refine((valor) => valor.length <= 80, {
      message: 'Informe um fuso horário válido.',
    }),
})

export type ExecutorTransacaoOperadorNucleo = <T>(
  usuarioId: string,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoServicoRahz<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403
      code: 'VALIDATION_FAILED' | 'FORBIDDEN'
      message: string
      details?: Record<string, string[]>
    }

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

export async function verificarOperadorRahzNoBanco(tx: ExecutorSqlNucleo): Promise<boolean> {
  const res = (await tx.execute(sql`select privado.e_operador_rahz() as ok`)) as {
    rows: Array<{ ok: boolean }>
  }
  return res.rows[0]?.ok === true
}

export async function listarEspacosOperadorNoBanco(
  tx: ExecutorSqlNucleo,
): Promise<EspacoListaRahz[]> {
  const res = (await tx.execute(sql`
    select
      id::text as id,
      nome,
      pacote_id,
      pacote_versao,
      fuso,
      to_char(criado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as criado_em
    from privado.listar_espacos_operador()
  `)) as {
    rows: Array<{
      id: string
      nome: string
      pacote_id: string
      pacote_versao: string
      fuso: string
      criado_em: string
    }>
  }

  return res.rows.map((linha) => ({
    id: linha.id,
    nome: linha.nome,
    pacoteId: linha.pacote_id,
    pacoteVersao: linha.pacote_versao,
    fuso: linha.fuso,
    criadoEm: linha.criado_em,
  }))
}

export async function criarEspacoComoOperador(
  executarComoUsuario: ExecutorTransacaoOperadorNucleo,
  operadorId: string,
  entrada: EntradaCriarEspacoRahz,
  opcoes: {
    ganchos?: MapaGanchosCriacaoEspaco
    resolverPacote?: (pacoteId: string) => Pacote | undefined
  } = {},
): Promise<ResultadoServicoRahz<RespostaCriarEspacoRahz>> {
  const validado = esquemaCriarEspaco.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: validado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const dados = validado.data
  const pacote = (opcoes.resolverPacote ?? obterPacote)(dados.pacoteId)
  if (!pacote) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Selecione um pacote válido.',
      details: { pacoteId: ['Selecione um pacote válido.'] },
    }
  }

  const espacoIdNovo = gerarId()
  const donoUsuarioIdNovo = gerarId()
  const blocosPacote = [...pacote.blocos]
  const ganchos = opcoes.ganchos ?? {}

  try {
    const criado = await executarComoUsuario(operadorId, async (tx) => {
      const resCriar = await tx.execute<{
        espaco_id: string
        dono_usuario_id: string
        dono_criado: boolean
      }>(sql`
        select
          espaco_id::text as espaco_id,
          dono_usuario_id::text as dono_usuario_id,
          dono_criado
        from privado.criar_espaco(
          ${espacoIdNovo}::uuid,
          ${dados.nome}::text,
          ${pacote.id}::text,
          ${pacote.versao}::text,
          array[${sql.join(blocosPacote.map((b) => sql`${b}`), sql`, `)}]::text[],
          ${dados.fuso}::text,
          ${dados.corPrincipal}::text,
          ${dados.telefone}::text,
          ${dados.donoEmail}::text,
          ${donoUsuarioIdNovo}::uuid,
          ${dados.donoNome}::text
        )
      `)

      const linha = resCriar.rows[0]
      if (!linha) {
        throw new Error('Falha ao criar espaço.')
      }

      // Troca app.espaco_id localmente para o espaço novo; daqui em diante tudo roda sob RLS como app_usuario.
      await tx.execute(sql`select pg_catalog.set_config('app.espaco_id', ${linha.espaco_id}, true)`)

      // Evento no espaço novo: apenas IDs e pacote, nunca e-mail, telefone ou nome.
      await registrarEvento(tx, { espacoId: linha.espaco_id }, {
        tipo: TIPO_EVENTO_ESPACO_CRIADO,
        pessoaId: null,
        alvoTipo: 'espaco',
        alvoId: linha.espaco_id,
        dados: {
          pacoteId: pacote.id,
          pacoteVersao: pacote.versao,
          donoUsuarioId: linha.dono_usuario_id,
          donoCriado: linha.dono_criado,
          blocosLigados: blocosPacote,
        },
      })

      // Roda somente os ganchos dos blocos ligados pelo pacote, na mesma transação (sem savepoint -> rollback total).
      for (const bloco of pacote.blocos) {
        const gancho = ganchos[bloco]
        if (gancho) {
          await gancho(tx, pacote)
        }
      }

      const lido = await tx.execute<{ criado_em: string }>(sql`
        select to_char(criado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as criado_em
        from public.espacos
        where id = ${linha.espaco_id}::uuid
        limit 1
      `)

      return {
        espaco: {
          id: linha.espaco_id,
          nome: dados.nome,
          pacoteId: pacote.id,
          pacoteVersao: pacote.versao,
          fuso: dados.fuso,
          criadoEm: lido.rows[0]?.criado_em ?? new Date().toISOString(),
        },
        donoCriado: linha.dono_criado,
      }
    })

    return { ok: true, dados: criado }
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
    if (codigo === '22023' || codigo === '23514') {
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

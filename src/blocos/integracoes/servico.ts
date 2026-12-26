import { and, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarId, papelAtendeMinimo, registrarEvento } from '../nucleo/index.ts'
import {
  cifrarCredencialConexao,
  decifrarCredencialConexao,
  ErroCriptografiaConexao,
  LIMITE_BYTES_CREDENCIAL,
} from './criptografia.ts'
import {
  conexoes,
  PROVEDOR_PAGAMENTO_FALSO_ID,
  SITUACOES_CONEXAO,
  TIPOS_CONEXAO,
  type ConexaoResumo,
  type SituacaoConexao,
  type TipoConexao,
} from './esquema.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PADRAO_PROVEDOR = /^[a-z0-9][a-z0-9_-]*$/

export const LIMITE_LISTA_CONEXOES = 50

export const TIPOS_EVENTO_INTEGRACOES = {
  conexaoSalva: 'integracoes.conexao_salva',
  conexaoSituacaoAlterada: 'integracoes.conexao_situacao_alterada',
} as const

// Seleciona explicitamente somente colunas sem segredo, respeitando o grant por coluna de app_usuario.
export const COLUNAS_RESUMO_CONEXAO = {
  id: conexoes.id,
  espacoId: conexoes.espacoId,
  tipo: conexoes.tipo,
  provedor: conexoes.provedor,
  situacao: conexoes.situacao,
  contaExternaId: conexoes.contaExternaId,
  numeroExternoId: conexoes.numeroExternoId,
  numeroExibicao: conexoes.numeroExibicao,
  testeEm: conexoes.testeEm,
  testeSituacao: conexoes.testeSituacao,
  testeCodigo: conexoes.testeCodigo,
  criadoEm: conexoes.criadoEm,
  atualizadoEm: conexoes.atualizadoEm,
}

export type ExecutorTransacaoIntegracoes = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoServicoIntegracoes<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403 | 404 | 409 | 503
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'SERVICO_INDISPONIVEL'
      message: string
      details?: Record<string, string[]>
    }

const esquemaCredencialOpcional = z
  .string()
  .min(1, 'Informe uma credencial válida.')
  .refine((valor) => new TextEncoder().encode(valor).byteLength <= LIMITE_BYTES_CREDENCIAL, {
    message: 'Credencial acima do tamanho máximo permitido.',
  })
  .optional()

export const esquemaSalvarConexao = z.object({
  tipo: z.enum(TIPOS_CONEXAO, { error: 'Informe um tipo de conexão válido.' }),
  provedor: z
    .string()
    .trim()
    .min(1, 'Informe o provedor.')
    .max(60, 'Nome do provedor acima do limite.')
    .regex(PADRAO_PROVEDOR, 'Identificador de provedor inválido.'),
  credencial: esquemaCredencialOpcional,
  situacao: z.enum(SITUACOES_CONEXAO).default('ativa'),
}).strict()

export const esquemaAtualizarConexao = z.object({
  situacao: z.enum(SITUACOES_CONEXAO, { error: 'Informe uma situação válida.' }).optional(),
  credencial: esquemaCredencialOpcional,
}).strict().refine((dados) => dados.situacao !== undefined || dados.credencial !== undefined, {
  message: 'Informe ao menos um campo para atualizar.',
})

export type EntradaSalvarConexao = z.input<typeof esquemaSalvarConexao>
export type EntradaAtualizarConexao = z.input<typeof esquemaAtualizarConexao>

export function formatarErrosZod(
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

export function mapearErroCriptografia(erro: ErroCriptografiaConexao): ResultadoServicoIntegracoes<never> {
  if (erro.code === 'CONEXOES_CHAVE_AUSENTE' || erro.code === 'CONEXOES_CHAVE_INVALIDA') {
    return {
      ok: false,
      status: 503,
      code: 'SERVICO_INDISPONIVEL',
      message: 'Proteção de credenciais indisponível no momento.',
    }
  }
  return {
    ok: false,
    status: 400,
    code: 'VALIDATION_FAILED',
    message: 'Não foi possível validar a credencial informada.',
  }
}

export async function salvarConexao(
  executar: ExecutorTransacaoIntegracoes,
  contexto: ContextoSessao,
  entrada: EntradaSalvarConexao,
  opcoes: { chaveCifra?: string } = {},
): Promise<ResultadoServicoIntegracoes<ConexaoResumo>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para gerenciar conexões.',
    }
  }

  const validado = esquemaSalvarConexao.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const { tipo, provedor, credencial, situacao } = validado.data
  if (provedor !== PROVEDOR_PAGAMENTO_FALSO_ID && !credencial) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Informe a credencial do provedor.',
      details: { credencial: ['Informe a credencial do provedor.'] },
    }
  }

  const conexaoId = gerarId()
  let credencialCifrada: string | null = null
  if (credencial !== undefined) {
    try {
      credencialCifrada = await cifrarCredencialConexao(
        credencial,
        { espacoId: contexto.espacoId, conexaoId },
        opcoes.chaveCifra,
      )
    } catch (erro) {
      if (erro instanceof ErroCriptografiaConexao) {
        return mapearErroCriptografia(erro)
      }
      throw erro
    }
  }

  try {
    const inserida = await executar(contexto, async (tx) => {
      const [linha] = await tx
        .insert(conexoes)
        .values({
          id: conexaoId,
          espacoId: contexto.espacoId,
          tipo,
          provedor,
          credencialCifrada,
          situacao,
        })
        .returning(COLUNAS_RESUMO_CONEXAO)

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_INTEGRACOES.conexaoSalva,
        alvoTipo: 'conexao',
        alvoId: linha!.id,
        dados: {
          conexaoId: linha!.id,
          tipo: linha!.tipo,
          provedor: linha!.provedor,
          situacao: linha!.situacao,
        },
      })

      return linha!
    })

    return { ok: true, dados: inserida }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23505') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Já existe uma conexão ativa para este tipo.',
      }
    }
    if (codigo === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Você não tem permissão para gerenciar conexões.',
      }
    }
    throw erro
  }
}

export async function atualizarConexao(
  executar: ExecutorTransacaoIntegracoes,
  contexto: ContextoSessao,
  conexaoId: string,
  entrada: EntradaAtualizarConexao,
  opcoes: { chaveCifra?: string } = {},
): Promise<ResultadoServicoIntegracoes<ConexaoResumo>> {
  if (!papelAtendeMinimo(contexto.papel, 'dono')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Você não tem permissão para gerenciar conexões.',
    }
  }

  const idLimpo = conexaoId.trim()
  if (!PADRAO_UUID.test(idLimpo)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de conexão inválido.',
    }
  }

  const validado = esquemaAtualizarConexao.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  let credencialCifrada: string | undefined
  if (validado.data.credencial !== undefined) {
    try {
      credencialCifrada = await cifrarCredencialConexao(
        validado.data.credencial,
        { espacoId: contexto.espacoId, conexaoId: idLimpo },
        opcoes.chaveCifra,
      )
    } catch (erro) {
      if (erro instanceof ErroCriptografiaConexao) {
        return mapearErroCriptografia(erro)
      }
      throw erro
    }
  }

  try {
    const atualizada = await executar(contexto, async (tx) => {
      const alteracoes: { situacao?: SituacaoConexao; credencialCifrada?: string } = {}
      if (validado.data.situacao !== undefined) {
        alteracoes.situacao = validado.data.situacao
      }
      if (credencialCifrada !== undefined) {
        alteracoes.credencialCifrada = credencialCifrada
      }

      const [linha] = await tx
        .update(conexoes)
        .set(alteracoes)
        .where(and(eq(conexoes.espacoId, contexto.espacoId), eq(conexoes.id, idLimpo)))
        .returning(COLUNAS_RESUMO_CONEXAO)

      if (!linha) return null

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_INTEGRACOES.conexaoSituacaoAlterada,
        alvoTipo: 'conexao',
        alvoId: linha.id,
        dados: {
          conexaoId: linha.id,
          tipo: linha.tipo,
          provedor: linha.provedor,
          situacao: linha.situacao,
          credencialRotacionada: credencialCifrada !== undefined,
        },
      })

      return linha
    })

    if (!atualizada) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Conexão não encontrada.',
      }
    }

    return { ok: true, dados: atualizada }
  } catch (erro) {
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '23505') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Já existe uma conexão ativa para este tipo.',
      }
    }
    if (codigo === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Você não tem permissão para gerenciar conexões.',
      }
    }
    throw erro
  }
}

export async function listarConexoes(
  executar: ExecutorTransacaoIntegracoes,
  contexto: ContextoSessao,
  filtro: { tipo?: TipoConexao; limite?: number } = {},
): Promise<ConexaoResumo[]> {
  const limite = Math.min(Math.max(Math.trunc(filtro.limite ?? LIMITE_LISTA_CONEXOES), 1), LIMITE_LISTA_CONEXOES)
  return executar(contexto, async (tx) => {
    const condicoes = [eq(conexoes.espacoId, contexto.espacoId)]
    if (filtro.tipo) {
      condicoes.push(eq(conexoes.tipo, filtro.tipo))
    }
    return tx
      .select(COLUNAS_RESUMO_CONEXAO)
      .from(conexoes)
      .where(and(...condicoes))
      .orderBy(desc(conexoes.criadoEm), desc(conexoes.id))
      .limit(limite)
  })
}

export async function obterConexaoAtiva(
  executar: ExecutorTransacaoIntegracoes,
  contexto: ContextoSessao,
  tipo: TipoConexao,
): Promise<ConexaoResumo | null> {
  return executar(contexto, async (tx) => {
    const linhas = await tx
      .select(COLUNAS_RESUMO_CONEXAO)
      .from(conexoes)
      .where(
        and(
          eq(conexoes.espacoId, contexto.espacoId),
          eq(conexoes.tipo, tipo),
          eq(conexoes.situacao, 'ativa'),
        ),
      )
      .limit(1)
    return linhas[0] ?? null
  })
}

export interface ConexaoComCredencialAberta {
  conexao: ConexaoResumo
  credencial: string | null
}

// Uso exclusivo do servidor em transação app_sistema (com app.espaco_id fixado):
// lê a conexão ativa e decifra a credencial em memória apenas no momento de chamar o provedor.
export async function obterCredencialConexaoSistemaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  tipo: TipoConexao,
  chaveCifra: string | undefined,
): Promise<ConexaoComCredencialAberta | null> {
  const linhas = await tx
    .select()
    .from(conexoes)
    .where(
      and(
        eq(conexoes.espacoId, espacoId),
        eq(conexoes.tipo, tipo),
        eq(conexoes.situacao, 'ativa'),
      ),
    )
    .limit(1)

  const linha = linhas[0]
  if (!linha) return null

  const resumo: ConexaoResumo = {
    id: linha.id,
    espacoId: linha.espacoId,
    tipo: linha.tipo,
    provedor: linha.provedor,
    situacao: linha.situacao,
    contaExternaId: linha.contaExternaId,
    numeroExternoId: linha.numeroExternoId,
    numeroExibicao: linha.numeroExibicao,
    testeEm: linha.testeEm,
    testeSituacao: linha.testeSituacao,
    testeCodigo: linha.testeCodigo,
    criadoEm: linha.criadoEm,
    atualizadoEm: linha.atualizadoEm,
  }

  if (linha.credencialCifrada === null) {
    if (linha.provedor === PROVEDOR_PAGAMENTO_FALSO_ID) {
      return { conexao: resumo, credencial: null }
    }
    throw new ErroCriptografiaConexao(
      'CONEXOES_CIFRA_INVALIDA',
      'Credencial da conexão ausente.',
    )
  }

  const credencial = await decifrarCredencialConexao(
    linha.credencialCifrada,
    { espacoId: linha.espacoId, conexaoId: linha.id },
    chaveCifra,
  )

  return { conexao: resumo, credencial }
}

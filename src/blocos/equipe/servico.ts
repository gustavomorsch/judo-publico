import { and, eq, isNull, sql } from 'drizzle-orm'
import type {
  ContratoEquipeDto,
  EntradaCadastrarEquipe,
  EntradaEncerrarContratoEquipe,
  FormaContratoEquipe,
  FuncaoContratoEquipe,
  RespostaListarEquipeDto,
} from '../../lib/equipe.ts'
import { obterPacote } from '../../pacotes/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos, gerarId, membros, registrarEvento, type PapelMembro } from '../nucleo/index.ts'
import {
  atualizar as atualizarPessoa,
  criar as criarPessoa,
  diaNoFuso,
  obter as obterPessoa,
  pessoas,
  type ExecutorTransacaoPessoas,
} from '../pessoas/index.ts'
import { lerConfiguracaoEquipePacote } from './config.ts'
import { contratosEquipe } from './esquema.ts'
import { TIPOS_EVENTO_EQUIPE } from './eventos.ts'
import {
  esquemaCadastrarEquipe,
  esquemaEncerrarContratoEquipe,
  esquemaParametroIdContrato,
} from './validacao.ts'

export type ExecutorTransacaoEquipe = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export interface OpcoesServicoEquipe {
  agora?: () => Date
}

export type ResultadoErroEquipe = {
  ok: false
  status: 400 | 403 | 404 | 409
  code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
  message: string
  details?: Record<string, string[]>
}

export type ResultadoServicoEquipe<T> = { ok: true; dados: T } | ResultadoErroEquipe

class ErroRollbackEquipe extends Error {
  readonly resposta: ResultadoErroEquipe

  constructor(resposta: ResultadoErroEquipe) {
    super(resposta.message)
    this.name = 'ErroRollbackEquipe'
    this.resposta = resposta
  }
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

function extrairConstraintErroBanco(erro: unknown): string | undefined {
  if (!erro || typeof erro !== 'object') return undefined
  const atual = erro as { constraint?: unknown; cause?: unknown }
  if (typeof atual.constraint === 'string') return atual.constraint
  if (atual.cause && typeof atual.cause === 'object') {
    const causa = atual.cause as { constraint?: unknown }
    if (typeof causa.constraint === 'string') return causa.constraint
  }
  return undefined
}

function ordenarContratos(lista: ContratoEquipeDto[]): ContratoEquipeDto[] {
  return [...lista].sort((a, b) => {
    if (a.ativo !== b.ativo) return a.ativo ? -1 : 1
    const porNome = a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' })
    if (porNome !== 0) return porNome
    if (a.inicioEm !== b.inicioEm) return b.inicioEm.localeCompare(a.inicioEm, 'en')
    return a.id.localeCompare(b.id, 'en')
  })
}

type LinhaListaEquipeSql = {
  pacote_id: string
  hoje_local: string
  contratos: unknown
}

function normalizarContratosLista(bruto: unknown): ContratoEquipeDto[] {
  if (!Array.isArray(bruto)) return []
  return ordenarContratos(bruto as ContratoEquipeDto[])
}

// Lista contratos de equipe do espaço ativo em 1 única consulta SQL (somente leitura, sob RLS).
export async function listarEquipe(
  executar: ExecutorTransacaoEquipe,
  contexto: ContextoSessao,
  opcoes: OpcoesServicoEquipe = {},
): Promise<RespostaListarEquipeDto> {
  const agoraIso = (opcoes.agora ?? (() => new Date()))().toISOString()

  return executar(contexto, async (tx) => {
    const consulta = await tx.execute<LinhaListaEquipeSql>(sql`
      with base as (
        select
          e.id as espaco_id,
          e.pacote_id,
          to_char((${agoraIso}::timestamptz at time zone e.fuso)::date, 'YYYY-MM-DD') as hoje_local
        from public.espacos e
        where e.id = ${contexto.espacoId}::uuid
        limit 1
      )
      select
        b.pacote_id,
        b.hoje_local,
        coalesce(
          (
            select jsonb_agg(
              jsonb_build_object(
                'id', ce.id::text,
                'pessoaId', ce.pessoa_id::text,
                'usuarioId', ce.usuario_id::text,
                'nome', p.nome,
                'telefone', p.telefone,
                'email', p.email,
                'funcao', ce.funcao,
                'forma', ce.forma,
                'inicioEm', to_char(ce.inicio_em, 'YYYY-MM-DD'),
                'fimEm', to_char(ce.fim_em, 'YYYY-MM-DD'),
                'ativo', (ce.fim_em is null),
                'papelMembro', m.papel,
                'acessoEncerradoEm', to_char(m.encerrado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
              )
              order by (ce.fim_em is null) desc, p.nome_busca asc, ce.inicio_em desc, ce.id asc
            )
            from public.contratos_equipe ce
            inner join public.pessoas p
              on p.espaco_id = ce.espaco_id
             and p.id = ce.pessoa_id
            inner join public.membros m
              on m.espaco_id = ce.espaco_id
             and m.usuario_id = ce.usuario_id
            where ce.espaco_id = b.espaco_id
          ),
          '[]'::jsonb
        ) as contratos
      from base b
    `)

    const linha = consulta.rows[0]
    const pacote = obterPacote(linha?.pacote_id)
    const config = lerConfiguracaoEquipePacote(pacote)
    const contratos = normalizarContratosLista(linha?.contratos)

    return {
      contratos,
      funcoesPermitidas: [...config.funcoes],
      formasPermitidas: [...config.formas],
      hojeLocal: linha?.hoje_local ?? diaNoFuso(opcoes.agora?.() ?? new Date(), 'America/Sao_Paulo'),
    }
  })
}

export async function cadastrarPessoaEquipe(
  executar: ExecutorTransacaoEquipe,
  contexto: ContextoSessao,
  entrada: EntradaCadastrarEquipe,
  opcoes: OpcoesServicoEquipe = {},
): Promise<ResultadoServicoEquipe<ContratoEquipeDto>> {
  const validado = esquemaCadastrarEquipe.safeParse(entrada)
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
  const agoraFn = opcoes.agora ?? (() => new Date())

  try {
    const criado = await executar(contexto, async (tx) => {
      const [espaco] = await tx
        .select({ pacoteId: espacos.pacoteId, fuso: espacos.fuso })
        .from(espacos)
        .where(eq(espacos.id, contexto.espacoId))
        .limit(1)

      if (!espaco) {
        throw new ErroRollbackEquipe({
          ok: false,
          status: 403,
          code: 'FORBIDDEN',
          message: 'Você não tem permissão para esta ação.',
        })
      }

      const pacote = obterPacote(espaco.pacoteId)
      const configEquipe = lerConfiguracaoEquipePacote(pacote)

      if (!configEquipe.funcoes.includes(dados.funcao)) {
        const mensagem = 'Função não permitida neste pacote.'
        throw new ErroRollbackEquipe({
          ok: false,
          status: 400,
          code: 'VALIDATION_FAILED',
          message: mensagem,
          details: { funcao: [mensagem] },
        })
      }

      if (!configEquipe.formas.includes(dados.forma)) {
        const mensagem = 'Forma de contratação não permitida neste pacote.'
        throw new ErroRollbackEquipe({
          ok: false,
          status: 400,
          code: 'VALIDATION_FAILED',
          message: mensagem,
          details: { forma: [mensagem] },
        })
      }

      const executarNaMesmaTx: ExecutorTransacaoPessoas = async (_ctx, fn) => fn(tx)
      let pessoaCriada = false
      let pessoaAtual: { id: string; nome: string; email: string | null; telefone: string | null }

      if (dados.pessoaId) {
        const existente = await obterPessoa(executarNaMesmaTx, contexto, dados.pessoaId)
        if (!existente.ok) {
          throw new ErroRollbackEquipe({
            ok: false,
            status: existente.status,
            code: existente.code,
            message: existente.message,
            details: existente.details,
          })
        }

        const precisaAtualizarEmail = (existente.dados.email ?? '').trim().toLowerCase() !== dados.email
        const precisaAtualizarTelefone =
          dados.telefone !== null && dados.telefone !== (existente.dados.telefone ?? null)

        if (precisaAtualizarEmail || precisaAtualizarTelefone) {
          const atualizada = await atualizarPessoa(
            executarNaMesmaTx,
            contexto,
            existente.dados.id,
            {
              ...(precisaAtualizarEmail ? { email: dados.email } : {}),
              ...(precisaAtualizarTelefone ? { telefone: dados.telefone } : {}),
            },
            { pacoteId: espaco.pacoteId, fuso: espaco.fuso, agora: agoraFn },
          )
          if (!atualizada.ok) {
            throw new ErroRollbackEquipe({
              ok: false,
              status: atualizada.status,
              code: atualizada.code,
              message: atualizada.message,
              details: atualizada.details,
            })
          }
          pessoaAtual = {
            id: atualizada.dados.id,
            nome: atualizada.dados.nome,
            email: atualizada.dados.email,
            telefone: atualizada.dados.telefone,
          }
        } else {
          pessoaAtual = {
            id: existente.dados.id,
            nome: existente.dados.nome,
            email: existente.dados.email,
            telefone: existente.dados.telefone,
          }
        }
      } else {
        const nova = await criarPessoa(
          executarNaMesmaTx,
          contexto,
          {
            nome: dados.nome,
            email: dados.email,
            telefone: dados.telefone,
            origem: 'equipe',
          },
          { pacoteId: espaco.pacoteId, fuso: espaco.fuso, agora: agoraFn },
        )
        if (!nova.ok) {
          throw new ErroRollbackEquipe({
            ok: false,
            status: nova.status,
            code: nova.code,
            message: nova.message,
            details: nova.details,
          })
        }
        pessoaCriada = true
        pessoaAtual = {
          id: nova.dados.id,
          nome: nova.dados.nome,
          email: nova.dados.email,
          telefone: nova.dados.telefone,
        }
      }

      const usuarioIdNovo = gerarId()
      const resAcesso = await tx.execute<{
        usuario_id: string
        usuario_criado: boolean
        membro_reativado: boolean
        papel_membro: PapelMembro
      }>(sql`
        select
          usuario_id::text as usuario_id,
          usuario_criado,
          membro_reativado,
          papel_membro
        from privado.conceder_acesso_equipe(
          ${usuarioIdNovo}::uuid,
          ${dados.email}::text,
          ${pessoaAtual.nome}::text
        )
      `)

      const acesso = resAcesso.rows[0]
      if (!acesso) {
        throw new Error('Falha ao conceder acesso de equipe.')
      }

      const inicioEm = dados.inicioEm ?? diaNoFuso(agoraFn(), espaco.fuso)
      const contratoId = gerarId()

      const [inserido] = await tx
        .insert(contratosEquipe)
        .values({
          id: contratoId,
          espacoId: contexto.espacoId,
          pessoaId: pessoaAtual.id,
          usuarioId: acesso.usuario_id,
          funcao: dados.funcao,
          forma: dados.forma,
          inicioEm,
          fimEm: null,
        })
        .returning({
          id: contratosEquipe.id,
          pessoaId: contratosEquipe.pessoaId,
          usuarioId: contratosEquipe.usuarioId,
          funcao: contratosEquipe.funcao,
          forma: contratosEquipe.forma,
          inicioEm: contratosEquipe.inicioEm,
          fimEm: contratosEquipe.fimEm,
        })

      if (!inserido) {
        throw new Error('Falha ao criar contrato de equipe.')
      }

      // Evento somente com IDs, sinalizadores e códigos de domínio (nunca nome, e-mail ou telefone).
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_EQUIPE.contratoCriado,
        pessoaId: pessoaAtual.id,
        alvoTipo: 'contrato_equipe',
        alvoId: inserido.id,
        dados: {
          contratoId: inserido.id,
          usuarioId: acesso.usuario_id,
          usuarioCriado: acesso.usuario_criado,
          membroReativado: acesso.membro_reativado,
          pessoaCriada,
          papelMembro: acesso.papel_membro,
          funcao: dados.funcao,
          forma: dados.forma,
          inicioEm: inserido.inicioEm,
        },
      })

      return {
        id: inserido.id,
        pessoaId: inserido.pessoaId,
        usuarioId: inserido.usuarioId,
        nome: pessoaAtual.nome,
        telefone: pessoaAtual.telefone,
        email: pessoaAtual.email,
        funcao: inserido.funcao as FuncaoContratoEquipe,
        forma: inserido.forma as FormaContratoEquipe,
        inicioEm: inserido.inicioEm,
        fimEm: inserido.fimEm,
        ativo: true,
        papelMembro: acesso.papel_membro,
        acessoEncerradoEm: null,
      } satisfies ContratoEquipeDto
    })

    return { ok: true, dados: criado }
  } catch (erro) {
    if (erro instanceof ErroRollbackEquipe) {
      return erro.resposta
    }
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Você não tem permissão para esta ação.',
      }
    }
    if (codigo === 'P0011' || codigo === 'P0012') {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'Este e-mail não pode ser cadastrado como acesso de equipe.',
        details: { email: ['Este e-mail não pode ser cadastrado como acesso de equipe.'] },
      }
    }
    if (codigo === '23505') {
      const constraint = extrairConstraintErroBanco(erro)
      if (constraint === 'contratos_equipe_espaco_pessoa_aberto_uidx') {
        const mensagem = 'Esta pessoa já possui um contrato ativo neste espaço.'
        return {
          ok: false,
          status: 409,
          code: 'CONFLICT',
          message: mensagem,
          details: { pessoaId: [mensagem] },
        }
      }
      if (constraint === 'contratos_equipe_espaco_usuario_aberto_uidx') {
        const mensagem = 'Este e-mail já possui um contrato ativo neste espaço.'
        return {
          ok: false,
          status: 409,
          code: 'CONFLICT',
          message: mensagem,
          details: { email: [mensagem] },
        }
      }
      const mensagem = 'Este e-mail já possui acesso ativo de equipe neste espaço.'
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: mensagem,
        details: { email: [mensagem] },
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

export async function encerrarContratoEquipe(
  executar: ExecutorTransacaoEquipe,
  contexto: ContextoSessao,
  contratoId: string,
  entrada: EntradaEncerrarContratoEquipe = {},
  opcoes: OpcoesServicoEquipe = {},
): Promise<ResultadoServicoEquipe<ContratoEquipeDto>> {
  const paramValidado = esquemaParametroIdContrato.safeParse({ id: contratoId })
  if (!paramValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de contrato inválido.',
    }
  }

  const corpoValidado = esquemaEncerrarContratoEquipe.safeParse(entrada)
  if (!corpoValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: corpoValidado.error.issues[0]?.message || 'Verifique os dados informados.',
      details: formatarErrosZod(corpoValidado.error.issues),
    }
  }

  const agoraFn = opcoes.agora ?? (() => new Date())

  try {
    const encerrado = await executar(contexto, async (tx) => {
      const encontrados = await tx
        .select({
          id: contratosEquipe.id,
          pessoaId: contratosEquipe.pessoaId,
          usuarioId: contratosEquipe.usuarioId,
          funcao: contratosEquipe.funcao,
          forma: contratosEquipe.forma,
          inicioEm: contratosEquipe.inicioEm,
          fimEm: contratosEquipe.fimEm,
          nome: pessoas.nome,
          telefone: pessoas.telefone,
          email: pessoas.email,
          papelMembro: membros.papel,
          fuso: espacos.fuso,
        })
        .from(contratosEquipe)
        .innerJoin(
          pessoas,
          and(eq(pessoas.espacoId, contratosEquipe.espacoId), eq(pessoas.id, contratosEquipe.pessoaId)),
        )
        .innerJoin(
          membros,
          and(
            eq(membros.espacoId, contratosEquipe.espacoId),
            eq(membros.usuarioId, contratosEquipe.usuarioId),
          ),
        )
        .innerJoin(espacos, eq(espacos.id, contratosEquipe.espacoId))
        .where(
          and(
            eq(contratosEquipe.espacoId, contexto.espacoId),
            eq(contratosEquipe.id, paramValidado.data.id),
          ),
        )
        .limit(1)

      const atual = encontrados[0]
      if (!atual) {
        throw new ErroRollbackEquipe({
          ok: false,
          status: 404,
          code: 'NOT_FOUND',
          message: 'Contrato não encontrado neste espaço.',
        })
      }

      if (atual.fimEm !== null) {
        throw new ErroRollbackEquipe({
          ok: false,
          status: 409,
          code: 'CONFLICT',
          message: 'Este contrato já está encerrado.',
        })
      }

      const fimEm = corpoValidado.data.fimEm ?? diaNoFuso(agoraFn(), atual.fuso)
      if (fimEm < atual.inicioEm) {
        const mensagem = 'A data de encerramento não pode ser anterior ao início do contrato.'
        throw new ErroRollbackEquipe({
          ok: false,
          status: 400,
          code: 'VALIDATION_FAILED',
          message: mensagem,
          details: { fimEm: [mensagem] },
        })
      }

      const [atualizado] = await tx
        .update(contratosEquipe)
        .set({ fimEm })
        .where(
          and(
            eq(contratosEquipe.espacoId, contexto.espacoId),
            eq(contratosEquipe.id, atual.id),
            isNull(contratosEquipe.fimEm),
          ),
        )
        .returning({ fimEm: contratosEquipe.fimEm })

      if (!atualizado) {
        throw new ErroRollbackEquipe({
          ok: false,
          status: 409,
          code: 'CONFLICT',
          message: 'Este contrato já está encerrado.',
        })
      }

      const resEncerramento = await tx.execute<{ encerrado_em: string | null }>(sql`
        select to_char(
          privado.encerrar_acesso_equipe(${atual.usuarioId}::uuid) at time zone 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
        ) as encerrado_em
      `)
      const acessoEncerradoEm = resEncerramento.rows[0]?.encerrado_em ?? null

      // Evento somente com IDs, data e sinalizador (nunca nome, e-mail ou telefone).
      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_EQUIPE.contratoEncerrado,
        pessoaId: atual.pessoaId,
        alvoTipo: 'contrato_equipe',
        alvoId: atual.id,
        dados: {
          contratoId: atual.id,
          usuarioId: atual.usuarioId,
          fimEm,
          acessoEncerrado: acessoEncerradoEm !== null,
        },
      })

      return {
        id: atual.id,
        pessoaId: atual.pessoaId,
        usuarioId: atual.usuarioId,
        nome: atual.nome,
        telefone: atual.telefone,
        email: atual.email,
        funcao: atual.funcao as FuncaoContratoEquipe,
        forma: atual.forma as FormaContratoEquipe,
        inicioEm: atual.inicioEm,
        fimEm,
        ativo: false,
        papelMembro: atual.papelMembro,
        acessoEncerradoEm,
      } satisfies ContratoEquipeDto
    })

    return { ok: true, dados: encerrado }
  } catch (erro) {
    if (erro instanceof ErroRollbackEquipe) {
      return erro.resposta
    }
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Você não tem permissão para esta ação.',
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

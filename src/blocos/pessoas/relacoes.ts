import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import type {
  FamiliaDto,
  IrmaoFamiliaDto,
  RelacaoDto,
  ResponsavelFamiliaDto,
} from '../../lib/relacoes.ts'
import {
  obterPacote,
  obterTiposRelacaoPacote,
  type TipoRelacao,
} from '../../pacotes/index.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos, registrarEvento } from '../nucleo/index.ts'
import { pessoas, relacoes, type Relacao } from './esquema.ts'
import { TIPOS_EVENTO_RELACAO } from './eventos.ts'
import type {
  ExecutorTransacaoPessoas,
  OpcoesServicoPessoas,
  ResultadoServicoPessoas,
} from './servico.ts'
import {
  esquemaAtualizarRelacao,
  esquemaCriarRelacao,
  esquemaParametroIdPessoa,
  esquemaParametroRelacao,
  esquemaVincularDemoFamilia,
  type EntradaAtualizarRelacao,
  type EntradaCriarRelacao,
  type EntradaVincularDemoFamilia,
} from './validacao.ts'

const COLUNAS_RELACAO = {
  id: relacoes.id,
  espacoId: relacoes.espacoId,
  pessoaId: relacoes.pessoaId,
  relacionadaId: relacoes.relacionadaId,
  tipo: relacoes.tipo,
  financeiro: relacoes.financeiro,
  contatoPrincipal: relacoes.contatoPrincipal,
  podeBuscar: relacoes.podeBuscar,
  criadoEm: relacoes.criadoEm,
  atualizadoEm: relacoes.atualizadoEm,
} as const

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

export function mapearErroRelacaoBanco(erro: unknown): ResultadoServicoPessoas<never> | null {
  const codigo = extrairCodigoErroBanco(erro)
  const constraint = extrairConstraintErroBanco(erro)

  if (codigo === '23505') {
    if (constraint === 'relacoes_espaco_par_sem_ciclo_uidx') {
      const mensagem = 'Não é possível cadastrar vínculo inverso entre essas duas pessoas.'
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: mensagem,
        details: { relacionadaId: [mensagem] },
      }
    }
    if (constraint === 'relacoes_espaco_contato_principal_uidx') {
      const mensagem = 'Esta pessoa já possui um contato principal.'
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: mensagem,
        details: { contatoPrincipal: [mensagem] },
      }
    }
    if (constraint === 'relacoes_espaco_financeiro_uidx') {
      const mensagem = 'Esta pessoa já possui um responsável financeiro.'
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: mensagem,
        details: { financeiro: [mensagem] },
      }
    }
    if (constraint === 'relacoes_espaco_pessoa_relacionada_unique') {
      const mensagem = 'Esta relação já existe.'
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: mensagem,
        details: { relacionadaId: [mensagem] },
      }
    }
  }

  if (codigo === '23514') {
    if (constraint === 'relacoes_pessoas_distintas') {
      const mensagem = 'Uma pessoa não pode ser responsável por si mesma.'
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: mensagem,
        details: { relacionadaId: [mensagem] },
      }
    }
    if (constraint === 'relacoes_tipo_valido') {
      const mensagem = 'Selecione um tipo de relação válido.'
      return {
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: mensagem,
        details: { tipo: [mensagem] },
      }
    }
  }

  if (codigo === '23503' && constraint?.startsWith('relacoes_')) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pessoa não encontrada neste espaço.',
    }
  }

  return null
}

async function resolverPacoteId(
  tx: TransacaoNodePg,
  espacoId: string,
  pacoteIdInformado?: string,
): Promise<string | undefined> {
  if (pacoteIdInformado) return pacoteIdInformado
  const [espaco] = await tx
    .select({ pacoteId: espacos.pacoteId })
    .from(espacos)
    .where(eq(espacos.id, espacoId))
    .limit(1)
  return espaco?.pacoteId
}

export async function criarRelacao(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
  entrada: EntradaCriarRelacao,
  opcoes?: OpcoesServicoPessoas,
): Promise<ResultadoServicoPessoas<RelacaoDto>> {
  const idValidado = esquemaParametroIdPessoa.safeParse({ id: pessoaIdBruto })
  if (!idValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
      details: formatarErrosZod(idValidado.error.issues),
    }
  }

  const validado = esquemaCriarRelacao.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const pessoaId = idValidado.data.id
  const { relacionadaId, tipo, financeiro, contatoPrincipal, podeBuscar } = validado.data

  if (pessoaId === relacionadaId) {
    const mensagem = 'Uma pessoa não pode ser responsável por si mesma.'
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagem,
      details: { relacionadaId: [mensagem] },
    }
  }

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoPessoas<RelacaoDto>> => {
      const pacoteId = await resolverPacoteId(tx, contexto.espacoId, opcoes?.pacoteId)
      const tiposPermitidos = obterTiposRelacaoPacote(obterPacote(pacoteId))
      if (!tiposPermitidos.includes(tipo)) {
        const mensagem = 'Tipo de relação não permitido neste pacote.'
        return {
          ok: false,
          status: 400,
          code: 'VALIDATION_FAILED',
          message: mensagem,
          details: { tipo: [mensagem] },
        }
      }

      const encontradas = await tx
        .select({ id: pessoas.id })
        .from(pessoas)
        .where(
          and(
            eq(pessoas.espacoId, contexto.espacoId),
            inArray(pessoas.id, [pessoaId, relacionadaId]),
          ),
        )
      if (encontradas.length !== 2) {
        return {
          ok: false,
          status: 404,
          code: 'NOT_FOUND',
          message: 'Pessoa não encontrada neste espaço.',
        }
      }

      const [criada] = await tx
        .insert(relacoes)
        .values({
          espacoId: contexto.espacoId,
          pessoaId,
          relacionadaId,
          tipo,
          financeiro,
          contatoPrincipal,
          podeBuscar,
        })
        .returning(COLUNAS_RELACAO)

      await registrarEvento(tx, contexto, {
        tipo: TIPOS_EVENTO_RELACAO.criada,
        pessoaId: criada!.pessoaId,
        alvoTipo: 'relacao',
        alvoId: criada!.id,
        dados: {
          relacionadaId: criada!.relacionadaId,
          tipo: criada!.tipo,
          financeiro: criada!.financeiro,
          contatoPrincipal: criada!.contatoPrincipal,
          podeBuscar: criada!.podeBuscar,
        },
      })

      return { ok: true, dados: criada! }
    })
  } catch (erro) {
    const mapeado = mapearErroRelacaoBanco(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

export async function atualizarRelacao(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
  relacaoIdBruto: string,
  entrada: EntradaAtualizarRelacao,
  opcoes?: OpcoesServicoPessoas,
): Promise<ResultadoServicoPessoas<RelacaoDto>> {
  const params = esquemaParametroRelacao.safeParse({ id: pessoaIdBruto, relacaoId: relacaoIdBruto })
  if (!params.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador inválido.',
      details: formatarErrosZod(params.error.issues),
    }
  }

  const validado = esquemaAtualizarRelacao.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const { id: pessoaId, relacaoId } = params.data
  const dados = validado.data

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoPessoas<RelacaoDto>> => {
      if (dados.tipo !== undefined) {
        const pacoteId = await resolverPacoteId(tx, contexto.espacoId, opcoes?.pacoteId)
        const tiposPermitidos = obterTiposRelacaoPacote(obterPacote(pacoteId))
        if (!tiposPermitidos.includes(dados.tipo)) {
          const mensagem = 'Tipo de relação não permitido neste pacote.'
          return {
            ok: false,
            status: 400,
            code: 'VALIDATION_FAILED',
            message: mensagem,
            details: { tipo: [mensagem] },
          }
        }
      }

      // Trava todas as relações da pessoa alvo em ordem determinística para trocar contato_principal/financeiro atomicamente.
      const relacoesPessoa = await tx
        .select(COLUNAS_RELACAO)
        .from(relacoes)
        .where(and(eq(relacoes.espacoId, contexto.espacoId), eq(relacoes.pessoaId, pessoaId)))
        .orderBy(asc(relacoes.id))
        .for('update')

      const alvo = relacoesPessoa.find((item) => item.id === relacaoId)
      if (!alvo) {
        return {
          ok: false,
          status: 404,
          code: 'NOT_FOUND',
          message: 'Relação não encontrada neste espaço.',
        }
      }

      const anteriorContato = relacoesPessoa.find((item) => item.contatoPrincipal) ?? null
      const anteriorFinanceiro = relacoesPessoa.find((item) => item.financeiro) ?? null

      // Desmarca a relação anterior antes de marcar a nova para não esbarrar no índice único parcial.
      if (dados.contatoPrincipal === true && anteriorContato && anteriorContato.id !== alvo.id) {
        await tx
          .update(relacoes)
          .set({ contatoPrincipal: false })
          .where(and(eq(relacoes.espacoId, contexto.espacoId), eq(relacoes.id, anteriorContato.id)))
      }

      if (dados.financeiro === true && anteriorFinanceiro && anteriorFinanceiro.id !== alvo.id) {
        await tx
          .update(relacoes)
          .set({ financeiro: false })
          .where(
            and(eq(relacoes.espacoId, contexto.espacoId), eq(relacoes.id, anteriorFinanceiro.id)),
          )
      }

      const campos: Partial<typeof relacoes.$inferInsert> = {}
      if (dados.tipo !== undefined) campos.tipo = dados.tipo
      if (dados.financeiro !== undefined) campos.financeiro = dados.financeiro
      if (dados.contatoPrincipal !== undefined) campos.contatoPrincipal = dados.contatoPrincipal
      if (dados.podeBuscar !== undefined) campos.podeBuscar = dados.podeBuscar

      const [atualizada] = await tx
        .update(relacoes)
        .set(campos)
        .where(and(eq(relacoes.espacoId, contexto.espacoId), eq(relacoes.id, alvo.id)))
        .returning(COLUNAS_RELACAO)

      const mudancas: Record<string, unknown> = {}
      if (atualizada!.tipo !== alvo.tipo) {
        mudancas.tipo = { antes: alvo.tipo, depois: atualizada!.tipo }
      }
      if (atualizada!.podeBuscar !== alvo.podeBuscar) {
        mudancas.podeBuscar = { antes: alvo.podeBuscar, depois: atualizada!.podeBuscar }
      }
      if (atualizada!.contatoPrincipal !== alvo.contatoPrincipal) {
        mudancas.contatoPrincipal = atualizada!.contatoPrincipal
          ? {
              antes: anteriorContato?.relacionadaId ?? null,
              depois: atualizada!.relacionadaId,
              relacaoAnteriorId: anteriorContato?.id ?? null,
              relacaoNovaId: atualizada!.id,
            }
          : {
              antes: alvo.relacionadaId,
              depois: null,
              relacaoAnteriorId: alvo.id,
              relacaoNovaId: null,
            }
      }
      if (atualizada!.financeiro !== alvo.financeiro) {
        mudancas.financeiro = atualizada!.financeiro
          ? {
              antes: anteriorFinanceiro?.relacionadaId ?? null,
              depois: atualizada!.relacionadaId,
              relacaoAnteriorId: anteriorFinanceiro?.id ?? null,
              relacaoNovaId: atualizada!.id,
            }
          : {
              antes: alvo.relacionadaId,
              depois: null,
              relacaoAnteriorId: alvo.id,
              relacaoNovaId: null,
            }
      }

      if (Object.keys(mudancas).length > 0) {
        await registrarEvento(tx, contexto, {
          tipo: TIPOS_EVENTO_RELACAO.alterada,
          pessoaId: atualizada!.pessoaId,
          alvoTipo: 'relacao',
          alvoId: atualizada!.id,
          dados: {
            relacionadaId: atualizada!.relacionadaId,
            mudancas,
          },
        })
      }

      return { ok: true, dados: atualizada! }
    })
  } catch (erro) {
    const mapeado = mapearErroRelacaoBanco(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

type LinhaFamiliaSql = {
  papel_linha: 'alvo' | 'responsavel' | 'irmao'
  pessoa_id: string
  relacao_id: string | null
  nome: string | null
  telefone: string | null
  email: string | null
  data_nascimento: string | null
  tipo: TipoRelacao | null
  financeiro: boolean | null
  contato_principal: boolean | null
  pode_buscar: boolean | null
}

export async function consultarFamiliaNaTransacao(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<FamiliaDto | null> {
  const resultado = await tx.execute<LinhaFamiliaSql>(sql`
    with alvo as (
      select p.id, p.espaco_id
      from public.pessoas p
      where p.espaco_id = ${espacoId}::uuid
        and p.id = ${pessoaId}::uuid
    ),
    meus_responsaveis as (
      select
        r.id as relacao_id,
        r.tipo,
        r.financeiro,
        r.contato_principal,
        r.pode_buscar,
        p.id as pessoa_id,
        p.nome,
        p.telefone,
        p.email
      from alvo a
      inner join public.relacoes r
        on r.espaco_id = a.espaco_id
        and r.pessoa_id = a.id
      inner join public.pessoas p
        on p.espaco_id = r.espaco_id
        and p.id = r.relacionada_id
    ),
    meus_irmaos as (
      select distinct on (irmao.id)
        irmao.id as pessoa_id,
        irmao.nome,
        irmao.data_nascimento
      from alvo a
      inner join public.relacoes r_alvo
        on r_alvo.espaco_id = a.espaco_id
        and r_alvo.pessoa_id = a.id
      inner join public.relacoes r_irmao
        on r_irmao.espaco_id = r_alvo.espaco_id
        and r_irmao.relacionada_id = r_alvo.relacionada_id
        and r_irmao.pessoa_id <> a.id
      inner join public.pessoas irmao
        on irmao.espaco_id = r_irmao.espaco_id
        and irmao.id = r_irmao.pessoa_id
      order by irmao.id
    )
    select
      'alvo'::text as papel_linha,
      a.id::text as pessoa_id,
      null::text as relacao_id,
      null::text as nome,
      null::text as telefone,
      null::text as email,
      null::text as data_nascimento,
      null::text as tipo,
      null::boolean as financeiro,
      null::boolean as contato_principal,
      null::boolean as pode_buscar
    from alvo a
    union all
    select
      'responsavel'::text,
      mr.pessoa_id::text,
      mr.relacao_id::text,
      mr.nome,
      mr.telefone,
      mr.email,
      null::text,
      mr.tipo,
      mr.financeiro,
      mr.contato_principal,
      mr.pode_buscar
    from meus_responsaveis mr
    union all
    select
      'irmao'::text,
      mi.pessoa_id::text,
      null::text,
      mi.nome,
      null::text,
      null::text,
      to_char(mi.data_nascimento, 'YYYY-MM-DD'),
      null::text,
      null::boolean,
      null::boolean,
      null::boolean
    from meus_irmaos mi
  `)

  if (resultado.rows.length === 0) return null

  const responsaveis: ResponsavelFamiliaDto[] = []
  const irmaos: IrmaoFamiliaDto[] = []

  for (const linha of resultado.rows) {
    if (linha.papel_linha === 'responsavel' && linha.relacao_id && linha.nome && linha.tipo) {
      responsaveis.push({
        relacaoId: linha.relacao_id,
        pessoaId: linha.pessoa_id,
        nome: linha.nome,
        telefone: linha.telefone,
        email: linha.email,
        tipo: linha.tipo,
        financeiro: Boolean(linha.financeiro),
        contatoPrincipal: Boolean(linha.contato_principal),
        podeBuscar: Boolean(linha.pode_buscar),
      })
    } else if (linha.papel_linha === 'irmao' && linha.nome) {
      irmaos.push({
        pessoaId: linha.pessoa_id,
        nome: linha.nome,
        dataNascimento: linha.data_nascimento,
      })
    }
  }

  responsaveis.sort(
    (a, b) =>
      Number(b.contatoPrincipal) - Number(a.contatoPrincipal) ||
      Number(b.financeiro) - Number(a.financeiro) ||
      a.nome.localeCompare(b.nome, 'pt-BR'),
  )
  irmaos.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

  return {
    pessoaId,
    responsaveis,
    irmaos,
  }
}

export async function familia(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaIdBruto: string,
): Promise<ResultadoServicoPessoas<FamiliaDto>> {
  const idValidado = esquemaParametroIdPessoa.safeParse({ id: pessoaIdBruto })
  if (!idValidado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Identificador de pessoa inválido.',
      details: formatarErrosZod(idValidado.error.issues),
    }
  }

  const dados = await executar(contexto, (tx) =>
    consultarFamiliaNaTransacao(tx, contexto.espacoId, idValidado.data.id),
  )

  if (!dados) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'Pessoa não encontrada neste espaço.',
    }
  }

  return { ok: true, dados }
}

export interface ResultadoDemoFamilia {
  relacoes: Relacao[]
  familia: FamiliaDto
}

export async function vincularDemoFamilia(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  entrada: EntradaVincularDemoFamilia,
  opcoes?: OpcoesServicoPessoas,
): Promise<ResultadoServicoPessoas<ResultadoDemoFamilia>> {
  const validado = esquemaVincularDemoFamilia.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique os dados informados.',
      details: formatarErrosZod(validado.error.issues),
    }
  }

  const { responsavelId, pessoasIds, tipo, financeiro, contatoPrincipal, podeBuscar } = validado.data
  if (pessoasIds.includes(responsavelId)) {
    const mensagem = 'Uma pessoa não pode ser responsável por si mesma.'
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: mensagem,
      details: { pessoasIds: [mensagem] },
    }
  }

  try {
    return await executar(
      contexto,
      async (tx): Promise<ResultadoServicoPessoas<ResultadoDemoFamilia>> => {
        const pacoteId = await resolverPacoteId(tx, contexto.espacoId, opcoes?.pacoteId)
        const tiposPermitidos = obterTiposRelacaoPacote(obterPacote(pacoteId))
        if (!tiposPermitidos.includes(tipo)) {
          const mensagem = 'Tipo de relação não permitido neste pacote.'
          return {
            ok: false,
            status: 400,
            code: 'VALIDATION_FAILED',
            message: mensagem,
            details: { tipo: [mensagem] },
          }
        }

        const todosIds = [responsavelId, ...pessoasIds]
        const encontradas = await tx
          .select({ id: pessoas.id })
          .from(pessoas)
          .where(and(eq(pessoas.espacoId, contexto.espacoId), inArray(pessoas.id, todosIds)))
        if (encontradas.length !== todosIds.length) {
          return {
            ok: false,
            status: 404,
            code: 'NOT_FOUND',
            message: 'Pessoa não encontrada neste espaço.',
          }
        }

        const inseridas = await tx
          .insert(relacoes)
          .values(
            pessoasIds.map((pessoaId) => ({
              espacoId: contexto.espacoId,
              pessoaId,
              relacionadaId: responsavelId,
              tipo,
              financeiro,
              contatoPrincipal,
              podeBuscar,
            })),
          )
          .returning(COLUNAS_RELACAO)

        for (const relacao of inseridas) {
          await registrarEvento(tx, contexto, {
            tipo: TIPOS_EVENTO_RELACAO.criada,
            pessoaId: relacao.pessoaId,
            alvoTipo: 'relacao',
            alvoId: relacao.id,
            dados: {
              relacionadaId: relacao.relacionadaId,
              tipo: relacao.tipo,
              financeiro: relacao.financeiro,
              contatoPrincipal: relacao.contatoPrincipal,
              podeBuscar: relacao.podeBuscar,
            },
          })
        }

        const familiaPrimeira = await consultarFamiliaNaTransacao(
          tx,
          contexto.espacoId,
          pessoasIds[0]!,
        )

        return {
          ok: true,
          dados: {
            relacoes: inseridas,
            familia: familiaPrimeira!,
          },
        }
      },
    )
  } catch (erro) {
    const mapeado = mapearErroRelacaoBanco(erro)
    if (mapeado) return mapeado
    throw erro
  }
}

// Consulta somente leitura do responsável financeiro de uma pessoa no espaço ativo (DIN.4).
export async function obterResponsavelFinanceiroNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<string | null> {
  const linhas = await tx
    .select({ relacionadaId: relacoes.relacionadaId })
    .from(relacoes)
    .where(
      and(
        eq(relacoes.espacoId, espacoId),
        eq(relacoes.pessoaId, pessoaId),
        eq(relacoes.financeiro, true),
      ),
    )
    .limit(1)
  return linhas[0]?.relacionadaId ?? null
}

export interface ResponsavelResumoBanco {
  pessoaId: string
  nome: string
  tipo: TipoRelacao
  financeiro: boolean
}

// 1 única consulta SQL: lista os responsáveis da pessoa no espaço ativo, priorizando o financeiro (DIN.5).
export async function listarResponsaveisPessoaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<ResponsavelResumoBanco[]> {
  const linhas = await tx
    .select({
      pessoaId: pessoas.id,
      nome: pessoas.nome,
      tipo: relacoes.tipo,
      financeiro: relacoes.financeiro,
      contatoPrincipal: relacoes.contatoPrincipal,
    })
    .from(relacoes)
    .innerJoin(
      pessoas,
      and(eq(pessoas.espacoId, relacoes.espacoId), eq(pessoas.id, relacoes.relacionadaId)),
    )
    .where(and(eq(relacoes.espacoId, espacoId), eq(relacoes.pessoaId, pessoaId)))

  linhas.sort(
    (a, b) =>
      Number(b.financeiro) - Number(a.financeiro) ||
      Number(b.contatoPrincipal) - Number(a.contatoPrincipal) ||
      a.nome.localeCompare(b.nome, 'pt-BR'),
  )

  return linhas.map((l) => ({
    pessoaId: l.pessoaId,
    nome: l.nome,
    tipo: l.tipo as TipoRelacao,
    financeiro: l.financeiro,
  }))
}

export interface DependenteDoResponsavelBanco {
  id: string
  nome: string
  ativo: boolean
}

// 1 única consulta SQL em lote: lista os dependentes de cada responsável no espaço ativo,
// indicando se têm vínculo vigente no dia informado (ATD.1).
export async function listarDependentesDosResponsaveisNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  responsaveisIds: readonly string[],
  hojeEspaco: string,
): Promise<Map<string, DependenteDoResponsavelBanco[]>> {
  const unicos = [...new Set(responsaveisIds.filter((id) => id.length > 0))]
  const resultado = new Map<string, DependenteDoResponsavelBanco[]>()
  if (unicos.length === 0) return resultado

  const idsSql = sql.join(
    unicos.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const res = await tx.execute<{
    responsavel_id: string
    dependente_id: string
    dependente_nome: string
    ativo: boolean
  }>(sql`
    select
      r.relacionada_id::text as responsavel_id,
      p.id::text as dependente_id,
      p.nome as dependente_nome,
      exists (
        select 1
        from public.vinculos v
        where v.espaco_id = r.espaco_id
          and v.pessoa_id = r.pessoa_id
          and v.inicio_em <= ${hojeEspaco}::date
          and (v.fim_em is null or v.fim_em > ${hojeEspaco}::date)
      ) as ativo
    from public.relacoes r
    inner join public.pessoas p
      on p.espaco_id = r.espaco_id
     and p.id = r.pessoa_id
    where r.espaco_id = ${espacoId}::uuid
      and r.relacionada_id = any(array[${idsSql}]::uuid[])
    order by ativo desc, p.nome asc, p.id asc
  `)

  for (const linha of res.rows) {
    const lista = resultado.get(linha.responsavel_id) ?? []
    lista.push({
      id: linha.dependente_id,
      nome: linha.dependente_nome,
      ativo: Boolean(linha.ativo),
    })
    resultado.set(linha.responsavel_id, lista)
  }

  return resultado
}

export interface ContatoPrincipalPessoaBanco {
  pessoaId: string
  pessoaNome: string
  pessoaTelefone: string | null
  pessoaDataNascimento: string | null
  temResponsaveis: boolean
  contatoId: string | null
  contatoNome: string | null
  contatoTelefone: string | null
}

// Consulta o contato principal da pessoa sob app_usuario usando a mesma porta de família do bloco.
export async function obterContatoPrincipalPessoaNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  pessoaId: string,
): Promise<ContatoPrincipalPessoaBanco | null> {
  const [propria] = await tx
    .select({
      id: pessoas.id,
      nome: pessoas.nome,
      telefone: pessoas.telefone,
      dataNascimento: pessoas.dataNascimento,
    })
    .from(pessoas)
    .where(and(eq(pessoas.espacoId, espacoId), eq(pessoas.id, pessoaId)))
    .limit(1)

  if (!propria) return null

  const dadosFamilia = await consultarFamiliaNaTransacao(tx, espacoId, pessoaId)
  const responsaveis = dadosFamilia?.responsaveis ?? []
  const principal = responsaveis.find((item) => item.contatoPrincipal) ?? null

  return {
    pessoaId: propria.id,
    pessoaNome: propria.nome,
    pessoaTelefone: propria.telefone,
    pessoaDataNascimento: propria.dataNascimento ?? null,
    temResponsaveis: responsaveis.length > 0,
    contatoId: principal?.pessoaId ?? null,
    contatoNome: principal?.nome ?? null,
    contatoTelefone: principal?.telefone ?? null,
  }
}

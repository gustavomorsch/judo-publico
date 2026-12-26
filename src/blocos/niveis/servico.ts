import { and, asc, eq, sql } from 'drizzle-orm'
import type { NivelAtualDto, NivelDto } from '../../lib/niveis.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { espacos, gerarId, registrarEvento } from '../nucleo/index.ts'
import { niveis, progressoes } from './esquema.ts'
import { progressaoVigenteSql } from './progressao-vigente.ts'
import {
  esquemaAtualizarNivel,
  esquemaParametroIdNivel,
  esquemaRegistrarProgressao,
  esquemaReordenarNiveis,
  type EntradaAtualizarNivel,
  type EntradaRegistrarProgressao,
  type EntradaReordenarNiveis,
} from './validacao.ts'

export type ExecutorTransacaoNiveis = <T>(
  contexto: ContextoSessao,
  fn: (tx: TransacaoNodePg) => Promise<T>,
) => Promise<T>

export type ResultadoServicoNiveis<T> =
  | { ok: true; dados: T }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
      message: string
      details?: Record<string, string[]>
    }

export const TIPO_EVENTO_PROGRESSAO_REGISTRADA = 'niveis.progressao_registrada'

export interface ProgressaoDto {
  id: string
  nivel: NivelDto
  concedidaEm: string
  concedidaPor: string | null
  origem: string
  observacao: string | null
}

const COLUNAS_NIVEL = {
  id: niveis.id,
  escala: niveis.escala,
  nome: niveis.nome,
  ordem: niveis.ordem,
  cor: niveis.cor,
  ativo: niveis.ativo,
} as const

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

export function erroValidacao(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): ResultadoServicoNiveis<never> {
  return {
    ok: false,
    status: 400,
    code: 'VALIDATION_FAILED',
    message: issues[0]?.message || 'Verifique os dados informados.',
    details: formatarErrosZod(issues),
  }
}

async function listarNiveisNaTransacao(
  tx: TransacaoNodePg,
  espacoId: string,
  incluirInativos: boolean,
): Promise<NivelDto[]> {
  const filtro = incluirInativos
    ? eq(niveis.espacoId, espacoId)
    : and(eq(niveis.espacoId, espacoId), eq(niveis.ativo, true))
  return tx
    .select(COLUNAS_NIVEL)
    .from(niveis)
    .where(filtro)
    .orderBy(asc(niveis.escala), asc(niveis.ordem), asc(niveis.nome), asc(niveis.id))
}

// Sem incluirInativos, devolve só os níveis que podem receber novas progressões.
export async function listarNiveis(
  executar: ExecutorTransacaoNiveis,
  contexto: ContextoSessao,
  opcoes: { incluirInativos?: boolean } = {},
): Promise<NivelDto[]> {
  return executar(contexto, (tx) =>
    listarNiveisNaTransacao(tx, contexto.espacoId, opcoes.incluirInativos === true),
  )
}

// Desativa ou reativa um nível. Desativar não toca nas progressões já gravadas.
export async function atualizarNivel(
  executar: ExecutorTransacaoNiveis,
  contexto: ContextoSessao,
  idBruto: string,
  entrada: EntradaAtualizarNivel,
): Promise<ResultadoServicoNiveis<NivelDto>> {
  const param = esquemaParametroIdNivel.safeParse({ id: idBruto })
  if (!param.success) return erroValidacao(param.error.issues)
  const validado = esquemaAtualizarNivel.safeParse(entrada)
  if (!validado.success) return erroValidacao(validado.error.issues)

  const atualizado = await executar(contexto, async (tx) => {
    const linhas = await tx
      .update(niveis)
      .set({ ativo: validado.data.ativo })
      .where(and(eq(niveis.espacoId, contexto.espacoId), eq(niveis.id, param.data.id)))
      .returning(COLUNAS_NIVEL)
    return linhas[0] ?? null
  })

  if (!atualizado) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Nível não encontrado neste espaço.' }
  }
  return { ok: true, dados: atualizado }
}

// Recebe a escala inteira na nova ordem (ativos e inativos) e grava ordem 1..n numa única transação.
export async function reordenarNiveis(
  executar: ExecutorTransacaoNiveis,
  contexto: ContextoSessao,
  entrada: EntradaReordenarNiveis,
): Promise<ResultadoServicoNiveis<NivelDto[]>> {
  const validado = esquemaReordenarNiveis.safeParse(entrada)
  if (!validado.success) return erroValidacao(validado.error.issues)
  const { escala } = validado.data
  const ids = validado.data.ids.map((id) => id.toLowerCase())

  return executar(contexto, async (tx): Promise<ResultadoServicoNiveis<NivelDto[]>> => {
    // Trava a escala para duas reordenações ao mesmo tempo não se misturarem.
    const atuais = await tx
      .select({ id: niveis.id })
      .from(niveis)
      .where(and(eq(niveis.espacoId, contexto.espacoId), eq(niveis.escala, escala)))
      .for('update')

    if (atuais.length === 0) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Escala não encontrada neste espaço.' }
    }
    const idsAtuais = new Set(atuais.map((linha) => linha.id))
    if (idsAtuais.size !== ids.length || ids.some((id) => !idsAtuais.has(id))) {
      return {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        message: 'A lista mudou enquanto você editava. Recarregue e tente de novo.',
      }
    }

    await tx.execute(sql`
      update public.niveis as n
      set ordem = x.ordem::integer
      from unnest(array[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[])
        with ordinality as x(id, ordem)
      where n.espaco_id = ${contexto.espacoId}::uuid
        and n.escala = ${escala}
        and n.id = x.id
    `)

    const lista = await listarNiveisNaTransacao(tx, contexto.espacoId, true)
    return { ok: true, dados: lista.filter((nivel) => nivel.escala === escala) }
  })
}

// Grava uma troca de nível. Nível desativado só entra pela importação (histórico de quem já o teve).
export async function registrarProgressao(
  executar: ExecutorTransacaoNiveis,
  contexto: ContextoSessao,
  entrada: EntradaRegistrarProgressao,
  opcoes: { agora?: Date } = {},
): Promise<ResultadoServicoNiveis<{ id: string }>> {
  const validado = esquemaRegistrarProgressao.safeParse(entrada)
  if (!validado.success) return erroValidacao(validado.error.issues)
  const dados = validado.data
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const concedidaPor = dados.concedidaPor === undefined ? contexto.usuarioId : dados.concedidaPor

  try {
    return await executar(contexto, async (tx): Promise<ResultadoServicoNiveis<{ id: string }>> => {
      const linhas = await tx
        .select({
          ativo: niveis.ativo,
          hoje: sql<string>`(${agoraIso}::timestamptz at time zone ${espacos.fuso})::date::text`,
        })
        .from(niveis)
        .innerJoin(espacos, eq(espacos.id, niveis.espacoId))
        .where(and(eq(niveis.espacoId, contexto.espacoId), eq(niveis.id, dados.nivelId)))
      const nivel = linhas[0]
      if (!nivel) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Nível não encontrado neste espaço.' }
      }
      if (!nivel.ativo && dados.origem !== 'importacao') {
        return { ok: false, status: 409, code: 'CONFLICT', message: 'Este nível está desativado.' }
      }
      if (dados.concedidaEm > nivel.hoje) {
        return {
          ok: false,
          status: 400,
          code: 'VALIDATION_FAILED',
          message: 'A data não pode ser futura.',
          details: { concedidaEm: ['A data não pode ser futura.'] },
        }
      }

      const id = gerarId()
      await tx.insert(progressoes).values({
        id,
        espacoId: contexto.espacoId,
        pessoaId: dados.pessoaId,
        nivelId: dados.nivelId,
        concedidaEm: dados.concedidaEm,
        concedidaPor,
        origem: dados.origem,
        observacao: dados.observacao,
        criadoEm: new Date(agoraIso),
      })

      // Evento só com IDs e origem: a observação nunca vai para eventos.
      await registrarEvento(tx, contexto, {
        tipo: TIPO_EVENTO_PROGRESSAO_REGISTRADA,
        pessoaId: dados.pessoaId,
        alvoTipo: 'progressao',
        alvoId: id,
        dados: { nivelId: dados.nivelId, origem: dados.origem },
      })

      return { ok: true, dados: { id } }
    })
  } catch (erro) {
    if (extrairCodigoErroBanco(erro) === '23503') {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Pessoa ou responsável pela concessão não encontrado neste espaço.',
      }
    }
    throw erro
  }
}

// Nível atual é a progressão vigente mais recente, preservando a data original após desfazer.
export async function nivelAtual(
  executar: ExecutorTransacaoNiveis,
  contexto: ContextoSessao,
  pessoaId: string,
  opcoes: { agora?: Date } = {},
): Promise<NivelAtualDto | null> {
  const agoraIso = (opcoes.agora ?? new Date()).toISOString()
  const linhas = await executar(contexto, async (tx) => {
    const resultado = await tx.execute<{
      id: string
      escala: string
      nome: string
      ordem: number
      cor: string | null
      ativo: boolean
      concedida_em: string
      meses: number
    }>(sql`
      select
        n.id::text as id,
        n.escala,
        n.nome,
        n.ordem,
        n.cor,
        n.ativo,
        p.concedida_em::text as concedida_em,
        greatest(
          0,
          (extract(year from idade.intervalo) * 12 + extract(month from idade.intervalo))::integer
        ) as meses
      from public.progressoes p
      join public.niveis n on n.espaco_id = p.espaco_id and n.id = p.nivel_id
      join public.espacos e on e.id = p.espaco_id
      cross join lateral (
        select age((${agoraIso}::timestamptz at time zone e.fuso)::date, p.concedida_em) as intervalo
      ) idade
      where p.espaco_id = ${contexto.espacoId}::uuid
        and p.pessoa_id = ${pessoaId}::uuid
        and ${progressaoVigenteSql('p')}
      order by p.concedida_em desc, p.criado_em desc, p.id desc
      limit 1
    `)
    return resultado.rows
  })

  const linha = linhas[0]
  if (!linha) return null
  return {
    nivel: {
      id: linha.id,
      escala: linha.escala,
      nome: linha.nome,
      ordem: Number(linha.ordem),
      cor: linha.cor,
      ativo: linha.ativo,
    },
    concedidaEm: linha.concedida_em,
    meses: Number(linha.meses),
  }
}

// Histórico de uma pessoa, do mais recente ao mais antigo, inclusive em níveis já desativados.
export async function listarProgressoes(
  executar: ExecutorTransacaoNiveis,
  contexto: ContextoSessao,
  pessoaId: string,
  opcoes: { limite?: number; deslocamento?: number } = {},
): Promise<ProgressaoDto[]> {
  const linhas = await executar(contexto, (tx) =>
    tx
      .select({
        id: progressoes.id,
        concedidaEm: progressoes.concedidaEm,
        concedidaPor: progressoes.concedidaPor,
        origem: progressoes.origem,
        observacao: progressoes.observacao,
        nivel: COLUNAS_NIVEL,
      })
      .from(progressoes)
      .innerJoin(niveis, and(eq(niveis.espacoId, progressoes.espacoId), eq(niveis.id, progressoes.nivelId)))
      .where(and(eq(progressoes.espacoId, contexto.espacoId), eq(progressoes.pessoaId, pessoaId)))
      .orderBy(sql`${progressoes.concedidaEm} desc, ${progressoes.criadoEm} desc, ${progressoes.id} desc`)
      .limit(opcoes.limite ?? 1000).offset(opcoes.deslocamento ?? 0),
  )
  return linhas
}

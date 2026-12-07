import { and, eq, sql } from 'drizzle-orm'
import { RecusaItemFila } from '../../lib/fila-recusa.ts'
import {
  esquemaCriarObservacao,
  esquemaDadosFilaObservacao,
  esquemaPaginaObservacoes,
  type DadosFilaObservacao,
  type EntradaObservacao,
  type PaginaObservacoesDto,
} from '../../lib/observacoes.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { gerarId, lerExibicaoEspacoNoBanco, registrarEvento } from '../nucleo/index.ts'
import { pessoas } from './esquema.ts'
import { leiturasSaude, observacoes } from './observacoes-esquema.ts'
import type { ExecutorTransacaoPessoas, ResultadoServicoPessoas } from './servico.ts'

const ausente = { ok: false, status: 404, code: 'NOT_FOUND', message: 'Cadastro não encontrado neste espaço.' } as const
const PADRAO_UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export { esquemaDadosFilaObservacao }

async function verificarAcessoPessoaECompromisso(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  pessoaId: string,
  compromissoId?: string | null,
): Promise<boolean> {
  const [pessoa] = await tx
    .select({ id: pessoas.id })
    .from(pessoas)
    .where(
      and(
        eq(pessoas.espacoId, contexto.espacoId),
        eq(pessoas.id, pessoaId),
        sql`privado.pode_acessar_pessoa(${pessoas.id})`,
      ),
    )
    .limit(1)
  if (!pessoa) return false

  if (compromissoId) {
    // RLS compromissos_alocacao_leitura garante que a equipe só vê compromissos dos grupos em que está alocada.
    const comp = await tx.execute<{ id: string }>(sql`
      select c.id::text as id
      from public.compromissos c
      where c.espaco_id = ${contexto.espacoId}::uuid
        and c.id = ${compromissoId}::uuid
      limit 1
    `)
    if (comp.rows.length === 0) return false
  }
  return true
}

async function inserirObservacaoNaTransacao(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  entrada: {
    id: string
    pessoaId: string
    texto: string
    saude: boolean
    compromissoId?: string | null
  },
): Promise<'aceito' | 'repetido' | 'ausente'> {
  const permitido = await verificarAcessoPessoaECompromisso(
    tx,
    contexto,
    entrada.pessoaId,
    entrada.compromissoId,
  )
  if (!permitido) return 'ausente'

  await tx.execute(sql`savepoint inserir_observacao`)
  try {
    // Sem RETURNING e sem ON CONFLICT: a equipe auxiliar pode escrever saúde, mas a política de SELECT
    // não permite que releia a linha (ON CONFLICT com alvo também avalia SELECT em PostgreSQL).
    await tx.insert(observacoes).values({
      id: entrada.id,
      espacoId: contexto.espacoId,
      pessoaId: entrada.pessoaId,
      texto: entrada.texto,
      saude: entrada.saude,
      compromissoId: entrada.compromissoId ?? null,
      autorId: contexto.usuarioId,
    })
    await tx.execute(sql`release savepoint inserir_observacao`)
  } catch (erro) {
    await tx.execute(sql`rollback to savepoint inserir_observacao`)
    await tx.execute(sql`release savepoint inserir_observacao`)
    if (extrairCodigoErroBanco(erro) === '23505') {
      const existeRes = await tx.execute<{ existe: boolean }>(sql`
        select privado.observacao_ja_existe_no_espaco(
          ${entrada.id}::uuid,
          ${entrada.pessoaId}::uuid
        ) as existe
      `)
      if (existeRes.rows[0]?.existe) return 'repetido'
    }
    throw erro
  }

  await registrarEvento(tx, contexto, {
    tipo: 'pessoas.observacao_criada',
    pessoaId: entrada.pessoaId,
    alvoTipo: 'observacao',
    alvoId: entrada.id,
    dados: { observacaoId: entrada.id },
  })
  return 'aceito'
}

export async function criarObservacao(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaId: string,
  entrada: EntradaObservacao,
): Promise<ResultadoServicoPessoas<{ id: string }>> {
  const validado = esquemaCriarObservacao.safeParse(entrada)
  if (!validado.success) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Verifique a observação.',
      details: { texto: [validado.error.issues[0]?.message ?? 'Verifique o texto.'] },
    }
  }
  return executar(contexto, async (tx) => {
    const id = gerarId()
    const situacao = await inserirObservacaoNaTransacao(tx, contexto, {
      id,
      pessoaId,
      texto: validado.data.texto,
      saude: validado.data.saude,
      compromissoId: validado.data.compromissoId ?? null,
    })
    if (situacao === 'ausente') return ausente
    return { ok: true, dados: { id } }
  })
}

// Gravação de um item da fila (POST /api/fila/observacao). Reenvio do mesmo id vira "repetido".
export async function gravarObservacaoFila(
  tx: TransacaoNodePg,
  contexto: ContextoSessao,
  item: { id: string },
  dados: DadosFilaObservacao,
): Promise<'aceito' | 'repetido'> {
  if (!PADRAO_UUID_V7.test(item.id)) {
    throw new RecusaItemFila('ID_INVALIDO', 'Identificador da observação inválido.')
  }
  try {
    const situacao = await inserirObservacaoNaTransacao(tx, contexto, {
      id: item.id,
      pessoaId: dados.pessoaId,
      compromissoId: dados.compromissoId,
      texto: dados.texto,
      saude: dados.saude,
    })
    if (situacao === 'ausente') {
      throw new RecusaItemFila('ITEM_RECUSADO', 'Item não pôde ser registrado.')
    }
    return situacao
  } catch (erro) {
    if (erro instanceof RecusaItemFila) throw erro
    const codigo = extrairCodigoErroBanco(erro)
    if (codigo === '42501' || codigo === '23503' || codigo === '23505' || codigo === '23514') {
      throw new RecusaItemFila('ITEM_RECUSADO', 'Item não pôde ser registrado.')
    }
    throw erro
  }
}

export async function listarObservacoes(
  executar: ExecutorTransacaoPessoas,
  contexto: ContextoSessao,
  pessoaId: string,
  pagina: number,
): Promise<ResultadoServicoPessoas<PaginaObservacoesDto>> {
  const validado = esquemaPaginaObservacoes.safeParse({ pagina })
  if (!validado.success) return { ok: false, status: 400, code: 'VALIDATION_FAILED', message: 'Página inválida.' }
  return executar(contexto, async (tx) => {
    const [pessoa] = await tx
      .select({ id: pessoas.id })
      .from(pessoas)
      .where(
        and(
          eq(pessoas.espacoId, contexto.espacoId),
          eq(pessoas.id, pessoaId),
          sql`privado.pode_acessar_pessoa(${pessoas.id})`,
        ),
      )
      .limit(1)
    if (!pessoa) return ausente
    const filtro = and(eq(observacoes.espacoId, contexto.espacoId), eq(observacoes.pessoaId, pessoaId))
    const linhasRes = await tx.execute<{
      id: string
      texto: string
      saude: boolean
      autor_id: string
      criado_em: Date | string
      compromisso_id: string | null
      compromisso_dia: string | null
      compromisso_hora_inicio: string | null
    }>(sql`
      select
        o.id::text as id,
        o.texto,
        o.saude,
        o.autor_id::text as autor_id,
        o.criado_em,
        c.id::text as compromisso_id,
        to_char(c.dia, 'YYYY-MM-DD') as compromisso_dia,
        to_char(c.hora_inicio, 'HH24:MI') as compromisso_hora_inicio
      from public.observacoes o
      left join public.compromissos c
        on c.espaco_id = o.espaco_id
       and c.id = o.compromisso_id
      where o.espaco_id = ${contexto.espacoId}::uuid
        and o.pessoa_id = ${pessoaId}::uuid
      order by o.criado_em desc, o.id desc
      limit 20
      offset ${pagina * 20}
    `)
    const linhas = linhasRes.rows
    const [contagem] = await tx.select({ total: sql<number>`count(*)::integer` }).from(observacoes).where(filtro)
    const exibicao = await lerExibicaoEspacoNoBanco(tx, contexto.espacoId, linhas.map((o) => o.autor_id))
    const saudeLida = linhas.filter((o) => o.saude)
    if (saudeLida.length > 0) {
      // Se a auditoria falhar, a transação e a resposta inteira falham, sem devolver saúde.
      await tx.insert(leiturasSaude).values(
        saudeLida.map((o) => ({
          espacoId: contexto.espacoId,
          observacaoId: o.id,
          leitorId: contexto.usuarioId,
        })),
      )
    }
    const restritas = await tx.execute<{ total: number }>(
      sql`select privado.contar_saude_restrita(${pessoaId}::uuid) as total`,
    )
    return {
      ok: true,
      dados: {
        observacoes: linhas.map((o) => ({
          id: o.id,
          texto: o.texto,
          saude: o.saude,
          autorNome: exibicao.nomes.get(o.autor_id) ?? 'Autor não disponível',
          criadoEm:
            o.criado_em instanceof Date
              ? o.criado_em.toISOString()
              : new Date(o.criado_em).toISOString(),
          compromisso:
            o.compromisso_id && o.compromisso_dia && o.compromisso_hora_inicio
              ? {
                  id: o.compromisso_id,
                  dia: o.compromisso_dia,
                  horaInicio: o.compromisso_hora_inicio,
                }
              : null,
        })),
        fuso: exibicao.fuso,
        total: contagem!.total,
        restritas: restritas.rows[0]!.total,
        proximaPagina: (pagina + 1) * 20 < contagem!.total ? pagina + 1 : null,
      },
    }
  })
}

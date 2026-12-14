import { and, asc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { ehDataIsoValida, FORMAS_RECEBIMENTO, obterDiaIsoNoFuso } from '../../lib/dinheiro.ts'
import type { CategoriaDto, ListaMovimentosDto, MovimentoDto } from '../../lib/lancamentos.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { ContextoSessao, TransacaoNodePg } from '../../servidor/transacao.ts'
import { lerConfiguracaoEspacoNoBanco, registrarEvento } from '../nucleo/index.ts'
import { categorias, lancamentos } from './esquema.ts'
import type { ExecutorTransacaoDinheiro, ResultadoServicoDinheiro } from './servico.ts'

export const esquemaCriarCategoria = z.object({ nome: z.string().trim().min(1).max(80), tipo: z.enum(['receita', 'despesa']) }).strict()
export const esquemaAtivarCategoria = z.object({ ativa: z.boolean() }).strict()
export const esquemaCriarLancamento = z.object({
  categoriaId: z.uuid(), valorCentavos: z.number().int().min(1).max(100000000),
  data: z.string().refine(ehDataIsoValida, 'Informe uma data válida.'),
  descricao: z.string().trim().min(1).max(300).optional(), forma: z.enum(FORMAS_RECEBIMENTO).optional(),
}).strict()
export const esquemaMesLancamentos = z.object({
  mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).refine((m) => ehDataIsoValida(`${m}-01`), 'Informe um mês válido.'),
  pagina: z.coerce.number().int().min(0).max(100000).default(0),
}).strict()
export const esquemaIdCategoria = z.object({ id: z.uuid() })
const colunasCategoria = { id: categorias.id, nome: categorias.nome, tipo: categorias.tipo, ativa: categorias.ativa,
  podeExcluir: sql<boolean>`categorias.chave_pacote is null and not exists (select 1 from public.lancamentos l where l.espaco_id = categorias.espaco_id and l.categoria_id = categorias.id) and not exists (select 1 from public.contas_pagar cp where cp.espaco_id = categorias.espaco_id and cp.categoria_id = categorias.id)`,
}
const falha = (status: 400 | 404 | 409, message: string): ResultadoServicoDinheiro<never> => ({
  ok: false, status, code: status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'VALIDATION_FAILED', message,
})
// Serializa criação, desativação e exclusão para não aceitar categoria desativada em uma corrida.
async function travarCategorias(tx: TransacaoNodePg, espacoId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${espacoId}, 1212))`)
}
export async function listarCategorias(executar: ExecutorTransacaoDinheiro, contexto: ContextoSessao): Promise<CategoriaDto[]> {
  return executar(contexto, (tx) => tx.select(colunasCategoria).from(categorias)
    .where(eq(categorias.espacoId, contexto.espacoId)).orderBy(asc(categorias.tipo), asc(categorias.nome)).limit(500))
}
export async function criarCategoria(executar: ExecutorTransacaoDinheiro, contexto: ContextoSessao, entrada: unknown): Promise<ResultadoServicoDinheiro<CategoriaDto>> {
  const validado = esquemaCriarCategoria.safeParse(entrada)
  if (!validado.success) return falha(400, 'Informe nome e tipo da categoria.')
  try {
    return await executar(contexto, async (tx) => {
      await travarCategorias(tx, contexto.espacoId)
      const quantidade = await tx.execute<{ total: number }>(sql`select count(*)::int as total from public.categorias where espaco_id = ${contexto.espacoId}::uuid`)
      if (quantidade.rows[0]!.total >= 500) return falha(409, 'O limite de 500 categorias foi atingido.')
      const [c] = await tx.insert(categorias).values({ ...validado.data, espacoId: contexto.espacoId }).returning()
      await registrarEvento(tx, contexto, { tipo: 'dinheiro.categoria_criada', alvoTipo: 'categoria', alvoId: c!.id, dados: { tipo: c!.tipo } })
      return { ok: true, dados: { id: c!.id, nome: c!.nome, tipo: c!.tipo, ativa: c!.ativa, podeExcluir: true } }
    })
  } catch (erro) {
    if (extrairCodigoErroBanco(erro) === '23505') return falha(409, 'Já existe uma categoria com esse nome.')
    throw erro
  }
}
export async function alterarCategoria(executar: ExecutorTransacaoDinheiro, contexto: ContextoSessao, id: string, acao: { ativa: boolean } | 'excluir'): Promise<ResultadoServicoDinheiro<{ id: string }>> {
  if (!z.uuid().safeParse(id).success) return falha(400, 'Categoria inválida.')
  return executar(contexto, async (tx) => {
    await travarCategorias(tx, contexto.espacoId)
    const filtro = and(eq(categorias.espacoId, contexto.espacoId), eq(categorias.id, id))
    const [c] = await tx.select(colunasCategoria).from(categorias).where(filtro).limit(1)
    if (!c) return falha(404, 'Categoria não encontrada.')
    if (acao === 'excluir') {
      if (!c.podeExcluir) return falha(409, 'Esta categoria tem histórico ou pertence ao pacote. Desative a categoria.')
      await tx.delete(categorias).where(filtro)
    } else {
      await tx.update(categorias).set({ ativa: acao.ativa }).where(filtro)
    }
    await registrarEvento(tx, contexto, { tipo: acao === 'excluir' ? 'dinheiro.categoria_excluida' : 'dinheiro.categoria_atualizada', alvoTipo: 'categoria', alvoId: id, dados: acao === 'excluir' ? {} : { ativa: acao.ativa } })
    return { ok: true, dados: { id } }
  })
}
export async function criarLancamento(executar: ExecutorTransacaoDinheiro, contexto: ContextoSessao, entrada: unknown): Promise<ResultadoServicoDinheiro<{ id: string }>> {
  const validado = esquemaCriarLancamento.safeParse(entrada)
  if (!validado.success) return falha(400, 'Informe valor positivo, categoria e data válida.')
  return executar(contexto, async (tx) => {
    await travarCategorias(tx, contexto.espacoId)
    const [categoria] = await tx.select({ id: categorias.id, tipo: categorias.tipo, ativa: categorias.ativa }).from(categorias)
      .where(and(eq(categorias.espacoId, contexto.espacoId), eq(categorias.id, validado.data.categoriaId))).limit(1)
    if (!categoria) return falha(404, 'Categoria não encontrada.')
    if (!categoria.ativa) return falha(409, 'A categoria está desativada.')
    const [l] = await tx.insert(lancamentos).values({ ...validado.data, tipo: categoria.tipo, espacoId: contexto.espacoId, criadoPor: contexto.usuarioId }).returning({ id: lancamentos.id })
    await registrarEvento(tx, contexto, { tipo: 'dinheiro.lancamento_criado', alvoTipo: 'lancamento', alvoId: l!.id,
      dados: { categoriaId: categoria.id, tipo: categoria.tipo, valorCentavos: validado.data.valorCentavos, data: validado.data.data } })
    return { ok: true, dados: l! }
  })
}
export async function listarMovimentos(executar: ExecutorTransacaoDinheiro, contexto: ContextoSessao, mes: string, pagina = 0): Promise<ListaMovimentosDto> {
  const validado = esquemaMesLancamentos.parse({ mes, pagina })
  return executar(contexto, async (tx) => {
    const { fuso } = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
    // UNION ALL sem copiar recebimentos: desfazer a baixa retira a receita automaticamente.
    // Os limites em timestamptz usam o fuso do espaço e aproveitam o índice de recebimentos.
    const resultado = await tx.execute<MovimentoDto & Record<string, unknown>>(sql`
      with limites as (
        select ${validado.mes + '-01'}::date as inicio,
          (${validado.mes + '-01'}::date + interval '1 month')::date as fim,
          ${fuso}::text as fuso
      ), movimentos as (
        select l.id, 'avulso'::text as origem, l.tipo, l.categoria_id as "categoriaId", c.nome as "categoriaNome",
          l.descricao, l.valor_centavos as "valorCentavos", to_char(l.data, 'YYYY-MM-DD') as data
        from public.lancamentos l
        join public.categorias c on c.espaco_id = l.espaco_id and c.id = l.categoria_id
        cross join limites d
        where l.espaco_id = ${contexto.espacoId}::uuid and l.data >= d.inicio and l.data < d.fim
        union all
        select r.id, 'recebimento', 'receita', c.id, coalesce(c.nome, 'Recebimentos avulsos'), null, r.valor_centavos,
          to_char(r.recebido_em at time zone d.fuso, 'YYYY-MM-DD')
        from public.recebimentos r
        left join public.categorias c on c.espaco_id = r.espaco_id and c.chave_pacote = 'mensalidades'
          and exists (select 1 from public.cobranca_itens ci where ci.espaco_id = r.espaco_id and ci.cobranca_id = r.cobranca_id and ci.tipo in ('regular', 'parcela'))
        cross join limites d
        where r.espaco_id = ${contexto.espacoId}::uuid and r.desfeito_em is null
          and r.recebido_em >= (d.inicio::timestamp at time zone d.fuso)
          and r.recebido_em < (d.fim::timestamp at time zone d.fuso)
      ) select * from movimentos order by data desc, id desc, origem limit 101 offset ${validado.pagina * 100}
    `)
    return { movimentos: resultado.rows.slice(0, 100), proximaPagina: resultado.rows.length > 100 ? pagina + 1 : null }
  })
}

export async function obterHojeLancamentos(executar: ExecutorTransacaoDinheiro, contexto: ContextoSessao, agora: Date) {
  return executar(contexto, async (tx) => {
    const { fuso } = await lerConfiguracaoEspacoNoBanco(tx, contexto.espacoId)
    return obterDiaIsoNoFuso(agora, fuso)
  })
}

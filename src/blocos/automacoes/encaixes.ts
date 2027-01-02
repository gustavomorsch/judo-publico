import { and, eq, sql } from 'drizzle-orm'
import type { Encaixe } from '../../encaixes/tipos.ts'
import { tituloAprovacoes } from '../../lib/aprovacoes.ts'
import { falhasAbertas } from './registro.ts'
import { execucoes, receitas } from './esquema.ts'

export const encaixeAprovacoes: Encaixe = {
  id: 'automacoes.aprovacoes', tela: 'hoje', bloco: 'nucleo', prioridade: 12, papelMinimo: 'dono',
  async carregar(ctx) {
    const [linha] = await ctx.tx.select({ total: sql<number>`count(*)::integer` }).from(execucoes)
      .innerJoin(receitas, and(eq(receitas.espacoId, execucoes.espacoId), eq(receitas.id, execucoes.receitaId)))
      .where(and(eq(execucoes.espacoId, ctx.espacoId), eq(execucoes.situacao, 'aguardando_aprovacao'), eq(receitas.ligada, true), sql`${execucoes.criadoEm} >= ${receitas.ligadaEm}`,
        sql`${execucoes.aguardandoDesde} > clock_timestamp() - interval '48 hours'`))
    if (!linha?.total) return []
    return [{ id: 'automacoes.aprovacoes', encaixeId: 'automacoes.aprovacoes', bloco: 'nucleo', prioridade: 12,
      titulo: tituloAprovacoes(linha.total), conteudo: { tipo: 'texto', mensagem: 'Confira as prévias para preparar as mensagens na fila de envio assistido.' },
      acao: { rotulo: 'Aprovar', destino: '/aprovar' } }]
  },
}
export const encaixeFalhas: Encaixe = {
  id: 'automacoes.falhas', tela: 'hoje', bloco: 'nucleo', prioridade: 11, papelMinimo: 'dono',
  async carregar(ctx) {
    if (ctx.papel === 'equipe') return []
    const { rows } = await ctx.tx.execute<{ total: number }>(sql`
      select count(*)::int as total from (${falhasAbertas(ctx.permiteTeste === true)}) f
      where momento >= ((${ctx.dataHoje}::date - 29)::timestamp at time zone ${ctx.fuso})
        and momento < ((${ctx.dataHoje}::date + 1)::timestamp at time zone ${ctx.fuso})`)
    const total = rows[0]?.total
    if (!total) return []
    return [{ id: 'automacoes.falhas', encaixeId: 'automacoes.falhas', bloco: 'nucleo', prioridade: 11,
      titulo: total === 1 ? '1 automação falhou' : `${total.toLocaleString('pt-BR')} automações falharam`,
      conteudo: { tipo: 'texto', mensagem: 'Confira o que aconteceu nos últimos 30 dias.' },
      acao: { rotulo: 'Ver falhas', destino: '/configuracoes/automacoes/registro?falhas=abertas' } }]
  },
}
export const ENCAIXES_AUTOMACOES: readonly Encaixe[] = [encaixeAprovacoes, encaixeFalhas]

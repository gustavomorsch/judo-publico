import { and, eq, sql } from 'drizzle-orm'
import type { Encaixe } from '../../encaixes/tipos.ts'
import { tituloAprovacoes } from '../../lib/aprovacoes.ts'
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
export const ENCAIXES_AUTOMACOES: readonly Encaixe[] = [encaixeAprovacoes]

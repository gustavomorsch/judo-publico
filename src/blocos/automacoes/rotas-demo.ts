import { and, desc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { exigirPapel, registrarEvento } from '../nucleo/index.ts'
import { execucoes, MODOS_RECEITA, receitas } from './esquema.ts'
import { definirReceitaNoBanco } from './receitas.ts'
import type { ExecutorTransacaoAutomacoesComEnv, VariaveisRotasAutomacoes } from './rotas.ts'

export const TIPO_EVENTO_TESTE_AUTOMACOES = 'automacoes.evento_teste'

const esquemaReceita = z.object({ ligada: z.boolean(), modo: z.enum(MODOS_RECEITA).default('automatico') }).strict()
const esquemaEventoTeste = z.object({ pessoaId: z.uuid(), elegivel: z.boolean().default(true) }).strict()

// Demonstração da AUT.2, só em desenvolvimento e teste: liga a receita de teste, gera o evento e mostra o registro.
// A rodada do agendador é disparada pela rota que já existe em /api/admin/agendador/disparar.
export function criarRotasDemoAutomacoes(dependencias: {
  executarTransacao: ExecutorTransacaoAutomacoesComEnv
  chaveReceita: string
}) {
  const rotas = new Hono<{ Bindings: Bindings; Variables: VariaveisRotasAutomacoes }>()
  const { chaveReceita } = dependencias

  rotas.onError((erro, c) => {
    const contexto = c.get('contexto')
    const codigo = extrairCodigoErroBanco(erro)
    // Pessoa inexistente ou de outro espaço: a chave estrangeira composta recusa sem revelar qual dos dois.
    if (codigo === '23503') {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Pessoa não encontrada neste espaço.' } }, 404)
    }
    console.error(JSON.stringify({
      rota: '/api/demo/automacoes', espacoId: contexto?.espacoId, usuarioId: contexto?.usuarioId, codigo,
    }))
    return c.json({ error: { code: 'INTERNAL', message: 'Não foi possível usar a demonstração agora.' } }, 500)
  })

  rotas.post('/receita', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const corpo = esquemaReceita.safeParse(await c.req.json().catch(() => null))
    if (!corpo.success) {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Informe se a receita fica ligada.' } }, 400)
    }
    const contexto = c.get('contexto')
    const receita = await dependencias.executarTransacao(c.env, contexto, (tx) =>
      definirReceitaNoBanco(tx, contexto, { chave: chaveReceita, ...corpo.data }))
    return c.json({ receita: { id: receita.id, chave: receita.chave, ligada: receita.ligada, modo: receita.modo } })
  })

  rotas.post('/evento', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const corpo = esquemaEventoTeste.safeParse(await c.req.json().catch(() => null))
    if (!corpo.success) {
      return c.json({ error: { code: 'VALIDATION_FAILED', message: 'Informe a pessoa do evento de teste.' } }, 400)
    }
    const contexto = c.get('contexto')
    const { pessoaId, elegivel } = corpo.data
    const evento = await dependencias.executarTransacao(c.env, contexto, (tx) => registrarEvento(tx, contexto, {
      tipo: TIPO_EVENTO_TESTE_AUTOMACOES, pessoaId, alvoTipo: 'pessoa', alvoId: pessoaId, dados: { elegivel },
    }))
    return c.json({ eventoId: evento.id }, 201)
  })

  rotas.get('/execucoes', exigirPapel('dono'), async (c) => {
    c.header('Cache-Control', 'no-store')
    const contexto = c.get('contexto')
    const lista = await dependencias.executarTransacao(c.env, contexto, (tx) => tx
      .select({
        id: execucoes.id,
        gatilhoId: execucoes.gatilhoId,
        situacao: execucoes.situacao,
        resultado: execucoes.resultado,
        executarEm: execucoes.executarEm,
        concluidaEm: execucoes.concluidaEm,
      })
      .from(execucoes)
      .innerJoin(receitas, and(eq(receitas.espacoId, execucoes.espacoId), eq(receitas.id, execucoes.receitaId)))
      .where(and(eq(execucoes.espacoId, contexto.espacoId), eq(receitas.chave, chaveReceita)))
      .orderBy(desc(execucoes.criadoEm), desc(execucoes.id))
      .limit(20))
    return c.json({ execucoes: lista })
  })

  return rotas
}

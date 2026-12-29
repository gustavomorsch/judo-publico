import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { PAGINA_RESPONSAVEL_CENARIOS } from '../../tests/fixtures/pagina-responsavel.pior-caso.ts'
import { criarApp } from './app.ts'
import type { TransacaoNodePg } from './transacao.ts'

it('COM.10: processamento HTTP, hash, sanitização e JSON de 12 dependentes cabem em 10 ms de CPU por pedido, sem tempo do banco', async () => {
  const dialect = new PgDialect()
  const tx = { execute: async (query: SQL) => {
    const texto = dialect.sqlToQuery(query).sql
    if (texto.includes('privado.resolver_link')) return { rows: [{ espaco_id: crypto.randomUUID(), pessoa_id: crypto.randomUUID(), finalidade: 'pagina_responsavel', alvo_id: null }] }
    if (texto.includes('privado.pagina_responsavel')) return { rows: [{ conteudo: PAGINA_RESPONSAVEL_CENARIOS.muitos }] }
    return { rows: [] }
  } } as unknown as TransacaoNodePg
  // Somente a fronteira do banco é substituída: o trabalho do Worker roda de verdade.
  const app = criarApp({ executarTransacaoPublicaSemLink: (_env, fn) => fn(tx) })
  const token = crypto.randomUUID()
  async function pedir() {
    const res = await app.request('/api/publico/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) }, { AMBIENTE: 'teste', LIMITE_LINK_PUBLICO: { limit: async () => ({ success: true }) } })
    expect(res.status).toBe(200)
    const corpo = await res.json() as { paginaResponsavel: { criancas: unknown[] } }
    expect(corpo.paginaResponsavel.criancas).toHaveLength(12)
  }
  for (let i = 0; i < 5; i++) await pedir()
  const inicio = process.cpuUsage()
  for (let i = 0; i < 30; i++) await pedir()
  const cpu = process.cpuUsage(inicio)
  const mediaMs = (cpu.user + cpu.system) / 1000 / 30
  expect(mediaMs).toBeLessThan(10)
  console.info(JSON.stringify({ com10CpuMediaMs: Number(mediaMs.toFixed(3)), pedidos: 30, dependentes: 12, bancoExcluido: true }))
})

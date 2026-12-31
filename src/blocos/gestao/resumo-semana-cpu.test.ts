import type { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco } from '../../../tests/banco/preparar.ts'
import { criarGrupo, criarPessoas, lancarAula } from '../../../tests/fixtures/painel-clientes.ts'
import { INDICADORES_PRODUCAO } from '../../indicadores/index.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'
import { mensagens } from '../comunicacao/index.ts'
import { gerarId } from '../nucleo/index.ts'
import { metas, obterResumoSemana } from './index.ts'

const SEGUNDA = new Date('2026-11-16T10:00:00.000Z')

it('GES.6: montar o resumo de uma escola com 400 pessoas cabe em 10 ms de CPU, sem o tempo do banco', async () => {
  const banco = await prepararBanco()
  try {
    await semearEspacosDemo(banco.db, { agora: SEGUNDA })
    const grupo = await criarGrupo(banco, { nome: 'Grande', capacidade: 500 })
    const ids = await criarPessoas(banco, Array.from({ length: 400 }, (_, n) => ({
      nome: `Pessoa ${n}`,
      vinculos: [{ grupo, de: n < 40 ? '2026-11-10' : '2026-03-02' }],
    })))
    for (const dia of ['2026-11-09', '2026-11-11', '2026-11-13']) {
      await lancarAula(banco, grupo, dia, ids.map((id, n) => [id, n % 5 ? 'presente' : 'falta'] as const))
    }
    await banco.db.insert(mensagens).values(ids.map((pessoaId) => ({
      id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId, telefone: '+5521999990020', modeloChave: 'lembrete_antes',
      textoFinal: 'Teste.', origemBloco: 'dinheiro', chaveIdempotencia: gerarId(), situacao: 'enviada' as const,
      enviadaEm: new Date('2026-11-11T15:00:00Z'),
    })))
    await banco.db.update(metas).set({ criadoEm: new Date('2026-11-01T12:00:00Z') }).where(eq(metas.espacoId, DEMO_IDS.espacoA))

    // Só a fronteira do banco é trocada: a primeira volta grava as respostas e as outras as repetem.
    const respostas = new Map<string, unknown>()
    const gravador = {
      async query(texto: string, valores: unknown[], opcoes: { rowMode?: string }) {
        const chave = `${texto}|${JSON.stringify(valores)}|${opcoes?.rowMode}`
        if (!respostas.has(chave)) respostas.set(chave, await banco.pglite.query(texto, valores as never[], opcoes as never))
        return respostas.get(chave)
      },
      transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(gravador),
    }
    const db = drizzle(gravador as unknown as PGlite)
    const montar = async () => {
      const resultado = await obterResumoSemana(
        (_contexto, fn) => db.transaction((tx) => fn(tx as unknown as TransacaoNodePg)),
        { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' },
        '2026-S46',
        { indicadores: INDICADORES_PRODUCAO, agora: () => SEGUNDA },
      )
      if (!resultado.ok) throw new Error(resultado.message)
      return JSON.stringify(resultado.dados)
    }
    // Savepoint precisa de uma transação aberta na volta de gravação.
    await banco.pglite.exec('begin')
    const primeira = await montar()
    await banco.pglite.exec('rollback')
    const consultas = respostas.size
    expect(primeira).toContain('"tipo":"lembretes","total":4')
    for (let i = 0; i < 5; i++) await montar()

    const inicio = process.cpuUsage()
    for (let i = 0; i < 30; i++) expect(await montar()).toBe(primeira)
    const cpu = process.cpuUsage(inicio)
    const mediaMs = (cpu.user + cpu.system) / 1000 / 30
    console.info(JSON.stringify({ ges6CpuMediaMs: Number(mediaMs.toFixed(3)), consultas, pedidos: 30, bancoExcluido: true }))
    expect(mediaMs).toBeLessThan(10)
  } finally {
    await banco.fechar()
  }
}, 30_000)

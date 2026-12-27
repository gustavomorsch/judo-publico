import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, type ContextoSessao } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'
let banco: BancoTeste
beforeEach(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db) })
afterEach(async () => { await banco.fechar() })
const salvar = (ctx: ContextoSessao) => comTransacaoNoBanco(banco.db, ctx, (tx) => tx.execute(sql`select privado.salvar_regras_mensagens(1200::smallint,480::smallint,4::smallint)`))
it('função SQL exige dono mesmo chamada diretamente; quatro usuários preservam espaço ativo', async () => {
  await salvar(CENARIO_DEMO.donoA)
  for (const ctx of [CENARIO_DEMO.equipeA, CENARIO_DEMO.membroAmbosAtivoA, CENARIO_DEMO.membroAmbosAtivoB]) {
    let erro: unknown
    try { await salvar(ctx) } catch (e) { erro = e }
    expect(extrairCodigoErroBanco(erro)).toBe('42501')
  }
  await salvar(CENARIO_DEMO.donoB)
  for (const ctx of [CENARIO_DEMO.donoA, CENARIO_DEMO.donoB, CENARIO_DEMO.membroAmbosAtivoB]) {
    const lidas = await comTransacaoNoBanco(banco.db, ctx, (tx) => tx.execute<{ id: string; limite: number }>(sql`select id, limite_semanal_mensagens limite from public.espacos`))
    expect(lidas.rows).toEqual([{ id: ctx.espacoId, limite: 4 }])
  }
})
it('sistema não altera preferências e não ganha SELECT nos aceites; função não cruza espaços', async () => {
  const leitura = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, (tx) => tx.execute(sql`select privado.tem_aceite_mensagens(${DEMO_IDS.carlaA}::uuid) tem, has_table_privilege('app_sistema','public.aceites','SELECT') acesso`))
  expect(leitura.rows).toEqual([{ tem: false, acesso: false }])
  let erro: unknown
  try { await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => tx.execute(sql`select privado.salvar_regras_mensagens(1200::smallint,480::smallint,4::smallint)`)) } catch (e) { erro = e }
  expect(extrairCodigoErroBanco(erro)).toBe('42501')
})

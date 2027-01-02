import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { comTransacaoNoBanco } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'

describe('AUT.6: leitura e reprocessamento sob RLS', () => {
  let banco: BancoTeste
  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { falhasAutomacoes: true })
  }, 60_000)
  afterAll(() => banco.fechar())

  it('a tabela interna, o resumo entre espaços e as funções de usuário têm permissões distintas', async () => {
    const { rows } = await banco.db.execute(sql`
      select papel, has_function_privilege(papel, 'privado.reprocessar_automacao(uuid,text)', 'EXECUTE') as reprocessa,
        has_function_privilege(papel, 'privado.falhas_espaco()', 'EXECUTE') as consulta,
        has_function_privilege(papel, 'privado.falhas_envio_sistema()', 'EXECUTE') as agrega,
        has_table_privilege(papel, 'privado.falhas_receitas', 'SELECT') as le_direto
      from (values ('app_usuario'),('app_auth'),('app_sistema'),('app_publico')) roles(papel)`)
    for (const linha of rows) {
      expect(linha).toMatchObject({ reprocessa: linha.papel === 'app_usuario', consulta: linha.papel === 'app_usuario',
        agrega: linha.papel === 'app_sistema', le_direto: false })
    }
    const apropriar = await banco.db.execute(sql`
      select has_table_privilege('app_usuario', 'public.tarefas', 'UPDATE') as tarefas,
        has_table_privilege('app_usuario', 'public.execucoes', 'UPDATE') as execucoes`)
    expect(apropriar.rows).toEqual([{ tarefas: false, execucoes: false }])
  })

  it('as duas sessões do mesmo membro só consultam a escola ativa e a equipe não lê as falhas', async () => {
    for (const [ctx, total] of [[CENARIO_DEMO.donoA, 2], [CENARIO_DEMO.equipeA, 0],
      [CENARIO_DEMO.donoB, 0], [CENARIO_DEMO.membroAmbosAtivoA, 2], [CENARIO_DEMO.membroAmbosAtivoB, 0]] as const) {
      // A 0113 permite a confirmação assistida. A 0149 restringe o UPDATE da API.
      const escrita = await comTransacaoNoBanco(banco.db, ctx, (tx) => tx.execute(sql`
        update public.mensagens set situacao = 'na_fila', tentativa_em = null, falha_codigo = null
        where espaco_id = ${CENARIO_DEMO.donoA.espacoId}::uuid and canal = 'api' returning id`))
      expect(escrita.rows).toHaveLength(0)
      const consulta = await comTransacaoNoBanco(banco.db, ctx, (tx) => tx.execute(sql`select espaco_id from privado.falhas_espaco()`))
      expect(consulta.rows).toHaveLength(total)
      for (const item of consulta.rows) expect(item.espaco_id).toBe(ctx.espacoId)
    }
  })
})

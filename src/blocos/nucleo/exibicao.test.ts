import { afterEach, expect, it } from 'vitest'
import { prepararBanco } from '../../../tests/banco/preparar.ts'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { comTransacaoNoBanco, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { lerExibicaoEspacoNoBanco } from './exibicao.ts'

let banco: Awaited<ReturnType<typeof prepararBanco>> | undefined
afterEach(async () => { await banco?.fechar(); banco = undefined })

it('exibe só nomes e fuso do espaço autenticado, inclusive com IDs de autores de outro espaço', async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  const contexto = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' } as const
  const exibicao = await comTransacaoNoBanco(banco.db, contexto, (tx) => lerExibicaoEspacoNoBanco(tx as unknown as TransacaoNodePg, contexto.espacoId, [DEMO_IDS.equipeA, DEMO_IDS.equipeA, DEMO_IDS.donoB]))
  expect(exibicao.fuso).toBe('America/Sao_Paulo')
  expect([...exibicao.nomes]).toEqual([[DEMO_IDS.equipeA, 'Rodolfo']])
  const vazio = await comTransacaoNoBanco(banco.db, contexto, (tx) => lerExibicaoEspacoNoBanco(tx as unknown as TransacaoNodePg, contexto.espacoId, []))
  expect([...vazio.nomes]).toEqual([])
  await expect(comTransacaoNoBanco(banco.db, contexto, (tx) => lerExibicaoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoB, [DEMO_IDS.donoB]))).rejects.toThrow('CONTEXTO_INVALIDO')
})

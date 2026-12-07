import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { ENCAIXES_DOCUMENTOS, gerarLinkAceite, listarFamiliasPendentes } from '../../src/blocos/documentos/index.ts'
import { executarEncaixesHoje } from '../../src/encaixes/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'

const AGORA = new Date('2026-12-02T15:00:00.000Z')

// Os quatro usuários obrigatórios do AGENTS.md: dono A, equipe A, dono B e membro dos dois espaços.
const DONO_A: ContextoSessao = { espacoId: DEMO_IDS.espacoA, usuarioId: DEMO_IDS.donoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { espacoId: DEMO_IDS.espacoA, usuarioId: DEMO_IDS.equipeA, papel: 'equipe' }
const DONO_B: ContextoSessao = { espacoId: DEMO_IDS.espacoB, usuarioId: DEMO_IDS.donoB, papel: 'dono' }
const MEMBRO_AMBOS_EM_A: ContextoSessao = { espacoId: DEMO_IDS.espacoA, usuarioId: DEMO_IDS.membroAmbos, papel: 'rahz' }
const MEMBRO_AMBOS_EM_B: ContextoSessao = { espacoId: DEMO_IDS.espacoB, usuarioId: DEMO_IDS.membroAmbos, papel: 'rahz' }

describe('isolamento de pendências de aceite e geração de link (DOC.3)', () => {
  let banco: BancoTeste | undefined
  afterEach(async () => {
    await banco?.fechar()
    banco = undefined
  })

  it('quatro usuários: espaço B e membro dos dois espaços com B ativo não veem nem geram link para famílias do espaço A; equipe não gera link (42501) nem recebe cartão', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA })

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    // 1. Dono A e membroAmbos em A veem as 2 famílias pendentes de A (Carla e Clara).
    const pendA = await listarFamiliasPendentes(executar, DONO_A, { agora: AGORA })
    expect(pendA.ok && pendA.dados.familias.map((f) => f.responsavel?.id)).toEqual([DEMO_IDS.carlaA, DEMO_IDS.maeA])

    const pendAmbosA = await listarFamiliasPendentes(executar, MEMBRO_AMBOS_EM_A, { agora: AGORA })
    expect(pendAmbosA.ok && pendAmbosA.dados.familias.map((f) => f.responsavel?.id)).toEqual([
      DEMO_IDS.carlaA,
      DEMO_IDS.maeA,
    ])

    // 2. Dono B e membroAmbos com B ativo veem 0 pendências (Sofia já aceitou) e nada de A.
    for (const ctxB of [DONO_B, MEMBRO_AMBOS_EM_B]) {
      const pendB = await listarFamiliasPendentes(executar, ctxB, { agora: AGORA })
      expect(pendB.ok && pendB.dados.familias).toEqual([])
      expect(JSON.stringify(pendB)).not.toContain('Carla')
      expect(JSON.stringify(pendB)).not.toContain('Ana')

      // Tentativa de gerar link para criança do espaço A estando no espaço B falha com 404.
      const linkCruzado = await gerarLinkAceite(
        executar,
        ctxB,
        { criancaId: DEMO_IDS.anaA },
        { origem: 'https://escola.example', agora: AGORA },
      )
      expect(linkCruzado.ok).toBe(false)
      if (!linkCruzado.ok) expect(linkCruzado.status).toBe(404)
    }

    // 3. Equipe A não consegue gravar link de aceite no banco (RLS de links_acesso -> 42501), mesmo forjando papel no contexto.
    const codigoErroEquipe = await gerarLinkAceite(
      executar,
      { ...EQUIPE_A, papel: 'dono' },
      { criancaId: DEMO_IDS.filhoA2 },
      { origem: 'https://escola.example', agora: AGORA },
    )
      .then(() => 'gravou')
      .catch((erro: unknown) => extrairCodigoErroBanco(erro))
    expect(codigoErroEquipe).toBe('42501')

    // 4. Encaixe no Hoje: dono A e membroAmbos em A veem o cartão; equipe A, dono B e membroAmbos em B não veem.
    const lerHoje = (ctx: ContextoSessao) =>
      comTransacaoLeituraNoBanco(banco!.db, ctx, (tx) =>
        executarEncaixesHoje({
          tx: tx as unknown as TransacaoNodePg,
          contexto: ctx,
          espaco: { id: ctx.espacoId, nome: 'Escola', pacoteId: 'artes-marciais', dicionario: {}, blocosLigados: ['nucleo', 'documentos'] },
          agora: AGORA,
          encaixes: ENCAIXES_DOCUMENTOS,
        }),
      )

    expect((await lerHoje(DONO_A)).cartoes).toHaveLength(1)
    expect((await lerHoje(MEMBRO_AMBOS_EM_A)).cartoes).toHaveLength(1)
    expect((await lerHoje(EQUIPE_A)).cartoes).toEqual([])
    expect((await lerHoje(DONO_B)).cartoes).toEqual([])
    expect((await lerHoje(MEMBRO_AMBOS_EM_B)).cartoes).toEqual([])
  })
})

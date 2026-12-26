import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import type { CampoParametroReceita } from '../../lib/receitas.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../pacotes/index.ts'
import { comTransacaoNoBanco, comTransacaoSistemaNoBanco, type TransacaoNodePg } from '../../servidor/transacao.ts'
import { prepararMensagemNoBanco } from '../comunicacao/index.ts'
import { espacos, ErroTarefaCodigo, tarefas } from '../nucleo/index.ts'
import { execucoes, receitas } from './esquema.ts'
import { ajustarReceitaPacoteNoBanco, listarReceitasPacoteNoBanco } from './receitas-pacote.ts'
import { definirReceitaNoBanco, despacharReceitasNoBanco, executarReceitaNoBanco, type DefinicaoReceita } from './receitas.ts'

const CUIDADO = PACOTE_ARTES_MARCIAIS.receitas.find((r) => r.chave === 'retencao.cuidado')!
const AGORA = new Date('2026-03-02T15:00:00Z')
const CENARIOS: Array<{ nome: string; campos: readonly CampoParametroReceita[]; esperados: Record<string, number>; revisar: boolean }> = [
  { nome: 'campo novo', campos: [...CUIDADO.campos, { chave: 'hora', rotulo: 'Horário', minimo: 0, maximo: 23, padrao: 9 }], esperados: { faltasSeguidas: 3, hora: 9 }, revisar: false },
  { nome: 'limite menor', campos: CUIDADO.campos.map((c) => ({ ...c, maximo: 2 })), esperados: { faltasSeguidas: 3 }, revisar: true },
  { nome: 'campo retirado', campos: [], esperados: {}, revisar: false },
]

describe('AUT.3: evolução dos campos depois do ajuste do dono', () => {
  let banco: BancoTeste
  beforeAll(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db) }, 60_000)
  afterAll(() => banco.fechar())
  const dono = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) => fn(tx as unknown as TransacaoNodePg))
  const sistema = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => fn(tx as unknown as TransacaoNodePg))
  const linhasSalvas = () => banco.db.select().from(receitas)
  const resolver = (campos: readonly CampoParametroReceita[]) => () => ({
    ...PACOTE_ARTES_MARCIAIS, receitas: PACOTE_ARTES_MARCIAIS.receitas.map((r) => r.chave === CUIDADO.chave ? { ...r, campos } : r),
  })
  beforeEach(async () => {
    await banco.db.execute(sql`truncate public.execucoes, public.receitas, public.tarefas`)
    await banco.db.update(espacos).set({ blocosLigados: [...PACOTE_ARTES_MARCIAIS.blocos] }).where(eq(espacos.id, DEMO_IDS.espacoA))
    expect(await dono((tx) => ajustarReceitaPacoteNoBanco(tx, CENARIO_DEMO.donoA, CUIDADO.chave, { ligada: false, modo: 'aprovacao', parametros: { faltasSeguidas: 3 } }))).toMatchObject({ ok: true })
  })

  function definicao(campos: readonly CampoParametroReceita[]) {
    const alvos = vi.fn(async () => [DEMO_IDS.maeA])
    const condicao = vi.fn(() => null)
    const acao = vi.fn<DefinicaoReceita['acao']>(async ({ tx, espacoId, execucaoId, gatilhoId, agora }) => {
      const resultado = await prepararMensagemNoBanco(tx, { espacoId }, {
        pessoaId: gatilhoId, modelo: 'boas_vindas', variaveis: {},
        origem: { bloco: 'automacoes', id: execucaoId }, chave: `aut3.evolucao:${execucaoId}`,
      }, { modo: 'sistema', agora: () => agora })
      if (!resultado.ok) throw new ErroTarefaCodigo(resultado.code)
      return { mensagemId: resultado.dados.mensagem.id }
    })
    const receita: DefinicaoReceita = { chave: CUIDADO.chave, camposParametros: campos, blocosNecessarios: CUIDADO.blocosNecessarios, gatilho: { tipo: 'horario', hora: 9, alvos }, condicao, acao }
    return { receita, alvos, condicao, acao }
  }
  async function ligar() {
    const linha = await dono((tx) => definirReceitaNoBanco(tx, CENARIO_DEMO.donoA, { chave: CUIDADO.chave, ligada: true, modo: 'automatico' }))
    await banco.db.update(receitas).set({ ligadaEm: new Date('2026-03-01T00:00:00Z') }).where(eq(receitas.id, linha.id))
  }

  it.each(CENARIOS)('$nome: lista preserva o valor e a linha salva, isolando revisão em uma receita', async ({ campos, esperados, revisar }) => {
    const antes = await linhasSalvas()
    for (let vez = 0; vez < 2; vez++) {
      const lista = await dono((tx) => listarReceitasPacoteNoBanco(tx, CENARIO_DEMO.donoA, resolver(campos)))
      if (!lista.ok) throw new Error('Lista recusada')
      expect(lista.dados.receitas).toHaveLength(8)
      const cuidado = lista.dados.receitas.find((r) => r.chave === CUIDADO.chave)!
      expect(cuidado.parametros).toEqual(esperados)
      if (revisar) expect(cuidado).toMatchObject({ revisaoParametros: { faltasSeguidas: expect.any(String) } })
      else expect(cuidado).not.toHaveProperty('revisaoParametros')
      expect(lista.dados.receitas.filter((r) => r.chave !== CUIDADO.chave).every((r) => !('revisaoParametros' in r))).toBe(true)
    }
    expect(await linhasSalvas()).toEqual(antes)
  })

  it.each(CENARIOS)('$nome: despacho usa os campos atuais sem regravar os parâmetros', async ({ campos, esperados, revisar }) => {
    await ligar()
    const { receita, alvos } = definicao(campos)
    expect(await sistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, [receita], AGORA))).toEqual({ criadas: revisar ? 0 : 1 })
    if (revisar) {
      expect(alvos).not.toHaveBeenCalled()
      expect(await banco.db.select().from(tarefas).where(eq(tarefas.tipo, 'automacoes.despachar_receitas')))
        .toMatchObject([{ dados: { receita: CUIDADO.chave, motivo: 'PARAMETROS_RECEITA_INVALIDOS' } }])
    } else expect(alvos).toHaveBeenCalledWith(expect.objectContaining({ parametros: esperados }))
    expect((await linhasSalvas())[0]?.parametros).toEqual({ faltasSeguidas: 3 })
  })

  it.each(CENARIOS)('$nome: execução relê o ajuste salvo e mantém a validação dos valores atuais', async ({ campos, esperados, revisar }) => {
    await ligar()
    await sistema((tx) => despacharReceitasNoBanco(tx, DEMO_IDS.espacoA, [definicao(CUIDADO.campos).receita], AGORA))
    const [execucao] = await banco.db.select().from(execucoes)
    const { receita, condicao, acao } = definicao(campos)
    const rodar = () => sistema((tx) => executarReceitaNoBanco(tx, DEMO_IDS.espacoA, execucao!.id, [receita], AGORA))
    if (revisar) {
      await expect(rodar()).rejects.toThrow('PARAMETROS_RECEITA_INVALIDOS')
      expect(condicao).not.toHaveBeenCalled(); expect(acao).not.toHaveBeenCalled()
      expect((await banco.db.select().from(execucoes))[0]?.situacao).toBe('agendada')
    } else {
      await rodar()
      expect(condicao).toHaveBeenCalledWith(expect.objectContaining({ parametros: esperados }))
      expect(acao).toHaveBeenCalledWith(expect.objectContaining({ parametros: esperados }))
      expect((await banco.db.select().from(execucoes))[0]).toMatchObject({ situacao: 'executada', resultado: { mensagemId: expect.any(String) } })
    }
    expect((await linhasSalvas())[0]?.parametros).toEqual({ faltasSeguidas: 3 })
  })

  it('PATCH mantém exigência de campos atuais e recusa campos retirados sem alterar o ajuste', async () => {
    const antes = await linhasSalvas()
    for (const [campos, parametros] of [[CENARIOS[0]!.campos, { faltasSeguidas: 3 }], [[], { faltasSeguidas: 3 }]] as const) {
      const resultado = await dono((tx) => ajustarReceitaPacoteNoBanco(tx, CENARIO_DEMO.donoA, CUIDADO.chave, { ligada: false, modo: 'aprovacao', parametros }, resolver(campos)))
      expect(resultado).toMatchObject({ ok: false, status: 400 })
    }
    expect(await linhasSalvas()).toEqual(antes)
  })
  it('dono corrige valor fora do limite novo sem normalização silenciosa na leitura', async () => {
    const campos = CENARIOS[1]!.campos
    const resolverAtual = resolver(campos)
    expect(await dono((tx) => ajustarReceitaPacoteNoBanco(tx, CENARIO_DEMO.donoA, CUIDADO.chave, { ligada: false, modo: 'aprovacao', parametros: { faltasSeguidas: 3 } }, resolverAtual)))
      .toMatchObject({ ok: false, status: 400 })
    expect((await linhasSalvas())[0]?.parametros).toEqual({ faltasSeguidas: 3 })
    expect(await dono((tx) => ajustarReceitaPacoteNoBanco(tx, CENARIO_DEMO.donoA, CUIDADO.chave, { ligada: false, modo: 'aprovacao', parametros: { faltasSeguidas: 2 } }, resolverAtual)))
      .toMatchObject({ ok: true })
    const lista = await dono((tx) => listarReceitasPacoteNoBanco(tx, CENARIO_DEMO.donoA, resolverAtual))
    if (!lista.ok) throw new Error('Lista recusada')
    const cuidado = lista.dados.receitas.find((r) => r.chave === CUIDADO.chave)!
    expect(cuidado.parametros).toEqual({ faltasSeguidas: 2 })
    expect(cuidado).not.toHaveProperty('revisaoParametros')
  })

  it('desligar preserva modo automático já salvo sem permitir escolhê-lo numa receita nova', async () => {
    await ligar()
    const corpo = { ligada: false, modo: 'automatico', parametros: { faltasSeguidas: 3 } }
    for (let vez = 0; vez < 2; vez++) {
      expect(await dono((tx) => ajustarReceitaPacoteNoBanco(tx, CENARIO_DEMO.donoA, CUIDADO.chave, corpo))).toMatchObject({ ok: true })
      expect((await linhasSalvas())[0]).toMatchObject({ ligada: false, modo: 'automatico', parametros: { faltasSeguidas: 3 } })
    }
    expect(await dono((tx) => ajustarReceitaPacoteNoBanco(tx, CENARIO_DEMO.donoA, 'comunicacao.aniversario', { ligada: false, modo: 'automatico', parametros: { hora: 9 } })))
      .toMatchObject({ ok: false, status: 409 })
  })

})

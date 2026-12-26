import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { textoMotivoExecucao, textoSituacaoExecucao } from '../../lib/registro-automacoes.ts'
import { apagarTitular } from '../../servidor/dados-titular.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import * as comunicacao from '../comunicacao/index.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import * as cadastro from '../pessoas/index.ts'
import { execucoes, receitas, type Execucao } from './esquema.ts'
import { listarRegistroNoBanco, resumoDoPeriodo } from './registro.ts'
import { criarRotasRegistroAutomacoes } from './rotas-registro.ts'

const periodo = { inicio: '2026-12-14', fim: '2026-12-20' }
const momento = new Date('2026-12-20T13:00:00Z')
const dono = CENARIO_DEMO.donoA

describe('AUT.5: registro e resumo das execuções armazenadas', () => {
  let banco: BancoTeste
  beforeAll(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db, { agora: momento }) }, 60_000)
  afterAll(() => banco.fechar())
  beforeEach(async () => {
    await banco.db.execute(sql`truncate public.execucoes`)
    await banco.db.update(espacos).set({ fuso: 'America/Sao_Paulo', dicionario: {} }).where(eq(espacos.id, dono.espacoId))
  })
  const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
  const registro = (entrada: Record<string, unknown> = periodo, ambiente = 'producao') =>
    executar(dono, (tx) => listarRegistroNoBanco(tx, dono, entrada, { ambiente, agora: momento }))
  const resumo = () => resumoDoPeriodo(executar, dono, periodo)
  async function adicionar(ajustes: Partial<Execucao> = {}) {
    const [linha] = await banco.db.insert(execucoes).values({
      espacoId: dono.espacoId, receitaId: DEMO_IDS.receitaCuidadoA, gatilhoTipo: 'horario',
      gatilhoId: gerarId(), chaveIdempotencia: gerarId(), situacao: 'executada',
      executarEm: momento, concluidaEm: momento, criadoEm: momento, ...ajustes,
    }).returning()
    return linha!
  }
  function app(contexto = dono, falhar = false) {
    const hono = new Hono<{ Variables: { contexto: ContextoSessao } }>()
    hono.use('*', async (c, next) => { c.set('contexto', contexto); await next() })
    hono.route('/', criarRotasRegistroAutomacoes({
      executarTransacao: (_env, ctx, fn) => {
        if (falhar) throw new Error('teste-registro-'.padEnd(40, '0'))
        return executar(ctx, fn)
      }, agora: () => momento,
    }))
    return hono
  }

  it('CA1: receita, destinatário, data e resultado real; envio assistido é a confirmação do dono', async () => {
    await adicionar({ resultado: { mensagemId: DEMO_IDS.mensagemEnviadaA1 } })
    await adicionar({ resultado: { mensagemId: DEMO_IDS.mensagemPreparadaA1 } })
    const resposta = await registro()
    expect(resposta).toMatchObject({ ok: true, dados: { fuso: 'America/Sao_Paulo', execucoes: expect.arrayContaining([
      expect.objectContaining({ receita: 'Cuidado depois de faltas', destinatario: 'Clara Exemplo', data: momento.toISOString(), resultado: 'Mensagem enviada, conforme confirmação do dono' }),
      expect.objectContaining({ destinatario: 'Carla Souza', resultado: 'Mensagem preparada' }),
    ]) } })
    expect(JSON.stringify(resposta)).not.toContain('respondida')
    expect(JSON.stringify(resposta)).not.toContain('telefone')
    expect(JSON.stringify(resposta)).not.toContain('textoFinal')
  })

  it('usa as duas portas públicas uma vez para a página, sem consulta por linha', async () => {
    for (let i = 0; i < 20; i++) await adicionar({ resultado: { mensagemId: DEMO_IDS.mensagemEnviadaA1 } })
    const mensagem = vi.spyOn(comunicacao, 'listarMensagensDoRegistroNoBanco')
    const nomes = vi.spyOn(cadastro, 'listarNomesPessoasNoBanco')
    try {
      const resposta = await registro()
      expect(resposta.ok && resposta.dados.execucoes).toHaveLength(20)
      expect(mensagem).toHaveBeenCalledTimes(1)
      expect(nomes).toHaveBeenCalledTimes(1)
      expect(nomes.mock.calls[0]?.[2]).toHaveLength(20)
    } finally { mensagem.mockRestore(); nomes.mockRestore() }
  })

  it('CA2: filtra receita e semana usando as duas bordas no fuso do espaço', async () => {
    const [outra] = await banco.db.insert(receitas).values({ espacoId: dono.espacoId, chave: 'dinheiro.lembrete_antes' })
      .onConflictDoUpdate({ target: [receitas.espacoId, receitas.chave], set: { ligada: false } }).returning()
    await adicionar({ concluidaEm: new Date('2026-12-14T02:59:59Z') })
    const inicio = await adicionar({ concluidaEm: new Date('2026-12-14T03:00:00Z') })
    const fim = await adicionar({ concluidaEm: new Date('2026-12-21T02:59:59Z') })
    await adicionar({ concluidaEm: new Date('2026-12-21T03:00:00Z') })
    await adicionar({ receitaId: outra!.id })
    const resposta = await registro({ ...periodo, receita: 'retencao.cuidado' })
    expect(resposta.ok && resposta.dados.execucoes.map((item) => item.id)).toEqual([fim.id, inicio.id])
    const dia = { inicio: '2026-12-14', fim: '2026-12-14' }
    expect(await resumoDoPeriodo(executar, dono, dia)).toMatchObject({ ok: true, dados: { realizadas: 1 } })
    await banco.db.update(espacos).set({ fuso: 'America/Manaus' }).where(eq(espacos.id, dono.espacoId))
    const manaus = await registro({ ...periodo, receita: 'retencao.cuidado' })
    expect(manaus.ok && manaus.dados.execucoes).toHaveLength(2)
    expect(manaus.ok && manaus.dados.execucoes.some((item) => item.id === inicio.id)).toBe(false)
    expect(await resumoDoPeriodo(executar, dono, dia)).toMatchObject({ ok: true, dados: { fuso: 'America/Manaus', realizadas: 0 } })
  })

  it('usa o dicionário do espaço para o nome da receita e dos filtros', async () => {
    const termo = 'teste-registro'
    await banco.db.update(espacos).set({ dicionario: { compromisso: { singular: termo, plural: `${termo}s`, genero: 'm' } } }).where(eq(espacos.id, dono.espacoId))
    const [receita] = await banco.db.insert(receitas).values({ espacoId: dono.espacoId, chave: 'agenda.compromisso_cancelado' }).returning()
    await adicionar({ receitaId: receita!.id })
    const resposta = await registro()
    expect(resposta.ok && resposta.dados.execucoes[0]?.receita).toBe(`Cancelamento de ${termo}`)
    expect(resposta.ok && resposta.dados.receitas.find((item) => item.chave === receita!.chave)?.nome).toBe(`Cancelamento de ${termo}`)
  })

  it('CA3: agrega no banco por tipo, sem dados pessoais; só executada soma como realizada', async () => {
    await adicionar({ resultado: { pessoaId: DEMO_IDS.maeA } })
    await adicionar()
    const [outra] = await banco.db.select().from(receitas).where(eq(receitas.chave, 'dinheiro.lembrete_antes'))
    // A receita independe da ordem dos testes.
    const [lembrete] = outra ? [outra] : await banco.db.insert(receitas).values({ espacoId: dono.espacoId, chave: 'dinheiro.lembrete_antes' }).returning()
    await adicionar({ receitaId: lembrete!.id })
    for (const situacao of ['ignorada', 'cancelada', 'falhou', 'bloqueada', 'agendada', 'aguardando_aprovacao'] as const) {
      await adicionar({ situacao, concluidaEm: ['agendada', 'aguardando_aprovacao'].includes(situacao) ? null : momento })
    }
    await adicionar({ receitaId: DEMO_IDS.receitaTesteA })
    const resposta = await resumo()
    expect(resposta).toEqual({ ok: true, dados: { periodo, fuso: 'America/Sao_Paulo', realizadas: 3, porTipo: [
      { tipo: 'dinheiro.lembrete_antes', nome: 'Lembrete antes do vencimento', realizadas: 1 },
      { tipo: 'retencao.cuidado', nome: 'Cuidado depois de faltas', realizadas: 2 },
    ] } })
    expect(JSON.stringify(resposta)).not.toContain(DEMO_IDS.maeA)
    expect(JSON.stringify(resposta)).not.toContain('destinatario')
  })

  it('limita páginas, ordena empates por id e mantém filtro nas páginas seguintes', async () => {
    for (let i = 0; i < 5; i++) await adicionar()
    const paginas = []
    for (let pagina = 0; pagina < 3; pagina++) {
      const resposta = await registro({ ...periodo, limite: '2', pagina: String(pagina), receita: 'retencao.cuidado' })
      if (!resposta.ok) throw new Error('Consulta recusada')
      expect(resposta.dados.proximaPagina).toBe(pagina === 2 ? null : pagina + 1)
      paginas.push(...resposta.dados.execucoes.map((item) => item.id))
    }
    expect(new Set(paginas).size).toBe(5)
    expect(paginas).toEqual([...paginas].sort().reverse())
    for (const filtros of [{ limite: '51' }, { pagina: '-1' }, { inicio: '2026-02-30', fim: '2026-03-01' },
      { inicio: '2026-12-20', fim: '2026-12-14' }, { inicio: '2024-01-01', fim: '2026-01-01' }, { espacoId: DEMO_IDS.espacoB }]) {
      expect(await registro(filtros)).toMatchObject({ ok: false, status: 400 })
    }
  })

  it('produção exclui a receita de teste do registro, filtros e resumo, mesmo se houver execuções', async () => {
    await adicionar({ receitaId: DEMO_IDS.receitaTesteA })
    const resposta = await registro()
    expect(resposta.ok && resposta.dados.execucoes).toEqual([])
    expect(resposta.ok && resposta.dados.receitas.some((item) => item.chave.startsWith('teste.'))).toBe(false)
    expect(await resumo()).toMatchObject({ ok: true, dados: { realizadas: 0, porTipo: [] } })
    const teste = await registro(periodo, 'teste')
    expect(teste.ok && teste.dados.execucoes).toHaveLength(1)
  })

  it('referências apagadas, inválidas e de outro espaço não expõem nome nem causam erro', async () => {
    const resultados: Record<string, string>[] = [{}, { mensagemId: gerarId() }, { pessoaId: gerarId() },
      { mensagemId: DEMO_IDS.mensagemPreparadaB1 }, { pessoaId: DEMO_IDS.pessoaB1 }, { pessoaId: 'CODIGO_INVALIDO' }]
    for (const resultado of resultados) {
      await adicionar({ resultado })
    }
    const resposta = await registro()
    expect(resposta.ok && resposta.dados.execucoes).toHaveLength(6)
    expect(resposta.ok && resposta.dados.execucoes.every((item) => item.destinatario === null)).toBe(true)
  })

  it('LGPD real: apagar titular remove seu alvo do registro e da contagem; outra origem continua sem nome', async () => {
    const nome = 'teste-registro-'.padEnd(40, '0')
    const [pessoa] = await banco.db.insert(cadastro.pessoas).values({ espacoId: dono.espacoId, nome }).returning()
    const alvo = await adicionar({ gatilhoId: pessoa!.id, resultado: { pessoaId: pessoa!.id } })
    const outraOrigem = await adicionar({ resultado: { pessoaId: pessoa!.id } })
    const [mensagem] = await banco.db.insert(comunicacao.mensagens).values({
      espacoId: dono.espacoId, pessoaId: pessoa!.id, telefone: '+5521999990099', modeloChave: 'boas_vindas',
      textoFinal: nome, origemBloco: 'automacoes', chaveIdempotencia: gerarId(),
    }).returning()
    const comMensagem = await adicionar({ resultado: { mensagemId: mensagem!.id } })
    const antes = await registro()
    expect(antes.ok && antes.dados.execucoes.every((item) => item.destinatario === nome)).toBe(true)
    expect(await resumo()).toMatchObject({ ok: true, dados: { realizadas: 3 } })
    await executar(dono, (tx) => apagarTitular(tx, dono, pessoa!.id, nome))
    const depois = await registro()
    expect(depois.ok && depois.dados.execucoes.map((item) => item.id).sort()).toEqual([outraOrigem.id, comMensagem.id].sort())
    expect(depois.ok && depois.dados.execucoes.every((item) => item.destinatario === null && item.resultado === 'Realizada')).toBe(true)
    expect(JSON.stringify(depois)).not.toContain(nome)
    expect(JSON.stringify(depois)).not.toContain(alvo.id)
    expect(await resumo()).toMatchObject({ ok: true, dados: { realizadas: 2 } })
    const resposta = await app().request('/registro?inicio=2026-12-14&fim=2026-12-20')
    expect(resposta.status).toBe(200)
    expect(JSON.stringify(await resposta.json())).not.toContain(nome)
  })

  it('traduz situações e motivos, com reserva segura inclusive para nomes de propriedades herdadas', async () => {
    for (const situacao of ['ignorada', 'cancelada', 'falhou', 'bloqueada'] as const) await adicionar({ situacao, resultado: { motivo: 'REGRA_FUTURA' } })
    const resposta = await registro()
    expect(resposta.ok && resposta.dados.execucoes.every((item) => item.resultado.endsWith('Motivo não disponível'))).toBe(true)
    for (const codigo of ['REGRA_FUTURA', 'constructor', 'toString']) {
      expect(textoMotivoExecucao(codigo)).toBe('Motivo não disponível')
      expect(textoSituacaoExecucao(codigo)).toBe('Situação não disponível')
    }
    expect(JSON.stringify(resposta)).not.toContain('REGRA_FUTURA')
  })

  it('rota: 403 para equipe antes da transação; validação, no-store e falha técnica sem detalhe privado', async () => {
    expect((await app(CENARIO_DEMO.equipeA, true).request('/registro')).status).toBe(403)
    expect((await app().request('/registro?limite=999')).status).toBe(400)
    const resposta = await app().request('/registro')
    expect(resposta.status).toBe(200)
    expect(resposta.headers.get('Cache-Control')).toBe('no-store')
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const falha = await app(dono, true).request('/registro')
      expect(falha.status).toBe(500)
      expect(falha.headers.get('Cache-Control')).toBe('no-store')
      expect(JSON.stringify(await falha.json())).not.toContain('teste-registro-')
      expect(JSON.stringify(log.mock.calls)).not.toContain('teste-registro-')
    } finally { log.mockRestore() }
  })
})

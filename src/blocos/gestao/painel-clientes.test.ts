import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import {
  AGORA_PAINEL,
  criarGrupo,
  criarPessoas,
  esvaziarEspacoA,
  gravarRisco,
  lancarAula,
  type GrupoCriado,
} from '../../../tests/fixtures/painel-clientes.ts'
import { lerAlerta } from '../../../tests/fixtures/retencao.ts'
import type { RespostaPainelClientesDto } from '../../lib/painel-clientes.ts'
import { BLOCOS } from '../../pacotes/tipos.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { INDICADORES_PRODUCAO } from '../../indicadores/index.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { calcularIndicadores, metas, obterPainelClientes } from './index.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }

describe('GES.3: painel de clientes', () => {
  let banco: BancoTeste

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_PAINEL })
  }, 30_000)
  afterAll(() => banco?.fechar())
  beforeEach(async () => {
    await esvaziarEspacoA(banco)
    await banco.db.update(espacos).set({ blocosLigados: [...BLOCOS] }).where(eq(espacos.id, DEMO_IDS.espacoA))
  })

  const executar = <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
  async function lerPainel(agora = AGORA_PAINEL): Promise<RespostaPainelClientesDto> {
    const resultado = await obterPainelClientes(executar, DONO_A, {
      indicadores: INDICADORES_PRODUCAO,
      agora: () => agora,
    })
    if (!resultado.ok) throw new Error(resultado.message)
    return resultado.dados
  }
  const muitas = (n: number, prefixo: string, vinculos: Parameters<typeof criarPessoas>[1][number]['vinculos']) =>
    Array.from({ length: n }, (_, i) => ({ nome: `${prefixo} ${i + 1}`, vinculos }))
  const linhasDe = (painel: RespostaPainelClientesDto) =>
    new Map(painel.locais!.flatMap((local) => local.gruposDoLocal).map((linha) => [linha.nome, linha]))

  // 178 na véspera do mês, 9 entradas e 5 saídas: 182 ativos. Uma troca de grupo não muda nada.
  async function montarEscolaDoCartao() {
    const grande = await criarGrupo(banco, { nome: 'Grande', capacidade: 200 })
    const pequeno = await criarGrupo(banco, { nome: 'Pequeno', capacidade: 10 })
    const antigos = await criarPessoas(banco, [
      ...muitas(172, 'Antiga', [{ grupo: grande, de: '2026-02-01' }]),
      {
        nome: 'Trocou',
        vinculos: [
          { grupo: grande, de: '2026-02-01', ate: '2026-11-05', motivo: 'troca_de_grupo' },
          { grupo: pequeno, de: '2026-11-05' },
        ],
      },
    ])
    await criarPessoas(banco, [
      ...muitas(9, 'Nova', [{ grupo: pequeno, de: '2026-11-04' }]),
      ...muitas(3, 'Horário', [{ grupo: grande, de: '2026-02-01', ate: '2026-11-06', motivo: 'horario' }]),
      ...muitas(1, 'Mudou', [{ grupo: grande, de: '2026-02-01', ate: '2026-11-07', motivo: 'mudou_de_cidade' }]),
      ...muitas(1, 'Financeiro', [{ grupo: grande, de: '2026-02-01', ate: '2026-11-08', motivo: 'financeiro' }]),
    ])
    return antigos
  }

  it('CA1 e CA2: ativos com a variação do mês, entradas, saídas, em risco e saídas por motivo', async () => {
    const antigos = await montarEscolaDoCartao()
    for (const id of antigos.slice(0, 6)) await gravarRisco(banco, id, { frequencia: 4 })
    // Chega a 4 pontos só com o pagamento: é risco para o dono.
    await gravarRisco(banco, antigos[6]!, { frequencia: 2, pagamento: 2 })
    await gravarRisco(banco, antigos[7]!, { frequencia: 3 })
    // Sem estatísticas depois da carga, o planejador escolhe planos lentos.
    await banco.pglite.exec('analyze')

    const painel = await lerPainel()
    expect({
      ativos: painel.ativos,
      variacao: painel.variacaoNoMes,
      entradas: painel.entradas.length,
      saidas: painel.saidas.length,
      emRisco: painel.risco!.pessoas.length,
    }).toEqual({ ativos: 182, variacao: 4, entradas: 9, saidas: 5, emRisco: 7 })
    expect(painel.saidasPorMotivo).toEqual([
      { motivo: 'horario', total: 3 },
      { motivo: 'financeiro', total: 1 },
      { motivo: 'mudou_de_cidade', total: 1 },
    ])
    expect(painel.entradas[0]).toMatchObject({ dia: '2026-11-04', retorno: false, grupos: [{ nome: 'Pequeno' }] })

    // Os indicadores do catálogo dão os mesmos números.
    const catalogo = await calcularIndicadores(executar, DONO_A, {
      periodo: '2026-11',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_PAINEL,
    })
    if (!catalogo.ok) throw new Error('catalogo')
    const valores = Object.fromEntries(catalogo.dados.indicadores.map((i) => [i.id, i.valor]))
    expect(valores).toMatchObject({
      'pessoas.clientes_ativos': 182,
      'pessoas.entradas': 9,
      'pessoas.saidas': 5,
      'retencao.em_risco': 7,
    })
  })

  it('indicador de risco não tem valor em mês passado; entradas e saídas têm', async () => {
    const grupo = await criarGrupo(banco, { nome: 'Azul' })
    const [id] = await criarPessoas(banco, [{ nome: 'Ana', vinculos: [{ grupo, de: '2026-10-10' }] }])
    await gravarRisco(banco, id!, { frequencia: 4 })
    const outubro = await calcularIndicadores(executar, DONO_A, {
      periodo: '2026-10',
      indicadores: INDICADORES_PRODUCAO,
      agora: () => AGORA_PAINEL,
    })
    if (!outubro.ok) throw new Error('outubro')
    const valores = Object.fromEntries(outubro.dados.indicadores.map((i) => [i.id, i.valor]))
    expect(valores).toMatchObject({ 'pessoas.entradas': 1, 'pessoas.saidas': 0, 'retencao.em_risco': null })
  })

  it('CA3: ocupação, frequência média e em risco por grupo e por local, contando a pessoa uma vez no total', async () => {
    const azul = await criarGrupo(banco, { nome: 'Azul', capacidade: 4 })
    const verde = await criarGrupo(banco, { nome: 'Verde', capacidade: 10 })
    const livre = await criarGrupo(banco, { nome: 'Livre' })
    const fora = await criarGrupo(banco, { nome: 'Fora', capacidade: 5, localId: DEMO_IDS.localColegioX })
    const [ana, bento, caio] = await criarPessoas(banco, [
      { nome: 'Ana', vinculos: [azul, verde].map((grupo) => ({ grupo, de: '2026-02-01' })) },
      { nome: 'Bento', vinculos: [{ grupo: azul, de: '2026-02-01' }] },
      { nome: 'Caio', vinculos: [{ grupo: livre, de: '2026-02-01' }] },
    ])
    await gravarRisco(banco, ana!, { frequencia: 4 })
    await gravarRisco(banco, caio!, { frequencia: 0 })
    // Azul: 3 presenças em 4. Verde: 0 em 1. Local: 3 em 5, não a média de 75% e 0%.
    await lancarAula(banco, azul, '2026-11-03', [[ana!, 'presente'], [bento!, 'presente']])
    await lancarAula(banco, azul, '2026-11-05', [[ana!, 'falta'], [bento!, 'presente']])
    await lancarAula(banco, verde, '2026-11-06', [[ana!, 'falta']])

    const painel = await lerPainel()
    expect(painel.ativos).toBe(3)
    expect(painel.risco!.pessoas).toHaveLength(1)
    const linhas = linhasDe(painel)
    expect(linhas.get('Azul')).toMatchObject({
      ocupacao: { ativos: 2, vagas: { ocupadas: 2, total: 4, percentual: 50 } },
      frequenciaPercentual: 75,
      emRisco: 1,
    })
    expect(linhas.get('Verde')).toMatchObject({
      ocupacao: { ativos: 1, vagas: { ocupadas: 1, total: 10, percentual: 10 } },
      frequenciaPercentual: 0,
      emRisco: 1,
    })
    expect(linhas.get('Livre')).toMatchObject({
      ocupacao: { ativos: 1, vagas: null },
      frequenciaPercentual: null,
      emRisco: 0,
    })
    expect(linhas.get('Fora')).toMatchObject({ ocupacao: { ativos: 0 }, frequenciaPercentual: null, emRisco: 0 })
    const sede = painel.locais!.find((local) => local.id === azul.localId)!
    expect(sede).toMatchObject({
      ocupacao: { vagas: { ocupadas: 3, total: 14, percentual: 21 }, gruposSemCapacidade: 1 },
      frequenciaPercentual: 60,
      emRisco: 1,
    })
    expect(painel.locais!.find((local) => local.id === fora.localId)!.emRisco).toBe(0)
  })

  it('grupo encerrado some da tabela, a não ser que ainda tenha alguém ativo', async () => {
    const encerrado = await criarGrupo(banco, { nome: 'Encerrado com gente' })
    await criarGrupo(banco, { nome: 'Encerrado vazio' })
    await criarPessoas(banco, [{ nome: 'Ana', vinculos: [{ grupo: encerrado, de: '2026-02-01' }] }])
    await banco.db.execute(sql`update public.grupos set fim_em = '2026-11-01' where nome like 'Encerrado%'`)
    expect([...linhasDe(await lerPainel()).keys()]).toEqual(['Encerrado com gente'])
  })

  describe('CA4: em risco', () => {
    let grupo: GrupoCriado
    beforeEach(async () => {
      grupo = await criarGrupo(banco, { nome: 'Azul' })
    })

    it('é o mesmo número e as mesmas pessoas do Hoje do dono, com o sinal de cada uma, e lista além das 10 do cartão', async () => {
      const ids = await criarPessoas(banco, muitas(14, 'Pessoa', [{ grupo, de: '2026-02-01' }]))
      for (const [i, id] of ids.entries()) {
        await gravarRisco(banco, id, i < 11 ? { frequencia: 4 } : i === 11 ? { frequencia: 2, pagamento: 2 } : { frequencia: 3 })
      }
      const painel = await lerPainel()
      const cartao = await lerAlerta(banco, DONO_A, AGORA_PAINEL)
      const { pessoas } = painel.risco!

      expect(pessoas).toHaveLength(12)
      expect(cartao!.titulo).toContain('12')
      expect(cartao!.itens).toHaveLength(10)
      expect(JSON.stringify(cartao!.itens)).toContain(pessoas[0]!.sinais[0])
      expect(pessoas.every((p) => p.sinais.length > 0 && p.grupos[0]!.nome === 'Azul')).toBe(true)
      expect(pessoas.find((p) => p.pessoaId === ids[11])!.sinais).toEqual([
        expect.stringMatching(/^Faltou/),
        'Pagamento atrasado há mais de 20 dias',
      ])
    })

    it('diz quando o cálculo não rodou, sem mostrar zero, e quando está velho', async () => {
      const [id] = await criarPessoas(banco, [{ nome: 'Ana', vinculos: [{ grupo, de: '2026-02-01' }] }])
      const semCalculo = await lerPainel()
      expect(semCalculo.risco).toEqual({ calculadoEm: null, desatualizado: false, pessoas: [] })
      expect(linhasDe(semCalculo).get('Azul')!.emRisco).toBeNull()

      await gravarRisco(banco, id!, { frequencia: 4, calculadoEm: '2026-11-14T12:00:00.000Z' })
      // 27 horas é o limite: a rotina roda uma vez por dia.
      expect((await lerPainel(new Date('2026-11-15T15:00:00.000Z'))).risco!.desatualizado).toBe(false)
      const velho = await lerPainel(new Date('2026-11-15T15:00:01.000Z'))
      expect(velho.risco).toMatchObject({ calculadoEm: '2026-11-14T12:00:00.000Z', desatualizado: true })
      expect(velho.risco!.pessoas).toHaveLength(1)
    })
  })

  it('blocos desligados: sem presença não há risco nem frequência; sem agenda não há tabela', async () => {
    const grupo = await criarGrupo(banco, { nome: 'Azul' })
    await criarPessoas(banco, [{ nome: 'Ana', vinculos: [{ grupo, de: '2026-02-01' }] }])
    const ligar = (blocos: string[]) =>
      banco.db.update(espacos).set({ blocosLigados: blocos as never }).where(eq(espacos.id, DEMO_IDS.espacoA))

    await ligar(BLOCOS.filter((bloco) => bloco !== 'presenca'))
    expect(await lerPainel()).toMatchObject({ ativos: 1, risco: null, frequenciaDisponivel: false })
    await ligar(BLOCOS.filter((bloco) => bloco !== 'agenda' && bloco !== 'presenca'))
    expect((await lerPainel()).locais).toBeNull()
  })

  it('virada do mês segue o fuso do espaço', async () => {
    const grupo = await criarGrupo(banco, { nome: 'Azul' })
    await criarPessoas(banco, [{ nome: 'Ana', vinculos: [{ grupo, de: '2026-11-30' }] }])
    const antes = await lerPainel(new Date('2026-12-01T02:59:00.000Z'))
    expect([antes.mes, antes.hoje, antes.entradas.length]).toEqual(['2026-11', '2026-11-30', 1])
    const depois = await lerPainel(new Date('2026-12-01T03:00:00.000Z'))
    expect([depois.mes, depois.hoje, depois.entradas.length, depois.variacaoNoMes]).toEqual(['2026-12', '2026-12-01', 0, 0])
  })

  describe('só o dono', () => {
    it('serviço recusa a equipe antes de abrir a transação', async () => {
      const espiao = vi.fn()
      expect(await obterPainelClientes(espiao as never, EQUIPE_A)).toMatchObject({ ok: false, status: 403 })
      expect(espiao).not.toHaveBeenCalled()
    })

    it('GET /api/painel/clientes: 401 sem sessão, 403 para a equipe, 200 sem cache para o dono, e nenhum nome no log', async () => {
      const grupo = await criarGrupo(banco, { nome: 'Azul' })
      const [id] = await criarPessoas(banco, [{ nome: 'Nome Sigiloso', vinculos: [{ grupo, de: '2026-11-02' }] }])
      await gravarRisco(banco, id!, { frequencia: 4, pagamento: 2 })
      const logs = (['log', 'info', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))

      const { pedir, autenticar } = prepararAppHttp(banco)
      expect((await pedir('/api/painel/clientes')).status).toBe(401)
      const equipe = await pedir('/api/painel/clientes', await autenticar(DEMO_EMAILS.equipeA))
      expect(equipe.status).toBe(403)
      expect(await equipe.text()).not.toContain('Nome Sigiloso')

      const dono = await pedir('/api/painel/clientes', await autenticar(DEMO_EMAILS.donoA))
      expect(dono.status).toBe(200)
      expect(dono.headers.get('cache-control')).toBe('no-store')
      const corpo = (await dono.json()) as RespostaPainelClientesDto
      expect(corpo.risco!.pessoas.map((p) => p.nome)).toEqual(['Nome Sigiloso'])

      const registrado = JSON.stringify(logs.flatMap((espiao) => espiao.mock.calls))
      logs.forEach((espiao) => espiao.mockRestore())
      expect(registrado).not.toMatch(/Sigiloso|Pagamento atrasado/)
    })
  })

  describe('GES.4 CA3: realizado contra a meta no painel', () => {
    it('sem meta devolve lista vazia; com metas devolve só os indicadores do painel na mesma transação e respeita bloco desligado', async () => {
      const grupo = await criarGrupo(banco, { nome: 'Azul', capacidade: 20 })
      const [ana] = await criarPessoas(banco, [
        { nome: 'Ana', vinculos: [{ grupo, de: '2026-11-05' }] },
      ])
      await lancarAula(banco, grupo, '2026-11-06', [[ana!, 'presente']])

      // Sem nenhuma meta ativa no espaço A.
      await banco.db.delete(metas).where(eq(metas.espacoId, DEMO_IDS.espacoA))
      const semMetas = await lerPainel()
      expect(semMetas.metas).toEqual([])

      // Cria metas para indicadores do painel (ativos, entradas, frequência) e uma meta financeira que não aparece neste painel.
      await banco.db.insert(metas).values([
        {
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          indicadorId: 'pessoas.clientes_ativos',
          inicio: '2026-10-15',
          fim: '2027-02-15',
          valorInicial: 0,
          valorAlvo: 20,
          ativa: true,
          criadoPor: DEMO_IDS.donoA,
        },
        {
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          indicadorId: 'pessoas.entradas',
          inicio: '2026-11-01',
          fim: '2026-11-30',
          valorInicial: 0,
          valorAlvo: 4,
          ativa: true,
          criadoPor: DEMO_IDS.donoA,
        },
        {
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          indicadorId: 'presenca.frequencia_media',
          inicio: '2026-10-15',
          fim: '2027-02-15',
          valorInicial: 70,
          valorAlvo: 90,
          ativa: true,
          criadoPor: DEMO_IDS.donoA,
        },
        {
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          indicadorId: 'dinheiro.em_atraso',
          inicio: '2026-10-15',
          fim: '2027-02-15',
          valorInicial: 100_000,
          valorAlvo: 20_000,
          ativa: true,
          criadoPor: DEMO_IDS.donoA,
        },
      ])

      const comMetas = await lerPainel()
      const porIndicador = new Map(comMetas.metas.map((m) => [m.indicadorId, m]))
      expect([...porIndicador.keys()].sort()).toEqual([
        'pessoas.clientes_ativos',
        'pessoas.entradas',
        'presenca.frequencia_media',
      ])
      expect(porIndicador.get('pessoas.clientes_ativos')).toMatchObject({
        valorAtual: 1,
        valorAlvo: 20,
        situacao: 'abaixo_do_ritmo',
      })
      expect(porIndicador.get('pessoas.entradas')).toMatchObject({
        valorAtual: 1,
        valorAlvo: 4,
        tipoRitmo: 'fluxo_mensal',
      })
      expect(porIndicador.get('presenca.frequencia_media')).toMatchObject({
        valorAtual: 100,
        valorAlvo: 90,
        situacao: 'atingida',
      })

      // Com presença desligada, a meta de frequência média não aparece no painel.
      await banco.db
        .update(espacos)
        .set({ blocosLigados: BLOCOS.filter((b) => b !== 'presenca') as never })
        .where(eq(espacos.id, DEMO_IDS.espacoA))
      const semPresenca = await lerPainel()
      expect(semPresenca.metas.map((m) => m.indicadorId).sort()).toEqual([
        'pessoas.clientes_ativos',
        'pessoas.entradas',
      ])

      // HTTP: dono e rahz recebem as metas; equipe recebe 403.
      await banco.db.update(espacos).set({ blocosLigados: [...BLOCOS] }).where(eq(espacos.id, DEMO_IDS.espacoA))
      const { pedir, autenticar } = prepararAppHttp(banco)
      const respDono = await pedir('/api/painel/clientes', await autenticar(DEMO_EMAILS.donoA))
      expect(respDono.status).toBe(200)
      const corpoDono = (await respDono.json()) as RespostaPainelClientesDto
      expect(corpoDono.metas.map((m) => m.indicadorId).sort()).toEqual([
        'pessoas.clientes_ativos',
        'pessoas.entradas',
        'presenca.frequencia_media',
      ])

      const respRahz = await pedir('/api/painel/clientes', await autenticar(DEMO_EMAILS.membroAmbos))
      expect(respRahz.status).toBe(200)
      const corpoRahz = (await respRahz.json()) as RespostaPainelClientesDto
      expect(corpoRahz.metas).toHaveLength(3)

      const respEquipe = await pedir('/api/painel/clientes', await autenticar(DEMO_EMAILS.equipeA))
      expect(respEquipe.status).toBe(403)
    })
  })
})

function prepararAppHttp(banco: BancoTeste) {
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    RESEND_API_KEY: 're_teste',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }
  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agora: () => AGORA_PAINEL,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1]
      if (corpo.to?.[0] && codigo) codigos.set(corpo.to[0], codigo)
      return new Response(JSON.stringify({ id: 'msg_ges3' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })
  const postar = async (caminho: string, corpo: unknown, cookie = '') =>
    app.request(
      `http://localhost${caminho}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(corpo) },
      env,
    )

  return {
    pedir: async (caminho: string, cookie = '') =>
      app.request(`http://localhost${caminho}`, { headers: { Cookie: cookie } }, env),
    async autenticar(email: string) {
      expect((await postar('/api/auth/pedir-codigo', { email })).status).toBe(200)
      await Promise.all(tarefas.splice(0))
      const verificar = await postar('/api/auth/verificar-codigo', { email, codigo: codigos.get(email) })
      expect(verificar.status).toBe(200)
      const cookie = await concluirSegundoFatorSeNecessarioHttp({ app, env, banco, email, respostaVerificarCodigo: verificar })
      const escolher = await postar('/api/espacos/ativo', { espacoId: DEMO_IDS.espacoA }, cookie)
      expect(escolher.status).toBe(200)
      return `${cookie}; ${escolher.headers.get('set-cookie')!.split(';')[0]}`
    },
  }
}

import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { espacos, eventos } from '../nucleo/index.ts'
import {
  acordos,
  cobrancaItens,
  cobrancas,
  criarCobranca,
  desfazerRecebimento,
  dividirValorEmParcelas,
  gerarCobrancasDoEspacoNoBanco,
  listarAtrasos,
  MENSAGEM_PARCELAMENTO_COM_RECEBIMENTO,
  obterHistoricoAcordosCobranca,
  registrarAcordo,
  registrarRecebimento,
  somarDiasIso,
  subtrairDiasIso,
  TIPOS_EVENTO_ACORDO,
  type HistoricoAcordosCobrancaDto,
  type ListaAtrasosDto,
  type ResultadoRegistrarAcordoDto,
} from './index.ts'

const AGORA_BASE = new Date('2026-12-10T15:00:00.000Z')
const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function prepararAppHttp(
  banco: BancoTeste,
  opcoes: { agoraFixo?: Date; ambiente?: 'teste' | 'desenvolvimento' | 'producao' } = {},
) {
  const agoraFixo = opcoes.agoraFixo ?? AGORA_BASE
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: opcoes.ambiente ?? 'teste',
    BETTER_AUTH_SECRET: 'teste-din9-acordos-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_din9_acordos',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agora: () => agoraFixo,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0], match[1])
      return new Response(JSON.stringify({ id: 'msg_din9' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId?: string): Promise<string> {
    const pedir = await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      env,
    )
    expect(pedir.status).toBe(200)
    await Promise.all(tarefas.splice(0))
    const codigo = codigos.get(email)
    expect(codigo).toMatch(/^\d{6}$/)

    const verificar = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, codigo }),
      },
      env,
    )
    expect(verificar.status).toBe(200)
    let cookie = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
    })
    if (espacoId) {
      const escolher = await app.request(
        'http://localhost/api/espacos/ativo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ espacoId }),
        },
        env,
      )
      expect(escolher.status).toBe(200)
      const setEspaco = escolher.headers.get('set-cookie')
      if (setEspaco) cookie = `${cookie}; ${setEspaco.split(';')[0]}`
    }
    return cookie
  }

  return { app, env, autenticar }
}

describe('funções puras de parcelamento (DIN.9)', () => {
  it('divide valores inteiros jogando o resto dos centavos na primeira parcela', () => {
    expect(dividirValorEmParcelas(1000, 3)).toEqual([334, 333, 333])
    expect(dividirValorEmParcelas(32400, 2)).toEqual([16200, 16200])
    expect(dividirValorEmParcelas(1001, 3)).toEqual([335, 333, 333])
    expect(dividirValorEmParcelas(1000, 12)).toEqual([87, 83, 83, 83, 83, 83, 83, 83, 83, 83, 83, 83])
    expect(dividirValorEmParcelas(1000, 12).reduce((a, b) => a + b, 0)).toBe(1000)
    expect(() => dividirValorEmParcelas(1, 2)).toThrow(RangeError)
    expect(() => dividirValorEmParcelas(1000, 1)).toThrow(RangeError)
    expect(() => dividirValorEmParcelas(1000, 13)).toThrow(RangeError)
  })
})

describe('atrasos e acordos no serviço (DIN.9)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    await banco?.fechar()
    banco = undefined
  })

  it('CA1: agrupa responsáveis em atraso com total, dias do atraso mais antigo e dependentes, do maior para o menor, respeitando fuso do espaço', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Cria cobrança vencida há 30 dias para maeA (Clara Exemplo) ligada às assinaturas dos dois filhos (Gabriel e Davi),
    // e outra vencida há 10 dias com pagamento parcial de R$ 40,00 (saldo R$ 60,00).
    const vencMaisAntigoMae = subtrairDiasIso('2026-12-10', 30)
    const vencRecenteMae = subtrairDiasIso('2026-12-10', 10)
    const cMae1 = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: vencMaisAntigoMae,
        itens: [
          {
            assinaturaId: DEMO_IDS.assinaturaA1,
            descricao: 'Plano recorrente antigo 1',
            competencia: '2026-08-01',
            valorCentavos: 18000,
          },
          {
            assinaturaId: DEMO_IDS.assinaturaA2,
            descricao: 'Plano recorrente antigo 2',
            competencia: '2026-08-01',
            valorCentavos: 16200,
          },
        ],
      },
      { agora: AGORA_BASE },
    )
    expect(cMae1.ok).toBe(true)

    const cMae2 = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: vencRecenteMae,
        itens: [
          {
            assinaturaId: null,
            descricao: 'Item complementar atrasado',
            competencia: '2026-11-01',
            valorCentavos: 10000,
          },
        ],
      },
      { agora: AGORA_BASE },
    )
    expect(cMae2.ok).toBe(true)
    if (!cMae2.ok) throw new Error('falha inesperada')

    const baixaParcial = await registrarRecebimento(
      executar,
      DONO_A,
      cMae2.dados.id,
      { valorCentavos: 4000, forma: 'pix' },
      { agora: AGORA_BASE },
    )
    expect(baixaParcial.ok).toBe(true)

    const resultado = await listarAtrasos(executar, DONO_A, { agora: AGORA_BASE })
    expect(resultado.ok).toBe(true)
    if (!resultado.ok) throw new Error('falha inesperada')

    // Ordem: maeA (30 dias) -> pessoaA2 (seed, 21 dias: 2026-11-19 até 2026-12-10) -> carlaA (seed, 9 dias: 2026-12-01 até 2026-12-10).
    expect(resultado.dados.responsaveis.map((r) => r.pagadorId)).toEqual([
      DEMO_IDS.maeA,
      DEMO_IDS.pessoaA2,
      DEMO_IDS.carlaA,
    ])
    const linhaMae = resultado.dados.responsaveis[0]!
    expect(linhaMae.pagadorNome).toBe('Clara Exemplo')
    expect(linhaMae.diasAtrasoMaisAntigo).toBe(30)
    expect(linhaMae.totalEmAtrasoCentavos).toBe(18000 + 16200 + 6000)
    expect(linhaMae.quantidadeCobrancas).toBe(2)
    expect(linhaMae.clientes.map((c) => c.nome)).toEqual(['Davi Exemplo', 'Gabriel Exemplo'])

    // Cobrança paga e cancelada nunca entram em atrasos.
    const todosIdsEmAtraso = resultado.dados.responsaveis.flatMap((r) => r.cobrancas.map((c) => c.id))
    expect(todosIdsEmAtraso).not.toContain(DEMO_IDS.cobrancaPagaA)
    expect(todosIdsEmAtraso).not.toContain(DEMO_IDS.cobrancaCanceladaA)
    expect(todosIdsEmAtraso).not.toContain(DEMO_IDS.cobrancaParceladaOriginalA)

    // Teste de fuso horário: às 01:30 UTC de 11/12, em America/Sao_Paulo ainda é 10/12 (22:30).
    const cobrancaFronteira = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA1,
        vencimento: '2026-12-10',
        itens: [{ assinaturaId: null, descricao: 'Fronteira de fuso', competencia: '2026-12-01', valorCentavos: 5000 }],
      },
      { agora: AGORA_BASE },
    )
    expect(cobrancaFronteira.ok).toBe(true)

    const instanteMadrugadaUtc = new Date('2026-12-11T01:30:00.000Z')
    const emSp = await listarAtrasos(executar, DONO_A, { agora: instanteMadrugadaUtc })
    expect(emSp.ok).toBe(true)
    if (!emSp.ok) throw new Error('falha')
    expect(emSp.dados.dataReferencia).toBe('2026-12-10')
    expect(emSp.dados.responsaveis.some((r) => r.pagadorId === DEMO_IDS.pessoaA1)).toBe(false)

    // Troca o fuso do espaço para UTC: no mesmo instante, já é 11/12 e a cobrança de 10/12 aparece com 1 dia de atraso.
    await banco.db.update(espacos).set({ fuso: 'UTC' }).where(eq(espacos.id, DEMO_IDS.espacoA))
    const emUtc = await listarAtrasos(executar, DONO_A, { agora: instanteMadrugadaUtc })
    expect(emUtc.ok).toBe(true)
    if (!emUtc.ok) throw new Error('falha')
    expect(emUtc.dados.dataReferencia).toBe('2026-12-11')
    const linhaPessoaA1 = emUtc.dados.responsaveis.find((r) => r.pagadorId === DEMO_IDS.pessoaA1)
    expect(linhaPessoaA1).toMatchObject({
      pagadorId: DEMO_IDS.pessoaA1,
      diasAtrasoMaisAntigo: 1,
      totalEmAtrasoCentavos: 5000,
    })
  })

  it('CA2: acordo de nova data muda vencimento, guarda original no histórico, aceita sequência e recusa data passada ou provedor', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const vencOriginal = subtrairDiasIso('2026-12-10', 8)
    const criada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA1,
        vencimento: vencOriginal,
        itens: [{ assinaturaId: null, descricao: 'Item nova data', competencia: '2026-12-01', valorCentavos: 15000 }],
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) throw new Error('falha')

    // Data anterior a hoje é recusada.
    const passada = await registrarAcordo(
      executar,
      DONO_A,
      criada.dados.id,
      { tipo: 'nova_data', vencimentoNovo: subtrairDiasIso('2026-12-10', 1) },
      { agora: AGORA_BASE },
    )
    expect(passada).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    // Primeira nova data (hoje + 5 dias).
    const novaData1 = somarDiasIso('2026-12-10', 5)
    const acordo1 = await registrarAcordo(
      executar,
      DONO_A,
      criada.dados.id,
      { tipo: 'nova_data', vencimentoNovo: novaData1 },
      { agora: AGORA_BASE },
    )
    expect(acordo1.ok).toBe(true)
    if (!acordo1.ok) throw new Error('falha')
    expect(acordo1.dados.cobranca.vencimento).toBe(novaData1)
    expect(acordo1.dados.cobranca.emAtraso).toBe(false)
    expect(acordo1.dados.acordo.detalhes).toEqual({
      vencimentoOriginal: vencOriginal,
      vencimentoNovo: novaData1,
    })

    // Segunda nova data na mesma cobrança (hoje + 12 dias) cria segundo registro no histórico.
    const novaData2 = somarDiasIso('2026-12-10', 12)
    const acordo2 = await registrarAcordo(
      executar,
      DONO_A,
      criada.dados.id,
      { tipo: 'nova_data', vencimentoNovo: novaData2 },
      { agora: new Date(AGORA_BASE.getTime() + 60_000) },
    )
    expect(acordo2.ok).toBe(true)
    if (!acordo2.ok) throw new Error('falha')
    expect(acordo2.dados.cobranca.vencimento).toBe(novaData2)

    const historico = await obterHistoricoAcordosCobranca(executar, DONO_A, criada.dados.id, {
      agora: AGORA_BASE,
    })
    expect(historico.ok).toBe(true)
    if (!historico.ok) throw new Error('falha')
    expect(historico.dados.acordos).toHaveLength(2)
    expect(historico.dados.acordos[0]!.detalhes).toEqual({
      vencimentoOriginal: vencOriginal,
      vencimentoNovo: novaData1,
    })
    expect(historico.dados.acordos[1]!.detalhes).toEqual({
      vencimentoOriginal: novaData1,
      vencimentoNovo: novaData2,
    })

    // Evento gravado sem dado pessoal.
    const eventosGravados = await banco.db
      .select({ tipo: eventos.tipo, dados: eventos.dados })
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.alvoId, criada.dados.id), eq(eventos.tipo, TIPOS_EVENTO_ACORDO.registrado)))
    expect(eventosGravados).toHaveLength(2)
    expect(JSON.stringify(eventosGravados)).not.toContain('Lucas Exemplo')

    // Cobrança com estado_provedor preenchido é recusada.
    await banco.db
      .update(cobrancas)
      .set({ estadoProvedor: 'criada' })
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, criada.dados.id)))
    const comProvedor = await registrarAcordo(
      executar,
      DONO_A,
      criada.dados.id,
      { tipo: 'nova_data', vencimentoNovo: somarDiasIso('2026-12-10', 20) },
      { agora: AGORA_BASE },
    )
    expect(comProvedor).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })
  })

  it('acordo de desconto cria item negativo de ajuste, valida piso (1 centavo e já recebido), quita parcial e impede agrupamento na geração diária', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const criada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-10',
        itens: [{ assinaturaId: null, descricao: 'Item para desconto', competencia: '2026-12-01', valorCentavos: 18000 }],
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) throw new Error('falha')

    // Desconto igual ao total (deixaria total 0) é recusado.
    const zeraria = await registrarAcordo(
      executar,
      DONO_A,
      criada.dados.id,
      { tipo: 'desconto', valorCentavos: 18000, motivo: 'cortesia' },
      { agora: AGORA_BASE },
    )
    expect(zeraria).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    // Registra recebimento parcial de R$ 100,00.
    const rec = await registrarRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      { valorCentavos: 10000, forma: 'pix' },
      { agora: AGORA_BASE },
    )
    expect(rec.ok).toBe(true)

    // Desconto de R$ 90,00 (total ficaria R$ 90,00 < R$ 100,00 já recebido) é recusado.
    const abaixoRecebido = await registrarAcordo(
      executar,
      DONO_A,
      criada.dados.id,
      { tipo: 'desconto', valorCentavos: 9000, motivo: 'negociacao' },
      { agora: AGORA_BASE },
    )
    expect(abaixoRecebido).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
    if (!abaixoRecebido.ok) {
      expect(abaixoRecebido.message).toContain('R$ 100,00')
    }

    // Desconto de R$ 30,00 (novo total R$ 150,00, saldo R$ 50,00) funciona.
    const desc1 = await registrarAcordo(
      executar,
      DONO_A,
      criada.dados.id,
      { tipo: 'desconto', valorCentavos: 3000, motivo: 'negociacao' },
      { agora: AGORA_BASE },
    )
    expect(desc1.ok).toBe(true)
    if (!desc1.ok) throw new Error('falha')
    expect(desc1.dados.cobranca.valorTotalCentavos).toBe(15000)
    expect(desc1.dados.cobranca.saldoCentavos).toBe(5000)
    expect(desc1.dados.cobranca.situacao).toBe('parcial')
    const itemAjuste = desc1.dados.cobranca.itens.find((i) => i.tipo === 'ajuste')
    expect(itemAjuste).toMatchObject({
      tipo: 'ajuste',
      assinaturaId: null,
      competencia: null,
      motivoAjuste: 'negociacao',
      valorCentavos: -3000,
    })

    // Desconto restante de R$ 50,00 iguala o já recebido -> situação muda para paga.
    const desc2 = await registrarAcordo(
      executar,
      DONO_A,
      criada.dados.id,
      { tipo: 'desconto', valorCentavos: 5000, motivo: 'cortesia' },
      { agora: AGORA_BASE },
    )
    expect(desc2.ok).toBe(true)
    if (!desc2.ok) throw new Error('falha')
    expect(desc2.dados.cobranca.valorTotalCentavos).toBe(10000)
    expect(desc2.dados.cobranca.saldoCentavos).toBe(0)
    expect(desc2.dados.cobranca.situacao).toBe('paga')

    // Agora testa que a geração diária (DIN.7) NÃO agrupa item novo numa cobrança aberta que já teve acordo de desconto.
    const abertaComDesconto = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-10',
        itens: [{ assinaturaId: null, descricao: 'Cobrança aberta base', competencia: '2026-12-01', valorCentavos: 10000 }],
      },
      { agora: AGORA_BASE },
    )
    expect(abertaComDesconto.ok).toBe(true)
    if (!abertaComDesconto.ok) throw new Error('falha')

    const descAberta = await registrarAcordo(
      executar,
      DONO_A,
      abertaComDesconto.dados.id,
      { tipo: 'desconto', valorCentavos: 1000, motivo: 'correcao' },
      { agora: AGORA_BASE },
    )
    expect(descAberta.ok).toBe(true)

    // Roda a geração diária em 2026-12-10: assinaturaA1 e assinaturaA2 da maeA vencem dia 10/12 (mesmo pagador e vencimento).
    // Elas devem criar uma cobrança NOVA, nunca misturar itens na cobrança que recebeu acordo de desconto.
    const resumoGeracao = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: AGORA_BASE,
        dataReferencia: '2026-12-10',
      }),
    )
    expect(resumoGeracao.itensCriados).toBe(2)
    expect(resumoGeracao.cobrancasCriadas).toBe(1)
    expect(resumoGeracao.cobrancasAtualizadas).toBe(0)

    const itensDaCobrancaComAcordo = await banco.db
      .select({ id: cobrancaItens.id, tipo: cobrancaItens.tipo, valor: cobrancaItens.valorCentavos })
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA), eq(cobrancaItens.cobrancaId, abertaComDesconto.dados.id)))
    expect(itensDaCobrancaComAcordo).toHaveLength(2)
    expect(itensDaCobrancaComAcordo.reduce((s, i) => s + i.valor, 0)).toBe(9000)
  })

  it('CA3: parcelamento cancela original por acordo, cria parcelas (324->162+162 e 1000->334+333+333), recusa parcial e rotina diária não recobra competência', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // 1. Gera a cobrança do mês para maeA (assinaturaA1 R$ 180,00 + assinaturaA2 R$ 162,00 = R$ 342,00) via rotina diária.
    const geracao1 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: AGORA_BASE,
        dataReferencia: '2026-12-10',
      }),
    )
    expect(geracao1.cobrancasCriadas).toBe(1)
    expect(geracao1.itensCriados).toBe(2)

    const [cobrancaGerada] = await banco.db
      .select({ id: cobrancas.id, total: cobrancas.valorTotalCentavos })
      .from(cobrancas)
      .where(
        and(
          eq(cobrancas.espacoId, DEMO_IDS.espacoA),
          eq(cobrancas.pagadorId, DEMO_IDS.maeA),
          eq(cobrancas.vencimento, '2026-12-10'),
        ),
      )
    expect(cobrancaGerada?.total).toBe(34200)

    // 2. Com recebimento parcial, recusa com mensagem exata; após desfazer o recebimento, aceita parcelar!
    const recParcial = await registrarRecebimento(
      executar,
      DONO_A,
      cobrancaGerada!.id,
      { valorCentavos: 5000, forma: 'pix' },
      { agora: AGORA_BASE },
    )
    expect(recParcial.ok).toBe(true)
    if (!recParcial.ok) throw new Error('falha')

    const recusaParcial = await registrarAcordo(
      executar,
      DONO_A,
      cobrancaGerada!.id,
      { tipo: 'parcelamento', vencimentos: ['2026-12-20', '2027-01-20'] },
      { agora: AGORA_BASE },
    )
    expect(recusaParcial).toEqual({
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: MENSAGEM_PARCELAMENTO_COM_RECEBIMENTO,
    })

    const desfeito = await desfazerRecebimento(
      executar,
      DONO_A,
      cobrancaGerada!.id,
      recParcial.dados.recebimento.id,
      { agora: new Date(recParcial.dados.recebimento.criadoEm) },
    )
    expect(desfeito.ok).toBe(true)

    // 3. Parcela a cobrança gerada (agora aberta sem recebimento ativo) em 2x e confere que a rotina diária NÃO recobra 12/2026!
    const parcGerada = await registrarAcordo(
      executar,
      DONO_A,
      cobrancaGerada!.id,
      { tipo: 'parcelamento', vencimentos: ['2026-12-20', '2027-01-20'] },
      { agora: AGORA_BASE },
    )
    expect(parcGerada.ok).toBe(true)
    if (!parcGerada.ok) throw new Error('falha')
    expect(parcGerada.dados.cobranca.situacao).toBe('cancelada')
    expect(parcGerada.dados.cobranca.motivoCancelamento).toBe('acordo')
    expect(parcGerada.dados.parcelas).toHaveLength(2)
    expect(parcGerada.dados.parcelas.map((p) => p.valorTotalCentavos)).toEqual([17100, 17100])
    expect(parcGerada.dados.parcelas[0]!.itens[0]).toMatchObject({
      tipo: 'parcela',
      assinaturaId: null,
      competencia: null,
      motivoAjuste: null,
    })

    // Roda a geração diária de novo na mesma competência: nada novo pode ser criado!
    const geracaoDepoisParcelamento = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: AGORA_BASE,
        dataReferencia: '2026-12-10',
      }),
    )
    expect(geracaoDepoisParcelamento.cobrancasCriadas).toBe(0)
    expect(geracaoDepoisParcelamento.cobrancasAtualizadas).toBe(0)
    expect(geracaoDepoisParcelamento.itensCriados).toBe(0)

    // 4. Critério 3 exato: R$ 324,00 em 2x -> duas de R$ 162,00 com as datas escolhidas.
    const parc324 = await registrarAcordo(
      executar,
      DONO_A,
      DEMO_IDS.cobrancaAtrasoAntigoA,
      { tipo: 'parcelamento', vencimentos: ['2026-12-15', '2027-01-15'] },
      { agora: AGORA_BASE },
    )
    expect(parc324.ok).toBe(true)
    if (!parc324.ok) throw new Error('falha')
    expect(parc324.dados.cobranca.situacao).toBe('cancelada')
    expect(parc324.dados.cobranca.motivoCancelamento).toBe('acordo')
    expect(parc324.dados.parcelas.map((p) => ({ valor: p.valorTotalCentavos, venc: p.vencimento }))).toEqual([
      { valor: 16200, venc: '2026-12-15' },
      { valor: 16200, venc: '2027-01-15' },
    ])

    // 5. Resto de centavos no banco: R$ 10,00 (1000) em 3x -> 334, 333, 333.
    const c1000 = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA1,
        vencimento: '2026-12-01',
        itens: [{ assinaturaId: null, descricao: 'Teste resto centavos', competencia: '2026-12-01', valorCentavos: 1000 }],
      },
      { agora: AGORA_BASE },
    )
    expect(c1000.ok).toBe(true)
    if (!c1000.ok) throw new Error('falha')

    const parc1000 = await registrarAcordo(
      executar,
      DONO_A,
      c1000.dados.id,
      { tipo: 'parcelamento', vencimentos: ['2026-12-10', '2026-12-20', '2026-12-30'] },
      { agora: AGORA_BASE },
    )
    expect(parc1000.ok).toBe(true)
    if (!parc1000.ok) throw new Error('falha')
    expect(parc1000.dados.parcelas.map((p) => p.valorTotalCentavos)).toEqual([334, 333, 333])
  })

  it('CA5 e rotas HTTP: equipe recebe 403 em atrasos e acordos; dono lista atrasos, registra acordos e consulta histórico', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: AGORA_BASE })
    const { app, env, autenticar } = await prepararAppHttp(banco, { agoraFixo: AGORA_BASE })

    // Sem sessão -> 401.
    expect((await app.request('http://localhost/api/cobrancas/atrasos', {}, env)).status).toBe(401)

    // Equipe -> 403 nas três rotas novas.
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    expect(
      (await app.request('http://localhost/api/cobrancas/atrasos', { headers: { Cookie: cookieEquipe } }, env)).status,
    ).toBe(403)
    expect(
      (
        await app.request(
          `http://localhost/api/cobrancas/${DEMO_IDS.cobrancaAtrasoAntigoA}/acordos`,
          { headers: { Cookie: cookieEquipe } },
          env,
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await app.request(
          `http://localhost/api/cobrancas/${DEMO_IDS.cobrancaAtrasoAntigoA}/acordos`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
            body: JSON.stringify({ tipo: 'nova_data', vencimentoNovo: '2026-12-25' }),
          },
          env,
        )
      ).status,
    ).toBe(403)

    // Dono -> 200 em GET /api/cobrancas/atrasos.
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const respAtrasos = await app.request(
      'http://localhost/api/cobrancas/atrasos',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(respAtrasos.status).toBe(200)
    expect(respAtrasos.headers.get('cache-control')).toBe('no-store')
    const lista = (await respAtrasos.json()) as ListaAtrasosDto
    expect(lista.responsaveis.length).toBeGreaterThanOrEqual(2)
    expect(lista.responsaveis[0]!.pagadorId).toBe(DEMO_IDS.pessoaA2)

    // Dono -> POST /api/cobrancas/:id/acordos (parcelamento de R$ 324,00 em 2x).
    const respAcordo = await app.request(
      `http://localhost/api/cobrancas/${DEMO_IDS.cobrancaAtrasoAntigoA}/acordos`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({ tipo: 'parcelamento', vencimentos: ['2026-12-20', '2027-01-20'] }),
      },
      env,
    )
    expect(respAcordo.status).toBe(201)
    const corpoAcordo = (await respAcordo.json()) as ResultadoRegistrarAcordoDto
    expect(corpoAcordo.cobranca.situacao).toBe('cancelada')
    expect(corpoAcordo.parcelas).toHaveLength(2)

    // Dono -> GET /api/cobrancas/:id/acordos devolve o histórico (nova_data do seed + parcelamento novo) e as 2 parcelas.
    const respHistorico = await app.request(
      `http://localhost/api/cobrancas/${DEMO_IDS.cobrancaAtrasoAntigoA}/acordos`,
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(respHistorico.status).toBe(200)
    const historico = (await respHistorico.json()) as HistoricoAcordosCobrancaDto
    expect(historico.cobranca.situacao).toBe('cancelada')
    expect(historico.cobranca.motivoCancelamento).toBe('acordo')
    expect(historico.acordos.map((a) => a.tipo)).toEqual(['nova_data', 'parcelamento'])
    expect(historico.parcelas).toHaveLength(2)

    // Validação de entrada inválida no POST (datas não crescentes) -> 400.
    const respInvalido = await app.request(
      `http://localhost/api/cobrancas/${DEMO_IDS.cobrancaAtrasoA}/acordos`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({ tipo: 'parcelamento', vencimentos: ['2026-12-20', '2026-12-20'] }),
      },
      env,
    )
    expect(respInvalido.status).toBe(400)

    // Confirma CHECK no banco impedindo item de ajuste sem motivo ou com valor positivo.
    await expect(
      banco.db.execute(sql`
        insert into public.cobranca_itens (id, espaco_id, cobranca_id, tipo, descricao, valor_centavos)
        values ('019a0000-0000-7000-8000-000000009991', ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.cobrancaAtrasoA}::uuid, 'ajuste', 'Inválido', 100)
      `),
    ).rejects.toThrow()
    await expect(
      banco.db.execute(sql`
        insert into public.acordos (id, espaco_id, cobranca_id, pagador_id, tipo, detalhes, criado_por)
        values ('019a0000-0000-7000-8000-000000009992', ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.cobrancaAtrasoA}::uuid, ${DEMO_IDS.carlaA}::uuid, 'invalido', '{}'::jsonb, ${DEMO_IDS.donoA}::uuid)
      `),
    ).rejects.toThrow()

    // Confirma que acordos existem no banco.
    const totalAcordos = await banco.db
      .select({ id: acordos.id })
      .from(acordos)
      .where(and(eq(acordos.espacoId, DEMO_IDS.espacoA), eq(acordos.cobrancaId, DEMO_IDS.cobrancaAtrasoAntigoA)))
    expect(totalAcordos).toHaveLength(2)
  })
})

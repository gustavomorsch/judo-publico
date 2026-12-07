import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { previaTitular } from '../../servidor/dados-titular.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import {
  cancelarCobranca,
  cobrancas,
  criarCobranca,
  desfazerRecebimento,
  formatarResumoTopoMes,
  formatarSituacaoCobrancaLinha,
  gerarCobrancasDoEspacoNoBanco,
  listarCobrancasMes,
  obterSituacaoCobrancasMesPessoa,
  obterTotalEmAberto,
  recebimentos,
  registrarRecebimento,
  TIPOS_EVENTO_COBRANCA,
  type ListaCobrancasMesDto,
} from './index.ts'

const AGORA_BASE = new Date('2026-12-06T15:00:00.000Z')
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
    BETTER_AUTH_SECRET: 'teste-cobrancas-mes-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_cobrancas_mes',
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
      return new Response(JSON.stringify({ id: 'msg_cobrancas_mes' }), { status: 200 })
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
    expect(codigo).toBeDefined()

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
    const cookie = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
    })

    if (espacoId) {
      const selecionar = await app.request(
        'http://localhost/api/espacos/ativo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ espacoId }),
        },
        env,
      )
      expect(selecionar.status).toBe(200)
      const setCookie = selecionar.headers.get('set-cookie') ?? ''
      const par = setCookie.split(';')[0]
      return par ? `${cookie}; ${par}` : cookie
    }
    return cookie
  }

  return { app, env, autenticar }
}

describe('bloco dinheiro: mensalidades do mês e baixa rápida (DIN.8)', () => {
  let banco: BancoTeste | undefined

  beforeEach(() => {
    // O PGlite também usa Date.now() para o DEFAULT now() de criado_em.
    // Aplicação e banco precisam do mesmo relógio para a regra de desfazer no dia.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(AGORA_BASE)
  })

  afterEach(async () => {
    try {
      await banco?.fechar()
    } finally {
      banco = undefined
      vi.useRealTimers()
    }
  })

  it('CA1: fecha Previsto R$ 5.400,00 · Recebido R$ 3.240,00 · Em aberto R$ 2.160,00, exclui canceladas e resolve pagador e clientes em lote', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Mês futuro isolado (2027-03) para montar exatamente R$ 5.400,00 previsto, R$ 3.240,00 recebido e R$ 2.160,00 em aberto.
    const c1 = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2027-03-10',
        itens: [
          { assinaturaId: DEMO_IDS.assinaturaA1, descricao: 'Mensal Sede 03/2027', competencia: '2027-03-01', valorCentavos: 180_000 },
          { assinaturaId: DEMO_IDS.assinaturaA2, descricao: 'Mensal Sede 03/2027', competencia: '2027-03-01', valorCentavos: 144_000 },
        ],
      },
      { agora: AGORA_BASE },
    )
    expect(c1.ok).toBe(true)
    if (!c1.ok) return

    const c2 = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-03-15',
        itens: [{ descricao: 'Cobrança aberta 03/2027', competencia: '2027-03-01', valorCentavos: 216_000 }],
      },
      { agora: AGORA_BASE },
    )
    expect(c2.ok).toBe(true)
    if (!c2.ok) return

    // Cancelada no mesmo mês não entra na lista nem no resumo.
    const cCancelada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA1,
        vencimento: '2027-03-20',
        itens: [{ descricao: 'Cancelada', competencia: '2027-03-01', valorCentavos: 50_000 }],
      },
      { agora: AGORA_BASE },
    )
    expect(cCancelada.ok).toBe(true)
    if (!cCancelada.ok) return
    const canc = await cancelarCobranca(executar, DONO_A, cCancelada.dados.id, { motivo: 'duplicada' }, { agora: AGORA_BASE })
    expect(canc.ok).toBe(true)

    // Recebimento cheio de c1 = R$ 3.240,00.
    const rec = await registrarRecebimento(
      executar,
      DONO_A,
      c1.dados.id,
      { valorCentavos: 324_000, forma: 'pix' },
      { agora: AGORA_BASE },
    )
    expect(rec.ok).toBe(true)

    const lista = await listarCobrancasMes(executar, DONO_A, { mes: '2027-03', agora: AGORA_BASE })
    expect(lista.ok).toBe(true)
    if (!lista.ok) return

    expect(lista.dados.resumo).toEqual({
      mes: '2027-03',
      previstoCentavos: 540_000,
      recebidoCentavos: 324_000,
      emAbertoCentavos: 216_000,
      quantidadeTotal: 2,
      quantidadeEmAberto: 1,
      quantidadePagas: 1,
    })
    expect(formatarResumoTopoMes(lista.dados.resumo)).toBe(
      'Previsto R$ 5.400,00 · Recebido R$ 3.240,00 · Em aberto R$ 2.160,00',
    )

    // Em aberto vem antes de paga; cancelada não entra.
    expect(lista.dados.cobrancas.map((c) => c.id)).toEqual([c2.dados.id, c1.dados.id])
    const linhaIrmaos = lista.dados.cobrancas.find((c) => c.id === c1.dados.id)!
    expect(linhaIrmaos.pagadorNome).toBe('Clara Exemplo')
    expect(linhaIrmaos.clientes.map((p) => p.nome)).toEqual(['Davi Exemplo', 'Gabriel Exemplo'])

    // Filtros em_aberto e pagos preservam o resumo completo do mês.
    const soAberto = await listarCobrancasMes(executar, DONO_A, {
      mes: '2027-03',
      filtro: 'em_aberto',
      agora: AGORA_BASE,
    })
    expect(soAberto.ok).toBe(true)
    if (soAberto.ok) {
      expect(soAberto.dados.cobrancas.map((c) => c.id)).toEqual([c2.dados.id])
      expect(soAberto.dados.resumo.previstoCentavos).toBe(540_000)
    }

    const soPagos = await listarCobrancasMes(executar, DONO_A, {
      mes: '2027-03',
      filtro: 'pagos',
      agora: AGORA_BASE,
    })
    expect(soPagos.ok).toBe(true)
    if (soPagos.ok) {
      expect(soPagos.dados.cobrancas.map((c) => c.id)).toEqual([c1.dados.id])
      expect(soPagos.dados.resumo.previstoCentavos).toBe(540_000)
    }
  })

  it('CA2, CA3 e CA4: baixa cheia, baixa parcial e desfazer no mesmo dia recalculam saldo, total em aberto, cancelamento, geração e LGPD', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const criada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA1,
        vencimento: '2027-04-10',
        itens: [{ descricao: 'Mensal Sede 04/2027', competencia: '2027-04-01', valorCentavos: 16200 }],
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    // CA3: pagamento parcial de R$ 100,00 em cobrança de R$ 162,00 -> "Parcial · faltam R$ 62,00".
    const parcial = await registrarRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      { valorCentavos: 10000, forma: 'pix' },
      { agora: AGORA_BASE },
    )
    expect(parcial.ok).toBe(true)
    if (!parcial.ok) return
    expect(parcial.dados.cobranca.situacao).toBe('parcial')
    expect(parcial.dados.cobranca.saldoCentavos).toBe(6200)
    expect(formatarSituacaoCobrancaLinha(parcial.dados.cobranca)).toBe('Parcial · faltam R$ 62,00')
    expect(parcial.dados.recebimento.podeDesfazer).toBe(true)

    // CA2: quita o saldo restante (R$ 62,00) com Pix -> muda para "Pago".
    const quitacao = await registrarRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      { valorCentavos: 6200, forma: 'pix' },
      { agora: AGORA_BASE },
    )
    expect(quitacao.ok).toBe(true)
    if (!quitacao.ok) return
    expect(quitacao.dados.cobranca.situacao).toBe('paga')
    expect(formatarSituacaoCobrancaLinha(quitacao.dados.cobranca)).toBe('Pago')

    // CA4: desfaz o segundo recebimento -> volta para parcial (R$ 62,00 em aberto).
    const desfeito2 = await desfazerRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      quitacao.dados.recebimento.id,
      { agora: AGORA_BASE },
    )
    expect(desfeito2.ok).toBe(true)
    if (!desfeito2.ok) return
    expect(desfeito2.dados.cobranca.situacao).toBe('parcial')
    expect(desfeito2.dados.cobranca.saldoCentavos).toBe(6200)
    expect(desfeito2.dados.recebimento.desfeitoEm).not.toBeNull()
    expect(desfeito2.dados.recebimento.desfeitoPor).toBe(DEMO_IDS.donoA)
    expect(desfeito2.dados.recebimento.podeDesfazer).toBe(false)

    // Desfaz o primeiro recebimento -> volta para "Em aberto" (R$ 162,00 em aberto).
    const desfeito1 = await desfazerRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      parcial.dados.recebimento.id,
      { agora: AGORA_BASE },
    )
    expect(desfeito1.ok).toBe(true)
    if (!desfeito1.ok) return
    expect(desfeito1.dados.cobranca.situacao).toBe('aberta')
    expect(desfeito1.dados.cobranca.valorRecebidoCentavos).toBe(0)
    expect(desfeito1.dados.cobranca.saldoCentavos).toBe(16200)
    expect(formatarSituacaoCobrancaLinha(desfeito1.dados.cobranca)).toBe('Em aberto')

    // Conferir histórico: evento dinheiro.recebimento_desfeito gravado sem dados pessoais.
    const eventosDesfazer = await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      tx
        .select()
        .from(eventos)
        .where(
          and(
            eq(eventos.espacoId, DEMO_IDS.espacoA),
            eq(eventos.alvoId, criada.dados.id),
            eq(eventos.tipo, TIPOS_EVENTO_COBRANCA.recebimentoDesfeito),
          ),
        ),
    )
    expect(eventosDesfazer).toHaveLength(2)
    expect(eventosDesfazer[1]!.dados).toMatchObject({
      recebimentoId: parcial.dados.recebimento.id,
      cobrancaId: criada.dados.id,
      valorCentavos: 10000,
      forma: 'pix',
      origem: 'manual',
      situacaoAnterior: 'parcial',
      situacaoNova: 'aberta',
      saldoCentavos: 16200,
    })

    // obterTotalEmAberto ignora recebimentos desfeitos e conta os R$ 162,00 cheios.
    const emAberto = await obterTotalEmAberto(executar, DONO_A, {
      pagadorId: DEMO_IDS.pessoaA1,
      agora: AGORA_BASE,
    })
    expect(emAberto.ok).toBe(true)
    if (emAberto.ok) {
      expect(emAberto.dados.totalEmAbertoCentavos).toBe(16200)
    }

    // Gatilho adiado conferir_recebimentos_cobranca permite receber o total de novo (16200) sem somar os desfeitos.
    const novoCheio = await registrarRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      { valorCentavos: 16200, forma: 'dinheiro' },
      { agora: AGORA_BASE },
    )
    expect(novoCheio.ok).toBe(true)
    if (!novoCheio.ok) return
    expect(novoCheio.dados.cobranca.situacao).toBe('paga')

    // Desfaz novamente e confere que cancelarCobranca volta a aceitar o cancelamento.
    const desfeito3 = await desfazerRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      novoCheio.dados.recebimento.id,
      { agora: AGORA_BASE },
    )
    expect(desfeito3.ok).toBe(true)

    // Prévia LGPD do pagador volta a bloquear exclusão enquanto a cobrança estiver aberta.
    const previa = await executar(DONO_A, (tx) => previaTitular(tx, DONO_A, DEMO_IDS.pessoaA1))
    expect(previa.impedimento).toBe('Primeiro resolva as cobranças em aberto')

    const cancelada = await cancelarCobranca(
      executar,
      DONO_A,
      criada.dados.id,
      { motivo: 'erro_lancamento' },
      { agora: AGORA_BASE },
    )
    expect(cancelada.ok).toBe(true)
    if (cancelada.ok) {
      expect(cancelada.dados.situacao).toBe('cancelada')
    }
  })

  it('recusa desfazer recebimento de outro dia (no fuso do espaço), do provedor ou já desfeito', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // 1. Recebimento registrado ontem no fuso America/Sao_Paulo -> recusado.
    const deOntem = await desfazerRecebimento(
      executar,
      DONO_A,
      DEMO_IDS.cobrancaParcialA,
      DEMO_IDS.recebimentoParcialA,
      { agora: AGORA_BASE },
    )
    expect(deOntem).toMatchObject({
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Só é possível desfazer recebimentos registrados hoje.',
    })

    // 2. Virada de dia em UTC vs America/Sao_Paulo:
    // 2026-12-07T01:30:00Z ainda é 2026-12-06 22:30 em São Paulo (mesmo dia de 2026-12-06T15:00:00Z).
    const criadaFuso = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2027-05-10',
        itens: [{ descricao: 'Teste fuso', competencia: '2027-05-01', valorCentavos: 10000 }],
      },
      { agora: AGORA_BASE },
    )
    expect(criadaFuso.ok).toBe(true)
    if (!criadaFuso.ok) return

    const recFusoId = gerarId()
    await banco.db.insert(recebimentos).values({
      id: recFusoId,
      espacoId: DEMO_IDS.espacoA,
      cobrancaId: criadaFuso.dados.id,
      recebidoEm: new Date('2026-12-06T15:00:00.000Z'),
      criadoEm: new Date('2026-12-06T15:00:00.000Z'),
      valorCentavos: 10000,
      taxaCentavos: 0,
      forma: 'pix',
      origem: 'manual',
      registradoPor: DEMO_IDS.donoA,
    })
    await banco.db
      .update(cobrancas)
      .set({ situacao: 'paga' })
      .where(eq(cobrancas.id, criadaFuso.dados.id))

    // Ainda é 06/12 em São Paulo -> permite desfazer.
    const mesmoDiaFuso = await desfazerRecebimento(executar, DONO_A, criadaFuso.dados.id, recFusoId, {
      agora: new Date('2026-12-07T01:30:00.000Z'),
    })
    expect(mesmoDiaFuso.ok).toBe(true)

    // Tentar desfazer de novo o mesmo recebimento -> 409 já desfeito.
    const repetido = await desfazerRecebimento(executar, DONO_A, criadaFuso.dados.id, recFusoId, {
      agora: new Date('2026-12-07T01:35:00.000Z'),
    })
    expect(repetido).toMatchObject({
      ok: false,
      status: 409,
      message: 'Este recebimento já foi desfeito.',
    })

    // 3. Recebimento de origem provedor -> recusado com mensagem clara.
    const recProvedorId = gerarId()
    await banco.db.insert(recebimentos).values({
      id: recProvedorId,
      espacoId: DEMO_IDS.espacoA,
      cobrancaId: criadaFuso.dados.id,
      recebidoEm: AGORA_BASE,
      criadoEm: AGORA_BASE,
      valorCentavos: 10000,
      taxaCentavos: 199,
      forma: 'pix',
      origem: 'provedor',
      registradoPor: null,
    })
    await banco.db
      .update(cobrancas)
      .set({ situacao: 'paga' })
      .where(eq(cobrancas.id, criadaFuso.dados.id))

    const doProvedor = await desfazerRecebimento(executar, DONO_A, criadaFuso.dados.id, recProvedorId, {
      agora: AGORA_BASE,
    })
    expect(doProvedor).toMatchObject({
      ok: false,
      status: 409,
      message: 'Só é possível desfazer recebimentos manuais.',
    })
  })

  it('geração DIN.7 volta a agrupar item em cobrança aberta cujo recebimento foi desfeito', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Cria cobrança para assinaturaA1 (Gabriel, maeA, dia 10) em 2027-06, recebe e desfaz no mesmo dia.
    const criada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2027-06-10',
        itens: [
          {
            assinaturaId: DEMO_IDS.assinaturaA1,
            descricao: 'Mensal Sede 06/2027',
            competencia: '2027-06-01',
            valorCentavos: 18000,
          },
        ],
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    const rec = await registrarRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      { valorCentavos: 18000, forma: 'pix' },
      { agora: AGORA_BASE },
    )
    expect(rec.ok).toBe(true)
    if (!rec.ok) return

    const desfeito = await desfazerRecebimento(executar, DONO_A, criada.dados.id, rec.dados.recebimento.id, {
      agora: AGORA_BASE,
    })
    expect(desfeito.ok).toBe(true)

    // Ao rodar a geração em 2027-06-01 (dentro da antecedência de 10 dias para vencimento dia 10),
    // o item do irmão (assinaturaA2, Davi) agrupa na mesma cobrança aberta.
    const resumoGeracao = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        dataReferencia: '2027-06-01',
      }),
    )
    expect(resumoGeracao.cobrancasAtualizadas).toBe(1)
    expect(resumoGeracao.cobrancasCriadas).toBe(0)
  })

  it('CA5 e rotas reais /api/cobrancas: dono lista, dá baixa e desfaz; equipe recebe 403 em todas', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const { app, env, autenticar } = await prepararAppHttp(banco, { agoraFixo: AGORA_BASE })

    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    // CA5: equipe recebe 403 em todas as rotas reais de cobranças.
    for (const [metodo, caminho, corpo] of [
      ['GET', '/api/cobrancas', undefined],
      ['POST', `/api/cobrancas/${DEMO_IDS.cobrancaAtrasoA}/recebimentos`, { valorCentavos: 12000, forma: 'pix' }],
      [
        'POST',
        `/api/cobrancas/${DEMO_IDS.cobrancaParcialA}/recebimentos/${DEMO_IDS.recebimentoParcialA}/desfazer`,
        undefined,
      ],
    ] as const) {
      const resEquipe = await app.request(
        `http://localhost${caminho}`,
        {
          method: metodo,
          headers: {
            Cookie: cookieEquipe,
            ...(corpo ? { 'Content-Type': 'application/json' } : {}),
          },
          body: corpo ? JSON.stringify(corpo) : undefined,
        },
        env,
      )
      expect(resEquipe.status, `${metodo} ${caminho}`).toBe(403)
    }

    // Dono lista mês atual (2026-12) e encontra as três situações do seed (paga, parcial e aberta).
    const resLista = await app.request('http://localhost/api/cobrancas', { headers: { Cookie: cookieDono } }, env)
    expect(resLista.status).toBe(200)
    const dadosLista = (await resLista.json()) as ListaCobrancasMesDto
    expect(dadosLista.mes).toBe('2026-12')
    expect(dadosLista.resumo).toEqual({
      mes: '2026-12',
      previstoCentavos: 46200,
      recebidoCentavos: 28000,
      emAbertoCentavos: 18200,
      quantidadeTotal: 3,
      quantidadeEmAberto: 2,
      quantidadePagas: 1,
    })

    // Dono registra pagamento cheio na cobrança aberta do mês e depois desfaz.
    const resBaixa = await app.request(
      `http://localhost/api/cobrancas/${DEMO_IDS.cobrancaAtrasoA}/recebimentos`,
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ valorCentavos: 12000, forma: 'pix' }),
      },
      env,
    )
    expect(resBaixa.status).toBe(201)
    const dadosBaixa = (await resBaixa.json()) as {
      recebimento: { id: string; podeDesfazer: boolean }
      cobranca: { situacao: string }
    }
    expect(dadosBaixa.cobranca.situacao).toBe('paga')
    expect(dadosBaixa.recebimento.podeDesfazer).toBe(true)

    const resDesfazer = await app.request(
      `http://localhost/api/cobrancas/${DEMO_IDS.cobrancaAtrasoA}/recebimentos/${dadosBaixa.recebimento.id}/desfazer`,
      {
        method: 'POST',
        headers: { Cookie: cookieDono },
      },
      env,
    )
    expect(resDesfazer.status).toBe(200)
    const dadosDesfazer = (await resDesfazer.json()) as { cobranca: { situacao: string; saldoCentavos: number } }
    expect(dadosDesfazer.cobranca.situacao).toBe('aberta')
    expect(dadosDesfazer.cobranca.saldoCentavos).toBe(12000)
  })

  it('exporta obterSituacaoCobrancasMesPessoa para a seção Plano e pagamento da ficha (DIN.5)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Sem cobrança no mês futuro -> sem_cobranca.
    const sem = await obterSituacaoCobrancasMesPessoa(executar, DONO_A, DEMO_IDS.filhoA1, {
      mes: '2027-08',
      agora: AGORA_BASE,
    })
    expect(sem.ok).toBe(true)
    if (sem.ok) {
      expect(sem.dados.situacaoMes).toBe('sem_cobranca')
      expect(sem.dados.cobrancas).toEqual([])
    }

    // Cria cobrança ligada à assinaturaA1 (Gabriel = filhoA1, pagador maeA) vencida em 2027-08-05, consultando em 2027-08-10.
    const criada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2027-08-05',
        itens: [
          {
            assinaturaId: DEMO_IDS.assinaturaA1,
            descricao: 'Mensal Sede 08/2027',
            competencia: '2027-08-01',
            valorCentavos: 18000,
          },
        ],
      },
      { agora: new Date('2027-08-10T15:00:00.000Z') },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    const atraso = await obterSituacaoCobrancasMesPessoa(executar, DONO_A, DEMO_IDS.filhoA1, {
      mes: '2027-08',
      agora: new Date('2027-08-10T15:00:00.000Z'),
    })
    expect(atraso.ok).toBe(true)
    if (atraso.ok) {
      expect(atraso.dados.situacaoMes).toBe('em_atraso')
      expect(atraso.dados.maiorDiasAtraso).toBe(5)
      expect(atraso.dados.emAbertoCentavos).toBe(18000)
    }

    await registrarRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      { valorCentavos: 18000, forma: 'pix' },
      { agora: new Date('2027-08-10T15:00:00.000Z') },
    )

    const pago = await obterSituacaoCobrancasMesPessoa(executar, DONO_A, DEMO_IDS.filhoA1, {
      mes: '2027-08',
      agora: new Date('2027-08-10T15:00:00.000Z'),
    })
    expect(pago.ok).toBe(true)
    if (pago.ok) {
      expect(pago.dados.situacaoMes).toBe('pago')
      expect(pago.dados.emAbertoCentavos).toBe(0)
      expect(pago.dados.recebidoCentavos).toBe(18000)
    }
  })

  it('resumo do topo em listarCobrancasMes desconta recebimento desfeito (regressão DIN.8)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const criada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-07-10',
        itens: [{ descricao: 'Mensal Sede 07/2027', competencia: '2027-07-01', valorCentavos: 16200 }],
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    const rec = await registrarRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      { valorCentavos: 16200, forma: 'pix' },
      { agora: AGORA_BASE },
    )
    expect(rec.ok).toBe(true)
    if (!rec.ok) return

    const antes = await listarCobrancasMes(executar, DONO_A, { mes: '2027-07', agora: AGORA_BASE })
    expect(antes.ok).toBe(true)
    if (!antes.ok) return
    expect(antes.dados.resumo.previstoCentavos).toBe(16200)
    expect(antes.dados.resumo.recebidoCentavos).toBe(16200)
    expect(antes.dados.resumo.emAbertoCentavos).toBe(0)

    const desfeito = await desfazerRecebimento(
      executar,
      DONO_A,
      criada.dados.id,
      rec.dados.recebimento.id,
      { agora: AGORA_BASE },
    )
    expect(desfeito.ok).toBe(true)

    const depois = await listarCobrancasMes(executar, DONO_A, { mes: '2027-07', agora: AGORA_BASE })
    expect(depois.ok).toBe(true)
    if (!depois.ok) return
    expect(depois.dados.resumo.previstoCentavos).toBe(16200)
    expect(depois.dados.resumo.recebidoCentavos).toBe(0)
    expect(depois.dados.resumo.emAbertoCentavos).toBe(16200)
    expect(depois.dados.resumo.quantidadeEmAberto).toBe(1)
    expect(depois.dados.resumo.quantidadePagas).toBe(0)
  })
})

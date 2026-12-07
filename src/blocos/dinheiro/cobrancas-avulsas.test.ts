import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { normalizarCaminhoRota } from '../../lib/sanitizar-sentry.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'
import {
  atualizarOferta,
  cobrancaEhAvulsa,
  cobrancaItens,
  cobrancas,
  criarCobrancaAvulsa,
  criarOferta,
  desfazerRecebimento,
  gerarCobrancasDoEspacoNoBanco,
  listarAtrasos,
  listarCobrancasMes,
  MENSAGEM_VALOR_OBRIGATORIO_AVULSA,
  obterHistoricoAcordosCobranca,
  obterSugestaoOfertaAvulsa,
  registrarAcordo,
  registrarPrecoOferta,
  registrarRecebimento,
  TIPOS_EVENTO_COBRANCA,
} from './index.ts'

const AGORA_BASE = new Date('2026-12-10T15:00:00.000Z')
const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function prepararAppHttp(banco: BancoTeste, agoraFixo = AGORA_BASE) {
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-cobrancas-avulsas-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_avulsas',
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
      return new Response(JSON.stringify({ id: 'msg_avulsa' }), { status: 200 })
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

describe('bloco dinheiro: cobranças avulsas (DIN.10)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    await banco?.fechar()
    banco = undefined
  })

  it('CA1: cria cobrança avulsa "Judogi" de R$ 120,00 para Carla, aparece em listarCobrancasMes como avulsa e grava evento sem texto livre', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const criada = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        descricao: '  Judogi  ',
        valorCentavos: 12_000,
        vencimento: '2026-12-20',
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    expect(criada.dados.pagadorId).toBe(DEMO_IDS.carlaA)
    expect(criada.dados.valorTotalCentavos).toBe(12_000)
    expect(criada.dados.situacao).toBe('aberta')
    expect(criada.dados.vencimento).toBe('2026-12-20')
    expect(criada.dados.itens).toHaveLength(1)
    expect(criada.dados.itens[0]).toMatchObject({
      tipo: 'avulsa',
      descricao: 'Judogi',
      assinaturaId: null,
      competencia: null,
      motivoAjuste: null,
      ofertaId: null,
      referenciaTipo: null,
      referenciaId: null,
      valorCentavos: 12_000,
    })
    expect(cobrancaEhAvulsa(criada.dados)).toBe(true)

    // Aparece em listarCobrancasMes e soma normalmente no resumo do topo.
    const mes = await listarCobrancasMes(executar, DONO_A, { mes: '2026-12', agora: AGORA_BASE })
    expect(mes.ok).toBe(true)
    if (!mes.ok) return
    const linha = mes.dados.cobrancas.find((c) => c.id === criada.dados.id)
    expect(linha).toBeDefined()
    expect(linha?.pagadorNome).toBe('Carla Souza')
    expect(cobrancaEhAvulsa(linha!)).toBe(true)
    expect(mes.dados.resumo.previstoCentavos).toBe(46_200 + 12_000)
    expect(mes.dados.resumo.emAbertoCentavos).toBe(18_200 + 12_000)

    // Evento gravado na mesma transação leva somente IDs, valor, vencimento e tipo (nunca descrição nem nome).
    const eventosGravados = await banco.db
      .select({ tipo: eventos.tipo, dados: eventos.dados })
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.alvoId, criada.dados.id)))
    expect(eventosGravados).toHaveLength(1)
    expect(eventosGravados[0]!.tipo).toBe(TIPOS_EVENTO_COBRANCA.criada)
    expect(eventosGravados[0]!.dados).toEqual({
      cobrancaId: criada.dados.id,
      pagadorId: DEMO_IDS.carlaA,
      vencimento: '2026-12-20',
      valorTotalCentavos: 12_000,
      situacao: 'aberta',
      tipo: 'avulsa',
      ofertaId: null,
      quantidadeItens: 1,
    })
    expect(JSON.stringify(eventosGravados[0]!.dados)).not.toContain('Judogi')
    expect(JSON.stringify(eventosGravados[0]!.dados)).not.toContain('Carla')
  })

  it('CA2: sugere descrição e preço vigente na data de vencimento para oferta avulsa, aceita edição e valida tipo/status/espaço da oferta', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Reajuste futuro na oferta avulsa "Taxa de exame" (passa para R$ 150,00 em 2027-02-01).
    const reajuste = await registrarPrecoOferta(
      executar,
      DONO_A,
      DEMO_IDS.ofertaAvulsaA,
      { valorCentavos: 15_000, valeDesde: '2027-02-01' },
      { agora: AGORA_BASE },
    )
    expect(reajuste.ok).toBe(true)

    const sugestaoHoje = await obterSugestaoOfertaAvulsa(executar, DONO_A, DEMO_IDS.ofertaAvulsaA, {
      vencimento: '2026-12-15',
      agora: AGORA_BASE,
    })
    expect(sugestaoHoje).toEqual({
      ok: true,
      dados: {
        ofertaId: DEMO_IDS.ofertaAvulsaA,
        descricao: 'Taxa de exame',
        valorCentavos: 12_000,
      },
    })

    const sugestaoFutura = await obterSugestaoOfertaAvulsa(executar, DONO_A, DEMO_IDS.ofertaAvulsaA, {
      vencimento: '2027-02-10',
      agora: AGORA_BASE,
    })
    expect(sugestaoFutura).toEqual({
      ok: true,
      dados: {
        ofertaId: DEMO_IDS.ofertaAvulsaA,
        descricao: 'Taxa de exame',
        valorCentavos: 15_000,
      },
    })

    // Antes da primeira vigência, preço vigente é nulo ("Valor não informado" na tela).
    const sugestaoSemPreco = await obterSugestaoOfertaAvulsa(executar, DONO_A, DEMO_IDS.ofertaAvulsaA, {
      vencimento: '2020-01-01',
      agora: AGORA_BASE,
    })
    expect(sugestaoSemPreco).toEqual({
      ok: true,
      dados: {
        ofertaId: DEMO_IDS.ofertaAvulsaA,
        descricao: 'Taxa de exame',
        valorCentavos: null,
      },
    })

    // Dono pode editar descrição e valor antes de salvar; servidor grava o valor editado e mantém ofertaId.
    const comOfertaEditada = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        ofertaId: DEMO_IDS.ofertaAvulsaA,
        descricao: 'Taxa de exame (faixa amarela)',
        valorCentavos: 13_500,
        vencimento: '2026-12-22',
      },
      { agora: AGORA_BASE },
    )
    expect(comOfertaEditada.ok).toBe(true)
    if (!comOfertaEditada.ok) return
    expect(comOfertaEditada.dados.itens[0]).toMatchObject({
      tipo: 'avulsa',
      ofertaId: DEMO_IDS.ofertaAvulsaA,
      descricao: 'Taxa de exame (faixa amarela)',
      valorCentavos: 13_500,
    })

    // Oferta recorrente, de créditos, inativa ou de outro espaço: todas retornam 400.
    const ofertaRecorrente = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        descricao: 'Tentativa recorrente',
        valorCentavos: 10_000,
        vencimento: '2026-12-20',
      },
      { agora: AGORA_BASE },
    )
    expect(ofertaRecorrente).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    const ofertaCreditos = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        ofertaId: DEMO_IDS.ofertaCreditosA,
        descricao: 'Tentativa créditos',
        valorCentavos: 10_000,
        vencimento: '2026-12-20',
      },
      { agora: AGORA_BASE },
    )
    expect(ofertaCreditos).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    const ofertaOutroEspaco = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        ofertaId: DEMO_IDS.ofertaMensalB,
        descricao: 'Tentativa outro espaço',
        valorCentavos: 10_000,
        vencimento: '2026-12-20',
      },
      { agora: AGORA_BASE },
    )
    expect(ofertaOutroEspaco).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    const desativou = await atualizarOferta(
      executar,
      DONO_A,
      DEMO_IDS.ofertaAvulsaA,
      { ativa: false },
      { agora: AGORA_BASE },
    )
    expect(desativou.ok).toBe(true)

    const ofertaInativa = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        ofertaId: DEMO_IDS.ofertaAvulsaA,
        descricao: 'Tentativa inativa',
        valorCentavos: 10_000,
        vencimento: '2026-12-20',
      },
      { agora: AGORA_BASE },
    )
    expect(ofertaInativa).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
  })

  it('CA3: cobrança avulsa recebe baixa (parcial e cheia), desfazer e acordo de nova data quando vencida no passado', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Vencimento no passado é aceito (dono pode lançar algo já vencido).
    const avulsaVencida = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA1,
        descricao: 'Judogi',
        valorCentavos: 12_000,
        vencimento: '2026-12-05',
      },
      { agora: AGORA_BASE },
    )
    expect(avulsaVencida.ok).toBe(true)
    if (!avulsaVencida.ok) return
    expect(avulsaVencida.dados.emAtraso).toBe(true)
    expect(avulsaVencida.dados.diasAtraso).toBe(5)

    // Entra na lista de atrasos.
    const atrasos = await listarAtrasos(executar, DONO_A, { agora: AGORA_BASE })
    expect(atrasos.ok).toBe(true)
    if (!atrasos.ok) return
    const respAtraso = atrasos.dados.responsaveis.find((r) => r.pagadorId === DEMO_IDS.pessoaA1)
    expect(respAtraso).toBeDefined()
    expect(respAtraso?.totalEmAtrasoCentavos).toBe(12_000)

    // Acordo de nova data funciona normalmente na cobrança avulsa.
    const acordoNovaData = await registrarAcordo(
      executar,
      DONO_A,
      avulsaVencida.dados.id,
      { tipo: 'nova_data', vencimentoNovo: '2026-12-25' },
      { agora: AGORA_BASE },
    )
    expect(acordoNovaData.ok).toBe(true)
    if (!acordoNovaData.ok) return
    expect(acordoNovaData.dados.cobranca.vencimento).toBe('2026-12-25')
    expect(acordoNovaData.dados.cobranca.emAtraso).toBe(false)

    const historico = await obterHistoricoAcordosCobranca(executar, DONO_A, avulsaVencida.dados.id, {
      agora: AGORA_BASE,
    })
    expect(historico.ok).toBe(true)
    if (!historico.ok) return
    expect(historico.dados.acordos).toHaveLength(1)
    expect(historico.dados.acordos[0]!.detalhes).toEqual({
      vencimentoOriginal: '2026-12-05',
      vencimentoNovo: '2026-12-25',
    })

    // Baixa parcial, baixa cheia e desfazer pela mesma lógica de DIN.8 (usando a data real do banco para criado_em === hoje).
    const agoraReal = new Date()
    const parcial = await registrarRecebimento(
      executar,
      DONO_A,
      avulsaVencida.dados.id,
      { valorCentavos: 5_000, forma: 'pix' },
      { agora: agoraReal },
    )
    expect(parcial.ok).toBe(true)
    if (!parcial.ok) return
    expect(parcial.dados.cobranca.situacao).toBe('parcial')
    expect(parcial.dados.cobranca.saldoCentavos).toBe(7_000)

    const quitacao = await registrarRecebimento(
      executar,
      DONO_A,
      avulsaVencida.dados.id,
      { valorCentavos: 7_000, forma: 'dinheiro' },
      { agora: agoraReal },
    )
    expect(quitacao.ok).toBe(true)
    if (!quitacao.ok) return
    expect(quitacao.dados.cobranca.situacao).toBe('paga')
    expect(quitacao.dados.cobranca.saldoCentavos).toBe(0)

    const desfeito = await desfazerRecebimento(
      executar,
      DONO_A,
      avulsaVencida.dados.id,
      quitacao.dados.recebimento.id,
      { agora: agoraReal },
    )
    expect(desfeito.ok).toBe(true)
    if (!desfeito.ok) return
    expect(desfeito.dados.cobranca.situacao).toBe('parcial')
    expect(desfeito.dados.cobranca.saldoCentavos).toBe(7_000)
  })

  it('CA4 e validações: recusa cobrança avulsa sem valor (ausente, null, zero, negativo) com "Informe o valor" e pagador de outro espaço com 404', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    for (const valorInvalido of [undefined, null, 0, -500]) {
      const res = await criarCobrancaAvulsa(
        executar,
        DONO_A,
        {
          pagadorId: DEMO_IDS.carlaA,
          descricao: 'Judogi',
          valorCentavos: valorInvalido as unknown as number,
          vencimento: '2026-12-20',
        },
        { agora: AGORA_BASE },
      )
      expect(res).toMatchObject({
        ok: false,
        status: 400,
        code: 'VALIDATION_FAILED',
        message: MENSAGEM_VALOR_OBRIGATORIO_AVULSA,
      })
    }

    // Pagador inexistente ou de outro espaço -> 404.
    const pagadorOutroEspaco = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaB1,
        descricao: 'Judogi',
        valorCentavos: 12_000,
        vencimento: '2026-12-20',
      },
      { agora: AGORA_BASE },
    )
    expect(pagadorOutroEspaco).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' })

    const pagadorInexistente = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: gerarId(),
        descricao: 'Judogi',
        valorCentavos: 12_000,
        vencimento: '2026-12-20',
      },
      { agora: AGORA_BASE },
    )
    expect(pagadorInexistente).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' })

    // Descrição acima de 120 caracteres -> 400.
    const descLonga = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        descricao: 'A'.repeat(121),
        valorCentavos: 12_000,
        vencimento: '2026-12-20',
      },
      { agora: AGORA_BASE },
    )
    expect(descLonga).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
  })

  it('CHECKs da migration 0102 em cobranca_itens: tipo avulsa, oferta_id e referencia_tipo/referencia_id (ambos ou nenhum)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })

    // Cria uma cobrança base de R$ 100,00 com 1 item válido para testar inserções diretas via SQL com savepoint.
    const cobrancaId = gerarId()
    await banco.db.transaction(async (tx) => {
      await tx.insert(cobrancas).values({
        id: cobrancaId,
        espacoId: DEMO_IDS.espacoA,
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2026-12-20',
        valorTotalCentavos: 10_000,
        situacao: 'aberta',
      })
      await tx.insert(cobrancaItens).values({
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        cobrancaId,
        assinaturaId: null,
        tipo: 'avulsa',
        descricao: 'Item base',
        competencia: null,
        motivoAjuste: null,
        ofertaId: null,
        referenciaTipo: 'inscricao_evento',
        referenciaId: gerarId(),
        valorCentavos: 10_000,
      })

      const casosInvalidos: Array<{ nome: string; comando: ReturnType<typeof sql> }> = [
        {
          nome: 'avulsa com competencia preenchida',
          comando: sql`insert into public.cobranca_itens (id, espaco_id, cobranca_id, tipo, descricao, competencia, valor_centavos)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${cobrancaId}::uuid, 'avulsa', 'Teste', '2026-12-01'::date, 100)`,
        },
        {
          nome: 'avulsa com assinatura_id preenchida',
          comando: sql`insert into public.cobranca_itens (id, espaco_id, cobranca_id, assinatura_id, tipo, descricao, valor_centavos)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${cobrancaId}::uuid, ${DEMO_IDS.assinaturaA1}::uuid, 'avulsa', 'Teste', 100)`,
        },
        {
          nome: 'avulsa com motivo_ajuste preenchido',
          comando: sql`insert into public.cobranca_itens (id, espaco_id, cobranca_id, tipo, descricao, motivo_ajuste, valor_centavos)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${cobrancaId}::uuid, 'avulsa', 'Teste', 'cortesia', 100)`,
        },
        {
          nome: 'avulsa com valor zero',
          comando: sql`insert into public.cobranca_itens (id, espaco_id, cobranca_id, tipo, descricao, valor_centavos)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${cobrancaId}::uuid, 'avulsa', 'Teste', 0)`,
        },
        {
          nome: 'avulsa com valor acima de 100000000',
          comando: sql`insert into public.cobranca_itens (id, espaco_id, cobranca_id, tipo, descricao, valor_centavos)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${cobrancaId}::uuid, 'avulsa', 'Teste', 100000001)`,
        },
        {
          nome: 'oferta_id em item regular (não avulsa)',
          comando: sql`insert into public.cobranca_itens (id, espaco_id, cobranca_id, tipo, descricao, competencia, oferta_id, valor_centavos)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${cobrancaId}::uuid, 'regular', 'Teste', '2026-12-01'::date, ${DEMO_IDS.ofertaAvulsaA}::uuid, 100)`,
        },
        {
          nome: 'referencia_tipo preenchido sem referencia_id',
          comando: sql`insert into public.cobranca_itens (id, espaco_id, cobranca_id, tipo, descricao, referencia_tipo, valor_centavos)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${cobrancaId}::uuid, 'avulsa', 'Teste', 'inscricao_evento', 100)`,
        },
        {
          nome: 'referencia_id preenchido sem referencia_tipo',
          comando: sql`insert into public.cobranca_itens (id, espaco_id, cobranca_id, tipo, descricao, referencia_id, valor_centavos)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${cobrancaId}::uuid, 'avulsa', 'Teste', ${gerarId()}::uuid, 100)`,
        },
        {
          nome: 'referencia_tipo fora da lista fechada',
          comando: sql`insert into public.cobranca_itens (id, espaco_id, cobranca_id, tipo, descricao, referencia_tipo, referencia_id, valor_centavos)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${cobrancaId}::uuid, 'avulsa', 'Teste', 'outro_tipo', ${gerarId()}::uuid, 100)`,
        },
        {
          nome: 'referencia preenchida em item regular (só permitida em avulsa)',
          comando: sql`insert into public.cobranca_itens (id, espaco_id, cobranca_id, tipo, descricao, competencia, referencia_tipo, referencia_id, valor_centavos)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${cobrancaId}::uuid, 'regular', 'Teste', '2026-12-01'::date, 'inscricao_evento', ${gerarId()}::uuid, 100)`,
        },
      ]

      for (const caso of casosInvalidos) {
        await tx.execute(sql`savepoint sp_check_avulsa`)
        await expect(tx.execute(caso.comando), caso.nome).rejects.toThrow()
        await tx.execute(sql`rollback to savepoint sp_check_avulsa`)
        await tx.execute(sql`release savepoint sp_check_avulsa`)
      }
    })
  })

  it('geração diária (DIN.7) não junta mensalidade em cobrança avulsa e cobrança avulsa não ocupa competência', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Cria cobrança avulsa para maeA vencendo exatamente no dia 10/12 (mesmo vencimento dos irmãos Gabriel e Davi).
    const avulsa = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        descricao: 'Judogi',
        valorCentavos: 12_000,
        vencimento: '2026-12-10',
      },
      { agora: AGORA_BASE },
    )
    expect(avulsa.ok).toBe(true)
    if (!avulsa.ok) return

    // Roda a geração diária no dia 2026-12-10.
    const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      gerarCobrancasDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: AGORA_BASE,
        dataReferencia: '2026-12-10',
      }),
    )
    expect(resumo.itensCriados).toBe(2)
    expect(resumo.cobrancasCriadas).toBe(1)
    expect(resumo.cobrancasAtualizadas).toBe(0)

    // A cobrança avulsa continua isolada com exatamente 1 item 'avulsa' de R$ 120,00.
    const itensAvulsa = await banco.db
      .select({ tipo: cobrancaItens.tipo, valorCentavos: cobrancaItens.valorCentavos })
      .from(cobrancaItens)
      .where(and(eq(cobrancaItens.espacoId, DEMO_IDS.espacoA), eq(cobrancaItens.cobrancaId, avulsa.dados.id)))
    expect(itensAvulsa).toEqual([{ tipo: 'avulsa', valorCentavos: 12_000 }])
  })

  it('LGPD: cobrança avulsa aberta bloqueia exclusão do titular; quitada permite exclusão preservando o item avulso sem pagador_id', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const avulsa = await criarCobrancaAvulsa(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.pessoaA1,
        ofertaId: DEMO_IDS.ofertaAvulsaA,
        descricao: 'Taxa de exame',
        valorCentavos: 12_000,
        vencimento: '2026-12-20',
      },
      { agora: AGORA_BASE },
    )
    expect(avulsa.ok).toBe(true)
    if (!avulsa.ok) return

    const previaBloqueada = await executar(DONO_A, (tx) => previaTitular(tx, DONO_A, DEMO_IDS.pessoaA1))
    expect(previaBloqueada.impedimento).toBe('Primeiro resolva as cobranças em aberto')
    expect(previaBloqueada.contagens).toMatchObject({ cobrancas: 1, cobranca_itens: 1 })

    const exportado = await executar(DONO_A, (tx) =>
      exportarTitular(tx, DONO_A, DEMO_IDS.pessoaA1, ['pessoas', 'dinheiro']),
    )
    expect(exportado.blocos.dinheiro?.cobranca_itens).toHaveLength(1)
    expect(exportado.blocos.dinheiro?.cobranca_itens?.[0]).toMatchObject({
      tipo: 'avulsa',
      ofertaId: DEMO_IDS.ofertaAvulsaA,
    })

    // Quita a cobrança avulsa -> exclusão liberada e histórico preservado com pagador_id = null.
    const paga = await registrarRecebimento(
      executar,
      DONO_A,
      avulsa.dados.id,
      { valorCentavos: 12_000, forma: 'pix' },
      { agora: AGORA_BASE },
    )
    expect(paga.ok).toBe(true)

    const previaLivre = await executar(DONO_A, (tx) => previaTitular(tx, DONO_A, DEMO_IDS.pessoaA1))
    expect(previaLivre.impedimento).toBeNull()

    await executar(DONO_A, (tx) => apagarTitular(tx, DONO_A, DEMO_IDS.pessoaA1, 'Lucas Exemplo'))
    expect(await banco.db.select().from(pessoas).where(eq(pessoas.id, DEMO_IDS.pessoaA1))).toHaveLength(0)

    const preservada = await banco.pglite.query(
      `select id, pagador_id, situacao from public.cobrancas where espaco_id = $1 and id = $2`,
      [DEMO_IDS.espacoA, avulsa.dados.id],
    )
    expect(preservada.rows).toEqual([{ id: avulsa.dados.id, pagador_id: null, situacao: 'paga' }])

    const itemPreservado = await banco.pglite.query(
      `select tipo, oferta_id, valor_centavos from public.cobranca_itens where espaco_id = $1 and cobranca_id = $2`,
      [DEMO_IDS.espacoA, avulsa.dados.id],
    )
    expect(itemPreservado.rows).toEqual([
      { tipo: 'avulsa', oferta_id: DEMO_IDS.ofertaAvulsaA, valor_centavos: 12_000 },
    ])
  })

  it('HTTP POST /api/cobrancas/avulsas: dono cria (201), equipe recebe 403, sem valor recebe 400 e Sentry preserva segmento avulsas', async () => {
    expect(normalizarCaminhoRota('/api/cobrancas/avulsas')).toBe('/api/cobrancas/avulsas')

    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const { app, env, autenticar } = await prepararAppHttp(banco)

    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    // Equipe recebe 403.
    const resEquipe = await app.request(
      'http://localhost/api/cobrancas/avulsas',
      {
        method: 'POST',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pagadorId: DEMO_IDS.carlaA,
          descricao: 'Judogi',
          valorCentavos: 12_000,
          vencimento: '2026-12-20',
        }),
      },
      env,
    )
    expect(resEquipe.status).toBe(403)

    // Sem valor -> 400 com "Informe o valor".
    const resSemValor = await app.request(
      'http://localhost/api/cobrancas/avulsas',
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pagadorId: DEMO_IDS.carlaA,
          descricao: 'Judogi',
          vencimento: '2026-12-20',
        }),
      },
      env,
    )
    expect(resSemValor.status).toBe(400)
    const corpoSemValor = (await resSemValor.json()) as { error: { message: string } }
    expect(corpoSemValor.error.message).toBe('Informe o valor')

    // Dono cria com oferta avulsa -> 201.
    const resCriar = await app.request(
      'http://localhost/api/cobrancas/avulsas',
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pagadorId: DEMO_IDS.carlaA,
          ofertaId: DEMO_IDS.ofertaAvulsaA,
          descricao: 'Taxa de exame',
          valorCentavos: 12_000,
          vencimento: '2026-12-20',
        }),
      },
      env,
    )
    expect(resCriar.status).toBe(201)
    const corpoCriado = (await resCriar.json()) as {
      cobranca: { id: string; itens: Array<{ tipo: string; ofertaId: string | null }> }
    }
    expect(corpoCriado.cobranca.itens).toHaveLength(1)
    expect(corpoCriado.cobranca.itens[0]).toMatchObject({
      tipo: 'avulsa',
      ofertaId: DEMO_IDS.ofertaAvulsaA,
    })

    // Confirma que uma oferta avulsa criada sem preço vigente na data futura funciona na validação.
    const executar = criarExecutor(banco)
    const novaOferta = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'Kimono extra',
        tipo: 'avulsa',
        valorCentavos: 25_000,
        valeDesde: '2027-01-01',
      },
      { agora: AGORA_BASE },
    )
    expect(novaOferta.ok).toBe(true)
  })
})

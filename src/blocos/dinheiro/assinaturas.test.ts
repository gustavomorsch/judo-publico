import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { executarRodadaAgendadorNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import {
  abrirVinculo,
  criar as criarPessoa,
  encerrarVinculo,
  reabrirVinculo,
  trocarGrupo,
} from '../pessoas/index.ts'
import {
  assinaturas,
  atualizarDesconto,
  atualizarOferta,
  criarAssinatura,
  criarOferta,
  encerrarAssinatura,
  JANELA_DIAS_EVENTOS_VINCULO,
  listarAssinaturasACobrar,
  listarAssinaturasVinculo,
  MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO,
  registrarPrecoOferta,
  sincronizarAssinaturasPorEventosVinculoNoBanco,
  TIPOS_EVENTO_ASSINATURA,
  trocarPlanoAssinatura,
  type AssinaturaDto,
} from './index.ts'

const AGORA_BASE = new Date('2026-12-05T15:00:00.000Z')
const HOJE_BASE = '2026-12-05'
const AMANHA_BASE = '2026-12-06'
const REAJUSTE_FUTURO = '2027-01-01'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function esperarErroPg(fn: () => Promise<unknown>, codigoEsperado: string) {
  let capturado: unknown
  try {
    await fn()
  } catch (erro) {
    capturado = erro
  }
  expect(capturado).toBeDefined()
  expect(extrairCodigoErroBanco(capturado)).toBe(codigoEsperado)
}

async function prepararAppHttp(banco: BancoTeste, agoraFixo: Date = AGORA_BASE) {
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-assinaturas-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_assinaturas',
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
      return new Response(JSON.stringify({ id: 'msg_assinaturas' }), { status: 200 })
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
      origem: 'http://localhost',
    })
    return espacoId ? `${cookie}; espaco_ativo=${espacoId}` : cookie
  }

  return { app, env, autenticar }
}

describe('bloco dinheiro: assinaturas (DIN.4)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1 e CA2: grava R$ 162,00 para Mensal Sede com desconto de irmão e reajuste futuro não altera o valor combinado', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const criada = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        descontoId: DEMO_IDS.descontoIrmaoA,
        diaVencimento: 10,
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    expect(criada.dados).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      vinculoId: DEMO_IDS.vinculoA4,
      ofertaId: DEMO_IDS.ofertaMensalSedeA,
      descontoId: DEMO_IDS.descontoIrmaoA,
      valorCombinadoCentavos: 16_200,
      pagadorId: DEMO_IDS.carlaA,
      recebedor: 'espaco',
      organizacaoRecebedoraId: null,
      diaVencimento: 10,
      creditosSaldo: null,
      inicioEm: HOJE_BASE,
      fimEm: null,
    })

    // CA2: reajuste futuro (data >= hoje) não muda o valor combinado já gravado na assinatura.
    const reajuste = await registrarPrecoOferta(
      executar,
      DONO_A,
      DEMO_IDS.ofertaMensalSedeA,
      { valorCentavos: 22_000, valeDesde: REAJUSTE_FUTURO },
      { agora: AGORA_BASE },
    )
    expect(reajuste.ok).toBe(true)

    const historico = await listarAssinaturasVinculo(executar, DONO_A, DEMO_IDS.vinculoA4)
    expect(historico.ok).toBe(true)
    if (!historico.ok) return
    expect(historico.dados).toHaveLength(1)
    expect(historico.dados[0]?.valorCombinadoCentavos).toBe(16_200)

    // Evento gravado na mesma transação sem dado pessoal.
    const eventosCriados = await banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, TIPOS_EVENTO_ASSINATURA.criada),
          eq(eventos.alvoId, criada.dados.id),
        ),
      )
    expect(eventosCriados).toHaveLength(1)
    expect(eventosCriados[0]).toMatchObject({
      pessoaId: DEMO_IDS.bentoA,
      alvoTipo: 'assinatura',
      alvoId: criada.dados.id,
      dados: {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        descontoId: DEMO_IDS.descontoIrmaoA,
        valorCombinadoCentavos: 16_200,
        pagadorId: DEMO_IDS.carlaA,
        recebedor: 'espaco',
        organizacaoRecebedoraId: null,
        diaVencimento: 10,
        creditosSaldo: null,
        inicioEm: HOJE_BASE,
      },
    })
    expect(JSON.stringify(eventosCriados[0]?.dados)).not.toContain('Carla')
    expect(JSON.stringify(eventosCriados[0]?.dados)).not.toContain('Bento')
  })

  it('CA3: usa responsável financeiro quando pagador é omitido e recusa quem não tem nenhum com "Marque um responsável financeiro"', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Pessoa sem responsável financeiro (adulto com telefone próprio e sem relação financeira).
    const pessoaSemResp = await criarPessoa(executar, DONO_A, {
      nome: 'Adulto Sem Financeiro',
      telefone: '+5521999998877',
    })
    expect(pessoaSemResp.ok).toBe(true)
    if (!pessoaSemResp.ok) return

    const vinculoSemResp = await abrirVinculo(
      executar,
      DONO_A,
      pessoaSemResp.dados.id,
      { grupoId: DEMO_IDS.grupoA, inicioEm: HOJE_BASE },
      { agora: () => AGORA_BASE },
    )
    expect(vinculoSemResp.ok).toBe(true)
    if (!vinculoSemResp.ok) return

    const recusada = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: vinculoSemResp.dados.vinculo.id,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        diaVencimento: 5,
      },
      { agora: AGORA_BASE },
    )
    expect(recusada).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: MENSAGEM_SEM_RESPONSAVEL_FINANCEIRO,
    })
    expect(recusada.ok ? '' : recusada.message).toBe('Marque um responsável financeiro')

    // Informando pagador explícito do mesmo espaço, a assinatura é aceita.
    const comPagadorExplicito = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: vinculoSemResp.dados.vinculo.id,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        pagadorId: pessoaSemResp.dados.id,
        diaVencimento: 5,
      },
      { agora: AGORA_BASE },
    )
    expect(comPagadorExplicito.ok).toBe(true)
    if (comPagadorExplicito.ok) {
      expect(comPagadorExplicito.dados.pagadorId).toBe(pessoaSemResp.dados.id)
    }

    // Pagador de outro espaço é recusado.
    const outroEspaco = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        pagadorId: DEMO_IDS.pessoaB1,
        diaVencimento: 10,
      },
      { agora: AGORA_BASE },
    )
    expect(outroEspaco).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' })
  })

  it('CA4: assinatura com colégio como recebedor grava a organização e fica fora da consulta de assinaturas a cobrar', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const criadaColegio = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        recebedor: 'organizacao',
        organizacaoRecebedoraId: DEMO_IDS.organizacaoColegioX,
        diaVencimento: 15,
      },
      { agora: AGORA_BASE },
    )
    expect(criadaColegio.ok).toBe(true)
    if (!criadaColegio.ok) return

    expect(criadaColegio.dados).toMatchObject({
      recebedor: 'organizacao',
      organizacaoRecebedoraId: DEMO_IDS.organizacaoColegioX,
    })

    const aCobrar = await listarAssinaturasACobrar(executar, DONO_A, {
      dataReferencia: HOJE_BASE,
      agora: AGORA_BASE,
    })
    expect(aCobrar.ok).toBe(true)
    if (!aCobrar.ok) return

    const idsACobrar = aCobrar.dados.assinaturas.map((a) => a.id)
    // Assinaturas do espaço entram; assinaturas cujo recebedor é organização (seed A3 e recém-criada) ficam fora.
    expect(idsACobrar).toContain(DEMO_IDS.assinaturaA1)
    expect(idsACobrar).toContain(DEMO_IDS.assinaturaA2)
    expect(idsACobrar).not.toContain(DEMO_IDS.assinaturaA3)
    expect(idsACobrar).not.toContain(criadaColegio.dados.id)

    // Encerrar assinaturaA1 em AMANHA_BASE: vigente hoje (HOJE_BASE), fora em AMANHA_BASE (fim_em exclusivo).
    const encerrada = await encerrarAssinatura(
      executar,
      DONO_A,
      DEMO_IDS.assinaturaA1,
      { fimEm: AMANHA_BASE },
      { agora: AGORA_BASE },
    )
    expect(encerrada.ok).toBe(true)

    const aCobrarHoje = await listarAssinaturasACobrar(executar, DONO_A, {
      dataReferencia: HOJE_BASE,
      agora: AGORA_BASE,
    })
    const aCobrarAmanha = await listarAssinaturasACobrar(executar, DONO_A, {
      dataReferencia: AMANHA_BASE,
      agora: AGORA_BASE,
    })
    expect(aCobrarHoje.ok && aCobrarHoje.dados.assinaturas.map((a) => a.id)).toContain(DEMO_IDS.assinaturaA1)
    expect(aCobrarAmanha.ok && aCobrarAmanha.dados.assinaturas.map((a) => a.id)).not.toContain(DEMO_IDS.assinaturaA1)
  })

  it('CA5: ao encerrar vínculo, a tarefa do agendador grava fim_em da assinatura na mesma data de forma idempotente e sem reescrever já encerrada', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Cria assinatura para Bento (vinculoA4).
    const criada = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        descontoId: DEMO_IDS.descontoIrmaoA,
        diaVencimento: 10,
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    // Também encerra manualmente assinaturaA1 antes de encerrar vinculoA1 para provar que a rotina não reescreve fim_em anterior.
    const encerradaAntes = await encerrarAssinatura(
      executar,
      DONO_A,
      DEMO_IDS.assinaturaA1,
      { fimEm: HOJE_BASE },
      { agora: AGORA_BASE },
    )
    expect(encerradaAntes.ok).toBe(true)

    // Encerra vinculoA4 em AMANHA_BASE e vinculoA1 em AMANHA_BASE.
    const encA4 = await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.bentoA,
      DEMO_IDS.vinculoA4,
      { motivoSaida: 'horario', fimEm: AMANHA_BASE },
      { agora: () => AGORA_BASE },
    )
    expect(encA4.ok).toBe(true)

    const encA1 = await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA1,
      DEMO_IDS.vinculoA1,
      { motivoSaida: 'mudou_de_cidade', fimEm: AMANHA_BASE },
      { agora: () => AGORA_BASE },
    )
    expect(encA1.ok).toBe(true)

    // Dispara rodada horária real do agendador (cria e processa tarefa sob app_sistema).
    const rodada = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: AGORA_BASE,
    })
    expect(rodada.falharam).toBe(0)
    expect(rodada.desistiram).toBe(0)

    const historicoBento = await listarAssinaturasVinculo(executar, DONO_A, DEMO_IDS.vinculoA4)
    expect(historicoBento.ok).toBe(true)
    if (!historicoBento.ok) return
    expect(historicoBento.dados[0]).toMatchObject({
      id: criada.dados.id,
      fimEm: AMANHA_BASE,
    })

    // Assinatura já encerrada em HOJE_BASE permanece intacta (não foi sobrescrita por AMANHA_BASE).
    const historicoGabriel = await listarAssinaturasVinculo(executar, DONO_A, DEMO_IDS.vinculoA1)
    expect(historicoGabriel.ok).toBe(true)
    if (historicoGabriel.ok) {
      expect(historicoGabriel.dados[0]?.fimEm).toBe(HOJE_BASE)
    }

    // Rodar a sincronização uma segunda vez sob app_sistema não muda nada nem gera novos eventos.
    const eventosAntes = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.tipo, TIPOS_EVENTO_ASSINATURA.encerrada)))

    const segundaPassada = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA),
    )
    expect(segundaPassada.assinaturasEncerradas).toBe(0)
    expect(segundaPassada.assinaturasTransferidas).toBe(0)

    const eventosDepois = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.tipo, TIPOS_EVENTO_ASSINATURA.encerrada)))
    expect(eventosDepois).toHaveLength(eventosAntes.length)

    // Limitação documentada: reabrirVinculo não reabre nem cria nova assinatura automaticamente.
    const reaberto = await reabrirVinculo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA1,
      { grupoId: DEMO_IDS.grupoA, inicioEm: AMANHA_BASE },
      { agora: () => AGORA_BASE },
    )
    expect(reaberto.ok).toBe(true)
    if (reaberto.ok) {
      await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA),
      )
      const assinaturasNovoVinculo = await listarAssinaturasVinculo(
        executar,
        DONO_A,
        reaberto.dados.vinculo.id,
      )
      expect(assinaturasNovoVinculo.ok && assinaturasNovoVinculo.dados).toEqual([])
    }
  })

  it('troca de grupo via pessoas.grupo_trocado transfere a assinatura sem recalcular preço e suporta encerramento posterior em ordem cronológica', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Cria assinatura de créditos para Bento (saldo = 10 créditos, valor = R$ 320,00 com 10% = R$ 288,00).
    const criada = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaCreditosA,
        descontoId: DEMO_IDS.descontoIrmaoA,
        diaVencimento: 12,
      },
      { agora: AGORA_BASE },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return
    expect(criada.dados.valorCombinadoCentavos).toBe(28_800)
    expect(criada.dados.creditosSaldo).toBe(10)

    // Reajusta o preço da oferta para hoje+1 (AMANHA_BASE) para provar que a troca de grupo NÃO recalcula preço.
    const reajuste = await registrarPrecoOferta(
      executar,
      DONO_A,
      DEMO_IDS.ofertaCreditosA,
      { valorCentavos: 50_000, valeDesde: AMANHA_BASE },
      { agora: AGORA_BASE },
    )
    expect(reajuste.ok).toBe(true)

    // Troca Bento de grupoHojeSemEquipe para grupoA em AMANHA_BASE.
    const troca = await trocarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.bentoA,
      DEMO_IDS.vinculoA4,
      { novoGrupoId: DEMO_IDS.grupoA, data: AMANHA_BASE },
      { agora: () => AGORA_BASE },
    )
    expect(troca.ok).toBe(true)
    if (!troca.ok) return

    const vinculoNovoId = troca.dados.vinculoNovo.id

    // Roda sincronização sob app_sistema.
    const resumo1 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA),
    )
    expect(resumo1.assinaturasTransferidas).toBe(1)

    const histAntigo = await listarAssinaturasVinculo(executar, DONO_A, DEMO_IDS.vinculoA4)
    const histNovo = await listarAssinaturasVinculo(executar, DONO_A, vinculoNovoId)
    expect(histAntigo.ok && histAntigo.dados[0]).toMatchObject({
      id: criada.dados.id,
      fimEm: AMANHA_BASE,
    })
    expect(histNovo.ok && histNovo.dados).toHaveLength(1)
    expect(histNovo.ok && histNovo.dados[0]).toMatchObject({
      vinculoId: vinculoNovoId,
      ofertaId: DEMO_IDS.ofertaCreditosA,
      descontoId: DEMO_IDS.descontoIrmaoA,
      valorCombinadoCentavos: 28_800,
      pagadorId: DEMO_IDS.carlaA,
      recebedor: 'espaco',
      organizacaoRecebedoraId: null,
      diaVencimento: 12,
      creditosSaldo: 10,
      inicioEm: AMANHA_BASE,
      fimEm: null,
    })

    // Segunda execução é idempotente.
    const resumo2 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA),
    )
    expect(resumo2.assinaturasTransferidas).toBe(0)
    expect(resumo2.assinaturasEncerradas).toBe(0)

    // Agora testa troca de grupo + encerramento do vínculo novo ANTES de rodar a sincronização (ordem cronológica).
    const troca2 = await trocarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA2,
      DEMO_IDS.vinculoA2,
      { novoGrupoId: DEMO_IDS.grupoHojeSemEquipe, data: HOJE_BASE },
      { agora: () => AGORA_BASE },
    )
    expect(troca2.ok).toBe(true)
    if (!troca2.ok) return

    const encDepois = await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA2,
      troca2.dados.vinculoNovo.id,
      { motivoSaida: 'financeiro', fimEm: AMANHA_BASE },
      { agora: () => AGORA_BASE },
    )
    expect(encDepois.ok).toBe(true)

    const resumo3 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA),
    )
    expect(resumo3.assinaturasTransferidas).toBe(1)
    expect(resumo3.assinaturasEncerradas).toBe(1)

    const histDaviNovo = await listarAssinaturasVinculo(executar, DONO_A, troca2.dados.vinculoNovo.id)
    expect(histDaviNovo.ok && histDaviNovo.dados[0]).toMatchObject({
      valorCombinadoCentavos: 16_200,
      inicioEm: HOJE_BASE,
      fimEm: AMANHA_BASE,
    })
  })

  it('sincronização lê apenas a janela de 35 dias, preserva idempotência e registra aviso sem dado pessoal ao atingir o limite de páginas', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    const assinaturaBento = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        diaVencimento: 10,
      },
      { agora: AGORA_BASE },
    )
    expect(assinaturaBento.ok).toBe(true)
    if (!assinaturaBento.ok) return

    // (b) Evento mais antigo que a janela de 35 dias não é lido nem avaliado pela rotina.
    const encBento = await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.bentoA,
      DEMO_IDS.vinculoA4,
      { motivoSaida: 'horario', fimEm: AMANHA_BASE },
      { agora: () => AGORA_BASE },
    )
    expect(encBento.ok).toBe(true)

    const foraDaJanela = new Date(
      AGORA_BASE.getTime() - (JANELA_DIAS_EVENTOS_VINCULO + 5) * 24 * 60 * 60 * 1000,
    )
    await banco.db
      .update(eventos)
      .set({ ocorridoEm: foraDaJanela.toISOString() })
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, 'pessoas.vinculo_encerrado'),
          eq(eventos.alvoId, DEMO_IDS.vinculoA4),
        ),
      )

    const resumoFora = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: AGORA_BASE,
      }),
    )
    expect(resumoFora).toEqual({
      eventosAvaliados: 0,
      assinaturasEncerradas: 0,
      assinaturasTransferidas: 0,
      truncado: false,
    })

    const histBentoFora = await listarAssinaturasVinculo(executar, DONO_A, DEMO_IDS.vinculoA4)
    expect(histBentoFora.ok && histBentoFora.dados[0]?.fimEm).toBeNull()

    // (a) Evento dentro da janela encerra a assinatura na data de fim do vínculo.
    const encGabriel = await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA1,
      DEMO_IDS.vinculoA1,
      { motivoSaida: 'mudou_de_cidade', fimEm: AMANHA_BASE },
      { agora: () => AGORA_BASE },
    )
    expect(encGabriel.ok).toBe(true)

    const dentroDaJanela = new Date(AGORA_BASE.getTime() - 5 * 24 * 60 * 60 * 1000)
    await banco.db
      .update(eventos)
      .set({ ocorridoEm: dentroDaJanela.toISOString() })
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, 'pessoas.vinculo_encerrado'),
          eq(eventos.alvoId, DEMO_IDS.vinculoA1),
        ),
      )

    const resumoDentro = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: AGORA_BASE,
      }),
    )
    expect(resumoDentro).toEqual({
      eventosAvaliados: 1,
      assinaturasEncerradas: 1,
      assinaturasTransferidas: 0,
      truncado: false,
    })

    const histGabriel = await listarAssinaturasVinculo(executar, DONO_A, DEMO_IDS.vinculoA1)
    expect(histGabriel.ok && histGabriel.dados[0]?.fimEm).toBe(AMANHA_BASE)

    // (c) Reler a mesma janela uma segunda vez continua idempotente.
    const eventosEncerramentoAntes = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.tipo, TIPOS_EVENTO_ASSINATURA.encerrada)))

    const resumoRepetido = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: AGORA_BASE,
      }),
    )
    expect(resumoRepetido).toEqual({
      eventosAvaliados: 1,
      assinaturasEncerradas: 0,
      assinaturasTransferidas: 0,
      truncado: false,
    })

    const eventosEncerramentoDepois = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.tipo, TIPOS_EVENTO_ASSINATURA.encerrada)))
    expect(eventosEncerramentoDepois).toHaveLength(eventosEncerramentoAntes.length)

    // (d) Atingir a página máxima dentro da janela registra aviso operacional sem dado pessoal.
    const encDavi = await encerrarVinculo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA2,
      DEMO_IDS.vinculoA2,
      { motivoSaida: 'financeiro', fimEm: AMANHA_BASE },
      { agora: () => AGORA_BASE },
    )
    expect(encDavi.ok).toBe(true)

    const recenteNaJanela = new Date(AGORA_BASE.getTime() - 24 * 60 * 60 * 1000)
    await banco.db
      .update(eventos)
      .set({ ocorridoEm: recenteNaJanela.toISOString() })
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, 'pessoas.vinculo_encerrado'),
          eq(eventos.alvoId, DEMO_IDS.vinculoA2),
        ),
      )

    const avisoSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const resumoTruncado = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        sincronizarAssinaturasPorEventosVinculoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
          agora: AGORA_BASE,
          limitePorPagina: 1,
          maxPaginas: 1,
        }),
      )
      expect(resumoTruncado.truncado).toBe(true)
      expect(resumoTruncado.eventosAvaliados).toBe(1)
      expect(avisoSpy).toHaveBeenCalledTimes(1)

      const linhaLog = String(avisoSpy.mock.calls[0]?.[0] ?? '')
      const parsed = JSON.parse(linhaLog) as Record<string, unknown>
      expect(parsed).toEqual({
        rota: 'agendador',
        codigo: 'SINCRONIZACAO_ASSINATURAS_LIMITE_PAGINAS',
        espacoId: DEMO_IDS.espacoA,
        eventosAvaliados: 1,
      })
      expect(linhaLog).not.toContain('Gabriel')
      expect(linhaLog).not.toContain('Davi')
      expect(linhaLog).not.toContain('Bento')
    } finally {
      avisoSpy.mockRestore()
    }
  })

  it('trocarPlanoAssinatura encerra a aberta e abre outra na mesma transação; recusa oferta/desconto inativos, sem preço vigente e dupla assinatura aberta', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Troca assinaturaA1 (Mensal Sede, R$ 180) para Pacote 10 aulas (R$ 320, 10 créditos).
    const troca = await trocarPlanoAssinatura(
      executar,
      DONO_A,
      DEMO_IDS.assinaturaA1,
      { ofertaId: DEMO_IDS.ofertaCreditosA, data: HOJE_BASE },
      { agora: AGORA_BASE },
    )
    expect(troca.ok).toBe(true)
    if (!troca.ok) return

    expect(troca.dados.assinaturaAnterior).toMatchObject({
      id: DEMO_IDS.assinaturaA1,
      fimEm: HOJE_BASE,
    })
    expect(troca.dados.assinaturaNova).toMatchObject({
      vinculoId: DEMO_IDS.vinculoA1,
      ofertaId: DEMO_IDS.ofertaCreditosA,
      valorCombinadoCentavos: 32_000,
      creditosSaldo: 10,
      pagadorId: DEMO_IDS.maeA,
      diaVencimento: 10,
      inicioEm: HOJE_BASE,
      fimEm: null,
    })

    // Não permite abrir segunda assinatura aberta no mesmo vínculo (409).
    const duplicada = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA1,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        diaVencimento: 10,
      },
      { agora: AGORA_BASE },
    )
    expect(duplicada).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    // Oferta sem preço vigente na data de início (preço começa no futuro).
    const ofertaFutura = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'Plano Futuro',
        tipo: 'recorrente',
        periodicidade: 'mensal',
        valorCentavos: 19_000,
        valeDesde: REAJUSTE_FUTURO,
      },
      { agora: AGORA_BASE },
    )
    expect(ofertaFutura.ok).toBe(true)
    if (!ofertaFutura.ok) return

    const semPrecoVigente = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: ofertaFutura.dados.id,
        diaVencimento: 1,
        inicioEm: HOJE_BASE,
      },
      { agora: AGORA_BASE },
    )
    expect(semPrecoVigente).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    // Oferta desativada e desconto desativado são recusados em assinatura nova.
    await atualizarOferta(executar, DONO_A, ofertaFutura.dados.id, { ativa: false }, { agora: AGORA_BASE })
    const ofertaInativa = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: ofertaFutura.dados.id,
        diaVencimento: 28,
        inicioEm: REAJUSTE_FUTURO,
      },
      { agora: AGORA_BASE },
    )
    expect(ofertaInativa).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    await atualizarDesconto(executar, DONO_A, DEMO_IDS.descontoIrmaoA, { ativo: false })
    const descontoInativo = await criarAssinatura(
      executar,
      DONO_A,
      {
        vinculoId: DEMO_IDS.vinculoA4,
        ofertaId: DEMO_IDS.ofertaMensalSedeA,
        descontoId: DEMO_IDS.descontoIrmaoA,
        diaVencimento: 28,
      },
      { agora: AGORA_BASE },
    )
    expect(descontoInativo).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
  })

  it('valida limites, CHECKs, índice único parcial e FKs compostas diretamente no banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const executar = criarExecutor(banco)

    // Limites no serviço: dia 0 e 29 recusados; dia 1 e 28 aceitos.
    for (const diaInvalido of [0, 29, -1]) {
      const resp = await criarAssinatura(
        executar,
        DONO_A,
        {
          vinculoId: DEMO_IDS.vinculoA4,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          diaVencimento: diaInvalido,
        },
        { agora: AGORA_BASE },
      )
      expect(resp).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
    }

    // CHECKs no banco (SQLSTATE 23514).
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.assinaturas (
            id, espaco_id, vinculo_id, oferta_id, valor_combinado_centavos,
            pagador_id, recebedor, organizacao_recebedora_id, dia_vencimento, inicio_em
          ) values (
            ${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.vinculoA4}::uuid,
            ${DEMO_IDS.ofertaMensalSedeA}::uuid, 18000, ${DEMO_IDS.carlaA}::uuid,
            'outro', null, 10, ${HOJE_BASE}::date
          )
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.assinaturas (
            id, espaco_id, vinculo_id, oferta_id, valor_combinado_centavos,
            pagador_id, recebedor, organizacao_recebedora_id, dia_vencimento, inicio_em
          ) values (
            ${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.vinculoA4}::uuid,
            ${DEMO_IDS.ofertaMensalSedeA}::uuid, 18000, ${DEMO_IDS.carlaA}::uuid,
            'organizacao', null, 10, ${HOJE_BASE}::date
          )
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.assinaturas (
            id, espaco_id, vinculo_id, oferta_id, valor_combinado_centavos,
            pagador_id, recebedor, organizacao_recebedora_id, dia_vencimento, inicio_em
          ) values (
            ${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.vinculoA4}::uuid,
            ${DEMO_IDS.ofertaMensalSedeA}::uuid, 18000, ${DEMO_IDS.carlaA}::uuid,
            'espaco', ${DEMO_IDS.organizacaoColegioX}::uuid, 10, ${HOJE_BASE}::date
          )
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.assinaturas (
            id, espaco_id, vinculo_id, oferta_id, valor_combinado_centavos,
            pagador_id, recebedor, organizacao_recebedora_id, dia_vencimento, inicio_em
          ) values (
            ${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.vinculoA4}::uuid,
            ${DEMO_IDS.ofertaMensalSedeA}::uuid, 18000, ${DEMO_IDS.carlaA}::uuid,
            'espaco', null, 29, ${HOJE_BASE}::date
          )
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.assinaturas (
            id, espaco_id, vinculo_id, oferta_id, valor_combinado_centavos,
            pagador_id, recebedor, organizacao_recebedora_id, dia_vencimento, inicio_em
          ) values (
            ${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.vinculoA4}::uuid,
            ${DEMO_IDS.ofertaMensalSedeA}::uuid, -1, ${DEMO_IDS.carlaA}::uuid,
            'espaco', null, 10, ${HOJE_BASE}::date
          )
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.assinaturas (
            id, espaco_id, vinculo_id, oferta_id, valor_combinado_centavos,
            pagador_id, recebedor, organizacao_recebedora_id, dia_vencimento, inicio_em, fim_em
          ) values (
            ${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.vinculoA4}::uuid,
            ${DEMO_IDS.ofertaMensalSedeA}::uuid, 18000, ${DEMO_IDS.carlaA}::uuid,
            'espaco', null, 10, ${AMANHA_BASE}::date, ${HOJE_BASE}::date
          )
        `),
      '23514',
    )
    // Assinatura aberta (fim_em IS NULL) exige pagador_id preenchido (CHECK assinaturas_pagador_obrigatorio_aberta).
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.assinaturas (
            id, espaco_id, vinculo_id, oferta_id, valor_combinado_centavos,
            pagador_id, recebedor, organizacao_recebedora_id, dia_vencimento, inicio_em, fim_em
          ) values (
            ${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.vinculoA4}::uuid,
            ${DEMO_IDS.ofertaMensalSedeA}::uuid, 18000, null,
            'espaco', null, 10, ${HOJE_BASE}::date, null
          )
        `),
      '23514',
    )

    // Índice único parcial recusa segunda assinatura aberta no mesmo vínculo (23505).
    await esperarErroPg(
      () =>
        banco!.db.insert(assinaturas).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          vinculoId: DEMO_IDS.vinculoA1,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          descontoId: null,
          valorCombinadoCentavos: 18_000,
          pagadorId: DEMO_IDS.maeA,
          recebedor: 'espaco',
          organizacaoRecebedoraId: null,
          diaVencimento: 10,
          creditosSaldo: null,
          inicioEm: HOJE_BASE,
          fimEm: null,
        }),
      '23505',
    )

    // FKs compostas recusam referências de outro espaço (23503).
    await esperarErroPg(
      () =>
        banco!.db.insert(assinaturas).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          vinculoId: DEMO_IDS.vinculoB1,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          descontoId: null,
          valorCombinadoCentavos: 18_000,
          pagadorId: DEMO_IDS.maeA,
          recebedor: 'espaco',
          organizacaoRecebedoraId: null,
          diaVencimento: 10,
          creditosSaldo: null,
          inicioEm: HOJE_BASE,
          fimEm: null,
        }),
      '23503',
    )
    await esperarErroPg(
      () =>
        banco!.db.insert(assinaturas).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          vinculoId: DEMO_IDS.vinculoA4,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          descontoId: null,
          valorCombinadoCentavos: 18_000,
          pagadorId: DEMO_IDS.carlaA,
          recebedor: 'organizacao',
          organizacaoRecebedoraId: DEMO_IDS.organizacaoB,
          diaVencimento: 10,
          creditosSaldo: null,
          inicioEm: HOJE_BASE,
          fimEm: null,
        }),
      '23503',
    )
  })

  it('rotas demo de assinaturas cobrem o fluxo completo, devolvem 403 para equipe e 404 fora de desenvolvimento/teste ou com bloco desligado', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_BASE })
    const { app, env, autenticar } = await prepararAppHttp(banco, AGORA_BASE)
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipeA = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    // Equipe recebe 403 em todas as rotas demo de assinaturas.
    for (const [metodo, caminho, corpo] of [
      ['POST', '/api/demo/assinaturas', { vinculoId: DEMO_IDS.vinculoA4, ofertaId: DEMO_IDS.ofertaMensalSedeA, diaVencimento: 10 }],
      ['POST', '/api/demo/assinaturas/trocar', { assinaturaId: DEMO_IDS.assinaturaA1, ofertaId: DEMO_IDS.ofertaCreditosA }],
      ['POST', '/api/demo/assinaturas/sincronizar', {}],
      ['GET', '/api/demo/assinaturas/a-cobrar', undefined],
      ['GET', `/api/demo/assinaturas/vinculo/${DEMO_IDS.vinculoA1}`, undefined],
    ] as const) {
      const resp = await app.request(
        `http://localhost${caminho}`,
        {
          method: metodo,
          headers: {
            Cookie: cookieEquipeA,
            ...(corpo ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(corpo ? { body: JSON.stringify(corpo) } : {}),
        },
        env,
      )
      expect(resp.status).toBe(403)
    }

    // Fora de desenvolvimento/teste devolve 404 antes de executar.
    for (const ambienteProibido of ['producao', 'staging', '', undefined]) {
      const resp = await app.request(
        'http://localhost/api/demo/assinaturas/a-cobrar',
        { headers: { Cookie: cookieDonoA } },
        { ...env, AMBIENTE: ambienteProibido },
      )
      expect(resp.status).toBe(404)
    }

    // Fluxo completo do "Como testar": criar assinatura -> encerrar vínculo -> sincronizar -> conferir fimEm.
    const criarResp = await app.request(
      'http://localhost/api/demo/assinaturas',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDonoA },
        body: JSON.stringify({
          vinculoId: DEMO_IDS.vinculoA4,
          ofertaId: DEMO_IDS.ofertaMensalSedeA,
          descontoId: DEMO_IDS.descontoIrmaoA,
          diaVencimento: 10,
        }),
      },
      env,
    )
    expect(criarResp.status).toBe(201)
    expect(criarResp.headers.get('cache-control')).toBe('no-store')
    const { assinatura: criada } = (await criarResp.json()) as { assinatura: AssinaturaDto }
    expect(criada.valorCombinadoCentavos).toBe(16_200)

    const encerrarVincResp = await app.request(
      'http://localhost/api/demo/vinculos/encerrar',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDonoA },
        body: JSON.stringify({
          pessoaId: DEMO_IDS.bentoA,
          vinculoId: DEMO_IDS.vinculoA4,
          motivoSaida: 'horario',
          fimEm: AMANHA_BASE,
        }),
      },
      env,
    )
    expect(encerrarVincResp.status).toBe(200)

    const syncResp = await app.request(
      'http://localhost/api/demo/assinaturas/sincronizar',
      {
        method: 'POST',
        headers: { Cookie: cookieDonoA },
      },
      env,
    )
    expect(syncResp.status).toBe(200)
    const { sincronizacao } = (await syncResp.json()) as {
      sincronizacao: { assinaturasEncerradas: number; assinaturasTransferidas: number }
    }
    expect(sincronizacao.assinaturasEncerradas).toBe(1)

    const consultarResp = await app.request(
      `http://localhost/api/demo/assinaturas/vinculo/${DEMO_IDS.vinculoA4}`,
      { headers: { Cookie: cookieDonoA } },
      env,
    )
    expect(consultarResp.status).toBe(200)
    const { assinaturas: lista } = (await consultarResp.json()) as { assinaturas: AssinaturaDto[] }
    expect(lista).toHaveLength(1)
    expect(lista[0]?.fimEm).toBe(AMANHA_BASE)

    // Rota a-cobrar devolve apenas recebedor='espaco' vigentes.
    const aCobrarResp = await app.request(
      `http://localhost/api/demo/assinaturas/a-cobrar?data=${HOJE_BASE}`,
      { headers: { Cookie: cookieDonoA } },
      env,
    )
    expect(aCobrarResp.status).toBe(200)
    const corpoCobrar = (await aCobrarResp.json()) as {
      dataReferencia: string
      assinaturas: AssinaturaDto[]
    }
    expect(corpoCobrar.dataReferencia).toBe(HOJE_BASE)
    expect(corpoCobrar.assinaturas.every((a) => a.recebedor === 'espaco')).toBe(true)
    expect(corpoCobrar.assinaturas.map((a) => a.id)).not.toContain(DEMO_IDS.assinaturaA3)

    // Rota trocar plano pela demo funciona.
    const trocarResp = await app.request(
      'http://localhost/api/demo/assinaturas/trocar',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDonoA },
        body: JSON.stringify({
          assinaturaId: DEMO_IDS.assinaturaA1,
          ofertaId: DEMO_IDS.ofertaCreditosA,
        }),
      },
      env,
    )
    expect(trocarResp.status).toBe(200)

    // Bloco dinheiro desligado devolve 404.
    await banco.db.execute(sql`
      update public.espacos
      set blocos_ligados = array_remove(blocos_ligados, 'dinheiro')
      where id = ${DEMO_IDS.espacoA}::uuid
    `)
    const blocoDesligado = await app.request(
      'http://localhost/api/demo/assinaturas/a-cobrar',
      { headers: { Cookie: cookieDonoA } },
      env,
    )
    expect(blocoDesligado.status).toBe(404)
  })
})

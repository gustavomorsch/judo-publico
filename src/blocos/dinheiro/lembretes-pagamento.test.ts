import { and, eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { criarApp } from '../../servidor/app.ts'
import { executarRodadaAgendadorNoBanco } from '../../servidor/agendador.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import {
  desfazerEnvioMensagem,
  listarMensagens,
  marcarMensagemEnviada,
  mensagens,
  salvarModeloMensagem,
  TIPO_EVENTO_MENSAGEM_DESCARTADA,
  TIPO_EVENTO_MENSAGEM_PREPARADA,
} from '../comunicacao/index.ts'
import { eventos, tarefas } from '../nucleo/index.ts'
import { criar as criarPessoa, pessoas } from '../pessoas/index.ts'
import { registrarAcordo } from './acordos.ts'
import {
  cancelarCobranca,
  criarCobranca,
  desfazerRecebimento,
  registrarRecebimento,
} from './cobrancas.ts'
import { cobrancas } from './esquema.ts'
import {
  chaveIdempotenciaLembreteCobranca,
  prepararLembretesPagamentoDoEspacoNoBanco,
} from './lembretes-pagamento.ts'
import {
  executarPrepararLembretesPagamento,
  TIPO_TAREFA_PREPARAR_LEMBRETES_PAGAMENTO,
} from './rotinas.ts'

const DONO_A: ContextoSessao = CENARIO_DEMO.donoA
const EQUIPE_A: ContextoSessao = CENARIO_DEMO.equipeA

function criarExecutor(banco: BancoTeste) {
  return <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function executarSistema(banco: BancoTeste, espacoId: string, fn: (tx: TransacaoNodePg) => Promise<unknown>) {
  return comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg))
}

describe('DIN.15: Lembrete de pagamento pelo WhatsApp do dono (rotina, regras e rotas)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1, CA2, CA3 e CA5: prepara lembrete 3 dias antes (com link) e 1 dia depois, ignora paga/cancelada/parcial e reativa após recebimento desfeito', async () => {
    banco = await prepararBanco()
    const agoraSeed = new Date('2026-12-10T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraSeed })
    const executar = criarExecutor(banco)

    // Mês futuro isolado (2027-04) para validar cada regra com relógio simulado.
    // Cobrança 1: vence em 2027-04-15 (3 dias depois de 2027-04-12), da Carla (Ana), COM link de pagamento.
    const cAntesComLink = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-04-15',
        itens: [
          {
            assinaturaId: DEMO_IDS.assinaturaA3,
            descricao: 'Mensal Sede 04/2027',
            competencia: '2027-04-01',
            valorCentavos: 18000,
          },
        ],
      },
      { agora: agoraSeed },
    )
    expect(cAntesComLink.ok).toBe(true)
    if (!cAntesComLink.ok) return
    await banco.db
      .update(cobrancas)
      .set({ linkPagamento: 'https://pag.example/cobranca-carla-15' })
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, cAntesComLink.dados.id)))

    // Cobrança 2: vence em 2027-04-11 (1 dia antes de 2027-04-12), aberta sem recebimento, sem link.
    const cDepoisAberta = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-04-11',
        itens: [
          {
            assinaturaId: null,
            descricao: 'Mensal Sede 04/2027',
            competencia: '2027-04-01',
            valorCentavos: 15000,
          },
        ],
      },
      { agora: agoraSeed },
    )
    expect(cDepoisAberta.ok).toBe(true)
    if (!cDepoisAberta.ok) return

    // Cobrança 3: vence em 2027-04-11, mas JÁ PAGA -> nunca gera lembrete.
    const cDepoisPaga = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-04-11',
        itens: [{ descricao: 'Paga', competencia: '2027-04-01', valorCentavos: 13000 }],
      },
      { agora: agoraSeed },
    )
    expect(cDepoisPaga.ok).toBe(true)
    if (!cDepoisPaga.ok) return
    expect(
      (await registrarRecebimento(executar, DONO_A, cDepoisPaga.dados.id, { valorCentavos: 13000, forma: 'pix' }, { agora: agoraSeed })).ok,
    ).toBe(true)

    // Cobrança 4: vence em 2027-04-11, PARCIAL (tem recebimento ativo) -> não entra em "sem recebimento".
    const cDepoisParcial = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-04-11',
        itens: [{ descricao: 'Parcial', competencia: '2027-04-01', valorCentavos: 14000 }],
      },
      { agora: agoraSeed },
    )
    expect(cDepoisParcial.ok).toBe(true)
    if (!cDepoisParcial.ok) return
    expect(
      (await registrarRecebimento(executar, DONO_A, cDepoisParcial.dados.id, { valorCentavos: 5000, forma: 'pix' }, { agora: agoraSeed })).ok,
    ).toBe(true)

    // Cobrança 5: vence em 2027-04-15, mas CANCELADA -> nunca gera lembrete.
    const cAntesCancelada = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-04-15',
        itens: [{ descricao: 'Cancelada', competencia: '2027-04-01', valorCentavos: 12000 }],
      },
      { agora: agoraSeed },
    )
    expect(cAntesCancelada.ok).toBe(true)
    if (!cAntesCancelada.ok) return
    expect(
      (await cancelarCobranca(executar, DONO_A, cAntesCancelada.dados.id, { motivo: 'duplicada' }, { agora: agoraSeed })).ok,
    ).toBe(true)

    // Cobrança 6: vence em 2027-04-11, paga hoje e depois recebimento DESFEITO -> volta a ser elegível.
    const cDepoisDesfeita = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2027-04-11',
        itens: [{ descricao: 'Desfeita', competencia: '2027-04-01', valorCentavos: 19000 }],
      },
      { agora: agoraSeed },
    )
    expect(cDepoisDesfeita.ok).toBe(true)
    if (!cDepoisDesfeita.ok) return
    const recDesfazer = await registrarRecebimento(
      executar,
      DONO_A,
      cDepoisDesfazerId(cDepoisDesfeita.dados.id),
      { valorCentavos: 19000, forma: 'pix' },
      { agora: agoraSeed },
    )
    expect(recDesfazer.ok).toBe(true)
    if (!recDesfazer.ok) return
    expect(
      (await desfazerRecebimento(executar, DONO_A, cDepoisDesfeita.dados.id, recDesfazer.dados.recebimento.id)).ok,
    ).toBe(true)

    // Roda a rotina sob app_sistema no dia 2027-04-12.
    const agoraRotina = new Date('2027-04-12T12:00:00.000Z')
    const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: agoraRotina,
      }),
    )

    expect(resumo).toMatchObject({
      dataReferencia: '2027-04-12',
      dataVencimentoAntes: '2027-04-15',
      dataVencimentoDepois: '2027-04-11',
      cobrancasAvaliadas: 3,
      mensagensCriadas: 3,
      mensagensJaExistentes: 0,
      lembretesAntesCriados: 1,
      lembretesDepoisCriados: 2,
      ignoradasSemTelefone: 0,
      ignoradasSemTelefoneCobrancasIds: [],
      truncado: false,
    })

    // Lista filtrada por origem 'dinheiro' contém os lembretes prontos com texto, nome da Carla e link wa.me.
    const lista = await listarMensagens(executar, DONO_A, { situacao: 'preparada', origem: 'dinheiro' })
    expect(lista.ok).toBe(true)
    if (!lista.ok) return

    const msgAntes = lista.dados.mensagens.find((m) => m.origemId === cAntesComLink.dados.id)
    expect(msgAntes).toBeDefined()
    expect(msgAntes!.destinatarioNome).toBe('Carla Souza')
    expect(msgAntes!.modeloChave).toBe('lembrete_antes')
    expect(msgAntes!.textoFinal).toContain('Oi, Carla!')
    expect(msgAntes!.textoFinal).toContain('Ana')
    expect(msgAntes!.textoFinal).toContain('R$ 180,00')
    expect(msgAntes!.textoFinal).toContain('15/04/2027')
    expect(msgAntes!.textoFinal).toContain('https://pag.example/cobranca-carla-15')
    expect(msgAntes!.linkWhatsApp).toContain('https://wa.me/5521999990020?text=')

    const msgDepoisCarla = lista.dados.mensagens.find((m) => m.origemId === cDepoisAberta.dados.id)
    expect(msgDepoisCarla).toBeDefined()
    expect(msgDepoisCarla!.modeloChave).toBe('lembrete_depois')
    expect(msgDepoisCarla!.textoFinal).toContain('Carla')
    expect(msgDepoisCarla!.textoFinal).toContain('R$ 150,00')
    expect(msgDepoisCarla!.textoFinal).toContain('11/04/2027')
    expect(msgDepoisCarla!.textoFinal).not.toContain('{{link}}')
    expect(msgDepoisCarla!.textoFinal).not.toContain('Link para pagamento')

    const msgDesfeita = lista.dados.mensagens.find((m) => m.origemId === cDepoisDesfeita.dados.id)
    expect(msgDesfeita).toBeDefined()
    expect(msgDesfeita!.destinatarioNome).toBe('Clara Exemplo')

    // Paga, parcial e cancelada não apareceram.
    const origensIds = lista.dados.mensagens.map((m) => m.origemId)
    expect(origensIds).not.toContain(cDepoisPaga.dados.id)
    expect(origensIds).not.toContain(cDepoisParcial.dados.id)
    expect(origensIds).not.toContain(cAntesCancelada.dados.id)

    // CA2: marcar como enviada atualiza situação e preserva o registro.
    const enviada = await marcarMensagemEnviada(executar, DONO_A, msgAntes!.id, {}, { agora: () => agoraRotina })
    expect(enviada.ok).toBe(true)
    if (!enviada.ok) return
    expect(enviada.dados.situacao).toBe('enviada')

    // CA3 (continuação do "Como testar"): se a cobrança de 15/04 for quitada antes de 16/04,
    // o segundo lembrete em 16/04 não é criado.
    expect(
      (await registrarRecebimento(executar, DONO_A, cAntesComLink.dados.id, { valorCentavos: 18000, forma: 'pix' }, { agora: agoraRotina })).ok,
    ).toBe(true)

    const resumoDiaSeguinte = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-04-16T12:00:00.000Z'),
      }),
    )
    expect(resumoDiaSeguinte.mensagensCriadas).toBe(0)
  })

  it('CA4: rodar duas vezes no mesmo dia e em dias seguidos nunca duplica o mesmo lembrete para a mesma cobrança', async () => {
    banco = await prepararBanco()
    const agoraSeed = new Date('2026-12-10T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraSeed })
    const executar = criarExecutor(banco)

    const cob = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-05-20',
        itens: [{ descricao: 'Mensalidade 05/2027', competencia: '2027-05-01', valorCentavos: 18000 }],
      },
      { agora: agoraSeed },
    )
    expect(cob.ok).toBe(true)
    if (!cob.ok) return

    // 1a execução em 2027-05-17 (3 dias antes): cria lembrete_antes.
    const r1 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-05-17T09:00:00.000Z'),
      }),
    )
    expect(r1.mensagensCriadas).toBe(1)
    expect(r1.mensagensJaExistentes).toBe(0)

    // 2a execução no mesmo dia: devolve existente sem duplicar.
    const r2 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-05-17T18:00:00.000Z'),
      }),
    )
    expect(r2.mensagensCriadas).toBe(0)
    expect(r2.mensagensJaExistentes).toBe(1)

    // Dias seguintes (18, 19, 20): nada novo.
    for (const dia of ['2027-05-18', '2027-05-19', '2027-05-20']) {
      const rDia = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
          agora: new Date(`${dia}T12:00:00.000Z`),
        }),
      )
      expect(rDia.mensagensCriadas).toBe(0)
    }

    // Dia 21 (1 dia depois): cria lembrete_depois uma única vez.
    const rDepois1 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-05-21T09:00:00.000Z'),
      }),
    )
    expect(rDepois1.lembretesDepoisCriados).toBe(1)
    const rDepois2 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-05-21T18:00:00.000Z'),
      }),
    )
    expect(rDepois2.mensagensCriadas).toBe(0)
    expect(rDepois2.mensagensJaExistentes).toBe(1)

    const linhas = await banco.db
      .select({ chave: mensagens.chaveIdempotencia, modelo: mensagens.modeloChave })
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.origemId, cob.dados.id)))
    expect(linhas.map((l) => l.chave).sort()).toEqual([
      chaveIdempotenciaLembreteCobranca('lembrete_antes', cob.dados.id, '2027-05-20'),
      chaveIdempotenciaLembreteCobranca('lembrete_depois', cob.dados.id, '2027-05-20'),
    ])
  })

  it('trata pagador sem telefone sem derrubar a rotina, logando apenas IDs sem nome nem telefone', async () => {
    banco = await prepararBanco()
    const agoraSeed = new Date('2026-12-10T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraSeed })
    const executar = criarExecutor(banco)

    const semTel = await criarPessoa(executar, DONO_A, {
      nome: 'Marcos Sem Telefone',
      email: 'marcos-sem-tel@demo.example',
      origem: 'indicacao',
    })
    expect(semTel.ok).toBe(true)
    if (!semTel.ok) return

    const cSemTel = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: semTel.dados.id,
        vencimento: '2027-06-15',
        itens: [{ descricao: 'Sem telefone', competencia: '2027-06-01', valorCentavos: 16000 }],
      },
      { agora: agoraSeed },
    )
    const cComTel = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-06-15',
        itens: [{ descricao: 'Com telefone', competencia: '2027-06-01', valorCentavos: 18000 }],
      },
      { agora: agoraSeed },
    )
    expect(cSemTel.ok && cComTel.ok).toBe(true)
    if (!cSemTel.ok || !cComTel.ok) return

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-06-12T12:00:00.000Z'),
      }),
    )

    expect(resumo.cobrancasAvaliadas).toBe(2)
    expect(resumo.mensagensCriadas).toBe(1)
    expect(resumo.ignoradasSemTelefone).toBe(1)
    expect(resumo.ignoradasSemTelefoneCobrancasIds).toEqual([cSemTel.dados.id])

    const logs = warnSpy.mock.calls.map((args) => String(args[0] ?? '')).join('\n')
    expect(logs).toContain('LEMBRETE_PAGAMENTO_SEM_TELEFONE')
    expect(logs).toContain(cSemTel.dados.id)
    expect(logs).not.toContain('Marcos Sem Telefone')
    expect(logs).not.toContain('99999')
  })

  it('CA5 + modelo personalizado: substitui {{link}} quando existe e remove linha/placeholder quando não existe, sem alterar modelos salvos', async () => {
    banco = await prepararBanco()
    const agoraSeed = new Date('2026-12-10T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraSeed })
    const executar = criarExecutor(banco)

    const textoPersonalizado =
      'Fala, {{responsavel}}! Mensalidade de {{aluno}} ({{valor}}) vence em {{vencimento}}.\nPague por aqui: {{link}}\nQualquer coisa me chama, {{escola}}.'
    const salvo = await salvarModeloMensagem(executar, DONO_A, 'lembrete_antes', {
      texto: textoPersonalizado,
    })
    expect(salvo.ok).toBe(true)

    const cComLink = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-07-10',
        itens: [{ descricao: 'Com link', competencia: '2027-07-01', valorCentavos: 18000 }],
      },
      { agora: agoraSeed },
    )
    const cSemLink = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2027-07-10',
        itens: [{ descricao: 'Sem link', competencia: '2027-07-01', valorCentavos: 18000 }],
      },
      { agora: agoraSeed },
    )
    expect(cComLink.ok && cSemLink.ok).toBe(true)
    if (!cComLink.ok || !cSemLink.ok) return
    await banco.db
      .update(cobrancas)
      .set({ linkPagamento: 'https://pag.example/pix-personalizado' })
      .where(and(eq(cobrancas.espacoId, DEMO_IDS.espacoA), eq(cobrancas.id, cComLink.dados.id)))

    const resumo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-07-07T12:00:00.000Z'),
      }),
    )
    expect(resumo.mensagensCriadas).toBe(2)

    const lista = await listarMensagens(executar, DONO_A, { situacao: 'preparada', origem: 'dinheiro' })
    expect(lista.ok).toBe(true)
    if (!lista.ok) return

    const msgCom = lista.dados.mensagens.find((m) => m.origemId === cComLink.dados.id)!
    expect(msgCom.textoFinal).toBe(
      'Fala, Carla! Mensalidade de Carla (R$ 180,00) vence em 10/07/2027.\nPague por aqui: https://pag.example/pix-personalizado\nQualquer coisa me chama, Judô Exemplo.',
    )
    // Não duplicou o link no final.
    expect(msgCom.textoFinal.match(/https:\/\/pag\.example\/pix-personalizado/g)).toHaveLength(1)

    const msgSem = lista.dados.mensagens.find((m) => m.origemId === cSemLink.dados.id)!
    expect(msgSem.textoFinal).toBe(
      'Fala, Clara! Mensalidade de Clara (R$ 180,00) vence em 10/07/2027.\nQualquer coisa me chama, Judô Exemplo.',
    )
    expect(msgSem.textoFinal).not.toContain('{{link}}')
    expect(msgSem.textoFinal).not.toContain('Pague por aqui')

    // O2: modelo curto personalizado com {{responsavel}} antes de ":" e {{link}} sem link preserva o texto e cria o lembrete.
    const salvoCurto = await salvarModeloMensagem(executar, DONO_A, 'lembrete_depois', {
      texto: 'Oi, {{responsavel}}, pague aqui: {{link}}',
    })
    expect(salvoCurto.ok).toBe(true)

    const cCurtaSemLink = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-07-06',
        itens: [{ descricao: 'Curta sem link', competencia: '2027-07-01', valorCentavos: 12000 }],
      },
      { agora: agoraSeed },
    )
    expect(cCurtaSemLink.ok).toBe(true)
    if (!cCurtaSemLink.ok) return

    const resumoCurto = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-07-07T12:00:00.000Z'),
      }),
    )
    expect(resumoCurto.lembretesDepoisCriados).toBe(1)

    const listaCurta = await listarMensagens(executar, DONO_A, { situacao: 'preparada', origem: 'dinheiro' })
    expect(listaCurta.ok).toBe(true)
    if (!listaCurta.ok) return
    const msgCurta = listaCurta.dados.mensagens.find((m) => m.origemId === cCurtaSemLink.dados.id)
    expect(msgCurta?.textoFinal).toBe('Oi, Carla, pague aqui')
  })

  it('O1 (CA3): descarta lembretes preparados na baixa, no cancelamento e em acordos (nova data, desconto e parcelamento), mantendo enviadas intactas', async () => {
    banco = await prepararBanco()
    const agoraSeed = new Date('2026-12-10T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraSeed })
    const executar = criarExecutor(banco)

    // Cria 6 cobranças vencendo em 2027-08-20 (3 dias após 2027-08-17):
    // 1) paga após preparo; 2) cancelada após preparo; 3) acordo nova_data;
    // 4) acordo desconto; 5) acordo parcelamento; 6) já enviada antes da baixa.
    const criarCob = (descricao: string) =>
      criarCobranca(
        executar,
        DONO_A,
        {
          pagadorId: DEMO_IDS.carlaA,
          vencimento: '2027-08-20',
          itens: [{ descricao, competencia: '2027-08-01', valorCentavos: 20000 }],
        },
        { agora: agoraSeed },
      )

    const cPaga = await criarCob('Cobrança paga após preparo')
    const cCancelada = await criarCob('Cobrança cancelada após preparo')
    const cNovaData = await criarCob('Cobrança acordo nova data')
    const cDesconto = await criarCob('Cobrança acordo desconto')
    const cParcelada = await criarCob('Cobrança acordo parcelamento')
    const cJaEnviada = await criarCob('Cobrança já enviada antes da baixa')
    if (
      !cPaga.ok ||
      !cCancelada.ok ||
      !cNovaData.ok ||
      !cDesconto.ok ||
      !cParcelada.ok ||
      !cJaEnviada.ok
    ) {
      throw new Error('Falha ao criar cobranças do cenário O1')
    }

    const agoraDia17 = new Date('2027-08-17T09:00:00.000Z')
    const resumo17 = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: agoraDia17,
      }),
    )
    expect(resumo17.mensagensCriadas).toBe(6)

    const listaInicial = await listarMensagens(executar, DONO_A, { situacao: 'preparada', origem: 'dinheiro' })
    expect(listaInicial.ok).toBe(true)
    if (!listaInicial.ok) return
    const msgPaga = listaInicial.dados.mensagens.find((m) => m.origemId === cPaga.dados.id)!
    const msgJaEnviada = listaInicial.dados.mensagens.find((m) => m.origemId === cJaEnviada.dados.id)!

    // Marca a 6ª como enviada antes da baixa: histórico de enviada deve permanecer intacto.
    expect((await marcarMensagemEnviada(executar, DONO_A, msgJaEnviada.id, {}, { agora: () => agoraDia17 })).ok).toBe(
      true,
    )

    // 1) Baixa na 1ª e na 6ª cobrança.
    expect(
      (await registrarRecebimento(executar, DONO_A, cPaga.dados.id, { valorCentavos: 20000, forma: 'pix' }, { agora: agoraDia17 })).ok,
    ).toBe(true)
    expect(
      (await registrarRecebimento(executar, DONO_A, cJaEnviada.dados.id, { valorCentavos: 20000, forma: 'pix' }, { agora: agoraDia17 })).ok,
    ).toBe(true)

    // 2) Cancelamento da 2ª cobrança.
    expect((await cancelarCobranca(executar, DONO_A, cCancelada.dados.id, { motivo: 'duplicada' }, { agora: agoraDia17 })).ok).toBe(true)

    // 3) Acordo nova_data na 3ª (2027-08-20 -> 2027-08-30).
    expect(
      (
        await registrarAcordo(
          executar,
          DONO_A,
          cNovaData.dados.id,
          { tipo: 'nova_data', vencimentoNovo: '2027-08-30' },
          { agora: agoraDia17 },
        )
      ).ok,
    ).toBe(true)

    // 4) Acordo desconto na 4ª.
    expect(
      (
        await registrarAcordo(
          executar,
          DONO_A,
          cDesconto.dados.id,
          { tipo: 'desconto', valorCentavos: 3000, motivo: 'negociacao' },
          { agora: agoraDia17 },
        )
      ).ok,
    ).toBe(true)

    // 5) Acordo parcelamento na 5ª (em 2 parcelas: 2027-09-05 e 2027-09-20).
    const acordoParcelas = await registrarAcordo(
      executar,
      DONO_A,
      cParcelada.dados.id,
      { tipo: 'parcelamento', vencimentos: ['2027-09-05', '2027-09-20'] },
      { agora: agoraDia17 },
    )
    expect(acordoParcelas.ok).toBe(true)
    if (!acordoParcelas.ok) return
    const [parcela1] = acordoParcelas.dados.parcelas
    expect(parcela1).toBeDefined()

    // Nenhuma das 5 cobranças descartadas aparece em "preparada" nem em "todas".
    const listaPreparadas = await listarMensagens(executar, DONO_A, { situacao: 'preparada', origem: 'dinheiro' })
    const listaTodas = await listarMensagens(executar, DONO_A, { situacao: 'todas', origem: 'dinheiro' })
    const listaEnviadas = await listarMensagens(executar, DONO_A, { situacao: 'enviada', origem: 'dinheiro' })
    expect(listaPreparadas.ok && listaTodas.ok && listaEnviadas.ok).toBe(true)
    if (!listaPreparadas.ok || !listaTodas.ok || !listaEnviadas.ok) return

    const idsDescartadas = [
      cPaga.dados.id,
      cCancelada.dados.id,
      cNovaData.dados.id,
      cDesconto.dados.id,
      cParcelada.dados.id,
    ]
    for (const idCob of idsDescartadas) {
      expect(listaPreparadas.dados.mensagens.some((m) => m.origemId === idCob)).toBe(false)
      expect(listaTodas.dados.mensagens.some((m) => m.origemId === idCob)).toBe(false)
    }
    expect(listaPreparadas.dados.mensagens.some((m) => m.origemId === cJaEnviada.dados.id)).toBe(false)
    expect(listaTodas.dados.mensagens.some((m) => m.id === msgJaEnviada.id)).toBe(true)
    expect(listaEnviadas.dados.mensagens.some((m) => m.id === msgJaEnviada.id)).toBe(true)
    expect(listaPreparadas.dados.contagens.preparadas).toBe(listaInicial.dados.contagens.preparadas - 6)
    expect(listaPreparadas.dados.contagens.enviadas).toBe(listaInicial.dados.contagens.enviadas + 1)

    // Tentar enviar ou desfazer mensagem descartada devolve 409 CONFLICT.
    const tentativaEnviar = await marcarMensagemEnviada(executar, DONO_A, msgPaga.id, {}, { agora: () => agoraDia17 })
    expect(tentativaEnviar.ok).toBe(false)
    if (!tentativaEnviar.ok) expect(tentativaEnviar.status).toBe(409)

    const tentativaDesfazer = await desfazerEnvioMensagem(executar, DONO_A, msgPaga.id, { agora: () => agoraDia17 })
    expect(tentativaDesfazer.ok).toBe(false)
    if (!tentativaDesfazer.ok) expect(tentativaDesfazer.status).toBe(409)

    // Equipe não vê eventos comunicacao.mensagem_descartada (RLS RESTRICTIVE na migration 0115).
    const eventosDescarteDono = await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      tx.select({ id: eventos.id }).from(eventos).where(eq(eventos.tipo, TIPO_EVENTO_MENSAGEM_DESCARTADA)),
    )
    expect(eventosDescarteDono).toHaveLength(5)
    const eventosDescarteEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx.select({ id: eventos.id }).from(eventos).where(eq(eventos.tipo, TIPO_EVENTO_MENSAGEM_DESCARTADA)),
    )
    expect(eventosDescarteEquipe).toEqual([])

    // Em 2027-08-27 (3 dias antes da nova data 2027-08-30), cNovaData recebe novo lembrete com a data atualizada.
    const resumoNovaData = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-08-27T09:00:00.000Z'),
      }),
    )
    expect(resumoNovaData.lembretesAntesCriados).toBe(1)

    // Em 2027-09-02 (3 dias antes da 1ª parcela 2027-09-05), a parcela nova recebe seu lembrete (R$ 100,00).
    const resumoParcela = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-09-02T09:00:00.000Z'),
      }),
    )
    expect(resumoParcela.lembretesAntesCriados).toBe(1)

    const listaFinal = await listarMensagens(executar, DONO_A, { situacao: 'preparada', origem: 'dinheiro' })
    expect(listaFinal.ok).toBe(true)
    if (!listaFinal.ok) return
    const msgNovaDataAtualizada = listaFinal.dados.mensagens.find((m) => m.origemId === cNovaData.dados.id)
    expect(msgNovaDataAtualizada?.textoFinal).toContain('30/08/2027')
    const msgParcela1 = listaFinal.dados.mensagens.find((m) => m.origemId === parcela1!.id)
    expect(msgParcela1?.textoFinal).toContain('R$ 100,00')
    expect(msgParcela1?.textoFinal).toContain('05/09/2027')
  })

  it('virada de mês/ano, fuso horário do espaço, acordos (nova data, desconto e parcelamento) e dataLocal no executor', async () => {
    banco = await prepararBanco()
    const agoraSeed = new Date('2026-12-10T15:00:00.000Z')
    await semearEspacosDemo(banco.db, { agora: agoraSeed })
    const executar = criarExecutor(banco)

    // Virada de ano: 2026-12-30T01:30:00Z ainda é 2026-12-29 22:30 em America/Sao_Paulo.
    // +3 dias = 2027-01-01; -1 dia = 2026-12-28.
    const cAnoNovo = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-01-01',
        itens: [{ descricao: 'Mensalidade 01/2027', competencia: '2027-01-01', valorCentavos: 18000 }],
      },
      { agora: agoraSeed },
    )
    const cDez28 = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.maeA,
        vencimento: '2026-12-28',
        itens: [{ descricao: 'Mensalidade 12/2026', competencia: '2026-12-01', valorCentavos: 18000 }],
      },
      { agora: agoraSeed },
    )
    expect(cAnoNovo.ok && cDez28.ok).toBe(true)
    if (!cAnoNovo.ok || !cDez28.ok) return

    // Acordo de nova data move vencimento de 2026-12-28 para 2027-01-05 + desconto de R$ 20,00.
    const acordoNovaData = await registrarAcordo(
      executar,
      DONO_A,
      cDez28.dados.id,
      { tipo: 'nova_data', vencimentoNovo: '2027-01-05' },
      { agora: new Date('2026-12-29T12:00:00.000Z') },
    )
    expect(acordoNovaData.ok).toBe(true)
    const acordoDesconto = await registrarAcordo(
      executar,
      DONO_A,
      cDez28.dados.id,
      { tipo: 'desconto', valorCentavos: 2000, motivo: 'negociacao' },
      { agora: new Date('2026-12-29T12:00:00.000Z') },
    )
    expect(acordoDesconto.ok).toBe(true)

    const resumoVirada = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2026-12-30T01:30:00.000Z'), // 2026-12-29 em America/Sao_Paulo
      }),
    )
    expect(resumoVirada.dataReferencia).toBe('2026-12-29')
    expect(resumoVirada.dataVencimentoAntes).toBe('2027-01-01')
    expect(resumoVirada.dataVencimentoDepois).toBe('2026-12-28')
    // Apenas cAnoNovo entra em 29/12; cDez28 foi reagendada para 05/01 pelo acordo!
    expect(resumoVirada.lembretesAntesCriados).toBe(1)
    expect(resumoVirada.lembretesDepoisCriados).toBe(0)

    // Em 02/01/2027 (3 dias antes da nova data 05/01/2027), cDez28 dispara com o valor já descontado (R$ 160,00).
    const resumoAcordo = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      prepararLembretesPagamentoDoEspacoNoBanco(tx as unknown as TransacaoNodePg, DEMO_IDS.espacoA, {
        agora: new Date('2027-01-02T12:00:00.000Z'),
      }),
    )
    expect(resumoAcordo.lembretesAntesCriados).toBe(1)

    const lista = await listarMensagens(executar, DONO_A, { situacao: 'preparada', origem: 'dinheiro' })
    expect(lista.ok).toBe(true)
    if (!lista.ok) return
    const msgAcordo = lista.dados.mensagens.find((m) => m.origemId === cDez28.dados.id)!
    expect(msgAcordo.textoFinal).toContain('R$ 160,00')
    expect(msgAcordo.textoFinal).toContain('05/01/2027')

    // Parcelamento cancela a cobrança original e cria parcelas abertas que recebem lembrete na data delas.
    const cParaParcelar = await criarCobranca(
      executar,
      DONO_A,
      {
        pagadorId: DEMO_IDS.carlaA,
        vencimento: '2027-01-10',
        itens: [{ descricao: 'Mensalidade 01/2027 parcelada', competencia: '2027-01-01', valorCentavos: 24000 }],
      },
      { agora: agoraSeed },
    )
    expect(cParaParcelar.ok).toBe(true)
    if (!cParaParcelar.ok) return
    const parcelamento = await registrarAcordo(
      executar,
      DONO_A,
      cParaParcelar.dados.id,
      { tipo: 'parcelamento', vencimentos: ['2027-01-15', '2027-01-25'] },
      { agora: new Date('2027-01-05T12:00:00.000Z') },
    )
    expect(parcelamento.ok).toBe(true)
    if (!parcelamento.ok) return

    // Executor respeita tarefa.dados.dataLocal mesmo quando retentado no dia seguinte (agora = 13/01, dataLocal = 12/01 -> 3 dias antes de 15/01).
    const agoraRetry = new Date('2027-01-13T12:00:00.000Z')
    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, async (tx) => {
      await executarPrepararLembretesPagamento({
        tx: tx as unknown as TransacaoNodePg,
        agora: agoraRetry,
        tarefa: {
          id: '019a0000-0000-7000-8000-000000009999',
          espacoId: DEMO_IDS.espacoA,
          tipo: TIPO_TAREFA_PREPARAR_LEMBRETES_PAGAMENTO,
          dados: { dataLocal: '2027-01-12' },
          situacao: 'rodando',
          chaveIdempotencia: `${TIPO_TAREFA_PREPARAR_LEMBRETES_PAGAMENTO}:2027-01-12`,
          tentativas: 2,
          proximaTentativaEm: agoraRetry,
          ultimoErro: null,
          iniciadaEm: agoraRetry,
          concluidaEm: null,
          criadoEm: agoraRetry,
          atualizadoEm: agoraRetry,
        },
      })
    })

    const listaPosParcelamento = await listarMensagens(executar, DONO_A, { situacao: 'preparada', origem: 'dinheiro' })
    expect(listaPosParcelamento.ok).toBe(true)
    if (!listaPosParcelamento.ok) return
    const [primeiraParcela] = parcelamento.dados.parcelas
    expect(listaPosParcelamento.dados.mensagens.some((m) => m.origemId === cParaParcelar.dados.id)).toBe(false)
    expect(listaPosParcelamento.dados.mensagens.some((m) => m.origemId === primeiraParcela!.id)).toBe(true)
  })

  it('integração agendador diário, rota demo (200/403/404) e isolamento de equipe em mensagens e eventos', async () => {
    banco = await prepararBanco()
    const agoraBase = new Date('2026-12-17T09:00:00.000Z') // 06:00 em America/Sao_Paulo (cron diário)
    await semearEspacosDemo(banco.db, { agora: agoraBase })

    // 1. Disparo real do agendador diário executa dinheiro.preparar_lembretes_pagamento sob app_sistema.
    const rodada = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'diaria',
      agora: agoraBase,
    })
    expect(rodada.feitas).toBeGreaterThan(0)

    const tarefasLembrete = await banco.db
      .select({ tipo: tarefas.tipo, situacao: tarefas.situacao, chave: tarefas.chaveIdempotencia })
      .from(tarefas)
      .where(
        and(
          eq(tarefas.espacoId, DEMO_IDS.espacoA),
          eq(tarefas.tipo, TIPO_TAREFA_PREPARAR_LEMBRETES_PAGAMENTO),
        ),
      )
    expect(tarefasLembrete).toEqual([
      {
        tipo: TIPO_TAREFA_PREPARAR_LEMBRETES_PAGAMENTO,
        situacao: 'feita',
        chave: `${TIPO_TAREFA_PREPARAR_LEMBRETES_PAGAMENTO}:2026-12-17`,
      },
    ])

    // Seed tem cobrancaLembreteAntesA (hoje+3) e cobrancaLembreteDepoisA (hoje-1); a paga fica de fora.
    const msgsCriadas = await banco.db
      .select({ origemId: mensagens.origemId, modeloChave: mensagens.modeloChave, textoFinal: mensagens.textoFinal })
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.origemBloco, 'dinheiro')))
    const origens = msgsCriadas.map((m) => m.origemId)
    expect(origens).toContain(DEMO_IDS.cobrancaLembreteAntesA)
    expect(origens).toContain(DEMO_IDS.cobrancaLembreteDepoisA)
    expect(origens).not.toContain(DEMO_IDS.cobrancaLembretePagaCarlaA)

    const msgAntesSeed = msgsCriadas.find((m) => m.origemId === DEMO_IDS.cobrancaLembreteAntesA)!
    expect(msgAntesSeed.textoFinal).toContain('Carla')
    expect(msgAntesSeed.textoFinal).toContain('Ana')
    expect(msgAntesSeed.textoFinal).toContain('https://pag.exemplo.invalid/cobranca-carla-antes')

    // 2. Equipe não vê nenhuma mensagem de dinheiro nem eventos comunicacao.mensagem_preparada no banco.
    const msgsEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx.select({ id: mensagens.id }).from(mensagens),
    )
    expect(msgsEquipe).toEqual([])

    const eventosEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx
        .select({ id: eventos.id })
        .from(eventos)
        .where(eq(eventos.tipo, TIPO_EVENTO_MENSAGEM_PREPARADA)),
    )
    expect(eventosEquipe).toEqual([])

    // 3. Rota demo POST /api/demo/cobrancas/lembretes: 200 para dono, 403 para equipe, 404 em produção.
    const codigos: Array<{ email: string; codigo: string }> = []
    const promessasEmail: Promise<unknown>[] = []
    const segredo = 'segredo-teste-lembretes-din15-com-mais-de-32-caracteres'
    const envTeste: Bindings = {
      AMBIENTE: 'teste',
      BETTER_AUTH_SECRET: segredo,
      RESEND_API_KEY: 're_teste_din15',
      EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
      LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    }
    const envProducao: Bindings = { ...envTeste, AMBIENTE: 'producao' }

    const app = criarApp({
      agora: () => agoraBase,
      executarBancoAuth: (_env, fn) =>
        comBancoAuthNoBanco(banco!.db, (tx) => fn(tx as unknown as TransacaoAuth)),
      executarTransacaoUsuario: (_env, usuarioId, fn) =>
        comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
      executarTransacao: (_env, ctx, fn) =>
        comTransacaoNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)),
      executarTransacaoSistema: (_env, espacoId, fn) =>
        executarSistema(banco!, espacoId, fn) as Promise<never>,
      fetchEmail: async (_url, init) => {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
        const match = corpo.text?.match(/\b(\d{6})\b/)
        if (corpo.to?.[0] && match?.[1]) {
          codigos.push({ email: corpo.to[0], codigo: match[1] })
        }
        return new Response(JSON.stringify({ id: 'din15_email' }), { status: 200 })
      },
      agendarSegundoPlano: (p) => {
        promessasEmail.push(p)
      },
    })

    const autenticar = async (email: string) => {
      await app.request(
        'http://localhost/api/auth/pedir-codigo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        },
        envTeste,
      )
      await Promise.all(promessasEmail.splice(0))
      const codigo = codigos.findLast((item) => item.email === email)?.codigo
      expect(codigo).toMatch(/^\d{6}$/)
      const resVer = await app.request(
        'http://localhost/api/auth/verificar-codigo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, codigo }),
        },
        envTeste,
      )
      expect(resVer.status).toBe(200)
      const cookies = (resVer.headers.getSetCookie?.() ?? []).map((c) => c.split(';', 1)[0]!).join('; ')
      return `${cookies}; espaco_ativo=${DEMO_IDS.espacoA}`
    }

    const cookieDono = await autenticar(DEMO_EMAILS.donoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA)

    const resDono = await app.request(
      'http://localhost/api/demo/cobrancas/lembretes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({ data: '2026-12-17' }),
      },
      envTeste,
    )
    expect(resDono.status).toBe(200)
    const corpoDono = (await resDono.json()) as {
      lembretes: { dataReferencia: string; mensagensJaExistentes: number; mensagensCriadas: number }
    }
    expect(corpoDono.lembretes.dataReferencia).toBe('2026-12-17')
    expect(corpoDono.lembretes.mensagensCriadas).toBe(0)
    expect(corpoDono.lembretes.mensagensJaExistentes).toBe(2)

    const resProducao = await app.request(
      'http://localhost/api/demo/cobrancas/lembretes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({}),
      },
      envProducao,
    )
    expect(resProducao.status).toBe(404)

    const resEquipe = await app.request(
      'http://localhost/api/demo/cobrancas/lembretes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
        body: JSON.stringify({}),
      },
      envTeste,
    )
    expect(resEquipe.status).toBe(403)

    // Mantém referências sem warnings em pessoas/cobrancas.
    const totalPessoas = await banco.db.select({ id: pessoas.id }).from(pessoas).limit(1)
    const totalCobrancas = await banco.db.select({ id: cobrancas.id }).from(cobrancas).limit(1)
    expect(totalPessoas.length + totalCobrancas.length).toBeGreaterThan(0)
  })
})

function cDepoisDesfazerId(id: string): string {
  return id
}

import { and, eq } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { gerarCsvTitular } from '../../lib/dados-titular.ts'
import { MODELO_TEXTO_LIVRE } from '../../lib/comunicacao.ts'
import {
  MAPA_MODELO_TIPO_PREFERENCIA,
  MENSAGEM_PESSOA_SAIU_ASSISTIDO,
  resolverTipoPreferenciaEnvio,
  TIPOS_PREFERENCIA_ENVIO,
} from '../../lib/preferencias-envio.ts'
import { explicarFalhaMensagem } from '../../lib/whatsapp.ts'
import { obterModelosMensagemPacote, PACOTES_POR_ID, PACOTE_ARTES_MARCIAIS } from '../../pacotes/index.ts'
import { executarRodadaAgendadorNoBanco, processarTarefaAgoraNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import { assinarCorpoHmacSha256 } from '../../servidor/hmac.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { aceites, termos, termoVersoes } from '../documentos/index.ts'
import {
  CABECALHO_ASSINATURA_META,
  cifrarCredencialConexao,
  conexoes,
  ehPedidoSaidaWhatsapp,
  gerarChaveCifraConexaoBase64,
  separarAvisosWhatsapp,
} from '../integracoes/index.ts'
import { avisosRecebidos, eventos, gerarId, tarefas } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'
import { contatosRecebidos } from '../atendimento/index.ts'
import { criarExecutoresEnvioApi, enviarPelaApiNoBanco, TIPO_TAREFA_ENVIAR_API } from './envio-api.ts'
import { janelasWhatsapp, mensagens, preferenciasEnvio } from './esquema.ts'
import { listarMensagens, marcarMensagemEnviada, prepararMensagemNoBanco } from './mensagens.ts'
import {
  atualizarPreferenciaEnvioNoBanco,
  registrarSaidaPorWhatsappNoBanco,
  TIPO_EVENTO_PREFERENCIA_ALTERADA,
} from './preferencias.ts'
import { podeEnviar } from './regras-envio.ts'
import { criarRotasComunicacao } from './rotas.ts'

// Tudo fictício: nenhum ID, número, token ou segredo daqui existe na Meta.
const NUMERO_A = '100000000000001'
const NUMERO_B = '100000000000002'
const CELULAR_CARLA = '5521999990020'
const CELULAR_CARLA_SEM_NONO = '552199990020'
const TOKEN = ['token', 'ficticio', 'com7', 'meta'].join('-')
const SEGREDO_APP = ['segredo', 'ficticio', 'com7', 'app'].join('-')
const DIA = new Date('2026-12-23T15:00:00.000Z')
const NOITE_22H05 = new Date('2026-12-24T01:05:00.000Z')
const MANHA_6H = new Date('2026-12-24T09:00:00.000Z')
const MANHA_8H = new Date('2026-12-24T11:00:00.000Z')

const A = DEMO_IDS.espacoA
const B = DEMO_IDS.espacoB
const CARLA = DEMO_IDS.carlaA
const DONO = CENARIO_DEMO.donoA

let banco: BancoTeste
let env: Bindings
let app: ReturnType<typeof criarApp>
let agora: Date
let enviadosGraph: Array<Record<string, unknown>>
let responderGraph: (corpo: Record<string, unknown>) => Response | Promise<Response>
let logs: string[]
const pendentes: Promise<unknown>[] = []

const comTx = (tx: unknown) => tx as TransacaoNodePg
const sistema = <T,>(fn: (tx: TransacaoNodePg) => Promise<T>, espaco: string = A) =>
  comTransacaoSistemaNoBanco(banco.db, espaco, (tx) => fn(comTx(tx)))
const usuario = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
  comTransacaoNoBanco(banco.db, ctx, (tx) => fn(comTx(tx)))

async function gravarConexao(espacoId: string, numeroId: string) {
  const id = gerarId()
  await banco.db.insert(conexoes).values({
    id,
    espacoId,
    tipo: 'whatsapp',
    provedor: 'meta',
    situacao: 'ativa',
    credencialCifrada: await cifrarCredencialConexao(TOKEN, { espacoId, conexaoId: id }, env.CONEXOES_CHAVE_CIFRA),
    contaExternaId: '200000000000001',
    numeroExternoId: numeroId,
    numeroExibicao: '+55 11 90000-0001',
  })
}

async function aceitarMensagens(pessoaId: string = CARLA, emNomeDe: string = DEMO_IDS.anaA) {
  const [termo] = await banco.db
    .select()
    .from(termos)
    .where(and(eq(termos.espacoId, A), eq(termos.tipo, 'mensagens')))
  const [versao] = await banco.db.select().from(termoVersoes).where(eq(termoVersoes.termoId, termo!.id))
  await banco.db
    .insert(aceites)
    .values({ espacoId: A, termoVersaoId: versao!.id, aceitoPor: pessoaId, emNomeDe, canal: 'link' })
    .onConflictDoNothing()
}

async function enviarWebhookWhatsapp(payload: Record<string, unknown>) {
  const corpoTexto = JSON.stringify(payload)
  const assinatura = await assinarCorpoHmacSha256(SEGREDO_APP, new TextEncoder().encode(corpoTexto))
  const resposta = await app.request(
    '/webhooks/whatsapp',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CABECALHO_ASSINATURA_META]: assinatura,
      },
      body: corpoTexto,
    },
    env,
  )
  await Promise.all(pendentes.splice(0, pendentes.length))
  return resposta
}

function payloadMensagemTexto(opcoes: {
  numeroId?: string
  wamid: string
  from: string
  timestamp: Date
  body: string
  type?: string
  extras?: Record<string, unknown>
}) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: opcoes.numeroId ?? NUMERO_A },
              contacts: [{ wa_id: opcoes.from, profile: { name: 'Carla Perfil' } }],
              messages: [
                {
                  id: opcoes.wamid,
                  from: opcoes.from,
                  timestamp: String(Math.floor(opcoes.timestamp.getTime() / 1000)),
                  type: opcoes.type ?? 'text',
                  text: { body: opcoes.body },
                  ...opcoes.extras,
                },
              ],
            },
          },
        ],
      },
    ],
  }
}

async function rodarEnviosApiPendentes(instante: Date = agora) {
  const pendentesApi = await banco.db
    .select()
    .from(tarefas)
    .where(and(eq(tarefas.tipo, TIPO_TAREFA_ENVIAR_API), eq(tarefas.situacao, 'pendente')))
  const executores = criarExecutoresEnvioApi({
    abrirEnvio: async (tx, espacoId) => {
      const [con] = await tx
        .select({ id: conexoes.id })
        .from(conexoes)
        .where(and(eq(conexoes.espacoId, espacoId), eq(conexoes.tipo, 'whatsapp'), eq(conexoes.situacao, 'ativa')))
        .limit(1)
      if (!con) return { ok: false, codigo: 'SEM_CONEXAO' }
      return {
        ok: true,
        enviar: async (dados) => {
          enviadosGraph.push(dados as unknown as Record<string, unknown>)
          return { desfecho: 'aceita', resumoExterno: 'b'.repeat(64) }
        },
      }
    },
    agora: () => instante,
  })
  for (const tarefa of pendentesApi) {
    await processarTarefaAgoraNoBanco(banco.db, { id: tarefa.id, espacoId: tarefa.espacoId }, {
      agora: instante,
      executores,
    })
  }
}

function appRotasComunicacao(ctx: ContextoSessao, relogio: () => Date = () => agora) {
  const rotas = new Hono<{ Variables: { contexto: ContextoSessao } }>()
  rotas.use('*', async (c, next) => {
    c.set('contexto', ctx)
    await next()
  })
  rotas.route(
    '/',
    criarRotasComunicacao({
      executarTransacao: (_env, contexto, fn) => usuario(contexto, fn),
      agora: relogio,
    }),
  )
  return rotas
}

beforeEach(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  agora = new Date(DIA)
  enviadosGraph = []
  responderGraph = () =>
    new Response(JSON.stringify({ messages: [{ id: `wamid.resp-${enviadosGraph.length}` }] }), { status: 200 })
  logs = []
  pendentes.length = 0
  env = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    RESEND_API_KEY: 're_' + 'x'.repeat(20),
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_WEBHOOK: { limit: async () => ({ success: true }) },
    CONEXOES_CHAVE_CIFRA: gerarChaveCifraConexaoBase64(),
    WHATSAPP_APP_SEGREDO: SEGREDO_APP,
  }
  await gravarConexao(A, NUMERO_A)
  await gravarConexao(B, NUMERO_B)
  for (const metodo of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, metodo).mockImplementation((...partes) => void logs.push(partes.map(String).join(' ')))
  }
  app = criarApp({
    agora: () => agora,
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, id, fn) => comTransacaoUsuarioNoBanco(banco.db, id, (tx) => fn(comTx(tx))),
    executarTransacao: (_env, contexto, fn) => comTransacaoNoBanco(banco.db, contexto, (tx) => fn(comTx(tx))),
    executarTransacaoSistema: (_env, id, fn) => comTransacaoSistemaNoBanco(banco.db, id, (tx) => fn(comTx(tx))),
    executarTransacaoSistemaSemEspaco: (_env, fn) =>
      comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) => fn(comTx(tx))),
    processarTarefaAgora: (_env, alvo, opcoes) => processarTarefaAgoraNoBanco(banco.db, alvo, opcoes),
    buscarGraph: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      enviadosGraph.push(corpo)
      return responderGraph(corpo)
    },
    agendarSegundoPlano: (promessa) => void pendentes.push(promessa),
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await banco.fechar()
})

describe('COM.7: Sair da lista', () => {
  it('CA1: "SAIR" de um responsável grava a saída de todos os tipos e envia confirmação com o nome do espaço sem guardar o texto', async () => {
    const resp = await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-ca1-1',
        from: CELULAR_CARLA,
        timestamp: DIA,
        body: '  Saír!!!  ',
      }),
    )
    expect(resp.status).toBe(200)

    const prefs = await banco.db
      .select()
      .from(preferenciasEnvio)
      .where(and(eq(preferenciasEnvio.espacoId, A), eq(preferenciasEnvio.pessoaId, CARLA)))
    expect(prefs).toHaveLength(TIPOS_PREFERENCIA_ENVIO.length)
    expect(prefs.map((p) => p.tipo).sort()).toEqual([...TIPOS_PREFERENCIA_ENVIO].sort())
    for (const pref of prefs) {
      expect(pref.recebe).toBe(false)
      expect(pref.canal).toBe('whatsapp')
      expect(pref.alteradoEm.toISOString()).toBe(DIA.toISOString())
    }

    // Contato ATD.1 e janela 24h COM.4 continuam funcionando normalmente.
    const contatos = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, A), eq(contatosRecebidos.pessoaId, CARLA)))
    expect(contatos.length).toBeGreaterThanOrEqual(1)

    // Confirmação sai na hora no segundo plano do próprio webhook, sem rodar a fila à mão.
    expect(enviadosGraph).toEqual([
      expect.objectContaining({
        to: `+${CELULAR_CARLA}`,
        type: 'text',
        text: {
          body: 'Pronto, você não vai mais receber mensagens automáticas da Judô Exemplo.',
        },
      }),
    ])
    const [msgConfirmacao] = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, A), eq(mensagens.confirmacaoSaida, true)))
    expect(msgConfirmacao).toMatchObject({ situacao: 'enviada' })

    // Privacidade: o texto original nunca aparece em avisos_recebidos, tarefas, eventos ou logs.
    const tudoAvisos = JSON.stringify(await banco.db.select().from(avisosRecebidos))
    const tudoTarefas = JSON.stringify(await banco.db.select().from(tarefas))
    const tudoEventos = JSON.stringify(await banco.db.select().from(eventos))
    const tudoLogs = logs.join('\n')
    for (const destino of [tudoAvisos, tudoTarefas, tudoEventos, tudoLogs]) {
      expect(destino).not.toContain('Saír!!!')
    }
    expect(tudoAvisos).toContain('"pedido_saida":true')
  })

  it('CA2: depois de sair, podeEnviar devolve bloqueado com motivo "pessoa saiu" na API, com ou sem aceite e mesmo com urgência aprovada pelo dono', async () => {
    await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-ca2-1',
        from: CELULAR_CARLA,
        timestamp: DIA,
        body: 'PARAR.',
      }),
    )

    // Sem aceite: devolve bloqueado (nunca so_assistido).
    for (const modelo of ['lembrete_antes', 'boas_vindas', 'reativacao', 'campanha_avaliacao', 'hello_world', MODELO_TEXTO_LIVRE]) {
      const decisao = await sistema((tx) => podeEnviar(tx, DONO, CARLA, modelo, { agora: DIA, canal: 'api' }))
      expect(decisao).toEqual({ decisao: 'bloqueado', codigo: 'PESSOA_SAIU', motivo: 'pessoa saiu' })
    }

    // Com aceite e urgência aprovada pelo dono: continua bloqueado na API.
    await aceitarMensagens()
    const decisaoUrgente = await sistema((tx) =>
      podeEnviar(tx, DONO, CARLA, 'hello_world', {
        agora: DIA,
        canal: 'api',
        urgente: true,
        aprovadoPeloDono: true,
      }),
    )
    expect(decisaoUrgente).toEqual({ decisao: 'bloqueado', codigo: 'PESSOA_SAIU', motivo: 'pessoa saiu' })

    const envio = await sistema((tx) =>
      enviarPelaApiNoBanco(
        tx,
        DONO,
        { pessoaId: CARLA, modelo: 'hello_world', origem: { bloco: 'comunicacao' }, chave: gerarId() },
        { agora: DIA, urgente: true, aprovadoPeloDono: true },
      ),
    )
    expect(envio).toEqual({ ok: false, status: 409, code: 'REGRA_ENVIO', message: 'pessoa saiu' })
  })

  it('CA3: rota de preferências muda cada tipo com data e canal, gera evento neutro, aceita canal link no serviço e barra equipe/Rahz', async () => {
    const appDono = appRotasComunicacao(DONO)
    const appEquipe = appRotasComunicacao(CENARIO_DEMO.equipeA)
    const appRahz = appRotasComunicacao(CENARIO_DEMO.membroAmbosAtivoA)

    // Equipe recebe 403 em GET e PUT.
    expect((await appEquipe.request(`/pessoas/${CARLA}/preferencias`)).status).toBe(403)
    expect(
      (
        await appEquipe.request(`/pessoas/${CARLA}/preferencias`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tipo: 'avisos', recebe: false }),
        })
      ).status,
    ).toBe(403)

    // Rahz lê (200), mas não grava (403).
    const getRahz = await appRahz.request(`/pessoas/${CARLA}/preferencias`)
    expect(getRahz.status).toBe(200)
    expect((await getRahz.json()).preferencias).toEqual(
      TIPOS_PREFERENCIA_ENVIO.map((tipo) => ({ tipo, recebe: true, alteradoEm: null, canal: null })),
    )
    expect(
      (
        await appRahz.request(`/pessoas/${CARLA}/preferencias`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tipo: 'avisos', recebe: false }),
        })
      ).status,
    ).toBe(403)

    // Dono desliga cada um dos 5 tipos e depois religa avisos.
    for (const tipo of TIPOS_PREFERENCIA_ENVIO) {
      const resp = await appDono.request(`/pessoas/${CARLA}/preferencias`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tipo, recebe: false }),
      })
      expect(resp.status).toBe(200)
      const corpo = await resp.json()
      expect(corpo.preferencia).toEqual({
        tipo,
        recebe: false,
        alteradoEm: DIA.toISOString(),
        canal: 'dono',
      })
    }

    // Religa apenas avisos pelo serviço simulando a futura página do responsável (canal: 'link', COM.10).
    const depoisLink = new Date(DIA.getTime() + 60_000)
    const resLink = await usuario(DONO, (tx) =>
      atualizarPreferenciaEnvioNoBanco(tx, DONO, {
        pessoaId: CARLA,
        tipo: 'avisos',
        recebe: true,
        canal: 'link',
        agora: depoisLink,
      }),
    )
    expect(resLink.ok).toBe(true)
    if (resLink.ok) {
      expect(resLink.dados.preferencia).toEqual({
        tipo: 'avisos',
        recebe: true,
        alteradoEm: depoisLink.toISOString(),
        canal: 'link',
      })
    }

    const eventosPref = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.espacoId, A), eq(eventos.tipo, TIPO_EVENTO_PREFERENCIA_ALTERADA)))
    expect(eventosPref).toHaveLength(6)
    expect(eventosPref.at(-1)?.dados).toEqual({ tipo: 'avisos', recebe: true, canal: 'link' })
  })

  it('CA4 (servidor): envio assistido sinaliza pessoaSaiu, exige confirmação explícita do dono e mantém silêncio e limite', async () => {
    await usuario(DONO, (tx) =>
      atualizarPreferenciaEnvioNoBanco(tx, DONO, {
        pessoaId: CARLA,
        tipo: 'lembretes_pagamento',
        recebe: false,
        canal: 'whatsapp',
        agora: DIA,
      }),
    )

    const lista = await listarMensagens(usuario, DONO, { situacao: 'preparada' })
    expect(lista.ok).toBe(true)
    if (!lista.ok) return
    const msgCarla = lista.dados.mensagens.find((m) => m.id === DEMO_IDS.mensagemPreparadaA1)
    expect(msgCarla?.pessoaSaiu).toBe(true)

    // Sem confirmarSaida, o servidor bloqueia.
    const semConfirmacao = await marcarMensagemEnviada(
      usuario,
      DONO,
      DEMO_IDS.mensagemPreparadaA1,
      {},
      { agora: () => DIA },
    )
    expect(semConfirmacao).toMatchObject({
      ok: false,
      status: 409,
      code: 'REGRA_ENVIO',
      message: expect.stringContaining(MENSAGEM_PESSOA_SAIU_ASSISTIDO),
    })

    // Rahz não pode usar confirmarSaida e recebe mensagem sem pedir confirmação à Rahz.
    const porRahz = await marcarMensagemEnviada(
      usuario,
      CENARIO_DEMO.membroAmbosAtivoA,
      DEMO_IDS.mensagemPreparadaA1,
      { confirmarSaida: true },
      { agora: () => DIA },
    )
    expect(porRahz).toMatchObject({
      ok: false,
      status: 409,
      code: 'REGRA_ENVIO',
      message: 'Esta pessoa pediu para não receber mensagens. Apenas o dono pode confirmar o envio mesmo assim.',
    })

    // Mesmo com confirmarSaida, o silêncio às 22h05 continua valendo.
    const noSilencio = await marcarMensagemEnviada(
      usuario,
      DONO,
      DEMO_IDS.mensagemPreparadaA1,
      { confirmarSaida: true },
      { agora: () => NOITE_22H05 },
    )
    expect(noSilencio).toMatchObject({
      ok: false,
      status: 409,
      code: 'REGRA_ENVIO',
      message: expect.stringContaining('Horário de silêncio'),
    })

    // Com confirmarSaida fora do silêncio e dentro do limite, dono consegue enviar.
    const confirmado = await marcarMensagemEnviada(
      usuario,
      DONO,
      DEMO_IDS.mensagemPreparadaA1,
      { confirmarSaida: true },
      { agora: () => DIA },
    )
    expect(confirmado).toMatchObject({ ok: true })
  })

  it('frases contendo "sair", tipos não-texto e pedido_saida forjado no corpo não contam, e o texto nunca é salvo', async () => {
    expect(ehPedidoSaidaWhatsapp('SAIR')).toBe(true)
    expect(ehPedidoSaidaWhatsapp('parar')).toBe(true)
    expect(ehPedidoSaidaWhatsapp('  Sáir... ')).toBe(true)
    expect(ehPedidoSaidaWhatsapp('Parar?!')).toBe(true)
    expect(ehPedidoSaidaWhatsapp('Vou sair mais cedo hoje')).toBe(false)
    expect(ehPedidoSaidaWhatsapp('Não quero parar')).toBe(false)
    expect(ehPedidoSaidaWhatsapp('(sair)')).toBe(false)
    expect(ehPedidoSaidaWhatsapp('')).toBe(false)
    // Entradas gigantes com muitos espaços ou pontos são recusadas antes de qualquer regex ou normalize.
    expect(ehPedidoSaidaWhatsapp(`a${' '.repeat(60_000)}b`)).toBe(false)
    expect(ehPedidoSaidaWhatsapp(`a${'.'.repeat(60_000)}b`)).toBe(false)
    expect(ehPedidoSaidaWhatsapp(`${' '.repeat(65)}SAIR`)).toBe(false)

    const textoSentinela = 'Vou sair mais cedo hoje com a Ana - texto sentinela 998877'
    // Tenta forjar pedido_saida: true no payload da Meta e mandar texto comum.
    const separados = await separarAvisosWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-forjado',
        from: CELULAR_CARLA,
        timestamp: DIA,
        body: textoSentinela,
        extras: { pedido_saida: true },
      }),
    )
    expect(separados?.avisos).toHaveLength(1)
    const corpoSalvo = JSON.stringify(separados?.avisos[0]?.corpo)
    expect(corpoSalvo).not.toContain('pedido_saida')
    expect(corpoSalvo).not.toContain(textoSentinela)

    // Também via POST completo no webhook com frase comum e tipo imagem.
    await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-frase-1',
        from: CELULAR_CARLA,
        timestamp: DIA,
        body: textoSentinela,
        extras: { pedido_saida: true },
      }),
    )
    await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-imagem-1',
        from: CELULAR_CARLA,
        timestamp: DIA,
        body: 'SAIR',
        type: 'image',
      }),
    )

    const prefs = await banco.db
      .select()
      .from(preferenciasEnvio)
      .where(and(eq(preferenciasEnvio.espacoId, A), eq(preferenciasEnvio.pessoaId, CARLA)))
    expect(prefs).toEqual([])
    await rodarEnviosApiPendentes(DIA)
    expect(enviadosGraph).toEqual([])

    // Prova que o texto sentinela não vazou em nenhuma tabela ou log.
    const bancos = [
      JSON.stringify(await banco.db.select().from(avisosRecebidos)),
      JSON.stringify(await banco.db.select().from(tarefas)),
      JSON.stringify(await banco.db.select().from(eventos)),
      logs.join('\n'),
    ]
    for (const conteudo of bancos) {
      expect(conteudo).not.toContain(textoSentinela)
    }
  })

  it('aviso repetido não duplica nem reenvia confirmação; aviso atrasado não desfaz mudança mais nova', async () => {
    // 1) Primeiro SAIR às 15:00 (já enviado na hora pelo segundo plano do webhook).
    await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-rep-1',
        from: CELULAR_CARLA,
        timestamp: DIA,
        body: 'SAIR',
      }),
    )
    expect(enviadosGraph).toHaveLength(1)

    // 2) Mesmo aviso repetido (mesmo wamid): deduplicado pelo webhook.
    await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-rep-1',
        from: CELULAR_CARLA,
        timestamp: DIA,
        body: 'SAIR',
      }),
    )
    // 3) Novo aviso com outro wamid quando a pessoa já saiu de tudo: não confirma de novo (evita laço com robô).
    const maisTarde = new Date(DIA.getTime() + 120_000)
    agora = maisTarde
    await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-rep-2',
        from: CELULAR_CARLA,
        timestamp: maisTarde,
        body: 'SAIR',
      }),
    )
    expect(enviadosGraph).toHaveLength(1)

    // 4) Dono religa "avisos" às 15:10.
    const horaDono = new Date(DIA.getTime() + 10 * 60_000)
    await usuario(DONO, (tx) =>
      atualizarPreferenciaEnvioNoBanco(tx, DONO, {
        pessoaId: CARLA,
        tipo: 'avisos',
        recebe: true,
        canal: 'dono',
        agora: horaDono,
      }),
    )

    // 5) Chega um aviso atrasado escrito às 15:05 (< 15:10): não desfaz "avisos" e não confirma.
    const horaAtrasada = new Date(DIA.getTime() + 5 * 60_000)
    agora = new Date(DIA.getTime() + 12 * 60_000)
    await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-atrasado',
        from: CELULAR_CARLA,
        timestamp: horaAtrasada,
        body: 'SAIR',
      }),
    )
    expect(enviadosGraph).toHaveLength(1)

    const [prefAvisos] = await banco.db
      .select()
      .from(preferenciasEnvio)
      .where(
        and(
          eq(preferenciasEnvio.espacoId, A),
          eq(preferenciasEnvio.pessoaId, CARLA),
          eq(preferenciasEnvio.tipo, 'avisos'),
        ),
      )
    expect(prefAvisos).toMatchObject({
      recebe: true,
      canal: 'dono',
      alteradoEm: horaDono,
    })
  })

  it('desliga todas as pessoas do espaço com o mesmo telefone (com e sem nono dígito), trava em ordem fixa e manda uma só confirmação; outro espaço intacto', async () => {
    // Segunda pessoa no espaço A com o mesmo telefone de Carla, sem o nono dígito.
    const segundaPessoaId = gerarId()
    await banco.db.insert(pessoas).values({
      id: segundaPessoaId,
      espacoId: A,
      nome: 'Segundo Contato Mesmo Numero',
      telefone: `+${CELULAR_CARLA_SEM_NONO}`,
    })
    // Pessoa no espaço B com o mesmo telefone de Carla.
    await banco.db.update(pessoas).set({ telefone: `+${CELULAR_CARLA}` }).where(eq(pessoas.id, DEMO_IDS.pessoaB1))

    // Verifica ordem fixa da trava (menor UUID antes do maior UUID, incluindo pessoaEquipeA que usa o mesmo telefone no seed).
    const esperadosOrdenados = [CARLA, DEMO_IDS.pessoaEquipeA, segundaPessoaId].sort((x, y) => x.localeCompare(y))
    const locksCapturados: string[] = []

    await sistema(async (tx) => {
      const spy = vi.spyOn(tx, 'execute')
      try {
        await registrarSaidaPorWhatsappNoBanco({
          tx,
          espacoId: A,
          avisoId: gerarId(),
          telefone: CELULAR_CARLA_SEM_NONO,
          enviadaEm: DIA,
          recebidaEm: DIA,
        })
      } finally {
        for (const [query] of spy.mock.calls) {
          const textoSql = typeof query === 'string' ? query : new PgDialect().sqlToQuery(query.getSQL()).sql
          if (textoSql.includes('pg_advisory_xact_lock')) {
            const params = typeof query === 'string' ? [] : new PgDialect().sqlToQuery(query.getSQL()).params
            locksCapturados.push(String(params[0] ?? ''))
          }
        }
        spy.mockRestore()
      }
    })

    // Os locks de gravação são adquiridos em ordem crescente de UUID para todas as pessoas do telefone.
    expect(locksCapturados.slice(0, esperadosOrdenados.length)).toEqual(
      esperadosOrdenados.map((id) => `mensagens:${A}:${id}`),
    )

    // Ambas as pessoas do espaço A tiveram os 5 tipos desligados.
    for (const pid of esperadosOrdenados) {
      const prefs = await banco.db
        .select()
        .from(preferenciasEnvio)
        .where(and(eq(preferenciasEnvio.espacoId, A), eq(preferenciasEnvio.pessoaId, pid)))
      expect(prefs).toHaveLength(5)
      expect(prefs.every((p) => p.recebe === false)).toBe(true)
    }

    // Telefone igual no espaço B permanece intacto (apenas a linha do seed de avaliacao).
    const prefsB = await banco.db
      .select()
      .from(preferenciasEnvio)
      .where(and(eq(preferenciasEnvio.espacoId, B), eq(preferenciasEnvio.pessoaId, DEMO_IDS.pessoaB1)))
    expect(prefsB).toHaveLength(1)
    expect(prefsB[0]?.tipo).toBe('avaliacao')

    // Apenas 1 mensagem de confirmação na fila (não 2).
    const confirmacoes = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, A), eq(mensagens.confirmacaoSaida, true)))
    // Sem janela aberta neste teste unitário direto, a confirmação falha no savepoint com FORA_DA_JANELA e a saída fica preservada.
    expect(confirmacoes).toHaveLength(0)

    // Agora testa via webhook completo com outra dupla de pessoas para provar exatamente 1 confirmação enviada!
    const telDuplo = '5521988887766'
    const telDuploSemNono = '552188887766'
    const p1 = gerarId()
    const p2 = gerarId()
    await banco.db.insert(pessoas).values([
      { id: p1, espacoId: A, nome: 'Contato Duplo Um', telefone: `+${telDuplo}` },
      { id: p2, espacoId: A, nome: 'Contato Duplo Dois', telefone: `+${telDuploSemNono}` },
    ])

    await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-duplo-1',
        from: telDuploSemNono,
        timestamp: DIA,
        body: 'SAIR',
      }),
    )
    // Confirmação saiu na hora pelo segundo plano do webhook, apenas 1 vez para as 2 pessoas.
    expect(enviadosGraph).toHaveLength(1)
    for (const pid of [p1, p2]) {
      const prefs = await banco.db
        .select()
        .from(preferenciasEnvio)
        .where(and(eq(preferenciasEnvio.espacoId, A), eq(preferenciasEnvio.pessoaId, pid)))
      expect(prefs).toHaveLength(5)
    }
  })

  it('mensagem já na fila antes do SAIR falha com PESSOA_SAIU e explicação própria sem chamar a Meta', async () => {
    await aceitarMensagens()
    const pedida = await sistema((tx) =>
      enviarPelaApiNoBanco(
        tx,
        DONO,
        { pessoaId: CARLA, modelo: 'hello_world', origem: { bloco: 'comunicacao' }, chave: gerarId() },
        { agora: DIA },
      ),
    )
    expect(pedida.ok).toBe(true)
    if (!pedida.ok) return

    // Pessoa envia SAIR antes de o executor despachar a mensagem já na fila.
    // A confirmação já sai na hora pelo segundo plano do webhook.
    await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-na-fila',
        from: CELULAR_CARLA,
        timestamp: DIA,
        body: 'SAIR',
      }),
    )
    expect(enviadosGraph).toHaveLength(1)
    expect(enviadosGraph[0]?.text).toEqual({
      body: 'Pronto, você não vai mais receber mensagens automáticas da Judô Exemplo.',
    })

    // Agora o agendador roda a tarefa da mensagem antiga que já estava na fila.
    await rodarEnviosApiPendentes(DIA)

    const [antiga] = await banco.db.select().from(mensagens).where(eq(mensagens.id, pedida.dados.mensagemId))
    expect(antiga).toMatchObject({
      situacao: 'falhou',
      falhaCodigo: 'PESSOA_SAIU',
      tentativaEm: null,
      agendadaPara: null,
    })
    expect(explicarFalhaMensagem({ situacao: antiga!.situacao, falhaCodigo: antiga!.falhaCodigo })).toContain(
      'pediu para não receber mensagens automáticas',
    )
    expect(explicarFalhaMensagem({ situacao: antiga!.situacao, falhaCodigo: antiga!.falhaCodigo })).not.toContain('Meta')

    // Só a confirmação saiu para a Meta; a mensagem antiga nunca saiu.
    expect(enviadosGraph).toHaveLength(1)
  })

  it('SAIR às 22h05 pelo webhook completo chama a Meta simulada uma vez na hora, mesmo no silêncio, no limite semanal e sem aceite', async () => {
    // Limite semanal atingido (3 enviadas na mesma semana) e sem aceite de mensagens.
    for (const origemBloco of ['dinheiro', 'retencao', 'reputacao']) {
      await banco.db.insert(mensagens).values({
        espacoId: A,
        pessoaId: CARLA,
        telefone: `+${CELULAR_CARLA}`,
        modeloChave: 'boas_vindas',
        textoFinal: 'Mensagem anterior da semana.',
        origemBloco,
        chaveIdempotencia: gerarId(),
        situacao: 'enviada',
        enviadaEm: DIA,
      })
    }

    agora = NOITE_22H05
    // Sem rodar fila nem agendador à mão: o próprio segundo plano do webhook envia a confirmação na hora.
    const resp = await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-22h05',
        from: CELULAR_CARLA,
        timestamp: NOITE_22H05,
        body: 'SAIR',
      }),
    )
    expect(resp.status).toBe(200)

    expect(enviadosGraph).toHaveLength(1)
    expect(enviadosGraph[0]).toMatchObject({
      to: `+${CELULAR_CARLA}`,
      type: 'text',
      text: {
        body: 'Pronto, você não vai mais receber mensagens automáticas da Judô Exemplo.',
      },
    })

    // Confirmação com janela fechada (mais de 24h depois): falha com FORA_DA_JANELA.
    const janelaExpirada = new Date(NOITE_22H05.getTime() + 25 * 60 * 60 * 1000)
    await banco.db
      .update(janelasWhatsapp)
      .set({ abertaAte: new Date(NOITE_22H05.getTime() + 1000) })
      .where(and(eq(janelasWhatsapp.espacoId, A), eq(janelasWhatsapp.telefone, `+${CELULAR_CARLA}`)))
    const recusada = await sistema((tx) =>
      enviarPelaApiNoBanco(
        tx,
        { espacoId: A },
        { pessoaId: CARLA, texto: 'Confirmação tardia', origem: { bloco: 'comunicacao' }, chave: gerarId() },
        { agora: janelaExpirada, confirmacaoSaida: true },
      ),
    )
    expect(recusada).toMatchObject({ ok: false, status: 409, code: 'FORA_DA_JANELA' })
  })

  it('confirmação que sobrou para o cron das 6h respeita o silêncio e só sai às 8h, ainda exigindo janela de 24 horas', async () => {
    // Simula SAIR às 22h05 cuja confirmação ficou pendente para o agendador (ex.: queda antes do envio imediato).
    await banco.db
      .insert(janelasWhatsapp)
      .values({
        espacoId: A,
        telefone: `+${CELULAR_CARLA}`,
        abertaAte: new Date(NOITE_22H05.getTime() + 24 * 60 * 60 * 1000),
      })
      .onConflictDoUpdate({
        target: [janelasWhatsapp.espacoId, janelasWhatsapp.telefone],
        set: { abertaAte: new Date(NOITE_22H05.getTime() + 24 * 60 * 60 * 1000) },
      })

    const saida = await sistema((tx) =>
      registrarSaidaPorWhatsappNoBanco({
        tx,
        espacoId: A,
        avisoId: gerarId(),
        telefone: CELULAR_CARLA,
        enviadaEm: NOITE_22H05,
        recebidaEm: NOITE_22H05,
      }),
    )
    expect(saida.confirmacaoEnfileirada).toBe(true)

    const criarExecutoresAgendador = (instante: Date) =>
      criarExecutoresEnvioApi({
        abrirEnvio: async () => ({
          ok: true,
          enviar: async (dados) => {
            enviadosGraph.push(dados as unknown as Record<string, unknown>)
            return { desfecho: 'aceita', resumoExterno: 'd'.repeat(64) }
          },
        }),
        agora: () => instante,
      })

    // Cron das 6h00 (dentro do silêncio 21h-8h): não envia e reagenda para as 8h00 locais.
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: MANHA_6H,
      executores: criarExecutoresAgendador(MANHA_6H),
      rotinas: [],
    })
    expect(enviadosGraph).toEqual([])
    const [adiada] = await banco.db
      .select()
      .from(mensagens)
      .where(eq(mensagens.id, saida.mensagemConfirmacaoId!))
    expect(adiada).toMatchObject({
      situacao: 'na_fila',
      agendadaPara: MANHA_8H,
      motivoRegra: 'Horário de silêncio.',
    })

    // Cron das 8h00 (fim do silêncio, janela ainda aberta): agora envia uma única vez.
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: MANHA_8H,
      executores: criarExecutoresAgendador(MANHA_8H),
      rotinas: [],
    })
    expect(enviadosGraph).toHaveLength(1)
    const [enviada] = await banco.db
      .select()
      .from(mensagens)
      .where(eq(mensagens.id, saida.mensagemConfirmacaoId!))
    expect(enviada).toMatchObject({ situacao: 'enviada' })
  })

  it('falha no envio imediato ou conexão desligada mantém a saída gravada', async () => {
    // 1) Meta recusa no envio imediato disparado pelo webhook completo: saída continua gravada.
    responderGraph = () => new Response(JSON.stringify({ error: { code: 131026, message: 'Falha simulada' } }), { status: 400 })
    const resp = await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-falha-imediata',
        from: CELULAR_CARLA,
        timestamp: DIA,
        body: 'SAIR',
      }),
    )
    expect(resp.status).toBe(200)
    expect(enviadosGraph).toHaveLength(1)

    const [msgFalhou] = await banco.db
      .select()
      .from(mensagens)
      .where(and(eq(mensagens.espacoId, A), eq(mensagens.confirmacaoSaida, true)))
    expect(msgFalhou).toMatchObject({ situacao: 'falhou', falhaCodigo: '131026' })

    const prefsCarla = await banco.db
      .select()
      .from(preferenciasEnvio)
      .where(and(eq(preferenciasEnvio.espacoId, A), eq(preferenciasEnvio.pessoaId, CARLA)))
    expect(prefsCarla).toHaveLength(5)
    expect(prefsCarla.every((p) => p.recebe === false)).toBe(true)

    // 2) Conexão desligada com outra pessoa: saída gravada e confirmação falha com SEM_CONEXAO.
    const outraPessoaId = gerarId()
    await banco.db.insert(pessoas).values({
      id: outraPessoaId,
      espacoId: A,
      nome: 'Pessoa Conexao Desligada',
      telefone: '+5521955554433',
    })
    await banco.db.update(conexoes).set({ situacao: 'inativa' }).where(eq(conexoes.espacoId, A))
    await banco.db
      .insert(janelasWhatsapp)
      .values({ espacoId: A, telefone: '+5521955554433', abertaAte: new Date(DIA.getTime() + 3600_000) })
      .onConflictDoUpdate({
        target: [janelasWhatsapp.espacoId, janelasWhatsapp.telefone],
        set: { abertaAte: new Date(DIA.getTime() + 3600_000) },
      })

    const res = await sistema((tx) =>
      registrarSaidaPorWhatsappNoBanco({
        tx,
        espacoId: A,
        avisoId: gerarId(),
        telefone: '5521955554433',
        enviadaEm: DIA,
        recebidaEm: DIA,
      }),
    )
    expect(res.pessoasAtualizadas).toEqual([outraPessoaId])
    expect(res.confirmacaoEnfileirada).toBe(true)

    await rodarEnviosApiPendentes(DIA)
    const [msgSemConexao] = await banco.db
      .select()
      .from(mensagens)
      .where(eq(mensagens.id, res.mensagemConfirmacaoId!))
    expect(msgSemConexao).toMatchObject({ situacao: 'falhou', falhaCodigo: 'SEM_CONEXAO' })

    const prefsOutra = await banco.db
      .select()
      .from(preferenciasEnvio)
      .where(and(eq(preferenciasEnvio.espacoId, A), eq(preferenciasEnvio.pessoaId, outraPessoaId)))
    expect(prefsOutra).toHaveLength(5)
    expect(prefsOutra.every((p) => p.recebe === false)).toBe(true)
  })

  it('número sem cadastro segue fluxo normal sem gravar preferências nem quebrar', async () => {
    const resp = await enviarWebhookWhatsapp(
      payloadMensagemTexto({
        wamid: 'wamid.com7-desconhecido',
        from: '5521977776655',
        timestamp: DIA,
        body: 'SAIR',
      }),
    )
    expect(resp.status).toBe(200)
    await rodarEnviosApiPendentes(DIA)
    expect(enviadosGraph).toEqual([])

    const contatos = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, A), eq(contatosRecebidos.telefone, '+5521977776655')))
    expect(contatos).toHaveLength(1)
    expect(contatos[0]?.tipoReconhecido).toBe('desconhecido')
  })

  it('rota de demonstração recusa confirmacaoSaida forjada no corpo (400)', async () => {
    const res = await sistema((tx) =>
      enviarPelaApiNoBanco(
        tx,
        DONO,
        {
          pessoaId: CARLA,
          texto: 'Tentativa forjada',
          origem: { bloco: 'comunicacao' },
          chave: gerarId(),
          confirmacaoSaida: true,
        } as unknown as Parameters<typeof enviarPelaApiNoBanco>[2],
        { agora: DIA },
      ),
    )
    expect(res).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
  })

  it('mapa de modelos cobre todos os modelos de todos os pacotes, hello_world e texto_livre; sem mapa cai em avisos', () => {
    for (const pacote of Object.values(PACOTES_POR_ID)) {
      for (const modelo of obterModelosMensagemPacote(pacote)) {
        expect(
          Object.hasOwn(MAPA_MODELO_TIPO_PREFERENCIA, modelo.chave),
          `Modelo "${modelo.chave}" do pacote "${pacote.id}" precisa de entrada em MAPA_MODELO_TIPO_PREFERENCIA`,
        ).toBe(true)
      }
    }
    expect(PACOTE_ARTES_MARCIAIS.configuracao.comunicacao.modelos.length).toBeGreaterThan(0)
    expect(resolverTipoPreferenciaEnvio('boas_vindas')).toBe('avisos')
    expect(resolverTipoPreferenciaEnvio('consentimento')).toBe('avisos')
    expect(resolverTipoPreferenciaEnvio('lembrete_antes')).toBe('lembretes_pagamento')
    expect(resolverTipoPreferenciaEnvio('lembrete_depois')).toBe('lembretes_pagamento')
    expect(resolverTipoPreferenciaEnvio('pesquisa_saida')).toBe('cuidado')
    expect(resolverTipoPreferenciaEnvio('reativacao')).toBe('cuidado')
    expect(resolverTipoPreferenciaEnvio('campanha_avaliacao')).toBe('avaliacao')
    expect(resolverTipoPreferenciaEnvio('hello_world')).toBe('avisos')
    expect(resolverTipoPreferenciaEnvio(MODELO_TEXTO_LIVRE)).toBe('avisos')
    expect(resolverTipoPreferenciaEnvio('aniversario')).toBe('aniversario')
    expect(resolverTipoPreferenciaEnvio('modelo_sem_mapa_futuro')).toBe('avisos')
  })

  it('LGPD: prévia, exportação e exclusão do titular incluem preferencias_envio sem afetar outro espaço', async () => {
    const pessoaTitular = gerarId()
    await banco.db.insert(pessoas).values({
      id: pessoaTitular,
      espacoId: A,
      nome: 'Titular Preferencias Teste',
      telefone: '+5521966665544',
    })
    await usuario(DONO, (tx) =>
      atualizarPreferenciaEnvioNoBanco(tx, DONO, {
        pessoaId: pessoaTitular,
        tipo: 'avisos',
        recebe: false,
        canal: 'dono',
        agora: DIA,
      }),
    )
    await usuario(DONO, (tx) =>
      atualizarPreferenciaEnvioNoBanco(tx, DONO, {
        pessoaId: pessoaTitular,
        tipo: 'avaliacao',
        recebe: false,
        canal: 'whatsapp',
        agora: DIA,
      }),
    )

    const previa = await usuario(DONO, (tx) => previaTitular(tx, DONO, pessoaTitular))
    expect(previa.contagens.preferencias_envio).toBe(2)

    const exportado = await usuario(DONO, (tx) =>
      exportarTitular(tx, DONO, pessoaTitular, ['nucleo', 'pessoas']),
    )
    expect(exportado.blocos.comunicacao?.preferencias_envio).toHaveLength(2)
    const csv = gerarCsvTitular(exportado)
    expect(csv).toContain('preferencias_envio')

    const totalBAntes = (
      await banco.db.select().from(preferenciasEnvio).where(eq(preferenciasEnvio.espacoId, B))
    ).length
    expect(totalBAntes).toBeGreaterThan(0)

    await usuario(DONO, (tx) => apagarTitular(tx, DONO, pessoaTitular, 'Titular Preferencias Teste'))

    const restantesA = await banco.db
      .select()
      .from(preferenciasEnvio)
      .where(and(eq(preferenciasEnvio.espacoId, A), eq(preferenciasEnvio.pessoaId, pessoaTitular)))
    expect(restantesA).toEqual([])

    const totalBDepois = (
      await banco.db.select().from(preferenciasEnvio).where(eq(preferenciasEnvio.espacoId, B))
    ).length
    expect(totalBDepois).toBe(totalBAntes)
  })

  it('executarRodadaAgendadorNoBanco processa a confirmação de saída quando ela sobra para o cron fora do silêncio', async () => {
    await banco.db
      .insert(janelasWhatsapp)
      .values({ espacoId: A, telefone: `+${CELULAR_CARLA}`, abertaAte: new Date(DIA.getTime() + 3600_000) })
      .onConflictDoUpdate({
        target: [janelasWhatsapp.espacoId, janelasWhatsapp.telefone],
        set: { abertaAte: new Date(DIA.getTime() + 3600_000) },
      })
    await sistema((tx) =>
      registrarSaidaPorWhatsappNoBanco({
        tx,
        espacoId: A,
        avisoId: gerarId(),
        telefone: CELULAR_CARLA,
        enviadaEm: DIA,
        recebidaEm: DIA,
      }),
    )
    const executores = criarExecutoresEnvioApi({
      abrirEnvio: async () => ({
        ok: true,
        enviar: async (dados) => {
          enviadosGraph.push(dados as unknown as Record<string, unknown>)
          return { desfecho: 'aceita', resumoExterno: 'c'.repeat(64) }
        },
      }),
      agora: () => DIA,
    })
    await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora: DIA, executores, rotinas: [] })
    expect(enviadosGraph).toHaveLength(1)
  })

  it('prepararMensagemNoBanco continua preparando mensagem assistida e a lista sinaliza pessoaSaiu para revisão do dono', async () => {
    await usuario(DONO, (tx) =>
      atualizarPreferenciaEnvioNoBanco(tx, DONO, {
        pessoaId: CARLA,
        tipo: 'cuidado',
        recebe: false,
        canal: 'whatsapp',
        agora: DIA,
      }),
    )
    const preparada = await usuario(DONO, (tx) =>
      prepararMensagemNoBanco(
        tx,
        DONO,
        {
          pessoaId: CARLA,
          modelo: 'reativacao',
          variaveis: { aluno: 'Ana' },
          origem: { bloco: 'retencao' },
          chave: `com7:assistido:${gerarId()}`,
        },
        { agora: () => DIA },
      ),
    )
    expect(preparada.ok).toBe(true)
    if (!preparada.ok) return
    const lista = await listarMensagens(usuario, DONO, { situacao: 'preparada', origem: 'retencao' })
    expect(lista.ok).toBe(true)
    if (!lista.ok) return
    expect(lista.dados.mensagens[0]?.pessoaSaiu).toBe(true)
  })
})

import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import type { MensagemDto, RespostaListaMensagensDto } from '../../lib/comunicacao.ts'
import { normalizarTelefoneE164, telefoneWhatsappCanonico } from '../../lib/telefone.ts'
import { executarRodadaAgendadorNoBanco, processarTarefaAgoraNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import { assinarCorpoHmacSha256 } from '../../servidor/hmac.ts'
import { LIMITE_ENVIO_DEMO_POR_USUARIO } from '../../servidor/limites-login.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import {
  abrirEnvioWhatsappNoBanco,
  CABECALHO_ASSINATURA_META,
  cifrarCredencialConexao,
  conexoes,
  gerarChaveCifraConexaoBase64,
  resumirIdentificadorMeta,
} from '../integracoes/index.ts'
import { aceites, termos, termoVersoes } from '../documentos/index.ts'
import { espacos, eventos, gerarId, tarefas } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'
import {
  criarExecutoresEnvioApi,
  enviarPelaApiNoBanco,
  janelasWhatsapp,
  mensagens,
  prepararMensagem,
  TIPO_TAREFA_ENVIAR_API,
  type EntradaEnviarPelaApi,
} from './index.ts'

// Tudo fictício: nenhum ID, número, token ou segredo daqui existe na Meta.
const NUMERO_A = '100000000000001'
const NUMERO_B = '100000000000002'
const CELULAR = '5521990000077'
const TOKEN = ['token', 'ficticio', 'da', 'meta'].join('-')
const SEGREDO_APP = ['segredo', 'ficticio', 'do', 'aplicativo'].join('-')
const TEXTO = 'Texto particular da resposta'
const HORA = 60 * 60 * 1000
const FORA_DA_JANELA = 'Fora da janela: use um modelo aprovado'

type Corpo = Record<string, unknown>
const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status })
const erroMeta = (code: number, status = 400) => json({ error: { code, message: `Recusado para ${CELULAR}` } }, status)
const wamidDo = (n: number) => `wamid.${btoa(`${CELULAR}-${n}`)}`

let banco: BancoTeste
let env: Bindings
let app: ReturnType<typeof criarApp>
let agora: Date
let enviados: Corpo[]
let responderGraph: () => Response | Promise<Response>
let logs: string[]
const pendentes: Promise<unknown>[] = []
const codigos = new Map<string, string>()

beforeEach(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  agora = new Date('2026-12-23T15:00:00Z')
  const [termo] = await banco.db.select().from(termos).where(and(eq(termos.espacoId, DEMO_IDS.espacoA), eq(termos.tipo, 'mensagens')))
  const [versao] = await banco.db.select().from(termoVersoes).where(eq(termoVersoes.termoId, termo!.id))
  await banco.db.insert(aceites).values({ espacoId: DEMO_IDS.espacoA, termoVersaoId: versao!.id, aceitoPor: DEMO_IDS.carlaA, emNomeDe: DEMO_IDS.anaA, canal: 'link' })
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
  await banco.db.update(pessoas).set({ telefone: `+${CELULAR}` }).where(eq(pessoas.id, DEMO_IDS.carlaA))
  await gravarConexao(DEMO_IDS.espacoA, NUMERO_A)
  await gravarConexao(DEMO_IDS.espacoB, NUMERO_B)
  enviados = []
  responderGraph = () => json({ messages: [{ id: wamidDo(enviados.length) }] })
  logs = []
  for (const metodo of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, metodo).mockImplementation((...partes) => void logs.push(partes.map(String).join(' ')))
  }
  const comTx = (tx: unknown) => tx as TransacaoNodePg
  app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, id, fn) => comTransacaoUsuarioNoBanco(banco.db, id, (tx) => fn(comTx(tx))),
    executarTransacao: (_env, contexto, fn) => comTransacaoNoBanco(banco.db, contexto, (tx) => fn(comTx(tx))),
    executarTransacaoSistema: (_env, id, fn) => comTransacaoSistemaNoBanco(banco.db, id, (tx) => fn(comTx(tx))),
    executarTransacaoSistemaSemEspaco: (_env, fn) =>
      comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) => fn(comTx(tx))),
    processarTarefaAgora: (_env, alvo, opcoes) => processarTarefaAgoraNoBanco(banco.db, alvo, opcoes),
    buscarGraph: simularGraph,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1]
      if (corpo.to?.[0] && codigo) codigos.set(corpo.to[0], codigo)
      return json({ id: 'email_com4' })
    },
    agora: () => agora,
    agendarSegundoPlano: (promessa) => void pendentes.push(promessa),
  })
}, 30_000)

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await banco.fechar()
})

async function gravarConexao(espacoId: string, numeroExternoId: string) {
  const id = gerarId()
  await banco.db.insert(conexoes).values({
    id,
    espacoId,
    tipo: 'whatsapp',
    provedor: 'meta',
    credencialCifrada: await cifrarCredencialConexao(TOKEN, { espacoId, conexaoId: id }, env.CONEXOES_CHAVE_CIFRA),
    contaExternaId: '200000000000001',
    numeroExternoId,
    numeroExibicao: '+55 11 90000-0001',
  })
}

async function simularGraph(url: string, init: RequestInit): Promise<Response> {
  expect(url).toMatch(new RegExp(`^https://graph\\.facebook\\.com/v\\d+\\.\\d+/${NUMERO_A}/messages$`))
  expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${TOKEN}`)
  enviados.push(JSON.parse(String(init.body)) as Corpo)
  return responderGraph()
}

async function pedir(caminho: string, opcoes: { metodo?: string; cookie?: string; corpo?: unknown } = {}) {
  return app.request(
    caminho,
    {
      method: opcoes.metodo ?? 'GET',
      headers: {
        'CF-Connecting-IP': '198.51.100.90',
        ...(opcoes.cookie ? { Cookie: opcoes.cookie } : {}),
        ...(opcoes.corpo === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: opcoes.corpo === undefined ? undefined : JSON.stringify(opcoes.corpo),
    },
    env,
  )
}

async function autenticar(email: string): Promise<string> {
  await pedir('/api/auth/pedir-codigo', { metodo: 'POST', corpo: { email } })
  await Promise.all(pendentes.splice(0))
  const resposta = await pedir('/api/auth/verificar-codigo', {
    metodo: 'POST',
    corpo: { email, codigo: codigos.get(email.toLowerCase()) },
  })
  expect(resposta.status).toBe(200)
  return concluirSegundoFatorSeNecessarioHttp({
    app,
    env,
    banco,
    email,
    respostaVerificarCodigo: resposta,
    ip: '198.51.100.90',
  })
}

const enviarDemo = (cookie: string, corpo: Corpo) =>
  pedir('/api/demo/mensagens/enviar-api', {
    metodo: 'POST',
    cookie,
    corpo: { pessoaId: DEMO_IDS.carlaA, chave: gerarId(), ...corpo },
  })

// Mesmo caminho da rota, sem o login, para os testes que não são sobre ela.
function enfileirar(entrada: Partial<EntradaEnviarPelaApi>, espacoId: string = DEMO_IDS.espacoA) {
  return comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) =>
    enviarPelaApiNoBanco(
      tx as unknown as TransacaoNodePg,
      { espacoId },
      { pessoaId: DEMO_IDS.carlaA, chave: gerarId(), origem: { bloco: 'comunicacao' }, ...entrada } as EntradaEnviarPelaApi,
      { agora },
    ),
  )
}

const executores = () =>
  criarExecutoresEnvioApi({
    abrirEnvio: (tx, espacoId) =>
      abrirEnvioWhatsappNoBanco(tx, espacoId, { chaveCifra: env.CONEXOES_CHAVE_CIFRA, buscar: simularGraph }),
  })
const processar = (tarefaId: string, db: Pick<BancoTeste['db'], 'transaction'> = banco.db) =>
  processarTarefaAgoraNoBanco(db as BancoTeste['db'], { id: tarefaId, espacoId: DEMO_IDS.espacoA }, { agora, executores: executores() })
const rodarAgendador = () =>
  executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora, rotinas: [], executores: executores() })

async function enviarModelo(): Promise<string> {
  const resultado = await enfileirar({ modelo: 'hello_world' })
  if (!resultado.ok) throw new Error(resultado.message)
  await processar(resultado.dados.tarefaId!)
  return resultado.dados.mensagemId
}

const lerMensagem = async (id: string) => (await banco.db.select().from(mensagens).where(eq(mensagens.id, id)))[0]!
const lerSituacao = async (id: string) => (await lerMensagem(id)).situacao
const lerJanelas = () =>
  banco.db.select().from(janelasWhatsapp).where(eq(janelasWhatsapp.espacoId, DEMO_IDS.espacoA))

async function receberAviso(valor: Corpo, numeroId = NUMERO_A): Promise<void> {
  const corpo = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: numeroId }, ...valor } }] }],
  })
  const resposta = await app.request(
    '/webhooks/whatsapp',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '198.51.100.91',
        [CABECALHO_ASSINATURA_META]: await assinarCorpoHmacSha256(SEGREDO_APP, new TextEncoder().encode(corpo)),
      },
      body: corpo,
    },
    env,
  )
  expect(resposta.status).toBe(200)
  await Promise.all(pendentes.splice(0))
}

const avisarSituacao = (status: string, opcoes: { wamid?: string; referencia?: string; codigo?: number; numeroId?: string } = {}) =>
  receberAviso(
    {
      statuses: [
        {
          id: opcoes.wamid ?? wamidDo(1),
          status,
          recipient_id: CELULAR,
          ...(opcoes.referencia ? { biz_opaque_callback_data: opcoes.referencia } : {}),
          ...(opcoes.codigo ? { errors: [{ code: opcoes.codigo, title: `Falha para ${CELULAR}` }] } : {}),
        },
      ],
    },
    opcoes.numeroId,
  )

const receberMensagem = (quando: Date, extra: Corpo = {}) =>
  receberAviso({
    messages: [
      {
        from: CELULAR,
        id: `wamid.${gerarId()}`,
        timestamp: String(Math.floor(quando.getTime() / 1000)),
        type: 'text',
        text: { body: TEXTO },
        ...extra,
      },
    ],
  })

const contextoDonoA: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const comoDono = <T>(fn: (tx: TransacaoNodePg) => Promise<T>) =>
  comTransacaoNoBanco(banco.db, contextoDonoA, (tx) => fn(tx as unknown as TransacaoNodePg))

describe('enviar pela API oficial (COM.4)', () => {
  it('COM.6: demonstração sem aceite cria só uma mensagem assistida e a exibe na lista pendente', async () => {
    const cookie = await autenticar(DEMO_EMAILS.donoA)
    const entrada = { pessoaId: DEMO_IDS.maeA, modelo: 'hello_world', chave: gerarId() }
    const primeira = await enviarDemo(cookie, entrada)
    expect(primeira.status).toBe(201)
    const corpo = await primeira.json()
    expect(corpo).toMatchObject({ criada: true, mensagem: { situacao: 'preparada', motivoRegra: 'Sem aceite para mensagens: só assistido.' } })
    const repetida = await enviarDemo(cookie, entrada)
    expect(repetida.status).toBe(200)
    expect(await repetida.json()).toMatchObject({ criada: false, mensagem: { id: corpo.mensagem.id } })
    const lista = await pedir('/api/comunicacao/mensagens?situacao=preparada', { cookie })
    expect((await lista.json()).mensagens).toEqual(expect.arrayContaining([expect.objectContaining({ id: corpo.mensagem.id, canal: 'whatsapp_assistido' })]))
    expect(enviados).toHaveLength(0)
  })

  it('CA1: o modelo sai como enviada e os avisos da Meta levam a entregue e lida, sem voltar atrás', async () => {
    const cookie = await autenticar(DEMO_EMAILS.donoA)
    const resposta = await enviarDemo(cookie, { modelo: 'hello_world' })
    expect(resposta.status).toBe(201)
    const { mensagem, criada } = (await resposta.json()) as { mensagem: MensagemDto; criada: boolean }
    expect({ mensagem, criada }).toEqual({
      mensagem: { id: expect.any(String), situacao: 'enviada', falhaCodigo: null, explicacao: null, motivoRegra: null, agendadaPara: null },
      criada: true,
    })
    expect(enviados).toEqual([
      {
        messaging_product: 'whatsapp',
        // Com o +: sem ele, a Meta põe na frente o código do país de quem envia.
        to: `+${CELULAR}`,
        type: 'template',
        template: { name: 'hello_world', language: { code: 'en_US' } },
        biz_opaque_callback_data: mensagem.id,
      },
    ])
    expect(await lerMensagem(mensagem.id)).toMatchObject({
      canal: 'api',
      tentativaEm: agora,
      enviadaEm: agora,
      resumoExterno: await resumirIdentificadorMeta(wamidDo(1)),
    })

    for (const [status, esperada] of [
      ['sent', 'enviada'],
      ['delivered', 'entregue'],
      ['delivered', 'entregue'],
      ['read', 'lida'],
      ['delivered', 'lida'],
      ['sent', 'lida'],
      ['failed', 'lida'],
      ['deleted', 'lida'],
    ] as const) {
      await avisarSituacao(status)
      expect(await lerSituacao(mensagem.id)).toBe(esperada)
    }

    const lista = (await (
      await pedir('/api/comunicacao/mensagens?situacao=enviada', { cookie })
    ).json()) as RespostaListaMensagensDto
    expect(lista.mensagens[0]).toMatchObject({ id: mensagem.id, canal: 'api', situacao: 'lida', falhaCodigo: null })
    expect(lista.contagens.enviadas).toBe(lista.mensagens.length)
  })

  it('CA1: lida antes de entregue pula direto, e o aviso que chega antes da resposta da Meta não se perde', async () => {
    const primeira = await enviarModelo()
    await avisarSituacao('read')
    await avisarSituacao('delivered')
    expect(await lerSituacao(primeira)).toBe('lida')

    const resultado = await enfileirar({ modelo: 'hello_world' })
    if (!resultado.ok) throw new Error(resultado.message)
    const { mensagemId, tarefaId } = resultado.dados
    responderGraph = async () => {
      // Também prova que a tentativa já está confirmada no banco e que nenhuma transação ficou aberta.
      expect(await lerSituacao(mensagemId)).toBe('enviando')
      await avisarSituacao('delivered', { wamid: wamidDo(2), referencia: mensagemId })
      return json({ messages: [{ id: wamidDo(2) }] })
    }
    await processar(tarefaId!)
    expect(await lerMensagem(mensagemId)).toMatchObject({ situacao: 'entregue', enviadaEm: agora })
  })

  it('CA2: a mesma chave e a mesma tarefa repetida não mandam a mensagem de novo', async () => {
    const cookie = await autenticar(DEMO_EMAILS.donoA)
    const chave = gerarId()
    const primeira = (await (await enviarDemo(cookie, { modelo: 'hello_world', chave })).json()) as { mensagem: { id: string } }
    const repetida = await enviarDemo(cookie, { modelo: 'hello_world', chave })
    expect(repetida.status).toBe(200)
    expect(await repetida.json()).toMatchObject({ mensagem: { id: primeira.mensagem.id }, criada: false })
    expect(await banco.db.select().from(tarefas).where(eq(tarefas.tipo, TIPO_TAREFA_ENVIAR_API))).toHaveLength(1)

    await banco.db
      .update(tarefas)
      .set({ situacao: 'pendente', concluidaEm: null, proximaTentativaEm: agora })
      .where(eq(tarefas.tipo, TIPO_TAREFA_ENVIAR_API))
    expect((await rodarAgendador()).feitas).toBeGreaterThan(0)
    expect(enviados).toHaveLength(1)
    expect(await lerSituacao(primeira.mensagem.id)).toBe('enviada')
  })

  it('CA2: queda depois de chamar a Meta vira sem confirmação, sem reenvio, e um aviso ainda confirma', async () => {
    const resultado = await enfileirar({ modelo: 'hello_world' })
    if (!resultado.ok) throw new Error(resultado.message)
    const { mensagemId, tarefaId } = resultado.dados
    let transacoes = 0
    const transacao = banco.db.transaction.bind(banco.db)
    await expect(
      processar(tarefaId!, {
        transaction: ((...args: Parameters<typeof transacao>) =>
          ++transacoes === 2 ? Promise.reject(new Error('queda')) : transacao(...args)) as typeof transacao,
      }),
    ).rejects.toThrow('queda')
    expect(enviados).toHaveLength(1)
    expect(await lerSituacao(mensagemId)).toBe('enviando')

    // Antes de 15 minutos ninguém mexe; depois disso o agendador recupera a tarefa.
    await rodarAgendador()
    expect(await lerSituacao(mensagemId)).toBe('enviando')
    for (let rodada = 0; rodada < 6; rodada += 1) {
      agora = new Date(agora.getTime() + HORA)
      await rodarAgendador()
    }
    expect(enviados).toHaveLength(1)
    expect(await lerMensagem(mensagemId)).toMatchObject({
      situacao: 'sem_confirmacao',
      falhaCodigo: 'ENVIO_INTERROMPIDO',
      enviadaEm: null,
    })
    const [tarefa] = await banco.db.select().from(tarefas).where(eq(tarefas.id, tarefaId!))
    expect(tarefa!.situacao).toBe('feita')

    await avisarSituacao('delivered', { referencia: mensagemId })
    expect(await lerMensagem(mensagemId)).toMatchObject({ situacao: 'entregue', falhaCodigo: null })
    // Depois de casada pela referência, o identificador da Meta basta.
    await avisarSituacao('read')
    expect(await lerSituacao(mensagemId)).toBe('lida')
  })

  it('CA1: o agendador, com os executores de fábrica, manda o que ficou na fila uma vez só', async () => {
    vi.stubGlobal('fetch', simularGraph)
    const resultado = await enfileirar({ modelo: 'hello_world' })
    if (!resultado.ok) throw new Error(resultado.message)
    for (let rodada = 0; rodada < 2; rodada += 1) {
      await executarRodadaAgendadorNoBanco(banco.db, {
        gatilho: 'hora',
        agora,
        agoraEnvio: () => agora,
        rotinas: [],
        env: { AMBIENTE: 'teste', CONEXOES_CHAVE_CIFRA: env.CONEXOES_CHAVE_CIFRA },
      })
    }
    expect(enviados).toHaveLength(1)
    expect(await lerSituacao(resultado.dados.mensagemId)).toBe('enviada')
    const [tarefa] = await banco.db.select().from(tarefas).where(eq(tarefas.id, resultado.dados.tarefaId!))
    expect(tarefa).toMatchObject({ situacao: 'feita', iniciadaEm: null, ultimoErro: null })
  })

  it('COM.6: relógio da saída acompanha a hora real, mesmo com o instante antigo do cron', async () => {
    vi.stubGlobal('fetch', simularGraph)
    const resultado = await enfileirar({ modelo: 'hello_world' })
    if (!resultado.ok) throw new Error(resultado.message)
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora', agora, agoraEnvio: () => new Date('2026-12-24T01:00:00Z'), rotinas: [],
      env: { AMBIENTE: 'teste', CONEXOES_CHAVE_CIFRA: env.CONEXOES_CHAVE_CIFRA },
    })
    expect(enviados).toHaveLength(0)
    expect(await lerMensagem(resultado.dados.mensagemId)).toMatchObject({ situacao: 'na_fila', tentativaEm: null, agendadaPara: new Date('2026-12-24T11:00:00Z') })
  })

  it('CA3: fora da janela recusa texto livre com a frase do card e aceita depois que a pessoa escreve', async () => {
    const cookie = await autenticar(DEMO_EMAILS.donoA)
    const recusada = await enviarDemo(cookie, { texto: 'Oi, Carla!' })
    expect(recusada.status).toBe(409)
    expect(await recusada.json()).toEqual({ error: { code: 'FORA_DA_JANELA', message: FORA_DA_JANELA } })
    expect(enviados).toHaveLength(0)
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.canal, 'api'))).toHaveLength(0)

    await receberMensagem(agora)
    const chave = gerarId()
    const aceita = await enviarDemo(cookie, { texto: 'Oi, Carla!', chave })
    expect(aceita.status).toBe(201)
    expect(enviados[0]).toMatchObject({ to: `+${CELULAR}`, type: 'text', text: { body: 'Oi, Carla!' } })

    // Janela fechada: repetir a mesma chave devolve a mensagem já aceita, e uma nova é recusada.
    agora = new Date(agora.getTime() + 24 * HORA)
    expect(await enfileirar({ texto: 'Oi, Carla!', chave })).toMatchObject({ ok: true, dados: { tarefaId: null } })
    expect(await enfileirar({ texto: 'Oi de novo' })).toMatchObject({ ok: false, message: FORA_DA_JANELA })
    expect(await enfileirar({ modelo: 'hello_world' })).toMatchObject({ ok: true })
  })

  it('CA3: a janela que fecha enquanto a mensagem espera na fila barra o envio', async () => {
    await receberMensagem(new Date(agora.getTime() - 23 * HORA))
    const resultado = await enfileirar({ texto: 'Oi, Carla!' })
    if (!resultado.ok) throw new Error(resultado.message)
    agora = new Date(agora.getTime() + 2 * HORA)
    await processar(resultado.dados.tarefaId!)
    expect(enviados).toHaveLength(0)
    expect(await lerMensagem(resultado.dados.mensagemId)).toMatchObject({
      situacao: 'falhou',
      falhaCodigo: 'FORA_DA_JANELA',
      tentativaEm: null,
    })
  })

  it('a janela conta da hora da mensagem, só cresce, ignora o que não é mensagem e limpa as vencidas', async () => {
    // O seed deixa uma janela vencida; estes avisos não abrem nada.
    await receberMensagem(new Date(agora.getTime() - 25 * HORA))
    await receberMensagem(agora, { type: 'system' })
    await receberMensagem(agora, { from: undefined, from_user_id: 'BR.abc123' })
    await receberMensagem(agora, { timestamp: undefined })
    await receberMensagem(agora, { timestamp: '99999999999999999999' })
    expect((await lerJanelas()).map((j) => j.id)).toEqual([DEMO_IDS.janelaWhatsappA1])

    await receberMensagem(new Date(agora.getTime() - 2 * HORA))
    const [janela, ...outras] = await lerJanelas()
    expect(outras).toEqual([])
    const limite = Math.floor((agora.getTime() - 2 * HORA) / 1000) * 1000 + 24 * HORA
    expect(janela).toMatchObject({ telefone: `+${CELULAR}`, abertaAte: new Date(limite) })

    // Aviso atrasado não encurta, e hora no futuro não estica além de 24 horas.
    await receberMensagem(new Date(agora.getTime() - 5 * HORA))
    expect((await lerJanelas())[0]!.abertaAte.getTime()).toBe(limite)
    await receberMensagem(new Date(agora.getTime() + 48 * HORA))
    expect((await lerJanelas())[0]!.abertaAte.getTime()).toBeLessThanOrEqual(agora.getTime() + 24 * HORA + 60_000)
  })

  it('o nono dígito não separa quem escreveu de quem está no cadastro', async () => {
    await receberMensagem(agora, { from: CELULAR.replace(/^(55\d{2})9/, '$1') })
    expect(await enfileirar({ texto: 'Oi, Carla!' })).toMatchObject({ ok: true })

    for (const telefone of ['+552199990000', '552188887777', '+5521999990000', '+552133334444', '+14155550100']) {
      const doBanco = await banco.db.execute<{ t: string }>(sql`select privado.telefone_whatsapp(${telefone}) as t`)
      expect(doBanco.rows[0]!.t).toBe(telefoneWhatsappCanonico(telefone))
    }
    expect(telefoneWhatsappCanonico('552188887777')).toBe('+5521988887777')
    expect(telefoneWhatsappCanonico('+552133334444')).toBe('+552133334444')
    expect(normalizarTelefoneE164(`+${CELULAR}`)).toBe(`+${CELULAR}`)
  })

  it('CA4: recusa da Meta fica como falhou, com código e explicação, na resposta e no aviso', async () => {
    const cookie = await autenticar(DEMO_EMAILS.donoA)
    responderGraph = () => erroMeta(131030)
    const resposta = await enviarDemo(cookie, { modelo: 'hello_world' })
    expect(await resposta.json()).toMatchObject({
      mensagem: {
        situacao: 'falhou',
        falhaCodigo: '131030',
        explicacao: expect.stringMatching(/não está na lista de destinatários.*Código 131030\.$/),
      },
    })
    await rodarAgendador()
    expect(enviados).toHaveLength(1)

    responderGraph = () => json({ messages: [{ id: wamidDo(9) }] })
    const aceita = await enviarModelo()
    await avisarSituacao('failed', { wamid: wamidDo(9), codigo: 130497 })
    expect(await lerMensagem(aceita)).toMatchObject({ situacao: 'falhou', falhaCodigo: '130497' })
    await avisarSituacao('sent', { wamid: wamidDo(9) })
    expect(await lerSituacao(aceita)).toBe('falhou')
  })

  it.each([
    ['tempo esgotado', () => Promise.reject(new DOMException('Tempo esgotado', 'TimeoutError')), 'SEM_RESPOSTA'],
    ['erro 502 sem corpo', () => new Response('', { status: 502 }), 'HTTP_502'],
    ['erro interno da Meta', () => erroMeta(131000, 500), '131000'],
    ['erro 500 com código desconhecido', () => erroMeta(987654, 500), '987654'],
    ['erro 503 com código de recusa', () => erroMeta(131026, 503), '131026'],
    ['resposta sem identificador', () => json({ ok: true }), 'RESPOSTA_INVALIDA'],
  ] as const)('CA2: %s fica sem confirmação e não é reenviado', async (_nome, responder, codigo) => {
    responderGraph = responder
    const id = await enviarModelo()
    expect(await lerMensagem(id)).toMatchObject({ situacao: 'sem_confirmacao', falhaCodigo: codigo })
    agora = new Date(agora.getTime() + HORA)
    await rodarAgendador()
    expect(enviados).toHaveLength(1)
    // A Meta pode ter aceitado mesmo assim: o aviso posterior corrige a situação.
    await avisarSituacao('delivered', { referencia: id })
    expect(await lerMensagem(id)).toMatchObject({ situacao: 'entregue', falhaCodigo: null })
  })

  it('CA2: queda na quarta tentativa, depois de três falhas, ainda termina em sem confirmação', async () => {
    agora = new Date('2026-12-23T11:00:00Z')
    const resultado = await enfileirar({ modelo: 'hello_world' })
    if (!resultado.ok) throw new Error(resultado.message)
    const { mensagemId, tarefaId } = resultado.dados
    const lerTarefa = async () => (await banco.db.select().from(tarefas).where(eq(tarefas.id, tarefaId!)))[0]!

    const comBancoFalhando = criarExecutoresEnvioApi({ abrirEnvio: () => Promise.reject(new Error('banco')) })
    for (let falha = 1; falha <= 3; falha += 1) {
      await processarTarefaAgoraNoBanco(
        banco.db,
        { id: tarefaId!, espacoId: DEMO_IDS.espacoA },
        { agora, executores: comBancoFalhando },
      )
      expect(await lerTarefa()).toMatchObject({ situacao: 'falhou', tentativas: falha })
      agora = new Date(agora.getTime() + 3 * HORA)
    }

    let transacoes = 0
    const transacao = banco.db.transaction.bind(banco.db)
    await expect(
      processar(tarefaId!, {
        transaction: ((...args: Parameters<typeof transacao>) =>
          ++transacoes === 2 ? Promise.reject(new Error('queda')) : transacao(...args)) as typeof transacao,
      }),
    ).rejects.toThrow('queda')
    expect(await lerSituacao(mensagemId)).toBe('enviando')

    for (let rodada = 0; rodada < 3; rodada += 1) {
      agora = new Date(agora.getTime() + HORA)
      await rodarAgendador()
    }
    expect(await lerMensagem(mensagemId)).toMatchObject({ situacao: 'sem_confirmacao', falhaCodigo: 'ENVIO_INTERROMPIDO' })
    expect((await lerTarefa()).situacao).toBe('feita')
    expect(enviados).toHaveLength(1)
  })

  it('CA5: aviso que chega pelo número de outro espaço não muda nada neste', async () => {
    const id = await enviarModelo()
    const antes = await lerMensagem(id)
    for (const status of ['delivered', 'read', 'failed']) {
      await avisarSituacao(status, { referencia: id, numeroId: NUMERO_B, codigo: 130497 })
    }
    expect(await lerMensagem(id)).toEqual(antes)

    // Mesmo sem o identificador da Meta gravado, a referência só vale dentro do espaço.
    responderGraph = () => erroMeta(131000, 500)
    const incerta = await enviarModelo()
    await avisarSituacao('delivered', { wamid: wamidDo(7), referencia: incerta, numeroId: NUMERO_B })
    expect(await lerSituacao(incerta)).toBe('sem_confirmacao')
    await avisarSituacao('read', { wamid: wamidDo(7), referencia: incerta })
    expect(await lerSituacao(incerta)).toBe('lida')

    // A janela aberta em um espaço também não vale no outro.
    await receberAviso(
      { messages: [{ from: CELULAR, id: 'wamid.outro', timestamp: String(Math.floor(agora.getTime() / 1000)), type: 'text' }] },
      NUMERO_B,
    )
    expect(await enfileirar({ texto: 'Oi, Carla!' })).toMatchObject({ ok: false, code: 'FORA_DA_JANELA' })
  })

  it('sem número ligado ou com token ilegível, falha sem chamar a Meta', async () => {
    env.CONEXOES_CHAVE_CIFRA = gerarChaveCifraConexaoBase64()
    expect(await lerMensagem(await enviarModelo())).toMatchObject({ situacao: 'falhou', falhaCodigo: 'CREDENCIAL_ILEGIVEL' })
    env.CONEXOES_CHAVE_CIFRA = undefined
    expect(await lerMensagem(await enviarModelo())).toMatchObject({ situacao: 'falhou', falhaCodigo: 'CREDENCIAL_ILEGIVEL' })
    await banco.db.update(conexoes).set({ situacao: 'inativa' }).where(eq(conexoes.numeroExternoId, NUMERO_A))
    expect(await lerMensagem(await enviarModelo())).toMatchObject({ situacao: 'falhou', falhaCodigo: 'SEM_CONEXAO' })
    expect(enviados).toHaveLength(0)
  })

  it('recusa entrada errada sem gravar nada', async () => {
    const casos: Array<[Partial<EntradaEnviarPelaApi>, string]> = [
      [{}, 'VALIDATION_FAILED'],
      [{ modelo: 'hello_world', texto: 'Oi' }, 'VALIDATION_FAILED'],
      [{ texto: '   ' }, 'VALIDATION_FAILED'],
      [{ modelo: 'lembrete_antes' }, 'NOT_FOUND'],
      [{ modelo: 'texto_livre' }, 'NOT_FOUND'],
      [{ modelo: 'hello_world', pessoaId: gerarId() }, 'NOT_FOUND'],
      [{ modelo: 'hello_world', pessoaId: DEMO_IDS.pessoaB1 }, 'NOT_FOUND'],
    ]
    for (const [entrada, code] of casos) expect(await enfileirar(entrada)).toMatchObject({ ok: false, code })
    await banco.db.update(pessoas).set({ telefone: null, email: 'carla@demo.example' }).where(eq(pessoas.id, DEMO_IDS.carlaA))
    expect(await enfileirar({ modelo: 'hello_world' })).toMatchObject({ ok: false, code: 'SEM_TELEFONE' })
    expect(await banco.db.select().from(mensagens).where(eq(mensagens.canal, 'api'))).toHaveLength(0)
  })

  it('a rota de demonstração exige dono e não existe em produção', async () => {
    const equipe = await autenticar(DEMO_EMAILS.equipeA)
    expect((await enviarDemo(equipe, { modelo: 'hello_world' })).status).toBe(403)
    const dono = await autenticar(DEMO_EMAILS.donoA)
    for (const ambiente of ['producao', undefined] as const) {
      env.AMBIENTE = ambiente
      expect((await enviarDemo(dono, { modelo: 'hello_world' })).status).toBe(404)
    }
    expect(enviados).toHaveLength(0)
  })

  it('a rota de demonstração tem limite por hora, por usuário', async () => {
    await banco.db.update(espacos).set({ limiteSemanalMensagens: 100 }).where(eq(espacos.id, DEMO_IDS.espacoA))
    const cookie = await autenticar(DEMO_EMAILS.donoA)
    const situacoes: number[] = []
    for (let pedido = 0; pedido < LIMITE_ENVIO_DEMO_POR_USUARIO + 2; pedido += 1) {
      situacoes.push((await enviarDemo(cookie, { modelo: 'hello_world' })).status)
    }
    expect(situacoes).toEqual([...Array<number>(LIMITE_ENVIO_DEMO_POR_USUARIO).fill(201), 429, 429])
    expect(enviados).toHaveLength(LIMITE_ENVIO_DEMO_POR_USUARIO)

    const barrada = await enviarDemo(cookie, { modelo: 'hello_world' })
    expect(Number(barrada.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(await barrada.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } })

    agora = new Date(agora.getTime() + HORA)
    expect((await enviarDemo(cookie, { modelo: 'hello_world' })).status).toBe(201)
  })

  it('o envio assistido não muda: não alcança mensagem da API, e a chave de um não serve ao outro', async () => {
    const id = await enviarModelo()
    const cookie = await autenticar(DEMO_EMAILS.donoA)
    const rota = `/api/comunicacao/mensagens/${id}`
    expect((await pedir(rota, { metodo: 'PATCH', cookie, corpo: { textoFinal: 'Outro' } })).status).toBe(409)
    expect((await pedir(`${rota}/desfazer`, { metodo: 'POST', cookie })).status).toBe(409)
    await expect(
      comoDono((tx) => tx.update(mensagens).set({ situacao: 'lida' }).where(eq(mensagens.id, id)).returning()),
    ).resolves.toEqual([])
    expect(await lerSituacao(id)).toBe('enviada')
    await expect(
      comoDono((tx) =>
        tx.insert(mensagens).values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.carlaA,
          telefone: `+${CELULAR}`,
          modeloChave: 'hello_world',
          textoFinal: 'Forjada',
          origemBloco: 'comunicacao',
          canal: 'api',
          situacao: 'na_fila',
          chaveIdempotencia: 'forjada',
        }),
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } })

    const assistida = await prepararMensagem((_ctx, fn) => comoDono(fn), contextoDonoA, {
      pessoaId: DEMO_IDS.carlaA,
      modelo: 'boas_vindas',
      origem: { bloco: 'pessoas' },
      chave: 'chave-do-assistido',
    })
    expect(assistida).toMatchObject({ ok: true, dados: { mensagem: { canal: 'whatsapp_assistido', situacao: 'preparada' } } })
    expect(await enfileirar({ modelo: 'hello_world', chave: 'chave-do-assistido' })).toMatchObject({ ok: false, status: 409 })
  })

  it('não deixa telefone, nome, texto nem identificador da Meta em eventos, tarefas ou logs', async () => {
    await receberMensagem(agora)
    const resultado = await enfileirar({ texto: 'Recado particular' })
    if (!resultado.ok) throw new Error(resultado.message)
    await processar(resultado.dados.tarefaId!)
    responderGraph = () => erroMeta(131026)
    await enviarModelo()
    await avisarSituacao('failed', { codigo: 131026 })

    const guardados = JSON.stringify([
      await banco.db.select().from(tarefas),
      await banco.db.select().from(eventos).where(sql`${eventos.tipo} like 'comunicacao.%'`),
      logs,
    ])
    for (const proibido of [CELULAR, '990000077', 'wamid', TOKEN, 'Recado', TEXTO, 'Carla']) {
      expect(guardados).not.toContain(proibido)
    }
    const [evento] = await banco.db.select().from(eventos).where(eq(eventos.alvoId, resultado.dados.mensagemId))
    expect(evento).toMatchObject({
      tipo: 'comunicacao.mensagem_preparada',
      dados: { modeloChave: 'texto_livre', origemBloco: 'comunicacao', canal: 'api' },
    })
    const mensagem = await lerMensagem(resultado.dados.mensagemId)
    expect(JSON.stringify(mensagem)).not.toContain('wamid')
  })

  it('LGPD: a janela entra na prévia, na exportação e na exclusão do titular, só a dele', async () => {
    const pessoaId = gerarId()
    // Cadastro sem o nono dígito e janela com ele: é a mesma pessoa.
    await banco.db
      .insert(pessoas)
      .values({ id: pessoaId, espacoId: DEMO_IDS.espacoA, nome: 'Titular da Janela', telefone: '+552190000099' })
    await receberMensagem(agora)
    await receberMensagem(agora, { from: '5521990000099' })
    expect(await enfileirar({ modelo: 'hello_world', pessoaId })).toMatchObject({ ok: true })

    expect((await comoDono((tx) => previaTitular(tx, contextoDonoA, pessoaId))).contagens).toMatchObject({
      mensagens: 1,
      janelas_whatsapp: 1,
    })
    const agendadaPara = new Date('2026-12-24T11:00:00Z')
    await banco.db.update(mensagens).set({ motivoRegra: 'Horário de silêncio.', agendadaPara, urgenteAprovada: true }).where(eq(mensagens.pessoaId, pessoaId))
    const exportacao = await comoDono((tx) => exportarTitular(tx, contextoDonoA, pessoaId, ['nucleo', 'pessoas']))
    expect(exportacao.blocos.comunicacao).toMatchObject({
      mensagens: [{ canal: 'whatsapp_assistido', situacao: 'preparada', motivoRegra: 'Horário de silêncio.', agendadaPara, urgenteAprovada: true }],
      janelas_whatsapp: [{ telefone: '+5521990000099' }],
    })

    await comoDono((tx) => apagarTitular(tx, contextoDonoA, pessoaId, 'Titular da Janela'))
    expect((await lerJanelas()).map((j) => j.telefone)).toEqual([`+${CELULAR}`])
    expect(
      await banco.db
        .select()
        .from(mensagens)
        .where(and(eq(mensagens.espacoId, DEMO_IDS.espacoA), eq(mensagens.pessoaId, pessoaId))),
    ).toEqual([])
    // A tarefa que sobrou na fila termina sem enviar.
    await rodarAgendador()
    expect(enviados).toHaveLength(0)
  })
})

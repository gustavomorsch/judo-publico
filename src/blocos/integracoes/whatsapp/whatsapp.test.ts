import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../../tests/banco/segundo-fator-teste.ts'
import type { RespostaConexoesRahz } from '../../../lib/whatsapp.ts'
import { executarRodadaAgendadorNoBanco, processarTarefaAgoraNoBanco } from '../../../servidor/agendador.ts'
import { criarApp } from '../../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../../servidor/autenticacao.ts'
import type { Bindings } from '../../../servidor/bindings.ts'
import { assinarCorpoHmacSha256 } from '../../../servidor/hmac.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../../../servidor/transacao.ts'
import { avisosIgnorados, avisosRecebidos, eventos, gerarId, tarefas } from '../../nucleo/index.ts'
import {
  CABECALHO_ASSINATURA_META,
  cifrarCredencialConexao,
  conexoes,
  decifrarCredencialConexao,
  gerarChaveCifraConexaoBase64,
  LIMITE_NOME_PERFIL_WHATSAPP,
  resumirIdentificadorMeta,
  sanitizarNomePerfilWhatsapp,
  separarAvisosWhatsapp,
  TIPO_TAREFA_MENSAGEM_TESTE,
} from '../index.ts'

// Tudo fictício: nenhum ID, número, token ou segredo daqui existe na Meta.
const CONTA_ID = '200000000000001'
const NUMERO_A = '100000000000001'
const NUMERO_B = '100000000000002'
const NUMERO_SEM_ESPACO = '100000000000009'
const EXIBICAO_A = '+55 11 90000-0001'
const CELULAR = '5511900000077'
const TOKEN = ['token', 'ficticio', 'da', 'meta'].join('-')
const SEGREDO_APP = ['segredo', 'ficticio', 'do', 'aplicativo'].join('-')
const TOKEN_VERIFICACAO = ['verificacao', 'ficticia'].join('-')
const WAMID = `wamid.${btoa(`${CELULAR}-1`)}`

type PedidoGraph = { url: string; metodo: string; autorizacao: string | null; corpo: Record<string, unknown> | null }

const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status })
const erroMeta = (code: number, status = 400) =>
  json({ error: { code, message: `Recusado para ${CELULAR}`, error_data: { details: CELULAR } } }, status)
const respostaNumeros = () =>
  json({
    data: [
      { id: NUMERO_A, display_phone_number: EXIBICAO_A },
      { id: NUMERO_B, display_phone_number: '+55 11 90000-0002' },
    ],
  })

let banco: BancoTeste
let env: Bindings
let app: ReturnType<typeof criarApp>
let pedidosGraph: PedidoGraph[]
let responderGraph: (pedido: PedidoGraph) => Response | Promise<Response>
let logs: string[]
const pendentes: Promise<unknown>[] = []
const codigos = new Map<string, string>()

beforeEach(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  await banco.db.delete(avisosIgnorados)
  env = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    RESEND_API_KEY: 're_' + 'x'.repeat(20),
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_WEBHOOK: { limit: async () => ({ success: true }) },
    CONEXOES_CHAVE_CIFRA: gerarChaveCifraConexaoBase64(),
    WHATSAPP_APP_SEGREDO: SEGREDO_APP,
    WHATSAPP_WEBHOOK_TOKEN_VERIFICACAO: TOKEN_VERIFICACAO,
  }
  pedidosGraph = []
  responderGraph = (pedido) => (pedido.metodo === 'GET' ? respostaNumeros() : json({ messages: [{ id: WAMID }] }))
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
      return json({ id: 'email_com3' })
    },
    agendarSegundoPlano: (promessa) => void pendentes.push(promessa),
  })
}, 30_000)

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await banco.fechar()
})

async function simularGraph(url: string, init: RequestInit): Promise<Response> {
  const pedido: PedidoGraph = {
    url,
    metodo: init.method ?? 'GET',
    autorizacao: new Headers(init.headers).get('Authorization'),
    corpo: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
  }
  pedidosGraph.push(pedido)
  return responderGraph(pedido)
}

async function pedir(caminho: string, opcoes: { metodo?: string; cookie?: string; corpo?: unknown } = {}) {
  return app.request(
    caminho,
    {
      method: opcoes.metodo ?? 'GET',
      headers: {
        'CF-Connecting-IP': '198.51.100.88',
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
    ip: '198.51.100.88',
  })
}

async function entrarEmSuporte(...espacos: string[]): Promise<string> {
  const cookie = await autenticar(DEMO_EMAILS.operadorSuporte)
  for (const espacoId of espacos) {
    const resposta = await pedir(`/api/rahz/espacos/${espacoId}/suporte`, {
      metodo: 'POST',
      cookie,
      corpo: { motivo: 'Ligar o WhatsApp' },
    })
    expect(resposta.status).toBe(201)
  }
  return cookie
}

const rota = (espacoId: string, resto = '') => `/api/rahz/espacos/${espacoId}/conexoes${resto}`

function conectar(cookie: string, espacoId: string, dados: Record<string, unknown> = {}) {
  return pedir(rota(espacoId, '/whatsapp'), {
    metodo: 'PUT',
    cookie,
    corpo: { numeroId: NUMERO_A, contaId: CONTA_ID, token: TOKEN, ...dados },
  })
}

function enviarTeste(cookie: string, pedidoId = gerarId(), celular = '(11) 90000-0077') {
  return pedir(rota(DEMO_IDS.espacoA, '/whatsapp/mensagem-teste'), {
    metodo: 'POST',
    cookie,
    corpo: { pedidoId, celular },
  })
}

// Grava a conexão direto no banco, para os testes do webhook não dependerem do login.
async function gravarConexao(espacoId: string, numeroExternoId: string, extra: Partial<typeof conexoes.$inferInsert> = {}) {
  const id = gerarId()
  await banco.db.insert(conexoes).values({
    id,
    espacoId,
    tipo: 'whatsapp',
    provedor: 'meta',
    credencialCifrada: `v1:${'A'.repeat(16)}:${'B'.repeat(40)}`,
    contaExternaId: CONTA_ID,
    numeroExternoId,
    numeroExibicao: EXIBICAO_A,
    ...extra,
  })
  return id
}

const mudanca = (numeroId: string, valor: Record<string, unknown>) => ({
  field: 'messages',
  value: {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '5511900000001', phone_number_id: numeroId },
    ...valor,
  },
})
const situacao = (id: string, status: string, codigoErro?: number) => ({
  id,
  status,
  timestamp: '1700000000',
  recipient_id: CELULAR,
  ...(codigoErro ? { errors: [{ code: codigoErro, title: `Falha para ${CELULAR}` }] } : {}),
})
const mensagem = (id: string) => ({ from: CELULAR, id, type: 'text', text: { body: 'Texto particular' } })

async function receberAviso(
  mudancas: unknown[],
  opcoes: { segredo?: string; assinatura?: string | null } = {},
): Promise<Response> {
  const corpo = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: CONTA_ID, changes: mudancas }] })
  const assinatura =
    opcoes.assinatura !== undefined
      ? opcoes.assinatura
      : await assinarCorpoHmacSha256(opcoes.segredo ?? SEGREDO_APP, new TextEncoder().encode(corpo))
  const resposta = await app.request(
    '/webhooks/whatsapp',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '198.51.100.89',
        ...(assinatura === null ? {} : { [CABECALHO_ASSINATURA_META]: assinatura }),
      },
      body: corpo,
    },
    env,
  )
  await Promise.all(pendentes.splice(0))
  return resposta
}

const lerWhatsapp = (espacoId: string) =>
  banco.db
    .select()
    .from(conexoes)
    .where(sql`${conexoes.espacoId} = ${espacoId} and ${conexoes.tipo} = 'whatsapp'`)
const lerAvisosWhatsapp = () => banco.db.select().from(avisosRecebidos).where(eq(avisosRecebidos.origem, 'whatsapp'))

function conferirSemDadosPessoais(...textos: string[]) {
  for (const texto of textos) {
    for (const proibido of [CELULAR, '90000', WAMID, 'wamid', TOKEN, SEGREDO_APP, 'Texto particular']) {
      expect(texto).not.toContain(proibido)
    }
  }
}

describe('ligar o número oficial pela Rahz (COM.3)', () => {
  it('CA1: com acesso de suporte, liga o número, cifra o token e mostra o número de exibição', async () => {
    const cookieDono = await autenticar(DEMO_EMAILS.donoA)
    expect((await pedir(rota(DEMO_IDS.espacoA), { cookie: cookieDono })).status).toBe(403)

    const cookieSemSuporte = await autenticar(DEMO_EMAILS.operadorSuporte)
    for (const resposta of [
      await pedir(rota(DEMO_IDS.espacoA), { cookie: cookieSemSuporte }),
      await conectar(cookieSemSuporte, DEMO_IDS.espacoA),
      await enviarTeste(cookieSemSuporte),
    ]) {
      expect(resposta.status).toBe(403)
      expect(await resposta.json()).toMatchObject({ error: { code: 'SUPORTE_NECESSARIO' } })
    }
    expect(pedidosGraph).toHaveLength(0)

    const abrir = await pedir(`/api/rahz/espacos/${DEMO_IDS.espacoA}/suporte`, {
      metodo: 'POST',
      cookie: cookieSemSuporte,
      corpo: { motivo: 'Ligar o WhatsApp' },
    })
    expect(abrir.status).toBe(201)

    const antes = await pedir(rota(DEMO_IDS.espacoA), { cookie: cookieSemSuporte })
    expect(antes.headers.get('cache-control')).toBe('no-store')
    expect(await antes.json()).toMatchObject({ espaco: { id: DEMO_IDS.espacoA }, whatsapp: null })

    const ligar = await conectar(cookieSemSuporte, DEMO_IDS.espacoA)
    expect(ligar.status).toBe(200)
    const esperado = { contaId: CONTA_ID, numeroId: NUMERO_A, numeroExibicao: EXIBICAO_A, teste: null }
    expect(await ligar.json()).toEqual({ whatsapp: esperado })
    expect(pedidosGraph).toHaveLength(1)
    expect(pedidosGraph[0]!.url).toMatch(new RegExp(`^https://graph\\.facebook\\.com/v\\d+\\.\\d+/${CONTA_ID}/phone_numbers\\?`))
    expect(pedidosGraph[0]!.url).not.toContain(TOKEN)
    expect(pedidosGraph[0]!.autorizacao).toBe(`Bearer ${TOKEN}`)

    const depois = await (await pedir(rota(DEMO_IDS.espacoA), { cookie: cookieSemSuporte })).text()
    expect(JSON.parse(depois)).toMatchObject({ whatsapp: esperado })
    expect(depois).not.toContain(TOKEN)

    const [linha] = await lerWhatsapp(DEMO_IDS.espacoA)
    expect(linha).toMatchObject({ provedor: 'meta', situacao: 'ativa', numeroExternoId: NUMERO_A })
    expect(linha!.credencialCifrada).not.toContain(TOKEN)
    await expect(
      decifrarCredencialConexao(
        linha!.credencialCifrada!,
        { espacoId: DEMO_IDS.espacoA, conexaoId: linha!.id },
        env.CONEXOES_CHAVE_CIFRA,
      ),
    ).resolves.toBe(TOKEN)

    const [evento] = await banco.db.select().from(eventos).where(eq(eventos.alvoId, linha!.id))
    expect(evento).toMatchObject({ tipo: 'integracoes.conexao_salva', atorId: DEMO_IDS.operadorSuporte })
    expect(evento!.dados).toEqual({ conexaoId: linha!.id, tipo: 'whatsapp', provedor: 'meta', situacao: 'ativa' })
  })

  it('recusa dados errados sem gravar nada e aponta o campo certo', async () => {
    const cookie = await entrarEmSuporte(DEMO_IDS.espacoA)

    const mal = await conectar(cookie, DEMO_IDS.espacoA, { numeroId: '12 34', contaId: '', token: 'curto' })
    expect(mal.status).toBe(400)
    expect(Object.keys(((await mal.json()) as { error: { details: object } }).error.details).sort()).toEqual([
      'contaId',
      'numeroId',
      'token',
    ])
    expect(pedidosGraph).toHaveLength(0)

    const casos: Array<[() => Response, number, string | null]> = [
      [() => erroMeta(190, 401), 400, 'token'],
      [() => erroMeta(100), 400, 'contaId'],
      [() => json({ data: [{ id: NUMERO_B, display_phone_number: '+55 11 90000-0002' }] }), 400, 'numeroId'],
      [
        () => {
          throw new TypeError(`fetch failed ${TOKEN}`)
        },
        503,
        null,
      ],
      [() => json({ inesperado: true }), 503, null],
    ]
    for (const [responder, status, campo] of casos) {
      responderGraph = responder
      const resposta = await conectar(cookie, DEMO_IDS.espacoA)
      const texto = await resposta.text()
      expect(resposta.status).toBe(status)
      expect(Object.keys(JSON.parse(texto).error.details ?? {})).toEqual(campo ? [campo] : [])
      conferirSemDadosPessoais(texto)
    }

    const chamadas = pedidosGraph.length
    env.CONEXOES_CHAVE_CIFRA = undefined
    expect((await conectar(cookie, DEMO_IDS.espacoA)).status).toBe(503)
    expect(pedidosGraph).toHaveLength(chamadas)
    expect(await lerWhatsapp(DEMO_IDS.espacoA)).toHaveLength(0)
    conferirSemDadosPessoais(...logs)
  })

  it('troca o token na mesma conexão, zera o teste e não deixa dois espaços com o mesmo número', async () => {
    const cookie = await entrarEmSuporte(DEMO_IDS.espacoA, DEMO_IDS.espacoB)
    expect((await conectar(cookie, DEMO_IDS.espacoA)).status).toBe(200)
    expect((await enviarTeste(cookie)).status).toBe(200)
    const [antes] = await lerWhatsapp(DEMO_IDS.espacoA)
    expect(antes!.testeSituacao).toBe('aceita')

    expect((await conectar(cookie, DEMO_IDS.espacoA, { token: `${TOKEN}-novo` })).status).toBe(200)
    const depois = await lerWhatsapp(DEMO_IDS.espacoA)
    expect(depois).toHaveLength(1)
    expect(depois[0]).toMatchObject({ id: antes!.id, testeSituacao: null, testeResumo: null })
    expect(depois[0]!.credencialCifrada).not.toBe(antes!.credencialCifrada)

    const repetido = await conectar(cookie, DEMO_IDS.espacoB)
    expect(repetido.status).toBe(409)
    expect(await lerWhatsapp(DEMO_IDS.espacoB)).toHaveLength(0)
    expect((await conectar(cookie, DEMO_IDS.espacoB, { numeroId: NUMERO_B })).status).toBe(200)
  })
})

describe('mensagem de teste (COM.3, critério 2 com a Graph API simulada)', () => {
  it('manda hello_world uma vez por pedido e não deixa o celular em lugar nenhum', async () => {
    const cookie = await entrarEmSuporte(DEMO_IDS.espacoA)
    expect((await enviarTeste(cookie)).status).toBe(409)
    await conectar(cookie, DEMO_IDS.espacoA)
    pedidosGraph = []

    expect((await enviarTeste(cookie, gerarId(), '123')).status).toBe(400)
    const pedidoId = gerarId()
    const resposta = await enviarTeste(cookie, pedidoId)
    expect(resposta.status).toBe(200)
    expect(((await resposta.json()) as RespostaConexoesRahz).whatsapp?.teste).toMatchObject({
      situacao: 'aceita',
      codigo: null,
    })
    expect((await enviarTeste(cookie, pedidoId)).status).toBe(200)
    expect(pedidosGraph).toHaveLength(1)
    expect(pedidosGraph[0]).toMatchObject({
      metodo: 'POST',
      autorizacao: `Bearer ${TOKEN}`,
      corpo: {
        messaging_product: 'whatsapp',
        // Com o +: sem ele, a Meta põe na frente o código do país de quem envia.
        to: `+${CELULAR}`,
        type: 'template',
        template: { name: 'hello_world', language: { code: 'en_US' } },
      },
    })
    expect(pedidosGraph[0]!.url).toMatch(new RegExp(`/${NUMERO_A}/messages$`))

    const [linha] = await lerWhatsapp(DEMO_IDS.espacoA)
    expect(linha!.testeResumo).toBe(await resumirIdentificadorMeta(WAMID))
    const [tarefa] = await banco.db.select().from(tarefas).where(eq(tarefas.tipo, TIPO_TAREFA_MENSAGEM_TESTE))
    expect(tarefa!.situacao).toBe('feita')
    expect(tarefa!.dados).toEqual({ conexaoId: linha!.id })
    conferirSemDadosPessoais(
      JSON.stringify(tarefa),
      JSON.stringify(await banco.db.select().from(eventos).where(eq(eventos.alvoId, linha!.id))),
      ...logs,
    )
  })

  it.each([
    ['token inválido', () => erroMeta(190, 401), '190'],
    ['país bloqueado', () => erroMeta(130497), '130497'],
    ['Meta fora do ar', () => new Response('<html>', { status: 502 }), 'HTTP_502'],
    ['sem resposta', () => Promise.reject(new Error(`falhou ${CELULAR}`)), 'SEM_RESPOSTA'],
  ])('mostra a falha e não repete sozinho: %s', async (_nome, responder, codigo) => {
    const cookie = await entrarEmSuporte(DEMO_IDS.espacoA)
    await conectar(cookie, DEMO_IDS.espacoA)
    pedidosGraph = []
    responderGraph = responder

    const resposta = await enviarTeste(cookie)
    expect(resposta.status).toBe(200)
    const texto = await resposta.text()
    expect((JSON.parse(texto) as RespostaConexoesRahz).whatsapp?.teste).toMatchObject({ situacao: 'falhou', codigo })
    const [linha] = await lerWhatsapp(DEMO_IDS.espacoA)
    expect(linha!.situacao).toBe('ativa')

    vi.stubGlobal('fetch', simularGraph)
    await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date(Date.now() + 3 * 60 * 60 * 1000),
      rotinas: [],
      env,
    })
    expect(pedidosGraph).toHaveLength(1)
    conferirSemDadosPessoais(...logs)
  })

  it('com a chave de cifra trocada, mostra o motivo, não envia nada e volta a funcionar com o token colado de novo', async () => {
    const cookie = await entrarEmSuporte(DEMO_IDS.espacoA)
    await conectar(cookie, DEMO_IDS.espacoA)
    pedidosGraph = []
    env.CONEXOES_CHAVE_CIFRA = gerarChaveCifraConexaoBase64()

    const resposta = await enviarTeste(cookie)
    expect(resposta.status).toBe(200)
    const texto = await resposta.text()
    expect((JSON.parse(texto) as RespostaConexoesRahz).whatsapp?.teste).toMatchObject({
      situacao: 'falhou',
      codigo: 'CREDENCIAL_ILEGIVEL',
    })
    expect(pedidosGraph).toHaveLength(0)
    const [linha] = await lerWhatsapp(DEMO_IDS.espacoA)
    const [tarefa] = await banco.db.select().from(tarefas).where(eq(tarefas.tipo, TIPO_TAREFA_MENSAGEM_TESTE))
    expect(tarefa).toMatchObject({ situacao: 'feita' })
    expect(tarefa!.dados).toEqual({ conexaoId: linha!.id })
    expect(texto).not.toContain(linha!.credencialCifrada!)
    conferirSemDadosPessoais(JSON.stringify(tarefa), ...logs)

    await conectar(cookie, DEMO_IDS.espacoA)
    const refeito = (await (await enviarTeste(cookie)).json()) as RespostaConexoesRahz
    expect(refeito.whatsapp?.teste).toMatchObject({ situacao: 'aceita', codigo: null })
  })

  it('130497 que chega depois, por aviso, muda o teste de aceito para falhou', async () => {
    const cookie = await entrarEmSuporte(DEMO_IDS.espacoA)
    await conectar(cookie, DEMO_IDS.espacoA)
    await enviarTeste(cookie)

    expect((await receberAviso([mudanca(NUMERO_A, { statuses: [situacao(WAMID, 'failed', 130497)] })])).status).toBe(200)
    const dados = (await (await pedir(rota(DEMO_IDS.espacoA), { cookie })).json()) as RespostaConexoesRahz
    expect(dados.whatsapp?.teste).toMatchObject({ situacao: 'falhou', codigo: '130497' })
    conferirSemDadosPessoais(...logs)
  })

  it('o agendador envia um teste que ficou para trás, mas cancela o que passou de 10 minutos', async () => {
    const cookie = await entrarEmSuporte(DEMO_IDS.espacoA)
    await conectar(cookie, DEMO_IDS.espacoA)
    const [linha] = await lerWhatsapp(DEMO_IDS.espacoA)
    await enviarTeste(cookie)
    const [modelo] = await banco.db.select().from(tarefas).where(eq(tarefas.tipo, TIPO_TAREFA_MENSAGEM_TESTE))
    vi.stubGlobal('fetch', simularGraph)

    for (const [minutos, envios, codigo] of [
      [5, 1, null],
      [11, 0, 'TESTE_EXPIRADO'],
    ] as const) {
      const criadoEm = new Date(Date.now() + 60 * 60 * 1000 * minutos)
      await banco.db.insert(tarefas).values({
        ...modelo!,
        id: gerarId(),
        chaveIdempotencia: `whatsapp:mensagem_teste:${minutos}`,
        situacao: 'pendente',
        concluidaEm: null,
        criadoEm,
        proximaTentativaEm: criadoEm,
        dados: {
          conexaoId: linha!.id,
          destinoCifrado: await cifrarCredencialConexao(
            `+${CELULAR}`,
            { espacoId: DEMO_IDS.espacoA, conexaoId: linha!.id },
            env.CONEXOES_CHAVE_CIFRA,
          ),
        },
      })
      pedidosGraph = []
      await executarRodadaAgendadorNoBanco(banco.db, {
        gatilho: 'hora',
        agora: new Date(criadoEm.getTime() + minutos * 60 * 1000),
        rotinas: [],
        env,
      })
      expect(pedidosGraph).toHaveLength(envios)
      const [atual] = await lerWhatsapp(DEMO_IDS.espacoA)
      expect(atual!.testeCodigo).toBe(codigo)
    }
  })
})

describe('webhook da Meta (COM.3)', () => {
  const verificar = (parametros: Record<string, string>) =>
    app.request(
      `/webhooks/whatsapp?${new URLSearchParams(parametros)}`,
      { headers: { 'CF-Connecting-IP': '198.51.100.89' } },
      env,
    )

  it('CA3: devolve o desafio só com o token certo e recusa o errado com 403', async () => {
    const certo = { 'hub.mode': 'subscribe', 'hub.verify_token': TOKEN_VERIFICACAO, 'hub.challenge': '1158201444' }
    const aceito = await verificar(certo)
    expect(aceito.status).toBe(200)
    expect(aceito.headers.get('content-type')).toContain('text/plain')
    expect(await aceito.text()).toBe('1158201444')

    const recusas: Array<Record<string, string>> = [
      { ...certo, 'hub.verify_token': 'errado' },
      { ...certo, 'hub.verify_token': '' },
      { ...certo, 'hub.mode': 'outro' },
      { ...certo, 'hub.challenge': '<script>alert(1)</script>' },
      {},
    ]
    for (const parametros of recusas) {
      const recusado = await verificar(parametros)
      expect(recusado.status).toBe(403)
      expect(await recusado.text()).not.toContain('1158201444')
    }
    expect(logs.join('\n')).not.toContain('errado')

    env.WHATSAPP_WEBHOOK_TOKEN_VERIFICACAO = undefined
    expect((await verificar({ ...certo, 'hub.verify_token': '' })).status).toBe(503)
    const outra = await app.request('/webhooks/teste', { headers: { 'CF-Connecting-IP': '198.51.100.89' } }, env)
    expect(outra.status).toBe(404)
  })

  it('CA4: assinatura errada ou ausente recebe 401 e nada é gravado', async () => {
    await gravarConexao(DEMO_IDS.espacoA, NUMERO_A)
    const aviso = [
      mudanca(NUMERO_A, { messages: [mensagem(WAMID)] }),
      mudanca(NUMERO_SEM_ESPACO, { messages: [mensagem(`${WAMID}2`)] }),
    ]
    for (const opcoes of [
      { segredo: 'outro-segredo-ficticio' },
      { assinatura: null },
      { assinatura: `sha256=${'0'.repeat(64)}` },
    ]) {
      expect((await receberAviso(aviso, opcoes)).status).toBe(401)
    }
    expect(await lerAvisosWhatsapp()).toHaveLength(0)
    expect(await banco.db.select().from(avisosIgnorados)).toHaveLength(0)
    expect(await banco.db.select().from(tarefas).where(eq(tarefas.tipo, 'webhook.whatsapp'))).toHaveLength(0)

    env.WHATSAPP_APP_SEGREDO = undefined
    expect((await receberAviso(aviso)).status).toBe(503)
  })

  it('CA5: número sem espaço fica gravado como ignorado, uma vez, sem corpo e sem erro 500', async () => {
    const aviso = [mudanca(NUMERO_SEM_ESPACO, { messages: [mensagem(WAMID)] })]
    expect((await receberAviso(aviso)).status).toBe(200)
    expect((await receberAviso(aviso)).status).toBe(200)

    const ignorados = await banco.db.select().from(avisosIgnorados)
    expect(ignorados).toHaveLength(1)
    expect(ignorados[0]).toMatchObject({
      origem: 'whatsapp',
      numeroExternoId: NUMERO_SEM_ESPACO,
      motivo: 'numero_desconhecido',
    })
    expect(await lerAvisosWhatsapp()).toHaveLength(0)
    conferirSemDadosPessoais(JSON.stringify(ignorados), ...logs)
  })

  it('conexão desligada conta como número sem espaço', async () => {
    await gravarConexao(DEMO_IDS.espacoA, NUMERO_A, { situacao: 'inativa' })
    expect((await receberAviso([mudanca(NUMERO_A, { messages: [mensagem(WAMID)] })])).status).toBe(200)
    expect(await banco.db.select().from(avisosIgnorados)).toHaveLength(1)
    expect(await lerAvisosWhatsapp()).toHaveLength(0)
  })

  it('separa um lote por espaço e um item malformado não derruba os outros', async () => {
    await gravarConexao(DEMO_IDS.espacoA, NUMERO_A)
    await gravarConexao(DEMO_IDS.espacoB, NUMERO_B)
    const resposta = await receberAviso([
      mudanca(NUMERO_A, { messages: [mensagem('wamid.a1'), { semId: true }, mensagem('wamid.a2')] }),
      mudanca(NUMERO_B, { statuses: [situacao('wamid.b1', 'sent')] }),
      mudanca(NUMERO_SEM_ESPACO, { messages: [mensagem('wamid.c1')] }),
      { field: 'account_update', value: { qualquer: true } },
      'lixo',
    ])
    expect(resposta.status).toBe(200)

    const avisos = await lerAvisosWhatsapp()
    expect(avisos.filter((a) => a.espacoId === DEMO_IDS.espacoA)).toHaveLength(2)
    expect(avisos.filter((a) => a.espacoId === DEMO_IDS.espacoB)).toHaveLength(1)
    expect(JSON.stringify(avisos.filter((a) => a.espacoId === DEMO_IDS.espacoA))).not.toContain(NUMERO_B)
    expect(await banco.db.select().from(avisosIgnorados)).toHaveLength(1)
    const criadas = await banco.db.select().from(tarefas).where(eq(tarefas.tipo, 'webhook.whatsapp'))
    expect(criadas).toHaveLength(3)
    expect(criadas.every((t) => t.situacao === 'feita')).toBe(true)
    conferirSemDadosPessoais(JSON.stringify(criadas), ...logs)
  })

  it('a chave de repetição inclui a situação, e situação atrasada não volta o teste para trás', async () => {
    const id = await gravarConexao(DEMO_IDS.espacoA, NUMERO_A, {
      testeEm: new Date(),
      testeSituacao: 'aceita',
      testeResumo: await resumirIdentificadorMeta(WAMID),
    })
    const lerSituacao = async () =>
      (await banco.db.select().from(conexoes).where(eq(conexoes.id, id)))[0]!.testeSituacao

    for (const [status, esperado, total] of [
      ['delivered', 'entregue', 1],
      ['delivered', 'entregue', 1],
      ['sent', 'entregue', 2],
      ['read', 'lida', 3],
      ['failed', 'lida', 4],
    ] as const) {
      expect((await receberAviso([mudanca(NUMERO_A, { statuses: [situacao(WAMID, status)] })])).status).toBe(200)
      expect(await lerSituacao()).toBe(esperado)
      expect(await lerAvisosWhatsapp()).toHaveLength(total)
    }
  })

  it('grava só quem falou e quando: conteúdo de conversa não entra e nome de perfil não fica em avisos, tarefas nem eventos', async () => {
    await gravarConexao(DEMO_IDS.espacoA, NUMERO_A)
    const segredo = 'CONTEUDO-PARTICULAR'
    const conteudos: Record<string, unknown> = {
      text: { body: segredo },
      image: { id: segredo, caption: segredo, url: segredo },
      document: { filename: segredo, caption: segredo },
      audio: { id: segredo },
      location: { latitude: segredo, longitude: segredo, name: segredo, address: segredo },
      contacts: [{ name: { formatted_name: segredo }, phones: [{ phone: segredo }] }],
      reaction: { message_id: segredo, emoji: segredo },
      button: { text: segredo, payload: segredo },
      interactive: { button_reply: { id: segredo, title: segredo } },
      tipo_que_ainda_nao_existe: { qualquer: [segredo] },
    }
    const comum = { from: CELULAR, from_user_id: 'BR.13491208655302741918', timestamp: '1700000000' }
    const mensagens = Object.entries(conteudos).map(([type, conteudo], i) => ({
      ...comum,
      id: `wamid.${i}`,
      type,
      [type]: conteudo,
      context: { from: segredo, id: segredo },
      referral: { headline: segredo, body: segredo },
      [segredo]: segredo,
    }))
    // Quem usa nome de usuário pode chegar sem telefone: o contato continua com dono.
    const semTelefone = { id: 'wamid.sem-telefone', from_user_id: comum.from_user_id, timestamp: comum.timestamp, type: 'text' }
    // Texto livre no lugar de um campo permitido também não passa.
    const disfarcada = { id: 'wamid.disfarcada', from: segredo, from_user_id: `BR.${segredo}`, timestamp: { a: segredo }, type: segredo }
    const resposta = await receberAviso([
      mudanca(NUMERO_A, {
        contacts: [{ wa_id: CELULAR, profile: { name: segredo } }],
        messages: [...mensagens, { ...semTelefone, text: { body: segredo } }, disfarcada],
        [segredo]: segredo,
      }),
      mudanca(NUMERO_A, {
        contacts: [{ wa_id: CELULAR, profile: { name: segredo } }],
        statuses: [
          {
            ...situacao('wamid.situacao', 'failed', 130497),
            biz_opaque_callback_data: segredo,
            errors: [{ code: 130497, title: segredo, message: segredo, error_data: { details: segredo } }],
          },
        ],
      }),
    ])
    expect(resposta.status).toBe(200)

    const valores = (await lerAvisosWhatsapp()).map(
      (a) => (a.corpo as { entry: Array<{ changes: Array<{ value: Record<string, unknown> }> }> }).entry[0]!.changes[0]!.value,
    )
    const metadata = { phone_number_id: NUMERO_A }
    expect(valores).toHaveLength(mensagens.length + 3)
    expect(valores).toEqual(
      expect.arrayContaining([
        ...mensagens.map(({ id, type }) => ({ metadata, messages: [{ ...comum, id, type }] })),
        { metadata, messages: [semTelefone] },
        { metadata, messages: [{ id: 'wamid.disfarcada' }] },
        { metadata, statuses: [{ id: 'wamid.situacao', status: 'failed', errors: [{ code: 130497 }] }] },
      ]),
    )
    const gravado = JSON.stringify([
      await banco.db.select().from(avisosRecebidos),
      await banco.db.select().from(tarefas),
      await banco.db.select().from(eventos),
    ])
    expect(gravado).not.toContain(segredo)
    expect(logs.join('\n')).not.toContain(segredo)
  })

  it('texto que o Postgres recusaria não derruba o lote', async () => {
    await gravarConexao(DEMO_IDS.espacoA, NUMERO_A)
    const estranha = { ...mensagem(WAMID), type: 'a\u0000b', text: { body: 'a\u0000b\ud83d' } }
    const semId = { ...mensagem('wamid.\u0000\ud83d') }
    expect((await receberAviso([mudanca(NUMERO_A, { messages: [estranha, semId] })])).status).toBe(200)
    expect(await lerAvisosWhatsapp()).toHaveLength(1)
  })

  it('ATD.1: aceita smb_message_echoes em lista fechada, descarta conteúdo e não abre janela de 24 horas', async () => {
    await gravarConexao(DEMO_IDS.espacoA, NUMERO_A)
    const { janelasWhatsapp } = await import('../../comunicacao/index.ts')
    const janelasAntes = await banco.db.select().from(janelasWhatsapp)

    const segredo = 'TEXTO-ECO-PROIBIDO'
    const mudancaEco = {
      field: 'smb_message_echoes',
      value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: '5511900000001', phone_number_id: NUMERO_A },
        contacts: [{ wa_id: CELULAR, profile: { name: segredo } }],
        message_echoes: [
          {
            from: '5511900000001',
            to: CELULAR,
            to_user_id: 'BR.13491208655302741918',
            id: 'wamid.eco-1',
            timestamp: '1766750000',
            type: 'text',
            text: { body: segredo },
            context: { id: segredo },
            extra: segredo,
          },
          {
            from: '5511900000001',
            to: CELULAR,
            id: 'wamid.eco-revoke',
            timestamp: '1766750100',
            type: 'revoke',
            revoke: { original_message_id: 'wamid.eco-1' },
          },
          { semId: true },
        ],
        [segredo]: segredo,
      },
    }

    expect((await receberAviso([mudancaEco])).status).toBe(200)
    // Repetido: não cria aviso novo.
    expect((await receberAviso([mudancaEco])).status).toBe(200)

    const avisos = await lerAvisosWhatsapp()
    expect(avisos).toHaveLength(2)
    expect(
      avisos.map((a) => (a.corpo as { entry: Array<{ changes: Array<{ field: string; value: unknown }> }> }).entry[0]!.changes[0]),
    ).toEqual(
      expect.arrayContaining([
        {
          field: 'smb_message_echoes',
          value: {
            metadata: { phone_number_id: NUMERO_A },
            message_echoes: [
              { id: 'wamid.eco-1', to: CELULAR, to_user_id: 'BR.13491208655302741918', timestamp: '1766750000', type: 'text' },
            ],
          },
        },
        {
          field: 'smb_message_echoes',
          value: {
            metadata: { phone_number_id: NUMERO_A },
            message_echoes: [
              { id: 'wamid.eco-revoke', to: CELULAR, timestamp: '1766750100', type: 'revoke' },
            ],
          },
        },
      ]),
    )

    const gravado = JSON.stringify([
      await banco.db.select().from(avisosRecebidos),
      await banco.db.select().from(tarefas),
      await banco.db.select().from(eventos),
    ])
    expect(gravado).not.toContain(segredo)
    expect(logs.join('\n')).not.toContain(segredo)

    // O eco não abre nem altera janelas de 24 horas.
    expect(await banco.db.select().from(janelasWhatsapp)).toEqual(janelasAntes)
  })

  it('ATD.2: sanitiza nome de perfil na separação, anexa só em mensagens de conversa e descarta em status, eco e reações', async () => {
    expect(sanitizarNomePerfilWhatsapp(null)).toBeNull()
    expect(sanitizarNomePerfilWhatsapp('   \u0000\u0007\n\t\u200B\u202E  ')).toBeNull()
    expect(sanitizarNomePerfilWhatsapp('\u3164')).toBeNull()
    expect(sanitizarNomePerfilWhatsapp('\u2800')).toBeNull()
    expect(sanitizarNomePerfilWhatsapp(' \u3164\u2800\u00A0\u3000 ')).toBeNull()
    expect(sanitizarNomePerfilWhatsapp('Maria\u3164Silva')).toBe('Maria Silva')
    expect(sanitizarNomePerfilWhatsapp('  Ana\u0000\n\tSilva \u202E 🥋  ')).toBe('Ana Silva 🥋')
    expect(sanitizarNomePerfilWhatsapp('A'.repeat(200))).toHaveLength(LIMITE_NOME_PERFIL_WHATSAPP)
    expect(sanitizarNomePerfilWhatsapp('Maria\ud800Teste')).toBe('MariaTeste')

    const separados = await separarAvisosWhatsapp({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            mudanca(NUMERO_A, {
              contacts: [{ wa_id: '551100000077', profile: { name: '  Carla\n\u0000Perfil  ' } }],
              messages: [
                { id: 'wamid.conv', from: '551100000077', timestamp: '1700000000', type: 'text', text: { body: 'Oi' } },
                { id: 'wamid.react', from: '551100000077', timestamp: '1700000001', type: 'reaction' },
                { id: 'wamid.sys', from: '551100000077', timestamp: '1700000002', type: 'system' },
                { id: 'wamid.sem-from', timestamp: '1700000003', type: 'text' },
              ],
              statuses: [situacao('wamid.st', 'delivered')],
            }),
            {
              field: 'smb_message_echoes',
              value: {
                metadata: { phone_number_id: NUMERO_A },
                contacts: [{ wa_id: CELULAR, profile: { name: 'Nao Deve Entrar' } }],
                message_echoes: [{ id: 'wamid.eco', to: CELULAR, timestamp: '1700000004', type: 'text' }],
              },
            },
          ],
        },
      ],
    })
    expect(separados).not.toBeNull()
    const valores = separados!.avisos.map(
      (a) => (a.corpo as { entry: Array<{ changes: Array<{ field: string; value: Record<string, unknown> }> }> }).entry[0]!.changes[0]!,
    )
    const msgConv = valores.find((v) => v.field === 'messages' && Array.isArray(v.value.messages) && (v.value.messages[0] as { id: string }).id === 'wamid.conv')
    expect(msgConv?.value.contacts).toEqual([{ wa_id: '551100000077', profile: { name: 'Carla Perfil' } }])

    for (const outro of valores.filter((v) => v !== msgConv)) {
      expect(outro.value.contacts).toBeUndefined()
    }
  })

  it('ATD.2 revisão: contacts fora do formato (null, objeto ou texto) não descarta a mensagem', async () => {
    await gravarConexao(DEMO_IDS.espacoA, NUMERO_A)
    const formatosInvalidos: unknown[] = [null, { wa_id: CELULAR }, 'texto-invalido']
    for (const [indice, valorInvalido] of formatosInvalidos.entries()) {
      const resp = await receberAviso([
        mudanca(NUMERO_A, {
          contacts: valorInvalido,
          messages: [
            {
              id: `wamid.contacts-invalido.${indice}`,
              from: CELULAR,
              timestamp: String(1766750000 + indice),
              type: 'text',
              text: { body: 'Oi' },
            },
          ],
        }),
      ])
      expect(resp.status).toBe(200)
    }
    const avisos = await lerAvisosWhatsapp()
    expect(avisos).toHaveLength(3)
  })
})

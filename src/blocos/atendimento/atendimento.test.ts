import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import type { RespostaListaContatosRecebidos } from '../../lib/atendimento.ts'
import { processarTarefaAgoraNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { assinarCorpoHmacSha256 } from '../../servidor/hmac.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { janelasWhatsapp } from '../comunicacao/index.ts'
import {
  CABECALHO_ASSINATURA_META,
  conexoes,
  gerarChaveCifraConexaoBase64,
} from '../integracoes/index.ts'
import { avisosRecebidos, espacos, eventos, gerarId, tarefas } from '../nucleo/index.ts'
import { pessoas, relacoes, vinculos } from '../pessoas/index.ts'
import {
  contatosRecebidos,
  escolherReconhecimentoContato,
  registrarMensagemRecebidaWhatsapp,
  TIPOS_EVENTO_ATENDIMENTO,
} from './index.ts'

const CONTA_ID = '200000000000101'
const NUMERO_A = '100000000000101'
const NUMERO_B = '100000000000102'
const SEGREDO_APP = ['segredo', 'ficticio', 'atd1'].join('-')
const TOKEN_VERIFICACAO = ['verificacao', 'ficticia', 'atd1'].join('-')

let banco: BancoTeste
let env: Bindings
let app: ReturnType<typeof criarApp>
let agoraAtual: Date
let logs: string[]
const pendentes: Promise<unknown>[] = []
const codigos = new Map<string, string>()

const unix = (iso: string) => String(Math.floor(new Date(iso).getTime() / 1000))

async function gravarConexaoWhatsapp(espacoId: string, numeroExternoId: string) {
  await banco.db.insert(conexoes).values({
    id: gerarId(),
    espacoId,
    tipo: 'whatsapp',
    provedor: 'meta',
    credencialCifrada: `v1:${'A'.repeat(16)}:${'B'.repeat(40)}`,
    contaExternaId: CONTA_ID,
    numeroExternoId,
    numeroExibicao: '+55 21 90000-0101',
  })
}

async function enviarWebhookMeta(mudancas: unknown[]): Promise<Response> {
  const corpo = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: CONTA_ID, changes: mudancas }],
  })
  const assinatura = await assinarCorpoHmacSha256(SEGREDO_APP, new TextEncoder().encode(corpo))
  const resposta = await app.request(
    '/webhooks/whatsapp',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '198.51.100.91',
        [CABECALHO_ASSINATURA_META]: assinatura,
      },
      body: corpo,
    },
    env,
  )
  await Promise.all(pendentes.splice(0))
  return resposta
}

function mudancaMensagem(
  numeroId: string,
  itens: Array<{ id: string; from: string; timestamp: string; texto?: string; type?: string }>,
) {
  return {
    field: 'messages',
    value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '5521900000101', phone_number_id: numeroId },
      contacts: itens.map((item) => ({ wa_id: item.from, profile: { name: 'Nome Perfil Privado' } })),
      messages: itens.map((item) => ({
        id: item.id,
        from: item.from,
        timestamp: item.timestamp,
        type: item.type ?? 'text',
        text: { body: item.texto ?? 'Mensagem sigilosa que nunca pode ser salva' },
      })),
    },
  }
}

function mudancaEco(
  numeroId: string,
  itens: Array<{ id: string; to: string; timestamp: string; texto?: string; type?: string }>,
) {
  return {
    field: 'smb_message_echoes',
    value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '5521900000101', phone_number_id: numeroId },
      message_echoes: itens.map((item) => ({
        id: item.id,
        from: '5521900000101',
        to: item.to,
        timestamp: item.timestamp,
        type: item.type ?? 'text',
        text: { body: item.texto ?? 'Resposta privada do professor' },
      })),
    },
  }
}

async function pedir(caminho: string, opcoes: { metodo?: string; cookie?: string; corpo?: unknown } = {}) {
  return app.request(
    caminho,
    {
      method: opcoes.metodo ?? 'GET',
      headers: {
        'CF-Connecting-IP': '198.51.100.92',
        ...(opcoes.cookie ? { Cookie: opcoes.cookie } : {}),
        ...(opcoes.corpo === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: opcoes.corpo === undefined ? undefined : JSON.stringify(opcoes.corpo),
    },
    env,
  )
}

async function autenticar(email: string, espacoId?: string): Promise<string> {
  await pedir('/api/auth/pedir-codigo', { metodo: 'POST', corpo: { email } })
  await Promise.all(pendentes.splice(0))
  const resposta = await pedir('/api/auth/verificar-codigo', {
    metodo: 'POST',
    corpo: { email, codigo: codigos.get(email.toLowerCase()) },
  })
  expect(resposta.status).toBe(200)
  const cookie = await concluirSegundoFatorSeNecessarioHttp({
    app,
    env,
    banco,
    email,
    respostaVerificarCodigo: resposta,
    ip: '198.51.100.92',
  })
  if (!espacoId) return cookie
  return `${cookie}; espaco_ativo=${espacoId}`
}

beforeEach(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  await banco.db.delete(contatosRecebidos)
  await gravarConexaoWhatsapp(DEMO_IDS.espacoA, NUMERO_A)
  await gravarConexaoWhatsapp(DEMO_IDS.espacoB, NUMERO_B)
  agoraAtual = new Date('2026-12-26T15:00:00.000Z')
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
  logs = []
  for (const metodo of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, metodo).mockImplementation((...partes) => void logs.push(partes.map(String).join(' ')))
  }
  const comTx = (tx: unknown) => tx as TransacaoNodePg
  app = criarApp({
    agora: () => agoraAtual,
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, id, fn) => comTransacaoUsuarioNoBanco(banco.db, id, (tx) => fn(comTx(tx))),
    executarTransacao: (_env, contexto, fn) => comTransacaoNoBanco(banco.db, contexto, (tx) => fn(comTx(tx))),
    executarTransacaoSistema: (_env, id, fn) => comTransacaoSistemaNoBanco(banco.db, id, (tx) => fn(comTx(tx))),
    executarTransacaoSistemaSemEspaco: (_env, fn) =>
      comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) => fn(comTx(tx))),
    processarTarefaAgora: (_env, alvo, opcoes) => processarTarefaAgoraNoBanco(banco.db, alvo, opcoes),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1]
      if (corpo.to?.[0] && codigo) codigos.set(corpo.to[0], codigo)
      return new Response(JSON.stringify({ id: 'email_atd1' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => void pendentes.push(promessa),
  })
}, 30_000)

afterEach(async () => {
  vi.restoreAllMocks()
  await banco.fechar()
})

describe('ATD.1: contatos que chegam pelo WhatsApp', () => {
  it('CA1: mensagem de número desconhecido cria contato desconhecido sem guardar o texto e abre janela de 24 horas', async () => {
    const segredoTexto = 'SEGREDO-TEXTO-CONVERSA-999'
    const escritaEm = '2026-12-26T14:55:00.000Z'

    const resposta = await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd1.ca1', from: '5521988880001', timestamp: unix(escritaEm), texto: segredoTexto },
      ]),
    ])
    expect(resposta.status).toBe(200)

    const linhas = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA))
    expect(linhas).toHaveLength(1)
    expect(linhas[0]).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      canal: 'whatsapp',
      telefone: '+5521988880001',
      pessoaId: null,
      tipoReconhecido: 'desconhecido',
      situacao: 'pendente',
      respondidoAutoEm: null,
      respondidoHumanoEm: null,
    })
    expect(linhas[0]!.recebidoEm.toISOString()).toBe(escritaEm)
    expect(linhas[0]!.ultimaMensagemEm.toISOString()).toBe(escritaEm)

    // A janela de 24 horas do COM.4 continua funcionando em conjunto.
    const janelas = await banco.db
      .select()
      .from(janelasWhatsapp)
      .where(and(eq(janelasWhatsapp.espacoId, DEMO_IDS.espacoA), eq(janelasWhatsapp.telefone, '+5521988880001')))
    expect(janelas).toHaveLength(1)
    expect(janelas[0]!.abertaAte.toISOString()).toBe('2026-12-27T14:55:00.000Z')

    // Nunca grava texto, nome ou telefone em eventos, tarefas, avisos ou logs.
    const eventosAtd = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.tipo, TIPOS_EVENTO_ATENDIMENTO.contatoRecebido))
    expect(eventosAtd).toHaveLength(1)
    expect(eventosAtd[0]).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      pessoaId: null,
      alvoTipo: 'contato_recebido',
      alvoId: linhas[0]!.id,
      dados: { canal: 'whatsapp', tipoReconhecido: 'desconhecido', situacao: 'pendente' },
    })

    const tudoGravado = JSON.stringify([
      linhas,
      eventosAtd,
      await banco.db.select().from(avisosRecebidos),
      await banco.db.select().from(tarefas),
      logs,
    ])
    expect(tudoGravado).not.toContain(segredoTexto)
    expect(tudoGravado).not.toContain('Nome Perfil Privado')
    expect(JSON.stringify(eventosAtd)).not.toContain('988880001')

    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const consulta = await pedir('/api/atendimento/contatos', { cookie: cookieDono })
    expect(consulta.status).toBe(200)
    expect(consulta.headers.get('cache-control')).toBe('no-store')
    const dados = (await consulta.json()) as RespostaListaContatosRecebidos
    expect(dados.contatos[0]).toMatchObject({
      id: linhas[0]!.id,
      pessoaId: null,
      pessoaNome: null,
      tipoReconhecido: 'desconhecido',
      identificacao: 'Desconhecido',
      situacao: 'pendente',
    })
  })

  it('CA2: mensagem da Carla fica registrada como "Responsável de Ana Souza" (montada na leitura, inclusive sem nono dígito e com filho que saiu)', async () => {
    // Encerra o vínculo de Bento para deixar só Ana ativa: Carla tem 1 filho ativo (Ana) e 1 que saiu (Bento).
    await banco.db
      .update(vinculos)
      .set({ fimEm: '2026-11-01', motivoSaida: 'horario' })
      .where(eq(vinculos.id, DEMO_IDS.vinculoA4))

    // WhatsApp entrega sem o nono dígito (552199990020) enquanto Carla está cadastrada com +5521999990020.
    const resposta = await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd1.carla', from: '552199990020', timestamp: unix('2026-12-26T14:30:00.000Z') },
      ]),
    ])
    expect(resposta.status).toBe(200)

    const [linha] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA))
    expect(linha).toMatchObject({
      telefone: '+5521999990020',
      pessoaId: DEMO_IDS.carlaA,
      tipoReconhecido: 'contato_relacionado',
      situacao: 'pendente',
    })
    // O banco guarda só IDs e o tipo, nunca o texto "Responsável de Ana Souza".
    expect(JSON.stringify(linha)).not.toContain('Ana Souza')
    expect(JSON.stringify(linha)).not.toContain('Carla')

    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const consulta = await pedir('/api/atendimento/contatos', { cookie: cookieDono })
    expect(consulta.status).toBe(200)
    const dados = (await consulta.json()) as RespostaListaContatosRecebidos
    expect(dados.contatos[0]).toMatchObject({
      pessoaId: DEMO_IDS.carlaA,
      pessoaNome: 'Carla Souza',
      tipoReconhecido: 'contato_relacionado',
      identificacao: 'Responsável de Ana Souza',
    })

    // Se o nome da criança mudar no cadastro, a leitura reflete o nome atual (montado na hora).
    await banco.db
      .update(pessoas)
      .set({ nome: 'Ana Clara Souza' })
      .where(eq(pessoas.id, DEMO_IDS.anaA))
    const aposMudarNome = (await (await pedir('/api/atendimento/contatos', { cookie: cookieDono })).json()) as RespostaListaContatosRecebidos
    expect(aposMudarNome.contatos[0]!.identificacao).toBe('Responsável de Ana Clara Souza')
  })

  it('CA3: eco do app do celular marca o contato como respondido com a hora e não abre janela de 24 horas', async () => {
    const horaMensagem = '2026-12-26T14:00:00.000Z'
    const horaResposta = '2026-12-26T14:12:00.000Z'

    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd1.ca3.msg', from: '5521999990020', timestamp: unix(horaMensagem) },
          ]),
        ])
      ).status,
    ).toBe(200)

    const janelasAntesEco = await banco.db.select().from(janelasWhatsapp)

    // Eco do celular para Carla (sem o nono dígito no campo "to") e um revoke que deve ser ignorado.
    expect(
      (
        await enviarWebhookMeta([
          mudancaEco(NUMERO_A, [
            { id: 'wamid.atd1.ca3.eco', to: '552199990020', timestamp: unix(horaResposta) },
            { id: 'wamid.atd1.ca3.revoke', to: '552199990020', timestamp: unix('2026-12-26T14:20:00.000Z'), type: 'revoke' },
          ]),
        ])
      ).status,
    ).toBe(200)

    const [linha] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA))
    expect(linha!.situacao).toBe('respondido')
    expect(linha!.respondidoHumanoEm?.toISOString()).toBe(horaResposta)

    // O eco não altera nem cria janela de 24 horas.
    expect(await banco.db.select().from(janelasWhatsapp)).toEqual(janelasAntesEco)

    // Evento de resposta sem dados pessoais.
    const eventosResp = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.tipo, TIPOS_EVENTO_ATENDIMENTO.contatoRespondido))
    expect(eventosResp).toHaveLength(1)
    expect(eventosResp[0]).toMatchObject({
      pessoaId: DEMO_IDS.carlaA,
      alvoTipo: 'contato_recebido',
      alvoId: linha!.id,
      dados: { canal: 'whatsapp', situacao: 'respondido' },
    })
    expect(JSON.stringify(eventosResp)).not.toContain('999990020')
    expect(JSON.stringify(eventosResp)).not.toContain('Carla')
  })

  it('CA4 e regra das 4 horas: agrupa mensagens seguidas (< 4h), respeita hora da escrita, limite exato de 4h, aviso repetido, fora de ordem e concorrência', async () => {
    const tel = '5521977770001'
    // Chegada do servidor fica fixa às 22:00, enquanto a pessoa escreveu em horários variados.
    agoraAtual = new Date('2026-12-26T22:00:00.000Z')

    // 1) 10:00 -> 13:00 (3h) -> 16:59:59 (3h59m59s da última, 6h59m59s da primeira): continua 1 contato!
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.h1', from: tel, timestamp: unix('2026-12-26T10:00:00.000Z') }]),
    ])
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.h2', from: tel, timestamp: unix('2026-12-26T13:00:00.000Z') }]),
    ])
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.h3', from: tel, timestamp: unix('2026-12-26T16:59:59.000Z') }]),
    ])
    // Aviso repetido (mesmo wamid): não cria outro contato.
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.h3', from: tel, timestamp: unix('2026-12-26T16:59:59.000Z') }]),
    ])

    let lista = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${tel}`)))
    expect(lista).toHaveLength(1)
    expect(lista[0]!.recebidoEm.toISOString()).toBe('2026-12-26T10:00:00.000Z')
    expect(lista[0]!.ultimaMensagemEm.toISOString()).toBe('2026-12-26T16:59:59.000Z')

    // 2) Fora de ordem: chega mensagem escrita às 08:00 (2h antes das 10:00) -> junta no mesmo contato e recua recebido_em.
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.h0', from: tel, timestamp: unix('2026-12-26T08:00:00.000Z') }]),
    ])
    lista = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${tel}`)))
    expect(lista).toHaveLength(1)
    expect(lista[0]!.recebidoEm.toISOString()).toBe('2026-12-26T08:00:00.000Z')
    expect(lista[0]!.ultimaMensagemEm.toISOString()).toBe('2026-12-26T16:59:59.000Z')

    // 3) Limite exato de 4 horas depois da última (16:59:59 + 4h = 20:59:59) -> nasce o 2º contato!
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.h4', from: tel, timestamp: unix('2026-12-26T20:59:59.000Z') }]),
    ])
    lista = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${tel}`)))
    expect(lista).toHaveLength(2)

    // 4) Duas mensagens do mesmo número processadas juntas em paralelo: não nasce contato duplicado.
    const telConcorrente = '+5521977770002'
    const resultados = await Promise.all([
      comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        registrarMensagemRecebidaWhatsapp({
          tx: tx as unknown as TransacaoNodePg,
          espacoId: DEMO_IDS.espacoA,
          telefone: telConcorrente,
          enviadaEm: new Date('2026-12-26T18:00:00.000Z'),
          recebidaEm: agoraAtual,
        }),
      ),
      comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        registrarMensagemRecebidaWhatsapp({
          tx: tx as unknown as TransacaoNodePg,
          espacoId: DEMO_IDS.espacoA,
          telefone: telConcorrente,
          enviadaEm: new Date('2026-12-26T18:02:00.000Z'),
          recebidaEm: agoraAtual,
        }),
      ),
    ])
    expect(resultados.filter((r) => r?.criado)).toHaveLength(1)
    expect(resultados[0]!.contatoId).toBe(resultados[1]!.contatoId)
    const concorrentes = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, telConcorrente)))
    expect(concorrentes).toHaveLength(1)
    expect(concorrentes[0]!.recebidoEm.toISOString()).toBe('2026-12-26T18:00:00.000Z')
    expect(concorrentes[0]!.ultimaMensagemEm.toISOString()).toBe('2026-12-26T18:02:00.000Z')
  })

  it('nova mensagem depois da resposta dentro de 4h reabre como pendente no mesmo contato, e eco atrasado não marca como respondida', async () => {
    const tel = '5521966660001'
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.p5.1', from: tel, timestamp: unix('2026-12-26T10:00:00.000Z') }]),
    ])
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [{ id: 'wamid.p5.eco1', to: tel, timestamp: unix('2026-12-26T10:15:00.000Z') }]),
    ])

    // Mensagem atrasada anterior à resposta (10:05 <= 10:15) não reabre o contato.
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.p5.atrasada', from: tel, timestamp: unix('2026-12-26T10:05:00.000Z') }]),
    ])
    let [contato] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${tel}`)))
    expect(contato!.situacao).toBe('respondido')

    // Pessoa escreve de novo às 11:00 (dentro de 4h): continua 1 contato, mas volta a pendente.
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.p5.2', from: tel, timestamp: unix('2026-12-26T11:00:00.000Z') }]),
    ])
    const todos = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${tel}`)))
    expect(todos).toHaveLength(1)
    expect(todos[0]!.situacao).toBe('pendente')
    expect(todos[0]!.ultimaMensagemEm.toISOString()).toBe('2026-12-26T11:00:00.000Z')
    expect(todos[0]!.respondidoHumanoEm?.toISOString()).toBe('2026-12-26T10:15:00.000Z')

    // Eco antigo chegando atrasado (10:20 < 11:00) NÃO marca como respondido e a tarefa termina sem erro.
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [{ id: 'wamid.p5.eco.velho', to: tel, timestamp: unix('2026-12-26T10:20:00.000Z') }]),
    ])
    ;[contato] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, todos[0]!.id))
    expect(contato!.situacao).toBe('pendente')
    const tarefasWebhook = await banco.db
      .select()
      .from(tarefas)
      .where(and(eq(tarefas.espacoId, DEMO_IDS.espacoA), eq(tarefas.tipo, 'webhook.whatsapp')))
    expect(tarefasWebhook.length).toBeGreaterThanOrEqual(5)
    for (const tarefa of tarefasWebhook) {
      expect(tarefa.situacao).toBe('feita')
      expect(tarefa.ultimoErro).toBeNull()
    }

    // Nova resposta posterior (11:05 >= 11:00) marca como respondido.
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [{ id: 'wamid.p5.eco2', to: tel, timestamp: unix('2026-12-26T11:05:00.000Z') }]),
    ])
    ;[contato] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, todos[0]!.id))
    expect(contato!.situacao).toBe('respondido')
    expect(contato!.respondidoHumanoEm?.toISOString()).toBe('2026-12-26T11:05:00.000Z')
  })

  it('CA5 e reconhecimento: reconhece ex-cliente, cliente ativo, nono dígito nos dois lados e prioridades com telefone compartilhado', async () => {
    // 1) CA5: ex-cliente (Helena Oliveira, vínculo encerrado no seed).
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd1.ex', from: '5521999990091', timestamp: unix('2026-12-26T14:00:00.000Z') },
      ]),
    ])

    // 2) Cliente ativo cadastrado SEM o nono dígito, mensagem chega COM o nono dígito.
    const alunoAtivoId = gerarId()
    await banco.db.insert(pessoas).values({
      id: alunoAtivoId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Bruno Adulto',
      telefone: '+552191112222',
      origem: 'whatsapp',
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: alunoAtivoId,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-03-01',
      fimEm: null,
    })
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd1.cli', from: '5521991112222', timestamp: unix('2026-12-26T14:05:00.000Z') },
      ]),
    ])

    // 3) Mesmo telefone em duas pessoas: uma é ex-cliente e outra é responsável por filho ativo -> responsável vence!
    const telCompartilhado = '+5521955550001'
    const pessoaExId = gerarId()
    const pessoaRespId = gerarId()
    const filhoAtivoId = gerarId()
    await banco.db.insert(pessoas).values([
      { id: pessoaExId, espacoId: DEMO_IDS.espacoA, nome: 'Ex Compartilhado', telefone: telCompartilhado },
      { id: pessoaRespId, espacoId: DEMO_IDS.espacoA, nome: 'Mae Compartilhada', telefone: telCompartilhado },
      { id: filhoAtivoId, espacoId: DEMO_IDS.espacoA, nome: 'Leo Compartilhado', telefone: null },
    ])
    await banco.db.insert(vinculos).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: pessoaExId,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2026-01-01',
        fimEm: '2026-06-01',
        motivoSaida: 'outro',
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: filhoAtivoId,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2026-03-01',
        fimEm: null,
      },
    ])
    await banco.db.insert(relacoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: filhoAtivoId,
      relacionadaId: pessoaRespId,
      tipo: 'mae',
      financeiro: true,
      contatoPrincipal: true,
      podeBuscar: true,
    })
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd1.comp', from: '5521955550001', timestamp: unix('2026-12-26T14:10:00.000Z') },
      ]),
    ])

    // 4) Responsável cujos todos os filhos saíram -> ex_cliente.
    const respTodosSairamId = gerarId()
    const filhoSaiuId = gerarId()
    await banco.db.insert(pessoas).values([
      { id: respTodosSairamId, espacoId: DEMO_IDS.espacoA, nome: 'Pai Ex', telefone: '+5521955550002' },
      { id: filhoSaiuId, espacoId: DEMO_IDS.espacoA, nome: 'Pedro Ex', telefone: null },
    ])
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: filhoSaiuId,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-01-01',
      fimEm: '2026-05-01',
      motivoSaida: 'horario',
    })
    await banco.db.insert(relacoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: filhoSaiuId,
      relacionadaId: respTodosSairamId,
      tipo: 'pai',
      financeiro: true,
      contatoPrincipal: true,
      podeBuscar: true,
    })
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd1.paiex', from: '5521955550002', timestamp: unix('2026-12-26T14:15:00.000Z') },
      ]),
    ])

    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const dados = (await (await pedir('/api/atendimento/contatos', { cookie: cookieDono })).json()) as RespostaListaContatosRecebidos
    const porTelefone = new Map(dados.contatos.map((c) => [c.telefone, c]))

    expect(porTelefone.get('+5521999990091')).toMatchObject({
      pessoaId: DEMO_IDS.exAlunoA,
      tipoReconhecido: 'ex_cliente',
      identificacao: 'Ex-aluno',
    })
    expect(porTelefone.get('+5521991112222')).toMatchObject({
      pessoaId: alunoAtivoId,
      tipoReconhecido: 'cliente',
      identificacao: 'Aluno',
    })
    expect(porTelefone.get(telCompartilhado)).toMatchObject({
      pessoaId: pessoaRespId,
      tipoReconhecido: 'contato_relacionado',
      identificacao: 'Responsável de Leo Compartilhado',
    })
    expect(porTelefone.get('+5521955550002')).toMatchObject({
      pessoaId: respTodosSairamId,
      tipoReconhecido: 'ex_cliente',
      identificacao: 'Ex-aluno',
    })

    // Personalização do dicionário do espaço troca os rótulos montados na leitura.
    await banco.db
      .update(espacos)
      .set({
        dicionario: {
          cliente: { singular: 'estudante', plural: 'estudantes', genero: 'm' },
          contato_relacionado: { singular: 'tutor', plural: 'tutores', genero: 'm' },
        },
      })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const personalizado = (await (await pedir('/api/atendimento/contatos', { cookie: cookieDono })).json()) as RespostaListaContatosRecebidos
    const porTelCustom = new Map(personalizado.contatos.map((c) => [c.telefone, c]))
    expect(porTelCustom.get('+5521999990091')!.identificacao).toBe('Ex-estudante')
    expect(porTelCustom.get('+5521991112222')!.identificacao).toBe('Estudante')
    expect(porTelCustom.get(telCompartilhado)!.identificacao).toBe('Tutor de Leo Compartilhado')
  })

  it('prioridade pura: cliente ativo vence responsável, que vence ex-cliente, que vence cadastro sem vínculo, com desempate determinístico', () => {
    const base = {
      temVinculoAtivo: false,
      temVinculoEncerrado: false,
      temDependenteAtivo: false,
      temDependenteEncerrado: false,
      temDependenteQualquer: false,
    }
    const clienteAtivo = { ...base, pessoaId: 'p-cli', temVinculoAtivo: true, criadoEm: new Date('2026-05-01T00:00:00Z') }
    const responsavelAtivo = { ...base, pessoaId: 'p-resp', temDependenteAtivo: true, temDependenteEncerrado: true, temDependenteQualquer: true, criadoEm: new Date('2026-01-01T00:00:00Z') }
    const exCliente = { ...base, pessoaId: 'p-ex', temVinculoEncerrado: true, criadoEm: new Date('2026-01-01T00:00:00Z') }
    const semVinculoAntigo = { ...base, pessoaId: 'p-antigo', criadoEm: new Date('2026-01-01T00:00:00Z') }
    const semVinculoNovo = { ...base, pessoaId: 'p-novo', criadoEm: new Date('2026-02-01T00:00:00Z') }

    expect(escolherReconhecimentoContato([])).toEqual({ pessoaId: null, tipoReconhecido: 'desconhecido' })
    expect(escolherReconhecimentoContato([responsavelAtivo, clienteAtivo])).toEqual({
      pessoaId: 'p-cli',
      tipoReconhecido: 'cliente',
    })
    expect(escolherReconhecimentoContato([exCliente, responsavelAtivo])).toEqual({
      pessoaId: 'p-resp',
      tipoReconhecido: 'contato_relacionado',
    })
    expect(escolherReconhecimentoContato([semVinculoAntigo, exCliente])).toEqual({
      pessoaId: 'p-ex',
      tipoReconhecido: 'ex_cliente',
    })
    expect(escolherReconhecimentoContato([semVinculoNovo, semVinculoAntigo])).toEqual({
      pessoaId: 'p-antigo',
      tipoReconhecido: 'cadastro',
    })
  })

  it('autorização, paginação e isolamento: equipe recebe 403 e 0 linhas, dono e rahz leem só seu espaço, e aviso de A nunca grava em B', async () => {
    // Aviso para o número de A e outro para o número de B.
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.iso.a1', from: '5521944440001', timestamp: unix('2026-12-26T12:00:00.000Z') },
        { id: 'wamid.iso.a2', from: '5521944440002', timestamp: unix('2026-12-26T13:00:00.000Z') },
        { id: 'wamid.iso.a3', from: '5521999990091', timestamp: unix('2026-12-26T14:00:00.000Z') },
      ]),
      mudancaMensagem(NUMERO_B, [
        { id: 'wamid.iso.b1', from: '5511944440009', timestamp: unix('2026-12-26T14:30:00.000Z') },
      ]),
    ])

    // Aviso de A não vazou para B e vice-versa.
    const noBancoA = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA))
    const noBancoB = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoB))
    expect(noBancoA).toHaveLength(3)
    expect(noBancoB).toHaveLength(1)
    expect(noBancoB[0]!.telefone).toBe('+5511944440009')

    // Equipe recebe 0 linhas direto no banco (RLS) tanto em contatos_recebidos quanto nos eventos de atendimento.
    const equipeContatosBanco = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx.select().from(contatosRecebidos),
    )
    expect(equipeContatosBanco).toEqual([])
    const equipeEventosAtd = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx.select().from(eventos).where(eq(eventos.tipo, TIPOS_EVENTO_ATENDIMENTO.contatoRecebido)),
    )
    expect(equipeEventosAtd).toEqual([])

    // Equipe recebe 403 na rota HTTP.
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const respEquipe = await pedir('/api/atendimento/contatos', { cookie: cookieEquipe })
    expect(respEquipe.status).toBe(403)
    expect(await respEquipe.text()).not.toContain('944440001')

    // Dono de A pagina (limite=2) e filtra por tipo.
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const pag0 = (await (await pedir('/api/atendimento/contatos?limite=2&pagina=0', { cookie: cookieDonoA })).json()) as RespostaListaContatosRecebidos
    expect(pag0.contatos).toHaveLength(2)
    expect(pag0.proximaPagina).toBe(1)
    expect(pag0.contatos.map((c) => c.telefone)).toEqual(['+5521999990091', '+5521944440002'])

    const pag1 = (await (await pedir('/api/atendimento/contatos?limite=2&pagina=1', { cookie: cookieDonoA })).json()) as RespostaListaContatosRecebidos
    expect(pag1.contatos).toHaveLength(1)
    expect(pag1.proximaPagina).toBeNull()
    expect(pag1.contatos[0]!.telefone).toBe('+5521944440001')

    const filtrado = (await (await pedir('/api/atendimento/contatos?tipo=ex_cliente', { cookie: cookieDonoA })).json()) as RespostaListaContatosRecebidos
    expect(filtrado.contatos).toHaveLength(1)
    expect(filtrado.contatos[0]!.tipoReconhecido).toBe('ex_cliente')

    // Query inválida devolve 400.
    expect((await pedir('/api/atendimento/contatos?limite=999', { cookie: cookieDonoA })).status).toBe(400)
    expect((await pedir('/api/atendimento/contatos?situacao=invalida', { cookie: cookieDonoA })).status).toBe(400)

    // Dono de B vê só B.
    const cookieDonoB = await autenticar(DEMO_EMAILS.donoB, DEMO_IDS.espacoB)
    const listaB = (await (await pedir('/api/atendimento/contatos', { cookie: cookieDonoB })).json()) as RespostaListaContatosRecebidos
    expect(listaB.contatos.map((c) => c.telefone)).toEqual(['+5511944440009'])

    // Operador rahz (membro dos dois espaços) com espaço B ativo vê só B, nunca A.
    const cookieRahzB = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoB)
    const listaRahzB = (await (await pedir('/api/atendimento/contatos', { cookie: cookieRahzB })).json()) as RespostaListaContatosRecebidos
    expect(listaRahzB.contatos.map((c) => c.telefone)).toEqual(['+5511944440009'])

    // Trocando para o espaço A, o mesmo operador rahz vê só os 3 de A.
    const cookieRahzA = cookieRahzB.replace(`espaco_ativo=${DEMO_IDS.espacoB}`, `espaco_ativo=${DEMO_IDS.espacoA}`)
    const listaRahzA = (await (await pedir('/api/atendimento/contatos', { cookie: cookieRahzA })).json()) as RespostaListaContatosRecebidos
    expect(listaRahzA.contatos).toHaveLength(3)

    // Confirma que nenhum papel app_usuario enxerga nada sem espaco_id na sessão.
    const semSessao = await banco.db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_usuario`)
      return tx.select().from(contatosRecebidos)
    })
    expect(semSessao).toEqual([])
  })

  it('item 1: uma resposta marca todos os contatos pendentes anteriores do mesmo número, com um evento para cada', async () => {
    const tel = '5521933330001'
    agoraAtual = new Date('2026-12-26T16:00:00.000Z')

    // Pessoa escreve às 08:00 e às 13:00 (5h depois -> dois contatos pendentes).
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.i1.8h', from: tel, timestamp: unix('2026-12-26T08:00:00.000Z') }]),
    ])
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.i1.13h', from: tel, timestamp: unix('2026-12-26T13:00:00.000Z') }]),
    ])

    // Dono responde às 13:05: ambos os contatos pendentes precisam ficar respondidos, com um evento cada.
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [{ id: 'wamid.i1.eco', to: tel, timestamp: unix('2026-12-26T13:05:00.000Z') }]),
    ])

    const lista = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${tel}`)))
    expect(lista).toHaveLength(2)
    for (const contato of lista) {
      expect(contato.situacao).toBe('respondido')
      expect(contato.respondidoHumanoEm?.toISOString()).toBe('2026-12-26T13:05:00.000Z')
    }

    const eventosResp = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.tipo, TIPOS_EVENTO_ATENDIMENTO.contatoRespondido))
    expect(eventosResp.map((e) => e.alvoId).sort()).toEqual(lista.map((c) => c.id).sort())
  })

  it('item 2: não reescreve hora de contato já respondido, corrige só se eco anterior chegar atrasado e grava nova hora após reabertura', async () => {
    const tel = '5521933330002'
    agoraAtual = new Date('2026-12-28T15:00:00.000Z')

    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.i2.m1', from: tel, timestamp: unix('2026-12-26T10:00:00.000Z') }]),
    ])
    // Primeira resposta que chegou: 10:20.
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [{ id: 'wamid.i2.eco20', to: tel, timestamp: unix('2026-12-26T10:20:00.000Z') }]),
    ])
    // Lembrete enviado dias depois: não pode sobrescrever a hora da resposta!
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [{ id: 'wamid.i2.lembrete', to: tel, timestamp: unix('2026-12-28T09:00:00.000Z') }]),
    ])

    let [contato] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${tel}`)))
    expect(contato!.situacao).toBe('respondido')
    expect(contato!.respondidoHumanoEm?.toISOString()).toBe('2026-12-26T10:20:00.000Z')

    // Exceção: eco anterior (10:12 >= 10:00) chega atrasado -> vale a hora mais antiga que ainda responde à última mensagem.
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [{ id: 'wamid.i2.eco12', to: tel, timestamp: unix('2026-12-26T10:12:00.000Z') }]),
    ])
    ;[contato] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, contato!.id))
    expect(contato!.respondidoHumanoEm?.toISOString()).toBe('2026-12-26T10:12:00.000Z')

    // Pessoa escreve de novo às 11:00 (dentro das 4h) -> volta a pendente; próxima resposta (11:15) grava a hora nova.
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.i2.m2', from: tel, timestamp: unix('2026-12-26T11:00:00.000Z') }]),
    ])
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [{ id: 'wamid.i2.eco1115', to: tel, timestamp: unix('2026-12-26T11:15:00.000Z') }]),
    ])
    ;[contato] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, contato!.id))
    expect(contato!.situacao).toBe('respondido')
    expect(contato!.respondidoHumanoEm?.toISOString()).toBe('2026-12-26T11:15:00.000Z')
  })

  it('item 3: limita horário futuro à chegada na mensagem e no eco; hora zero ou inválida usa chegada na mensagem (sem abrir janela COM.4) e é ignorada no eco', async () => {
    agoraAtual = new Date('2026-12-26T15:00:00.000Z')

    // 1) Mensagem com timestamp no futuro (18:00 > 15:00) -> gravada com 15:00 (chegada).
    const telFuturo = '5521933330010'
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [{ id: 'wamid.i3.fut', from: telFuturo, timestamp: unix('2026-12-26T18:00:00.000Z') }]),
    ])
    const [msgFuturo] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${telFuturo}`)))
    expect(msgFuturo!.recebidoEm.toISOString()).toBe('2026-12-26T15:00:00.000Z')
    expect(msgFuturo!.ultimaMensagemEm.toISOString()).toBe('2026-12-26T15:00:00.000Z')

    // Eco com timestamp no futuro (20:00) às 15:10 -> gravado com 15:10 (chegada).
    agoraAtual = new Date('2026-12-26T15:10:00.000Z')
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [{ id: 'wamid.i3.ecofut', to: telFuturo, timestamp: unix('2026-12-26T20:00:00.000Z') }]),
    ])
    const [aposEcoFuturo] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, msgFuturo!.id))
    expect(aposEcoFuturo!.situacao).toBe('respondido')
    expect(aposEcoFuturo!.respondidoHumanoEm?.toISOString()).toBe('2026-12-26T15:10:00.000Z')

    // 2) Mensagem com hora zero ("0") e hora inválida ("nao-numero" e estouro de Date):
    // cria contato com a hora da chegada, mas NÃO abre janela de 24 horas do COM.4.
    agoraAtual = new Date('2026-12-26T15:20:00.000Z')
    const telZero = '5521933330011'
    const telInvalido = '5521933330012'
    const telEstouro = '5521933330013'
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.i3.zero', from: telZero, timestamp: '0' },
        { id: 'wamid.i3.inv', from: telInvalido, timestamp: 'nao-numero' },
        { id: 'wamid.i3.est', from: telEstouro, timestamp: '99999999999999999999' },
      ]),
    ])
    for (const tel of [telZero, telInvalido, telEstouro]) {
      const [contato] = await banco.db
        .select()
        .from(contatosRecebidos)
        .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${tel}`)))
      expect(contato, tel).toBeDefined()
      expect(contato!.recebidoEm.toISOString()).toBe('2026-12-26T15:20:00.000Z')
      const janelas = await banco.db
        .select()
        .from(janelasWhatsapp)
        .where(and(eq(janelasWhatsapp.espacoId, DEMO_IDS.espacoA), eq(janelasWhatsapp.telefone, `+${tel}`)))
      expect(janelas, tel).toHaveLength(0)
    }

    // 3) Eco com hora zero ("0") ou inválida ("nao-numero" ou estouro): ignorado, sem marcar nada!
    agoraAtual = new Date('2026-12-26T15:30:00.000Z')
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [
        { id: 'wamid.i3.ecozero', to: telZero, timestamp: '0' },
        { id: 'wamid.i3.ecoinv', to: telInvalido, timestamp: 'nao-numero' },
        { id: 'wamid.i3.ecoest', to: telEstouro, timestamp: '99999999999999999999' },
      ]),
    ])
    for (const tel of [telZero, telInvalido, telEstouro]) {
      const [contato] = await banco.db
        .select()
        .from(contatosRecebidos)
        .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${tel}`)))
      expect(contato!.situacao, tel).toBe('pendente')
      expect(contato!.respondidoHumanoEm, tel).toBeNull()
    }
  })

  it('item 4: cadastro sem matrícula nem dependentes fica como tipo "cadastro" e exibe "Cadastro sem <termo de vínculo>"', async () => {
    const fornecedorId = gerarId()
    await banco.db.insert(pessoas).values({
      id: fornecedorId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Fornecedor Tatame',
      telefone: '+5521933330040',
      origem: 'whatsapp',
    })

    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.i4.cad', from: '5521933330040', timestamp: unix('2026-12-26T14:40:00.000Z') },
      ]),
    ])

    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const lista = (await (
      await pedir('/api/atendimento/contatos?tipo=cadastro', { cookie: cookieDono })
    ).json()) as RespostaListaContatosRecebidos
    expect(lista.contatos).toHaveLength(1)
    expect(lista.contatos[0]).toMatchObject({
      pessoaId: fornecedorId,
      pessoaNome: 'Fornecedor Tatame',
      tipoReconhecido: 'cadastro',
      identificacao: 'Cadastro sem matrícula',
    })

    // Personalização do termo "vinculo" no dicionário muda o rótulo montado na leitura.
    await banco.db
      .update(espacos)
      .set({ dicionario: { vinculo: { singular: 'inscrição', plural: 'inscrições', genero: 'f' } } })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const custom = (await (
      await pedir('/api/atendimento/contatos?tipo=cadastro', { cookie: cookieDono })
    ).json()) as RespostaListaContatosRecebidos
    expect(custom.contatos[0]!.identificacao).toBe('Cadastro sem inscrição')
  })

  it('item 5: índices da lista e busca estão alinhados com ORDER BY DESC e são usados sem Sort no EXPLAIN', async () => {
    // Semeia volume suficiente e atualiza estatísticas para o planejador escolher o índice naturalmente.
    const baseMs = new Date('2026-12-01T12:00:00.000Z').getTime()
    await banco.db.insert(contatosRecebidos).values(
      Array.from({ length: 150 }, (_, i) => {
        const hora = new Date(baseMs + i * 60_000)
        return {
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          canal: 'whatsapp' as const,
          telefone: `+552198000${String(i).padStart(4, '0')}`,
          pessoaId: null,
          tipoReconhecido: 'desconhecido' as const,
          recebidoEm: hora,
          ultimaMensagemEm: hora,
          respondidoHumanoEm: i % 2 === 0 ? null : hora,
          situacao: i % 2 === 0 ? ('pendente' as const) : ('respondido' as const),
        }
      }),
    )
    await banco.db.execute(sql`analyze public.contatos_recebidos`)

    const explicar = async (consulta: ReturnType<typeof sql>) =>
      banco.db.transaction(async (tx) => {
        await tx.execute(sql`set local enable_seqscan = off`)
        const res = await tx.execute<{ 'QUERY PLAN': string }>(consulta)
        return res.rows.map((r) => r['QUERY PLAN']).join('\n')
      })

    const planoLista = await explicar(sql`
      explain select id from public.contatos_recebidos
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
      order by ultima_mensagem_em desc, id desc
      limit 21
    `)
    expect(planoLista).toContain('contatos_recebidos_espaco_ultima_idx')
    expect(planoLista).not.toContain('Sort')

    const planoSituacao = await explicar(sql`
      explain select id from public.contatos_recebidos
      where espaco_id = ${DEMO_IDS.espacoA}::uuid and situacao = 'pendente'
      order by ultima_mensagem_em desc, id desc
      limit 21
    `)
    expect(planoSituacao).toContain('contatos_recebidos_espaco_situacao_idx')
    expect(planoSituacao).not.toContain('Sort')

    const planoTelefone = await explicar(sql`
      explain select id from public.contatos_recebidos
      where espaco_id = ${DEMO_IDS.espacoA}::uuid and canal = 'whatsapp' and telefone = '+5521980000010'
      order by ultima_mensagem_em desc, id desc
      limit 1
    `)
    expect(planoTelefone).toContain('contatos_recebidos_espaco_telefone_ultima_idx')
    expect(planoTelefone).not.toContain('Sort')
  })

  it('item 6: reação, edição e mensagem apagada não criam nem reabrem contato e não marcam resposta, preservando janela do COM.4', async () => {
    agoraAtual = new Date('2026-12-26T15:00:00.000Z')
    const telNovo = '5521933330060'

    // 1) Pessoa envia apenas reaction, edit e revoke: não cria contato, mas a janela de 24h do COM.4 continua funcionando.
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.i6.react', from: telNovo, timestamp: unix('2026-12-26T14:50:00.000Z'), type: 'reaction' },
        { id: 'wamid.i6.edit', from: telNovo, timestamp: unix('2026-12-26T14:51:00.000Z'), type: 'edit' },
        { id: 'wamid.i6.rev', from: telNovo, timestamp: unix('2026-12-26T14:52:00.000Z'), type: 'revoke' },
      ]),
    ])
    expect(
      await banco.db
        .select()
        .from(contatosRecebidos)
        .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${telNovo}`))),
    ).toHaveLength(0)
    expect(
      await banco.db
        .select()
        .from(janelasWhatsapp)
        .where(and(eq(janelasWhatsapp.espacoId, DEMO_IDS.espacoA), eq(janelasWhatsapp.telefone, `+${telNovo}`))),
    ).toHaveLength(1)

    // 2) Contato real pendente: eco do tipo edit, reaction ou revoke NÃO marca como respondido.
    const telConversa = '5521933330061'
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.i6.m1', from: telConversa, timestamp: unix('2026-12-26T14:00:00.000Z'), type: 'text' },
      ]),
    ])
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [
        { id: 'wamid.i6.eco.edit', to: telConversa, timestamp: unix('2026-12-26T14:05:00.000Z'), type: 'edit' },
        { id: 'wamid.i6.eco.react', to: telConversa, timestamp: unix('2026-12-26T14:06:00.000Z'), type: 'reaction' },
        { id: 'wamid.i6.eco.rev', to: telConversa, timestamp: unix('2026-12-26T14:07:00.000Z'), type: 'revoke' },
      ]),
    ])
    let [contato] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${telConversa}`)))
    expect(contato!.situacao).toBe('pendente')
    expect(contato!.respondidoHumanoEm).toBeNull()

    // 3) Depois que o dono responde de verdade (14:10), reaction/edit/revoke da pessoa às 14:20 NÃO reabre o contato.
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [
        { id: 'wamid.i6.eco.real', to: telConversa, timestamp: unix('2026-12-26T14:10:00.000Z'), type: 'text' },
      ]),
    ])
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.i6.m2.react', from: telConversa, timestamp: unix('2026-12-26T14:20:00.000Z'), type: 'reaction' },
        { id: 'wamid.i6.m2.edit', from: telConversa, timestamp: unix('2026-12-26T14:21:00.000Z'), type: 'edit' },
        { id: 'wamid.i6.m2.rev', from: telConversa, timestamp: unix('2026-12-26T14:22:00.000Z'), type: 'revoke' },
      ]),
    ])
    ;[contato] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, contato!.id))
    expect(contato!.situacao).toBe('respondido')
    expect(contato!.ultimaMensagemEm.toISOString()).toBe('2026-12-26T14:00:00.000Z')
    expect(contato!.respondidoHumanoEm?.toISOString()).toBe('2026-12-26T14:10:00.000Z')
  })
})

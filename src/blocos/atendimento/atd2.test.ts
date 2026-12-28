import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { BLOCOS } from '../../pacotes/tipos.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import type { InteressadoDto, ListaInteressadosDto } from '../../lib/interessados.ts'
import { executarRodadaAgendadorNoBanco, processarTarefaAgoraNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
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
import { janelasWhatsapp } from '../comunicacao/index.ts'
import { compromissos } from '../agenda/index.ts'
import {
  CABECALHO_ASSINATURA_META,
  conexoes,
  gerarChaveCifraConexaoBase64,
} from '../integracoes/index.ts'
import { avisosRecebidos, espacos, eventos, gerarId, tarefas } from '../nucleo/index.ts'
import { pessoas, vinculos } from '../pessoas/index.ts'
import { criarInteressado, oportunidades } from '../vendas/index.ts'
import { contatosRecebidos, registrarMensagemRecebidaWhatsapp } from './index.ts'

const CONTA_ID = '200000000000201'
const NUMERO_A = '100000000000201'
const NUMERO_B = '100000000000202'
const SEGREDO_APP = ['segredo', 'ficticio', 'atd2'].join('-')
const TOKEN_VERIFICACAO = ['verificacao', 'ficticia', 'atd2'].join('-')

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
    numeroExibicao: '+55 21 90000-0201',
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
        'CF-Connecting-IP': '198.51.100.95',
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
  itens: Array<{
    id: string
    from: string
    timestamp: string
    nomePerfil?: string | null
    type?: string
    texto?: string
  }>,
) {
  const contacts = itens
    .filter((item) => item.nomePerfil !== undefined && item.nomePerfil !== null)
    .map((item) => ({ wa_id: item.from, profile: { name: item.nomePerfil } }))
  return {
    field: 'messages',
    value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '5521900000201', phone_number_id: numeroId },
      ...(contacts.length > 0 ? { contacts } : {}),
      messages: itens.map((item) => ({
        id: item.id,
        from: item.from,
        timestamp: item.timestamp,
        type: item.type ?? 'text',
        text: { body: item.texto ?? 'Texto particular' },
      })),
    },
  }
}

function mudancaEco(
  numeroId: string,
  itens: Array<{ id: string; to: string; timestamp: string; type?: string }>,
) {
  return {
    field: 'smb_message_echoes',
    value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '5521900000201', phone_number_id: numeroId },
      message_echoes: itens.map((item) => ({
        id: item.id,
        from: '5521900000201',
        to: item.to,
        timestamp: item.timestamp,
        type: item.type ?? 'text',
        text: { body: 'Resposta do celular' },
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
        'CF-Connecting-IP': '198.51.100.96',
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
    ip: '198.51.100.96',
  })
  if (!espacoId) return cookie
  return `${cookie}; espaco_ativo=${espacoId}`
}

function executarUsuario<T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) {
  return comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function esperarErroPg(fn: () => Promise<unknown>, codigo: string) {
  let capturado: unknown
  try {
    await fn()
  } catch (erro) {
    capturado = erro
  }
  expect(capturado).toBeDefined()
  expect(extrairCodigoErroBanco(capturado)).toBe(codigo)
}

beforeEach(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  await banco.db.delete(contatosRecebidos)
  await banco.db.delete(oportunidades)
  await gravarConexaoWhatsapp(DEMO_IDS.espacoA, NUMERO_A)
  await gravarConexaoWhatsapp(DEMO_IDS.espacoB, NUMERO_B)
  agoraAtual = new Date('2026-12-27T01:30:00.000Z') // 22:30 de 2026-12-26 em America/Sao_Paulo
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
      return new Response(JSON.stringify({ id: 'email_atd2' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => void pendentes.push(promessa),
  })
}, 30_000)

afterEach(async () => {
  vi.restoreAllMocks()
  await banco.fechar()
})

describe('ATD.2: interessado novo vai para o funil pelo WhatsApp', () => {
  it('CA1, CA3 e CA4: primeiro contato desconhecido cria interessado com origem WhatsApp, etapa novo, Responder para hoje no fuso e nome a confirmar, sem criar pessoa', async () => {
    const pessoasAntes = (await banco.db.select({ id: pessoas.id }).from(pessoas)).length
    const nomePerfil = 'Mariana Perfil Whatsapp'

    const resposta = await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        {
          id: 'wamid.atd2.ca1',
          from: '5521988881001',
          timestamp: unix('2026-12-27T01:25:00.000Z'),
          nomePerfil,
        },
      ]),
    ])
    expect(resposta.status).toBe(200)

    // Não cria pessoa em public.pessoas (decisão do VND.1).
    expect((await banco.db.select({ id: pessoas.id }).from(pessoas)).length).toBe(pessoasAntes)

    const criados = await banco.db
      .select()
      .from(oportunidades)
      .where(eq(oportunidades.espacoId, DEMO_IDS.espacoA))
    expect(criados).toHaveLength(1)
    expect(criados[0]).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      etapa: 'novo',
      origem: 'WhatsApp',
      telefone: '+5521988881001',
      responsavelNome: nomePerfil,
      responsavelNomeAConfirmar: true,
      criancaNome: null,
      proximaAcao: 'responder',
      // 01:30 UTC de 27/12 é 26/12 em America/Sao_Paulo.
      proximaAcaoEm: '2026-12-26',
    })

    // Aparece no funil do espaço (GET /api/interessados).
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const listaResp = await pedir('/api/interessados?situacao=abertos', { cookie: cookieDono })
    expect(listaResp.status).toBe(200)
    const lista = (await listaResp.json()) as ListaInteressadosDto
    expect(lista.itens).toHaveLength(1)
    expect(lista.itens[0]).toMatchObject({
      id: criados[0]!.id,
      etapa: 'novo',
      origem: 'WhatsApp',
      responsavelNome: nomePerfil,
      responsavelNomeAConfirmar: true,
      proximaAcao: 'responder',
      proximaAcaoEm: '2026-12-26',
    })

    // Nome do perfil nunca vai para eventos, contatos_recebidos, tarefas, avisos já processados ou logs.
    const tudoForaOportunidades = JSON.stringify([
      await banco.db.select().from(contatosRecebidos),
      await banco.db.select().from(eventos).where(eq(eventos.espacoId, DEMO_IDS.espacoA)),
      await banco.db.select().from(tarefas),
      await banco.db.select().from(avisosRecebidos),
      logs,
    ])
    expect(tudoForaOportunidades).not.toContain(nomePerfil)
  })

  it('CA2: segundo contato do mesmo número (com/sem nono dígito, dentro/fora das 4h e com criança já preenchida) não duplica', async () => {
    // 1. Chega sem o nono dígito
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.ca2.1', from: '552188881002', timestamp: unix('2026-12-27T01:00:00.000Z'), nomePerfil: 'João Perfil' },
          ]),
        ])
      ).status,
    ).toBe(200)

    // 2. Segunda mensagem dentro das 4h, com o nono dígito e outro nome de perfil
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.ca2.2', from: '5521988881002', timestamp: unix('2026-12-27T01:20:00.000Z'), nomePerfil: 'Outro Nome' },
          ]),
        ])
      ).status,
    ).toBe(200)

    // 3. Avança 6 horas (novo contato no ATD.1) e manda novamente
    agoraAtual = new Date('2026-12-27T07:30:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.ca2.3', from: '5521988881002', timestamp: unix('2026-12-27T07:25:00.000Z'), nomePerfil: 'Terceiro Nome' },
          ]),
        ])
      ).status,
    ).toBe(200)

    const listaA = await banco.db
      .select()
      .from(oportunidades)
      .where(eq(oportunidades.espacoId, DEMO_IDS.espacoA))
    expect(listaA).toHaveLength(1)
    expect(listaA[0]!.responsavelNome).toBe('João Perfil')
    expect(listaA[0]!.telefone).toBe('+5521988881002')

    // 4. Interessado aberto cadastrado manualmente COM nome da criança (e com diferença de nono dígito) também impede novo interessado
    const criadoManual = await criarInteressado(
      executarUsuario,
      CENARIO_DEMO.donoA,
      {
        responsavelNome: 'Patrícia Manual',
        telefone: '+5521988881003',
        criancaNome: 'Bento Filho',
        criancaIdade: 8,
        origem: 'Indicação',
      },
      agoraAtual,
    )
    expect(criadoManual.ok).toBe(true)

    // Chega mensagem sem nono dígito para o telefone da Patrícia
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.ca2.4', from: '552188881003', timestamp: unix('2026-12-27T07:26:00.000Z'), nomePerfil: 'Patrícia WA' },
          ]),
        ])
      ).status,
    ).toBe(200)

    const daPatricia = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, '+5521988881003')))
    expect(daPatricia).toHaveLength(1)
    // Não sobrescreve o nome confirmado pelo dono!
    expect(daPatricia[0]!.responsavelNome).toBe('Patrícia Manual')
    expect(daPatricia[0]!.responsavelNomeAConfirmar).toBe(false)
  })

  it('CA3: sanitiza nome do perfil, trata vazio, preenche se estava nulo, nunca sobrescreve confirmado e limpa marca ao editar ou confirmar', async () => {
    // 1. Nome só com controles/espaços vira null e responsavelNomeAConfirmar = false
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.ca3.1', from: '5521988881010', timestamp: unix('2026-12-27T01:10:00.000Z'), nomePerfil: '  \u0000\n\t\u202E  ' },
          ]),
        ])
      ).status,
    ).toBe(200)

    let [item] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988881010'))
    expect(item!.responsavelNome).toBeNull()
    expect(item!.responsavelNomeAConfirmar).toBe(false)

    // 2. Segunda mensagem traz nome sujo e longo -> preenche sanitizado com a confirmar = true
    const nomeSujo = `  <b>Ana\u0000\nCosta</b> ${'X'.repeat(160)}  `
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.ca3.2', from: '5521988881010', timestamp: unix('2026-12-27T01:12:00.000Z'), nomePerfil: nomeSujo },
          ]),
        ])
      ).status,
    ).toBe(200)

    ;[item] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988881010'))
    expect(item!.responsavelNome).toMatch(/^<b>Ana Costa<\/b> X+$/)
    expect(item!.responsavelNome!.length).toBeLessThanOrEqual(120)
    expect(item!.responsavelNomeAConfirmar).toBe(true)

    // 3. Dono confirma o nome em 1 toque -> marca some
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const confirmarResp = await pedir(`/api/interessados/${item!.id}`, {
      metodo: 'PATCH',
      cookie: cookieDono,
      corpo: { responsavelNomeAConfirmar: false },
    })
    expect(confirmarResp.status).toBe(200)
    expect(((await confirmarResp.json()) as InteressadoDto).responsavelNomeAConfirmar).toBe(false)

    // 4. Outro interessado: dono edita o nome -> marca some e nova mensagem não sobrescreve
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.ca3.3', from: '5521988881011', timestamp: unix('2026-12-27T01:13:00.000Z'), nomePerfil: 'Perfil Temporário' },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [outro] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988881011'))
    expect(outro!.responsavelNomeAConfirmar).toBe(true)

    const editarResp = await pedir(`/api/interessados/${outro!.id}`, {
      metodo: 'PATCH',
      cookie: cookieDono,
      corpo: { responsavelNome: 'Carlos Oficial' },
    })
    expect(editarResp.status).toBe(200)
    const editado = (await editarResp.json()) as InteressadoDto
    expect(editado.responsavelNome).toBe('Carlos Oficial')
    expect(editado.responsavelNomeAConfirmar).toBe(false)

    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.ca3.4', from: '5521988881011', timestamp: unix('2026-12-27T01:15:00.000Z'), nomePerfil: 'Invasor WA' },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [depois] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, outro!.id))
    expect(depois!.responsavelNome).toBe('Carlos Oficial')
    expect(depois!.responsavelNomeAConfirmar).toBe(false)
  })

  it('só contato desconhecido vira interessado: aluno, responsável, ex-aluno e cadastro sem matrícula não viram', async () => {
    // 1. Cliente ativo (vínculo vigente)
    // 2. Responsável (Carla, +5521999990020)
    // 3. Ex-cliente (vínculo encerrado)
    // 4. Cadastro sem vínculo (pessoa sem vínculo nem dependentes)
    const clienteAtivoId = gerarId()
    const exClienteId = gerarId()
    const cadastroSemMatriculaId = gerarId()
    await banco.db.insert(pessoas).values([
      { id: clienteAtivoId, espacoId: DEMO_IDS.espacoA, nome: 'Cliente Ativo Teste', telefone: '+5521988882000' },
      { id: exClienteId, espacoId: DEMO_IDS.espacoA, nome: 'Ex Aluno Teste', telefone: '+5521988882001' },
      { id: cadastroSemMatriculaId, espacoId: DEMO_IDS.espacoA, nome: 'Fornecedor Teste', telefone: '+5521988882002' },
    ])
    await banco.db.insert(vinculos).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: clienteAtivoId,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2025-01-01',
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: exClienteId,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        inicioEm: '2025-01-01',
        fimEm: '2025-06-01',
        motivoSaida: 'horario',
      },
    ])

    const resposta = await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd2.cli', from: '5521988882000', timestamp: unix('2026-12-27T01:01:00.000Z'), nomePerfil: 'Ativo' },
        { id: 'wamid.atd2.resp', from: '552199990020', timestamp: unix('2026-12-27T01:02:00.000Z'), nomePerfil: 'Carla' },
        { id: 'wamid.atd2.ex', from: '5521988882001', timestamp: unix('2026-12-27T01:03:00.000Z'), nomePerfil: 'Ex' },
        { id: 'wamid.atd2.cad', from: '5521988882002', timestamp: unix('2026-12-27T01:04:00.000Z'), nomePerfil: 'Cad' },
      ]),
    ])
    expect(resposta.status).toBe(200)

    const contatos = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA))
    expect(contatos.map((c) => c.tipoReconhecido).sort()).toEqual([
      'cadastro',
      'cliente',
      'contato_relacionado',
      'ex_cliente',
    ])
    expect(await banco.db.select().from(oportunidades)).toHaveLength(0)
  })

  it('reação, edição, mensagem apagada, aviso de sistema e eco do celular não criam interessado', async () => {
    const resposta = await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd2.react', from: '5521988883001', timestamp: unix('2026-12-27T01:01:00.000Z'), type: 'reaction', nomePerfil: 'R1' },
        { id: 'wamid.atd2.edit', from: '5521988883002', timestamp: unix('2026-12-27T01:02:00.000Z'), type: 'edit', nomePerfil: 'R2' },
        { id: 'wamid.atd2.revoke', from: '5521988883003', timestamp: unix('2026-12-27T01:03:00.000Z'), type: 'revoke', nomePerfil: 'R3' },
        { id: 'wamid.atd2.sys', from: '5521988883004', timestamp: unix('2026-12-27T01:04:00.000Z'), type: 'system', nomePerfil: 'R4' },
      ]),
      mudancaEco(NUMERO_A, [
        { id: 'wamid.atd2.eco', to: '5521988883005', timestamp: unix('2026-12-27T01:05:00.000Z') },
      ]),
    ])
    expect(resposta.status).toBe(200)
    expect(await banco.db.select().from(oportunidades)).toHaveLength(0)
    expect(await banco.db.select().from(contatosRecebidos)).toHaveLength(0)
  })

  it('sair de "Responder": dono marca como feito, segue para experimental ou responde pelo celular (eco) e eco atrasado não afeta', async () => {
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    // Interessado 1: dono clica "Já respondi"
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.resp.1', from: '5521988884001', timestamp: unix('2026-12-27T01:10:00.000Z'), nomePerfil: 'Lead Um' },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [lead1] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988884001'))
    const respFeito = await pedir(`/api/interessados/${lead1!.id}/respondido`, { metodo: 'POST', cookie: cookieDono })
    expect(respFeito.status).toBe(200)
    expect((await respFeito.json()) as InteressadoDto).toMatchObject({
      etapa: 'novo',
      proximaAcao: 'marcar_experimental',
      proximaAcaoEm: '2026-12-26',
    })

    // Interessado 2: dono segue direto para a experimental informando o nome da criança
    const aulaId = gerarId()
    await banco.db.insert(compromissos).values({
      id: aulaId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-28',
      horaInicio: '18:00',
      duracaoMin: 60,
      tipo: 'extra',
    })
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.resp.2', from: '5521988884002', timestamp: unix('2026-12-27T01:11:00.000Z'), nomePerfil: 'Lead Dois' },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [lead2] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988884002'))
    const respExp = await pedir(`/api/interessados/${lead2!.id}/experimental`, {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: { compromissoId: aulaId, criancaNome: 'Pedro Experimental' },
    })
    expect(respExp.status).toBe(200)
    expect((await respExp.json()) as InteressadoDto).toMatchObject({
      etapa: 'experimental_marcada',
      criancaNome: 'Pedro Experimental',
      proximaAcao: null,
      proximaAcaoEm: null,
    })

    // Interessado 3: eco atrasado não muda; eco posterior tira "responder" e passa para "marcar_experimental"
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.resp.3', from: '5521988884003', timestamp: unix('2026-12-27T01:20:00.000Z'), nomePerfil: 'Lead Três' },
          ]),
        ])
      ).status,
    ).toBe(200)

    // Eco anterior à criação (01:00 < 01:30): ignorado
    expect(
      (
        await enviarWebhookMeta([
          mudancaEco(NUMERO_A, [
            { id: 'wamid.atd2.eco.antigo', to: '552188884003', timestamp: unix('2026-12-27T01:00:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)
    let [lead3] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988884003'))
    expect(lead3!.proximaAcao).toBe('responder')

    // Eco depois da criação (01:35 >= 01:30, sem nono dígito): tira "responder"
    agoraAtual = new Date('2026-12-27T01:35:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaEco(NUMERO_A, [
            { id: 'wamid.atd2.eco.novo', to: '552188884003', timestamp: unix('2026-12-27T01:35:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)
    ;[lead3] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988884003'))
    expect(lead3!.etapa).toBe('novo')
    expect(lead3!.proximaAcao).toBe('marcar_experimental')
    expect(lead3!.proximaAcaoEm).toBe('2026-12-26')
  })

  it('interessado anterior perdido cria novo interessado; matriculado cujo telefone não está em pessoas também abre novo, e matriculado já em pessoas não cria', async () => {
    // 1. Anterior perdido
    await banco.db.insert(oportunidades).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      etapa: 'perdido',
      responsavelNome: 'Lead Perdido',
      telefone: '+5521988885001',
      origem: 'WhatsApp',
    })

    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.perdido', from: '5521988885001', timestamp: unix('2026-12-27T01:20:00.000Z'), nomePerfil: 'Voltou WA' },
          ]),
        ])
      ).status,
    ).toBe(200)

    const doPerdido = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, '+5521988885001')))
    expect(doPerdido).toHaveLength(2)
    expect(doPerdido.filter((o) => o.etapa === 'novo')).toHaveLength(1)
    expect(doPerdido.find((o) => o.etapa === 'novo')).toMatchObject({
      origem: 'WhatsApp',
      proximaAcao: 'responder',
      responsavelNome: 'Voltou WA',
      responsavelNomeAConfirmar: true,
    })

    // 2. Anterior matriculado ligado à Ana (telefone da Carla já está em pessoas -> não cria novo)
    await banco.db.insert(oportunidades).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      etapa: 'matriculado',
      responsavelNome: 'Carla',
      telefone: '+5521999990020',
      origem: 'WhatsApp',
      pessoaId: DEMO_IDS.anaA,
      responsavelId: DEMO_IDS.carlaA,
    })
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.mat.conhecido', from: '5521999990020', timestamp: unix('2026-12-27T01:21:00.000Z'), nomePerfil: 'Carla' },
          ]),
        ])
      ).status,
    ).toBe(200)
    const daCarla = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, '+5521999990020')))
    expect(daCarla).toHaveLength(1)

    // 3. Anterior matriculado cujo telefone do contato original não entrou em public.pessoas -> abre novo interessado
    await banco.db.insert(oportunidades).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      etapa: 'matriculado',
      responsavelNome: 'Pai Outro Número',
      telefone: '+5521988885002',
      origem: 'WhatsApp',
      pessoaId: DEMO_IDS.anaA,
    })
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.mat.desconhecido', from: '5521988885002', timestamp: unix('2026-12-27T01:22:00.000Z'), nomePerfil: 'Pai WA' },
          ]),
        ])
      ).status,
    ).toBe(200)
    const doPai = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, '+5521988885002')))
    expect(doPai).toHaveLength(2)
    expect(doPai.filter((o) => o.etapa === 'novo')).toHaveLength(1)
  })

  it('quando o bloco do funil (pessoas) está desligado, grava o contato do ATD.1 e não cria interessado', async () => {
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo'] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const resposta = await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd2.sem-bloco', from: '5521988886001', timestamp: unix('2026-12-27T01:20:00.000Z'), nomePerfil: 'Sem Funil' },
      ]),
    ])
    expect(resposta.status).toBe(200)

    const contatos = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA))
    expect(contatos).toHaveLength(1)
    expect(contatos[0]!.tipoReconhecido).toBe('desconhecido')

    const ops = await banco.db
      .select()
      .from(oportunidades)
      .where(eq(oportunidades.espacoId, DEMO_IDS.espacoA))
    expect(ops).toHaveLength(0)
  })

  it('concorrência e idempotência: avisos repetidos, mensagens simultâneas e corrida com cadastro manual não duplicam', async () => {
    // 1. Aviso repetido da Meta (mesmo wamid)
    const aviso = mudancaMensagem(NUMERO_A, [
      { id: 'wamid.atd2.dup', from: '5521988887001', timestamp: unix('2026-12-27T01:20:00.000Z'), nomePerfil: 'Dup WA' },
    ])
    await Promise.all([enviarWebhookMeta([aviso]), enviarWebhookMeta([aviso])])
    expect(
      await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988887001')),
    ).toHaveLength(1)

    // 2. Mensagens simultâneas com wamids diferentes para o mesmo número (com e sem 9º dígito)
    await Promise.all([
      comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        registrarMensagemRecebidaWhatsapp({
          tx: tx as unknown as TransacaoNodePg,
          espacoId: DEMO_IDS.espacoA,
          telefone: '5521988887002',
          enviadaEm: new Date('2026-12-27T01:21:00.000Z'),
          recebidaEm: agoraAtual,
          tipo: 'text',
          nomePerfil: 'Concorrente 1',
        }),
      ),
      comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        registrarMensagemRecebidaWhatsapp({
          tx: tx as unknown as TransacaoNodePg,
          espacoId: DEMO_IDS.espacoA,
          telefone: '552188887002',
          enviadaEm: new Date('2026-12-27T01:21:01.000Z'),
          recebidaEm: agoraAtual,
          tipo: 'text',
          nomePerfil: 'Concorrente 2',
        }),
      ),
    ])
    expect(
      await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988887002')),
    ).toHaveLength(1)

    // 3. Corrida entre cadastro manual do dono (sem criança) e webhook simultâneo do mesmo número
    const [resManual] = await Promise.all([
      criarInteressado(
        executarUsuario,
        CENARIO_DEMO.donoA,
        {
          responsavelNome: 'Dono Manual',
          telefone: '+5521988887003',
          origem: 'Instagram',
        },
        agoraAtual,
      ),
      comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
        registrarMensagemRecebidaWhatsapp({
          tx: tx as unknown as TransacaoNodePg,
          espacoId: DEMO_IDS.espacoA,
          telefone: '552188887003',
          enviadaEm: new Date('2026-12-27T01:22:00.000Z'),
          recebidaEm: agoraAtual,
          tipo: 'text',
          nomePerfil: 'Webhook Corrida',
        }),
      ),
    ])
    // Um dos dois entra primeiro; o outro encontra o aberto (se o manual entrou depois sem criança, recebe 409; se entrou antes, webhook reaproveita).
    const doNumero3 = await banco.db
      .select()
      .from(oportunidades)
      .where(eq(oportunidades.telefone, '+5521988887003'))
    expect(doNumero3).toHaveLength(1)
    if (!resManual.ok) {
      expect(resManual.status).toBe(409)
    }
  })

  it('isolamento 4 usuários, equipe sem ver interessados nem eventos de vendas, e app_sistema sem acesso direto à tabela oportunidades', async () => {
    // Cria interessado no espaço A e no espaço B via webhook
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.iso.a', from: '5521988888001', timestamp: unix('2026-12-27T01:20:00.000Z'), nomePerfil: 'Lead Espaço A' },
          ]),
          mudancaMensagem(NUMERO_B, [
            { id: 'wamid.atd2.iso.b', from: '5521988888002', timestamp: unix('2026-12-27T01:20:00.000Z'), nomePerfil: 'Lead Espaço B' },
          ]),
        ])
      ).status,
    ).toBe(200)

    const [opA] = await banco.db.select().from(oportunidades).where(eq(oportunidades.espacoId, DEMO_IDS.espacoA))
    const [opB] = await banco.db.select().from(oportunidades).where(eq(oportunidades.espacoId, DEMO_IDS.espacoB))
    expect(opA).toBeDefined()
    expect(opB).toBeDefined()

    // 1. Dono A vê apenas A
    const visaoDonoA = await executarUsuario(CENARIO_DEMO.donoA, (tx) => tx.select({ id: oportunidades.id }).from(oportunidades))
    expect(visaoDonoA).toEqual([{ id: opA!.id }])

    // 2. Equipe A vê 0 linhas em oportunidades, 0 eventos vendas.* e recebe 403 nas rotas
    const visaoEquipeA = await executarUsuario(CENARIO_DEMO.equipeA, (tx) => tx.select({ id: oportunidades.id }).from(oportunidades))
    expect(visaoEquipeA).toEqual([])
    const eventosVendasEquipe = await executarUsuario(CENARIO_DEMO.equipeA, (tx) =>
      tx.select({ id: eventos.id }).from(eventos).where(sql`${eventos.tipo} like 'vendas.%'`),
    )
    expect(eventosVendasEquipe).toEqual([])

    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    expect((await pedir('/api/interessados', { cookie: cookieEquipe })).status).toBe(403)
    expect((await pedir(`/api/interessados/${opA!.id}/respondido`, { metodo: 'POST', cookie: cookieEquipe })).status).toBe(403)

    // 3. Dono B vê apenas B
    const visaoDonoB = await executarUsuario(CENARIO_DEMO.donoB, (tx) => tx.select({ id: oportunidades.id }).from(oportunidades))
    expect(visaoDonoB).toEqual([{ id: opB!.id }])

    // 4. Membro dos dois espaços vê só o espaço ativo (A, depois B)
    const visaoAmbosA = await executarUsuario(CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
      tx.select({ id: oportunidades.id }).from(oportunidades),
    )
    expect(visaoAmbosA).toEqual([{ id: opA!.id }])
    const visaoAmbosB = await executarUsuario(
      { ...CENARIO_DEMO.membroAmbosAtivoA, espacoId: DEMO_IDS.espacoB },
      (tx) => tx.select({ id: oportunidades.id }).from(oportunidades),
    )
    expect(visaoAmbosB).toEqual([{ id: opB!.id }])

    // 5. app_sistema não tem acesso direto a public.oportunidades, e funções privado.* têm SECURITY DEFINER,
    // search_path="" e EXECUTE só para app_sistema, retornando 0 linhas sem app.espaco_id.
    await esperarErroPg(
      () => comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => tx.select().from(oportunidades)),
      '42501',
    )

    const metaFuncoes = await banco.db.execute<{
      nome: string
      secdef: boolean
      proconfig: string[] | null
      exec_sistema: boolean
      exec_usuario: boolean
      exec_auth: boolean
      exec_publico: boolean
    }>(sql`
      select
        p.proname as nome,
        p.prosecdef as secdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as exec_sistema,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as exec_usuario,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as exec_auth,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as exec_publico
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname in ('garantir_interessado_whatsapp_sistema', 'marcar_interessado_respondido_whatsapp_sistema')
      order by p.proname
    `)
    expect(metaFuncoes.rows).toHaveLength(2)
    for (const fn of metaFuncoes.rows) {
      expect(fn.secdef).toBe(true)
      expect(fn.proconfig).toContain('search_path=""')
      expect(fn.exec_sistema).toBe(true)
      expect(fn.exec_usuario).toBe(false)
      expect(fn.exec_auth).toBe(false)
      expect(fn.exec_publico).toBe(false)
    }

    // Sem espaço ativo, não cria nem altera nada
    const semEspaco = await comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) =>
      tx.execute(sql`
        select * from privado.garantir_interessado_whatsapp_sistema(
          ${gerarId()}::uuid, '+5521988888099', 'Sem Espaco', now()
        )
      `),
    )
    expect(semEspaco.rows).toEqual([])
  })

  it('LGPD: prévia, exportação e exclusão de dados pessoais alcançam interessado criado pelo WhatsApp (com diferença de nono dígito)', async () => {
    // 1. Chega contato desconhecido sem nono dígito -> cria interessado com +5521988889001 e nome a confirmar
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.lgpd', from: '552188889001', timestamp: unix('2026-12-27T01:20:00.000Z'), nomePerfil: 'Titular WA' },
          ]),
        ])
      ).status,
    ).toBe(200)

    const [op] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988889001'))
    expect(op).toBeDefined()

    // 2. Depois a pessoa entra no cadastro com telefone sem nono dígito (formato equivalente)
    const pessoaId = gerarId()
    await banco.db.insert(pessoas).values({
      id: pessoaId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Titular Cadastrado',
      telefone: '+552188889001',
    })

    // Prévia inclui a oportunidade
    const previa = await executarUsuario(CENARIO_DEMO.donoA, (tx) =>
      previaTitular(tx, CENARIO_DEMO.donoA, pessoaId),
    )
    expect(previa.contagens.oportunidades).toBe(1)

    // Exportação inclui a oportunidade (com responsavelNomeAConfirmar)
    const exportado = await executarUsuario(CENARIO_DEMO.donoA, (tx) =>
      exportarTitular(tx, CENARIO_DEMO.donoA, pessoaId, BLOCOS),
    )
    expect(exportado.blocos.vendas?.oportunidades).toHaveLength(1)
    expect(exportado.blocos.vendas?.oportunidades?.[0]).toMatchObject({
      id: op!.id,
      responsavelNome: 'Titular WA',
      responsavelNomeAConfirmar: true,
    })

    // Exclusão apaga o interessado e o contato recebido desconhecido
    const apagado = await executarUsuario(CENARIO_DEMO.donoA, (tx) =>
      apagarTitular(tx, CENARIO_DEMO.donoA, pessoaId, 'Titular Cadastrado'),
    )
    expect(apagado.pedidoId).toBeTruthy()
    expect(await banco.db.select().from(oportunidades).where(eq(oportunidades.id, op!.id))).toHaveLength(0)
    expect(await banco.db.select().from(contatosRecebidos).where(eq(contatosRecebidos.telefone, '+5521988889001'))).toHaveLength(0)
  })

  it('obrigatório 1 (savepoint + retry): falha ao criar interessado preserva contato e janela 24h, loga só IDs e recupera no agendador', async () => {
    const telefone = '5521988889101'
    const nomePerfil = 'Nome Privado Falha Criacao'

    await banco.db.execute(sql`
      create or replace function privado.teste_falhar_insert_oportunidade() returns trigger
      language plpgsql as $$ begin raise exception 'falha simulada vendas' using errcode = 'XX001'; end; $$
    `)
    await banco.db.execute(sql`
      create trigger teste_falha_ins before insert on public.oportunidades
        for each row execute function privado.teste_falhar_insert_oportunidade()
    `)

    try {
      const resp = await enviarWebhookMeta([
        mudancaMensagem(NUMERO_A, [
          { id: 'wamid.atd2.fail.ins', from: telefone, timestamp: unix('2026-12-27T01:20:00.000Z'), nomePerfil },
        ]),
      ])
      expect(resp.status).toBe(200)

      // Contato e janela 24h foram preservados mesmo com erro no bloco vendas.
      const contatos = await banco.db
        .select()
        .from(contatosRecebidos)
        .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${telefone}`)))
      expect(contatos).toHaveLength(1)

      const janelas = await banco.db
        .select()
        .from(janelasWhatsapp)
        .where(and(eq(janelasWhatsapp.espacoId, DEMO_IDS.espacoA), eq(janelasWhatsapp.telefone, `+${telefone}`)))
      expect(janelas).toHaveLength(1)

      // Nenhum interessado ainda, erro logado só com IDs (sem nome nem telefone).
      expect(await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telefone}`))).toHaveLength(0)
      const logsTexto = logs.join('\n')
      expect(logsTexto).toContain(DEMO_IDS.espacoA)
      expect(logsTexto).toContain(contatos[0]!.id)
      expect(logsTexto).not.toContain(nomePerfil)
      expect(logsTexto).not.toContain('988889101')
    } finally {
      await banco.db.execute(sql`drop trigger if exists teste_falha_ins on public.oportunidades`)
      await banco.db.execute(sql`drop function if exists privado.teste_falhar_insert_oportunidade()`)
    }

    // Na tentativa seguinte pelo agendador, o interessado é criado com o nome do perfil, sem duplicar contato.
    const rodada = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date('2026-12-27T01:40:00.000Z'),
      rotinas: [],
    })
    expect(rodada.feitas).toBeGreaterThanOrEqual(1)

    const ops = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telefone}`))
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({
      etapa: 'novo',
      origem: 'WhatsApp',
      responsavelNome: nomePerfil,
      responsavelNomeAConfirmar: true,
      proximaAcao: 'responder',
      proximaAcaoEm: '2026-12-26',
    })
    const contatosDepois = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${telefone}`)))
    expect(contatosDepois).toHaveLength(1)
    // Após recuperação bem-sucedida, o nome do perfil também saiu de avisos_recebidos.
    expect(JSON.stringify(await banco.db.select().from(avisosRecebidos))).not.toContain(nomePerfil)
  })

  it('obrigatório 1 (eco + savepoint + retry): falha ao atualizar interessado no eco preserva contato respondido e recupera no agendador', async () => {
    const telefone = '5521988889102'
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.fail.eco.msg', from: telefone, timestamp: unix('2026-12-27T01:10:00.000Z'), nomePerfil: 'Lead Eco Falha' },
          ]),
        ])
      ).status,
    ).toBe(200)

    await banco.db.execute(sql`
      create or replace function privado.teste_falhar_update_oportunidade() returns trigger
      language plpgsql as $$ begin raise exception 'falha simulada eco vendas' using errcode = 'XX002'; end; $$
    `)
    await banco.db.execute(sql`
      create trigger teste_falha_upd before update on public.oportunidades
        for each row execute function privado.teste_falhar_update_oportunidade()
    `)

    try {
      agoraAtual = new Date('2026-12-27T01:35:00.000Z')
      const resp = await enviarWebhookMeta([
        mudancaEco(NUMERO_A, [
          { id: 'wamid.atd2.fail.eco', to: telefone, timestamp: unix('2026-12-27T01:35:00.000Z') },
        ]),
      ])
      expect(resp.status).toBe(200)

      // Contato foi marcado como respondido apesar da falha em vendas.
      const [contato] = await banco.db
        .select()
        .from(contatosRecebidos)
        .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${telefone}`)))
      expect(contato!.situacao).toBe('respondido')
      expect(contato!.respondidoHumanoEm?.toISOString()).toBe('2026-12-27T01:35:00.000Z')

      // Interessado ainda em responder até a tarefa de retry rodar.
      const [opAntes] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telefone}`))
      expect(opAntes!.proximaAcao).toBe('responder')

      const logsTexto = logs.join('\n')
      expect(logsTexto).toContain(DEMO_IDS.espacoA)
      expect(logsTexto).not.toContain('988889102')
    } finally {
      await banco.db.execute(sql`drop trigger if exists teste_falha_upd on public.oportunidades`)
      await banco.db.execute(sql`drop function if exists privado.teste_falhar_update_oportunidade()`)
    }

    const rodada = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date('2026-12-27T01:45:00.000Z'),
      rotinas: [],
    })
    expect(rodada.feitas).toBeGreaterThanOrEqual(1)

    const [opDepois] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telefone}`))
    expect(opDepois!.proximaAcao).toBe('marcar_experimental')
    expect(opDepois!.proximaAcaoEm).toBe('2026-12-26')
  })

  it('obrigatório 3 (SECURITY DEFINER): isola por espaço mesmo com telefone igual nas duas escolas, eco só mexe em novo+Responder, busca sem 9º dígito e matrícula limpa a marca', async () => {
    // 1. Mesmo telefone aberto na escola B e na escola A: criação e eco não cruzam espaço.
    const telCompartilhado = '5521988889201'
    await banco.db.insert(oportunidades).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoB,
      etapa: 'novo',
      responsavelNome: 'Lead Escola B',
      responsavelNomeAConfirmar: true,
      telefone: `+${telCompartilhado}`,
      origem: 'WhatsApp',
      proximaAcao: 'responder',
      proximaAcaoEm: '2026-12-26',
      criadoEm: new Date('2026-12-27T01:00:00.000Z'),
    })

    // Mensagem na escola A cria interessado em A mesmo com o mesmo telefone já aberto em B.
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.iso2.msgA', from: telCompartilhado, timestamp: unix('2026-12-27T01:10:00.000Z'), nomePerfil: 'Lead Escola A' },
          ]),
        ])
      ).status,
    ).toBe(200)
    const opsA = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, `+${telCompartilhado}`)))
    expect(opsA).toHaveLength(1)

    // Eco na escola A muda só A e deixa B intacto em 'responder'.
    agoraAtual = new Date('2026-12-27T01:35:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaEco(NUMERO_A, [
            { id: 'wamid.atd2.iso2.ecoA', to: telCompartilhado, timestamp: unix('2026-12-27T01:35:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [opADepois] = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, `+${telCompartilhado}`)))
    const [opBDepois] = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoB), eq(oportunidades.telefone, `+${telCompartilhado}`)))
    expect(opADepois!.proximaAcao).toBe('marcar_experimental')
    expect(opBDepois!.proximaAcao).toBe('responder')

    // 2. Eco só mexe em etapa 'novo' com proxima_acao = 'responder'.
    const aulaId = gerarId()
    await banco.db.insert(compromissos).values({
      id: aulaId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-28',
      horaInicio: '18:00',
      duracaoMin: 60,
      tipo: 'extra',
    })
    const idNovoSemResponder = gerarId()
    const idCompareceu = gerarId()
    const idExpMarcada = gerarId()
    await banco.db.insert(oportunidades).values([
      {
        id: idNovoSemResponder,
        espacoId: DEMO_IDS.espacoA,
        etapa: 'novo',
        telefone: '+5521988889202',
        origem: 'Indicação',
        proximaAcao: 'marcar_experimental',
        proximaAcaoEm: '2026-12-20',
        criadoEm: new Date('2026-12-20T12:00:00.000Z'),
      },
      {
        id: idCompareceu,
        espacoId: DEMO_IDS.espacoA,
        etapa: 'compareceu',
        criancaNome: 'Lia',
        compromissoId: aulaId,
        telefone: '+5521988889203',
        origem: 'WhatsApp',
        proximaAcao: 'perguntar_como_foi',
        proximaAcaoEm: '2026-12-29',
        criadoEm: new Date('2026-12-20T12:00:00.000Z'),
      },
      {
        id: idExpMarcada,
        espacoId: DEMO_IDS.espacoA,
        etapa: 'experimental_marcada',
        criancaNome: 'Theo',
        compromissoId: aulaId,
        telefone: '+5521988889204',
        origem: 'WhatsApp',
        proximaAcao: null,
        proximaAcaoEm: null,
        criadoEm: new Date('2026-12-20T12:00:00.000Z'),
      },
    ])
    expect(
      (
        await enviarWebhookMeta([
          mudancaEco(NUMERO_A, [
            { id: 'wamid.atd2.eco.nao1', to: '5521988889202', timestamp: unix('2026-12-27T01:35:00.000Z') },
            { id: 'wamid.atd2.eco.nao2', to: '5521988889203', timestamp: unix('2026-12-27T01:35:00.000Z') },
            { id: 'wamid.atd2.eco.nao3', to: '5521988889204', timestamp: unix('2026-12-27T01:35:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [r1] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, idNovoSemResponder))
    const [r2] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, idCompareceu))
    const [r3] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, idExpMarcada))
    expect(r1).toMatchObject({ etapa: 'novo', proximaAcao: 'marcar_experimental', proximaAcaoEm: '2026-12-20' })
    expect(r2).toMatchObject({ etapa: 'compareceu', proximaAcao: 'perguntar_como_foi', proximaAcaoEm: '2026-12-29' })
    expect(r3).toMatchObject({ etapa: 'experimental_marcada', proximaAcao: null, proximaAcaoEm: null })

    // 3. Busca pelo número salvo SEM o nono dígito quando mensagem e eco chegam COM o nono dígito.
    const idSemNove = gerarId()
    await banco.db.insert(oportunidades).values({
      id: idSemNove,
      espacoId: DEMO_IDS.espacoA,
      etapa: 'novo',
      responsavelNome: 'Salvo Sem Nove',
      telefone: '+552188889205',
      origem: 'WhatsApp',
      proximaAcao: 'responder',
      proximaAcaoEm: '2026-12-26',
      criadoEm: new Date('2026-12-27T01:00:00.000Z'),
    })
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.sem9.msg', from: '5521988889205', timestamp: unix('2026-12-27T01:10:00.000Z'), nomePerfil: 'Outro Nome' },
          ]),
        ])
      ).status,
    ).toBe(200)
    const todosSem9 = await banco.db
      .select()
      .from(oportunidades)
      .where(sql`${oportunidades.espacoId} = ${DEMO_IDS.espacoA}::uuid and ${oportunidades.telefone} in ('+552188889205', '+5521988889205')`)
    expect(todosSem9).toHaveLength(1)
    expect(todosSem9[0]!.id).toBe(idSemNove)

    expect(
      (
        await enviarWebhookMeta([
          mudancaEco(NUMERO_A, [
            { id: 'wamid.atd2.sem9.eco', to: '5521988889205', timestamp: unix('2026-12-27T01:35:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [sem9Depois] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, idSemNove))
    expect(sem9Depois!.proximaAcao).toBe('marcar_experimental')

    // 4. Matrícula (cadastro rápido e usar-cadastro) limpa a marca "a confirmar".
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cadResp = await pedir('/api/pessoas/cadastro-rapido', {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: {
        nome: 'Gabriel Matriculado',
        dataNascimento: '2018-05-10',
        grupoId: DEMO_IDS.grupoA,
        oportunidadeId: opADepois!.id,
        responsavel: { nome: 'Lead Escola A', telefone: `+${telCompartilhado}`, tipo: 'mae' },
      },
    })
    expect(cadResp.status).toBe(201)
    const [matA] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, opADepois!.id))
    expect(matA!.etapa).toBe('matriculado')
    expect(matA!.responsavelNomeAConfirmar).toBe(false)

    // E via usar-cadastro:
    const idUsarCad = gerarId()
    await banco.db.insert(oportunidades).values({
      id: idUsarCad,
      espacoId: DEMO_IDS.espacoA,
      etapa: 'novo',
      responsavelNome: 'Perfil A Confirmar',
      responsavelNomeAConfirmar: true,
      telefone: '+5521988889206',
      origem: 'WhatsApp',
      proximaAcao: 'responder',
      proximaAcaoEm: '2026-12-26',
    })
    const usarResp = await pedir(`/api/interessados/${idUsarCad}/usar-cadastro`, {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: { pessoaId: DEMO_IDS.anaA },
    })
    expect(usarResp.status).toBe(200)
    const [usarDepois] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, idUsarCad))
    expect(usarDepois!.etapa).toBe('matriculado')
    expect(usarDepois!.responsavelNomeAConfirmar).toBe(false)
  })

  it('itens 4 e 5: reabre para Responder quando volta a escrever em etapa novo, ignora mensagem atrasada e compara eco com hora escrita', async () => {
    // Item 5: mensagem escrita 12:00:00, recebida 12:01:30, respondida 12:01:00 -> contato e interessado ficam respondidos.
    const telAtrasado = '5521988889301'
    agoraAtual = new Date('2026-12-26T15:01:30.000Z') // 12:01:30 BRT
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.i5.msg', from: telAtrasado, timestamp: unix('2026-12-26T15:00:00.000Z'), nomePerfil: 'Atraso Eco' },
          ]),
        ])
      ).status,
    ).toBe(200)

    agoraAtual = new Date('2026-12-26T15:02:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaEco(NUMERO_A, [
            { id: 'wamid.atd2.i5.eco', to: telAtrasado, timestamp: unix('2026-12-26T15:01:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)

    const [contatoI5] = await banco.db.select().from(contatosRecebidos).where(eq(contatosRecebidos.telefone, `+${telAtrasado}`))
    const [opI5] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telAtrasado}`))
    expect(contatoI5!.situacao).toBe('respondido')
    expect(opI5!.proximaAcao).toBe('marcar_experimental')

    // Item 4: mensagem atrasada escrita ANTES da resposta (15:00:30 <= 15:01:00) não reabre nem contato nem interessado.
    agoraAtual = new Date('2026-12-26T15:03:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.i4.antiga', from: telAtrasado, timestamp: unix('2026-12-26T15:00:30.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [contatoAposAntiga] = await banco.db.select().from(contatosRecebidos).where(eq(contatosRecebidos.telefone, `+${telAtrasado}`))
    const [opAposAntiga] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telAtrasado}`))
    expect(contatoAposAntiga!.situacao).toBe('respondido')
    expect(opAposAntiga!.proximaAcao).toBe('marcar_experimental')

    // Item 4: nova mensagem escrita DEPOIS da resposta (dia seguinte 27/12 14:00 UTC) volta contato para pendente e interessado em etapa novo para Responder hoje.
    agoraAtual = new Date('2026-12-27T14:00:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.i4.nova', from: telAtrasado, timestamp: unix('2026-12-27T14:00:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [opReaberto] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telAtrasado}`))
    expect(opReaberto!.etapa).toBe('novo')
    expect(opReaberto!.proximaAcao).toBe('responder')
    expect(opReaberto!.proximaAcaoEm).toBe('2026-12-27')

    // Eco atrasado (escrito antes da mensagem de reabertura) não fecha o Responder recém-reaberto.
    expect(
      (
        await enviarWebhookMeta([
          mudancaEco(NUMERO_A, [
            { id: 'wamid.atd2.i4.eco-atrasado', to: telAtrasado, timestamp: unix('2026-12-27T13:59:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [opAindaResponder] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telAtrasado}`))
    expect(opAindaResponder!.proximaAcao).toBe('responder')

    // Se já saiu da etapa "novo" (ex.: experimental_marcada), nova mensagem não altera a próxima ação.
    const aulaId = gerarId()
    await banco.db.insert(compromissos).values({
      id: aulaId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-28',
      horaInicio: '18:00',
      duracaoMin: 60,
      tipo: 'extra',
    })
    await banco.db
      .update(oportunidades)
      .set({ etapa: 'experimental_marcada', criancaNome: 'Davi', compromissoId: aulaId, proximaAcao: null, proximaAcaoEm: null })
      .where(eq(oportunidades.id, opReaberto!.id))

    agoraAtual = new Date('2026-12-27T15:00:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.i4.fora-novo', from: telAtrasado, timestamp: unix('2026-12-27T15:00:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [opForaNovo] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, opReaberto!.id))
    expect(opForaNovo!.etapa).toBe('experimental_marcada')
    expect(opForaNovo!.proximaAcao).toBeNull()
  })

  it('itens 6, 7 e 8: experimental não troca criancaNome já preenchido, U+3164 e U+2800 viram vazio no código e no banco, e editar só origem preserva "a confirmar"', async () => {
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    // Item 7: U+3164 e U+2800 viram null tanto via webhook quanto direto na função do banco.
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.i7.wa', from: '5521988889401', timestamp: unix('2026-12-27T01:10:00.000Z'), nomePerfil: '\u3164\u2800' },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [opI7Wa] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988889401'))
    expect(opI7Wa!.responsavelNome).toBeNull()
    expect(opI7Wa!.responsavelNomeAConfirmar).toBe(false)

    await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      tx.execute(sql`
        select * from privado.garantir_interessado_whatsapp_sistema(
          ${gerarId()}::uuid, '+5521988889402', ${'\u3164 \u2800'}, ${agoraAtual.toISOString()}::timestamptz, ${agoraAtual.toISOString()}::timestamptz
        )
      `),
    )
    const [opI7Sql] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988889402'))
    expect(opI7Sql!.responsavelNome).toBeNull()
    expect(opI7Sql!.responsavelNomeAConfirmar).toBe(false)

    // Item 8: mudar só a origem (ou reenviar o mesmo nome sem alteração) não limpa responsavelNomeAConfirmar.
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.i8', from: '5521988889403', timestamp: unix('2026-12-27T01:12:00.000Z'), nomePerfil: 'Nome Perfil I8' },
          ]),
        ])
      ).status,
    ).toBe(200)
    const [opI8] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988889403'))
    expect(opI8!.responsavelNomeAConfirmar).toBe(true)

    const patchOrigem = await pedir(`/api/interessados/${opI8!.id}`, {
      metodo: 'PATCH',
      cookie: cookieDono,
      corpo: { origem: 'Instagram', responsavelNome: 'Nome Perfil I8' },
    })
    expect(patchOrigem.status).toBe(200)
    const aposOrigem = (await patchOrigem.json()) as InteressadoDto
    expect(aposOrigem.origem).toBe('Instagram')
    expect(aposOrigem.responsavelNomeAConfirmar).toBe(true)

    // Item 6: marcar experimental com criancaNome quando já existe nome preenchido não troca o nome.
    const aulaId = gerarId()
    await banco.db.insert(compromissos).values({
      id: aulaId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-28',
      horaInicio: '18:00',
      duracaoMin: 60,
      tipo: 'extra',
    })
    await banco.db
      .update(oportunidades)
      .set({ criancaNome: 'Sofia Original' })
      .where(eq(oportunidades.id, opI8!.id))

    const respExp = await pedir(`/api/interessados/${opI8!.id}/experimental`, {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: { compromissoId: aulaId, criancaNome: 'Nome Desatualizado' },
    })
    expect(respExp.status).toBe(200)
    const aposExp = (await respExp.json()) as InteressadoDto
    expect(aposExp.criancaNome).toBe('Sofia Original')
    expect(aposExp.etapa).toBe('experimental_marcada')
  })

  it('revisão final item 1: repetição de mensagem anterior não recria nem reabre interessado já tratado após segunda mensagem (perdido, apagado, matriculado sem telefone no cadastro e Já respondi)', async () => {
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    async function prepararFalhaPrimeiraETratarSegunda(sufixo: string, telefone: string, nomePerfil: string) {
      await banco.db.execute(sql`
        create or replace function privado.teste_falhar_ins_r2() returns trigger
        language plpgsql as $$ begin raise exception 'falha simulada r2' using errcode = 'XX010'; end; $$
      `)
      await banco.db.execute(sql`
        create trigger teste_falha_ins_r2 before insert on public.oportunidades
          for each row execute function privado.teste_falhar_ins_r2()
      `)
      try {
        agoraAtual = new Date('2026-12-27T01:10:00.000Z')
        expect(
          (
            await enviarWebhookMeta([
              mudancaMensagem(NUMERO_A, [
                { id: `wamid.atd2.r2.${sufixo}.1`, from: telefone, timestamp: unix('2026-12-27T01:10:00.000Z'), nomePerfil },
              ]),
            ])
          ).status,
        ).toBe(200)
      } finally {
        await banco.db.execute(sql`drop trigger if exists teste_falha_ins_r2 on public.oportunidades`)
        await banco.db.execute(sql`drop function if exists privado.teste_falhar_ins_r2()`)
      }

      // Segunda mensagem (mais nova) cria o interessado normalmente.
      agoraAtual = new Date('2026-12-27T01:15:00.000Z')
      expect(
        (
          await enviarWebhookMeta([
            mudancaMensagem(NUMERO_A, [
              { id: `wamid.atd2.r2.${sufixo}.2`, from: telefone, timestamp: unix('2026-12-27T01:15:00.000Z'), nomePerfil },
            ]),
          ])
        ).status,
      ).toBe(200)

      const [op] = await banco.db
        .select()
        .from(oportunidades)
        .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, `+${telefone}`)))
      expect(op).toBeDefined()
      return op!
    }

    // Caso 1: marcado como perdido
    const opPerdido = await prepararFalhaPrimeiraETratarSegunda('perdido', '5521988889601', 'Perfil Perdido R2')
    expect((await pedir(`/api/interessados/${opPerdido.id}/perder`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)

    // Caso 2: dados apagados
    const opApagado = await prepararFalhaPrimeiraETratarSegunda('apagado', '5521988889602', 'Perfil Apagado R2')
    expect((await pedir(`/api/interessados/${opApagado.id}/apagar`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)

    // Caso 3: matriculado com telefone fora do cadastro (usar-cadastro em pessoa que tem outro telefone)
    const opMatriculado = await prepararFalhaPrimeiraETratarSegunda('mat', '5521988889603', 'Perfil Mat R2')
    expect(
      (
        await pedir(`/api/interessados/${opMatriculado.id}/usar-cadastro`, {
          metodo: 'POST',
          cookie: cookieDono,
          corpo: { pessoaId: DEMO_IDS.anaA },
        })
      ).status,
    ).toBe(200)

    // Caso 4: "Já respondi" clicado na tela
    const opRespondido = await prepararFalhaPrimeiraETratarSegunda('resp', '5521988889604', 'Perfil Resp R2')
    expect((await pedir(`/api/interessados/${opRespondido.id}/respondido`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)

    // Agora roda o agendador com as 4 tarefas de repetição da primeira mensagem.
    const rodada = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date('2026-12-27T01:25:00.000Z'),
      rotinas: [],
    })
    expect(rodada.feitas).toBeGreaterThanOrEqual(4)

    // Confere os 4 cenários de uma vez (perdido, apagado, matriculado sem telefone no cadastro e "Já respondi").
    const listaPerdido = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, '+5521988889601')))
    const listaApagado = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, '+5521988889602')))
    const listaMat = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, '+5521988889603')))
    const listaResp = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, '+5521988889604')))

    expect({
      perdidoQtd: listaPerdido.length,
      perdidoEtapa: listaPerdido[0]?.etapa ?? null,
      apagadoQtd: listaApagado.length,
      apagadoPerfilNoAviso: JSON.stringify(await banco.db.select().from(avisosRecebidos)).includes('Perfil Apagado R2'),
      matriculadoQtd: listaMat.length,
      matriculadoEtapa: listaMat[0]?.etapa ?? null,
      respondidoQtd: listaResp.length,
      respondidoAcao: listaResp[0]?.proximaAcao ?? null,
    }).toEqual({
      perdidoQtd: 1,
      perdidoEtapa: 'perdido',
      apagadoQtd: 0,
      apagadoPerfilNoAviso: false,
      matriculadoQtd: 1,
      matriculadoEtapa: 'matriculado',
      respondidoQtd: 1,
      respondidoAcao: 'marcar_experimental',
    })
  })

  it('revisão final item 2a: resposta na escola B não impede Responder na escola A para o mesmo telefone (0160 linha 115)', async () => {
    const telCasoA = '5521988889701'
    agoraAtual = new Date('2026-12-26T15:00:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_B, [
            { id: 'wamid.atd2.iso-hora.b1', from: telCasoA, timestamp: unix('2026-12-26T15:00:00.000Z'), nomePerfil: 'Escola B' },
          ]),
        ])
      ).status,
    ).toBe(200)
    agoraAtual = new Date('2026-12-26T15:10:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaEco(NUMERO_B, [
            { id: 'wamid.atd2.iso-hora.b-eco', to: telCasoA, timestamp: unix('2026-12-26T15:10:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)

    agoraAtual = new Date('2026-12-26T15:11:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.iso-hora.a1', from: telCasoA, timestamp: unix('2026-12-26T15:05:00.000Z'), nomePerfil: 'Escola A' },
          ]),
        ])
      ).status,
    ).toBe(200)

    const [opCasoA] = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, `+${telCasoA}`)))
    expect(opCasoA).toBeDefined()
    expect(opCasoA!.proximaAcao).toBe('responder')
  })

  it('revisão final item 2b: mensagem mais nova na escola B não impede eco na escola A para o mesmo telefone (0160 linha 278)', async () => {
    const telCasoB = '5521988889702'
    agoraAtual = new Date('2026-12-26T15:00:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.iso-hora.a2', from: telCasoB, timestamp: unix('2026-12-26T15:00:00.000Z'), nomePerfil: 'Eco A' },
          ]),
        ])
      ).status,
    ).toBe(200)
    agoraAtual = new Date('2026-12-26T15:10:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_B, [
            { id: 'wamid.atd2.iso-hora.b2', from: telCasoB, timestamp: unix('2026-12-26T15:10:00.000Z'), nomePerfil: 'Msg B Mais Nova' },
          ]),
        ])
      ).status,
    ).toBe(200)
    agoraAtual = new Date('2026-12-26T15:11:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaEco(NUMERO_A, [
            { id: 'wamid.atd2.iso-hora.a2-eco', to: telCasoB, timestamp: unix('2026-12-26T15:05:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)

    const [opEcoA] = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, `+${telCasoB}`)))
    const [opEcoB] = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoB), eq(oportunidades.telefone, `+${telCasoB}`)))
    expect(opEcoA!.proximaAcao).toBe('marcar_experimental')
    expect(opEcoB!.proximaAcao).toBe('responder')
  })

  it('revisão final item 3: irmãos com o mesmo telefone priorizam o interessado em etapa novo ao voltar para Responder', async () => {
    const telefoneIrmaos = '+5521988889801'
    const aulaId = gerarId()
    await banco.db.insert(compromissos).values({
      id: aulaId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-12-28',
      horaInicio: '18:00',
      duracaoMin: 60,
      tipo: 'extra',
    })
    const idMaisAntigoExp = gerarId()
    const idMaisNovoEtapaNovo = gerarId()
    await banco.db.insert(oportunidades).values([
      {
        id: idMaisAntigoExp,
        espacoId: DEMO_IDS.espacoA,
        etapa: 'experimental_marcada',
        criancaNome: 'Pedro Irmao',
        responsavelNome: 'Mae Irmaos',
        compromissoId: aulaId,
        telefone: telefoneIrmaos,
        origem: 'WhatsApp',
        proximaAcao: null,
        proximaAcaoEm: null,
        criadoEm: new Date('2026-12-25T12:00:00.000Z'),
      },
      {
        id: idMaisNovoEtapaNovo,
        espacoId: DEMO_IDS.espacoA,
        etapa: 'novo',
        criancaNome: 'Sofia Irma',
        responsavelNome: 'Mae Irmaos',
        telefone: telefoneIrmaos,
        origem: 'WhatsApp',
        proximaAcao: 'marcar_experimental',
        proximaAcaoEm: '2026-12-26',
        criadoEm: new Date('2026-12-26T12:00:00.000Z'),
      },
    ])

    agoraAtual = new Date('2026-12-27T14:00:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.irmaos.msg', from: '5521988889801', timestamp: unix('2026-12-27T14:00:00.000Z') },
          ]),
        ])
      ).status,
    ).toBe(200)

    const [irmaoExp] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, idMaisAntigoExp))
    const [irmaoNovo] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, idMaisNovoEtapaNovo))
    expect(irmaoExp!.etapa).toBe('experimental_marcada')
    expect(irmaoExp!.proximaAcao).toBeNull()
    expect(irmaoNovo!.etapa).toBe('novo')
    expect(irmaoNovo!.proximaAcao).toBe('responder')
    expect(irmaoNovo!.proximaAcaoEm).toBe('2026-12-27')
  })

  it('integração COM.6 (item 6): políticas eventos_com6_leitura_restrita e eventos_vendas_leitura_restrita convivem (equipe vê 0, dono vê ambos)', async () => {
    // Gera evento de vendas via webhook ATD.2
    agoraAtual = new Date('2026-12-27T14:00:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.rls.convivencia', from: '5521988889901', timestamp: unix('2026-12-27T14:00:00.000Z'), nomePerfil: 'Lead Convivencia' },
          ]),
        ])
      ).status,
    ).toBe(200)

    // Grava os dois tipos de evento restritos do COM.6 no mesmo espaço
    await banco.db.insert(eventos).values([
      {
        espacoId: DEMO_IDS.espacoA,
        tipo: 'comunicacao.regras_alteradas',
        alvoTipo: 'espaco',
        alvoId: DEMO_IDS.espacoA,
        dados: {},
      },
      {
        espacoId: DEMO_IDS.espacoA,
        tipo: 'comunicacao.limite_excedido_urgente',
        alvoTipo: 'mensagem',
        alvoId: gerarId(),
        dados: {},
      },
    ])

    const filtroRestritos = sql`${eventos.tipo} like 'vendas.%' or ${eventos.tipo} in ('comunicacao.regras_alteradas', 'comunicacao.limite_excedido_urgente')`

    const visaoEquipe = await executarUsuario(CENARIO_DEMO.equipeA, (tx) =>
      tx.select({ tipo: eventos.tipo }).from(eventos).where(filtroRestritos),
    )
    expect(visaoEquipe).toEqual([])

    const visaoDono = await executarUsuario(CENARIO_DEMO.donoA, (tx) =>
      tx.select({ tipo: eventos.tipo }).from(eventos).where(filtroRestritos),
    )
    const tiposDono = visaoDono.map((e) => e.tipo)
    expect(tiposDono.some((t) => t.startsWith('vendas.'))).toBe(true)
    expect(tiposDono).toContain('comunicacao.regras_alteradas')
    expect(tiposDono).toContain('comunicacao.limite_excedido_urgente')
  })

  it('integração (item 7): duas mensagens do mesmo telefone com mais de 4h (contatos diferentes) descartam a repetição da mensagem mais antiga', async () => {
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const telefone = '5521988889902'
    const nomePerfil = 'Perfil Mais De 4h'

    // 1. Primeira mensagem às 10:00 falha ao inserir em oportunidades e vai para repetição.
    await banco.db.execute(sql`
      create or replace function privado.teste_falhar_ins_4h() returns trigger
      language plpgsql as $$ begin raise exception 'falha simulada 4h' using errcode = 'XX011'; end; $$
    `)
    await banco.db.execute(sql`
      create trigger teste_falha_ins_4h before insert on public.oportunidades
        for each row execute function privado.teste_falhar_ins_4h()
    `)
    try {
      agoraAtual = new Date('2026-12-26T10:00:00.000Z')
      expect(
        (
          await enviarWebhookMeta([
            mudancaMensagem(NUMERO_A, [
              { id: 'wamid.atd2.4h.1', from: telefone, timestamp: unix('2026-12-26T10:00:00.000Z'), nomePerfil },
            ]),
          ])
        ).status,
      ).toBe(200)
    } finally {
      await banco.db.execute(sql`drop trigger if exists teste_falha_ins_4h on public.oportunidades`)
      await banco.db.execute(sql`drop function if exists privado.teste_falhar_ins_4h()`)
    }

    // 2. Segunda mensagem 5 horas depois (15:00) cria um segundo contato_recebido e cria o interessado.
    agoraAtual = new Date('2026-12-26T15:00:00.000Z')
    expect(
      (
        await enviarWebhookMeta([
          mudancaMensagem(NUMERO_A, [
            { id: 'wamid.atd2.4h.2', from: telefone, timestamp: unix('2026-12-26T15:00:00.000Z'), nomePerfil },
          ]),
        ])
      ).status,
    ).toBe(200)

    const contatos = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${telefone}`)))
    expect(contatos).toHaveLength(2)

    const [op] = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, `+${telefone}`)))
    expect(op).toBeDefined()

    // 3. Dono apaga o interessado (ou encerra). Depois roda a repetição da mensagem das 10:00.
    expect((await pedir(`/api/interessados/${op!.id}/apagar`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)

    const rodada = await executarRodadaAgendadorNoBanco(banco.db, {
      gatilho: 'hora',
      agora: new Date('2026-12-26T15:10:00.000Z'),
      rotinas: [],
    })
    expect(rodada.feitas).toBeGreaterThanOrEqual(1)

    // A repetição das 10:00 deve ser descartada porque existe contato posterior (15:00) para o mesmo telefone.
    const opsDepois = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, `+${telefone}`)))
    expect(opsDepois).toHaveLength(0)
    expect(JSON.stringify(await banco.db.select().from(avisosRecebidos))).not.toContain(nomePerfil)
  })
})

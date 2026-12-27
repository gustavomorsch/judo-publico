import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { BLOCOS } from '../../pacotes/tipos.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import type { InteressadoDto, ListaInteressadosDto } from '../../lib/interessados.ts'
import { processarTarefaAgoraNoBanco } from '../../servidor/agendador.ts'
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
})

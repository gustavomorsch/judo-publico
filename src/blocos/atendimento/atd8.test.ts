import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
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
import {
  CABECALHO_ASSINATURA_META,
  conexoes,
  gerarChaveCifraConexaoBase64,
} from '../integracoes/index.ts'
import { avisosRecebidos, eventos, gerarId, tarefas } from '../nucleo/index.ts'
import { pessoas } from '../pessoas/index.ts'
import {
  marcarNaoInteressado,
  oportunidades,
  TIPOS_EVENTO_VENDAS,
} from '../vendas/index.ts'
import { contatosRecebidos } from './index.ts'

const CONTA_ID = '200000000000801'
const NUMERO_A = '100000000000801'
const NUMERO_B = '100000000000802'
const SEGREDO_APP = ['segredo', 'ficticio', 'atd8'].join('-')

let banco: BancoTeste
let env: Bindings
let app: ReturnType<typeof criarApp>
let agoraAtual: Date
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
    numeroExibicao: '+55 21 90000-0801',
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
        'CF-Connecting-IP': '198.51.100.88',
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
  }>,
) {
  const contacts = itens
    .filter((item) => item.nomePerfil !== undefined && item.nomePerfil !== null)
    .map((item) => ({ wa_id: item.from, profile: { name: item.nomePerfil } }))
  return {
    field: 'messages',
    value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '5521900000801', phone_number_id: numeroId },
      ...(contacts.length > 0 ? { contacts } : {}),
      messages: itens.map((item) => ({
        id: item.id,
        from: item.from,
        timestamp: item.timestamp,
        type: item.type ?? 'text',
        text: { body: 'Mensagem de teste' },
      })),
    },
  }
}

function juntarCookies(atuais: string, novos: string[]): string {
  const mapa = new Map<string, string>()
  for (const parte of atuais.split(';').map((s) => s.trim()).filter(Boolean)) {
    const idx = parte.indexOf('=')
    if (idx > 0) mapa.set(parte.slice(0, idx), parte.slice(idx + 1))
  }
  for (const cabecalho of novos) {
    const par = cabecalho.split(';', 1)[0]?.trim() ?? ''
    const idx = par.indexOf('=')
    if (idx > 0) mapa.set(par.slice(0, idx), par.slice(idx + 1))
  }
  return [...mapa.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

async function entrarComo(email: string, espacoId: string): Promise<string> {
  const reqPedir = await app.request(
    '/api/auth/pedir-codigo',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.89' },
      body: JSON.stringify({ email }),
    },
    env,
  )
  expect(reqPedir.status).toBe(200)
  await Promise.all(pendentes.splice(0))
  const codigo = codigos.get(email)
  expect(codigo).toBeDefined()

  const reqVerificar = await app.request(
    '/api/auth/verificar-codigo',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.89' },
      body: JSON.stringify({ email, codigo }),
    },
    env,
  )
  expect(reqVerificar.status).toBe(200)
  const cookie = await concluirSegundoFatorSeNecessarioHttp({
    app,
    env,
    banco,
    email,
    respostaVerificarCodigo: reqVerificar,
    ip: '198.51.100.89',
  })

  const reqEspaco = await app.request(
    '/api/espacos/ativo',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ espacoId }),
    },
    env,
  )
  expect(reqEspaco.status).toBe(200)
  return juntarCookies(cookie, reqEspaco.headers.getSetCookie())
}

async function pedir(
  caminho: string,
  opcoes: { metodo?: string; cookie: string; corpo?: unknown },
): Promise<Response> {
  return app.request(
    caminho,
    {
      method: opcoes.metodo ?? 'GET',
      headers: {
        Cookie: opcoes.cookie,
        ...(opcoes.corpo !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: opcoes.corpo !== undefined ? JSON.stringify(opcoes.corpo) : undefined,
    },
    env,
  )
}

beforeEach(async () => {
  banco = await prepararBanco()
  await semearEspacosDemo(banco.db)
  await banco.db.delete(oportunidades)
  await gravarConexaoWhatsapp(DEMO_IDS.espacoA, NUMERO_A)
  await gravarConexaoWhatsapp(DEMO_IDS.espacoB, NUMERO_B)
  codigos.clear()
  pendentes.length = 0
  agoraAtual = new Date('2026-12-28T13:00:00.000Z')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)

  env = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    RESEND_API_KEY: 're_' + 'x'.repeat(20),
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    WHATSAPP_APP_SEGREDO: SEGREDO_APP,
    CONEXOES_CHAVE_CIFRA: gerarChaveCifraConexaoBase64(),
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_WEBHOOK: { limit: async () => ({ success: true }) },
  }

  app = criarApp({
    agora: () => agoraAtual,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistema: (_env, espacoId, fn) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoSistemaSemEspaco: (_env, fn) =>
      comTransacaoSistemaSemEspacoNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
    processarTarefaAgora: (_env, alvo, opcoes) =>
      processarTarefaAgoraNoBanco(banco.db, alvo, { ...opcoes, agora: agoraAtual }),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1]
      if (corpo.to?.[0] && codigo) codigos.set(corpo.to[0], codigo)
      return new Response(JSON.stringify({ id: 'email_atd8' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      pendentes.push(promessa)
    },
  })
}, 120_000)

afterEach(async () => {
  vi.restoreAllMocks()
  await banco?.fechar()
})

describe('ATD.8: Não é interessado', () => {
  it('CA1 e CA2: marca tira da lista e das contagens, nova mensagem (com ou sem 9º dígito) entra em contatos_recebidos sem criar interessado e limpa nome do perfil do aviso (inclusive em repetição)', async () => {
    const cookieDono = await entrarComo(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    // 1. Contato desconhecido (fornecedor) chega pelo WhatsApp.
    const resp1 = await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.1', from: '5521988881100', timestamp: unix('2026-12-28T13:00:00.000Z'), nomePerfil: 'Fornecedor Uniformes' },
      ]),
    ])
    expect(resp1.status).toBe(200)

    const abertosAntes = (await (await pedir('/api/interessados?situacao=abertos', { cookie: cookieDono })).json()) as ListaInteressadosDto
    expect(abertosAntes.itens).toHaveLength(1)
    expect(abertosAntes.contagens).toEqual({ abertos: 1, encerrados: 0, naoInteressados: 0 })
    const op = abertosAntes.itens[0]!

    // 2. Dono marca como "Não é interessado".
    agoraAtual = new Date('2026-12-28T13:10:00.000Z')
    const respMarca = await pedir(`/api/interessados/${op.id}/nao-interessado`, { metodo: 'POST', cookie: cookieDono })
    expect(respMarca.status).toBe(200)
    const marcado = (await respMarca.json()) as InteressadoDto
    expect(marcado).toMatchObject({
      id: op.id,
      etapa: 'perdido',
      responsavelNome: null,
      responsavelNomeAConfirmar: false,
      proximaAcao: null,
      proximaAcaoEm: null,
      telefone: '+5521988881100',
      origem: 'WhatsApp',
      naoInteressadoEm: '2026-12-28T13:10:00.000Z',
    })

    // 3. Sai de "abertos" e de "encerrados" (listas e contagens), entra em "nao_interessados".
    const abertosDepois = (await (await pedir('/api/interessados?situacao=abertos', { cookie: cookieDono })).json()) as ListaInteressadosDto
    const encerradosDepois = (await (await pedir('/api/interessados?situacao=encerrados', { cookie: cookieDono })).json()) as ListaInteressadosDto
    const descartados = (await (await pedir('/api/interessados?situacao=nao_interessados', { cookie: cookieDono })).json()) as ListaInteressadosDto
    expect(abertosDepois.itens).toHaveLength(0)
    expect(encerradosDepois.itens).toHaveLength(0)
    expect(descartados.itens.map((i) => i.id)).toEqual([op.id])
    expect(descartados.contagens).toEqual({ abertos: 0, encerrados: 0, naoInteressados: 1 })

    // Evento próprio (diferente de vendas.perdido), só com IDs.
    const evs = await banco.db
      .select()
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.alvoId, op.id)))
    expect(evs.map((e) => e.tipo)).toContain(TIPOS_EVENTO_VENDAS.naoInteressado)
    expect(evs.map((e) => e.tipo)).not.toContain(TIPOS_EVENTO_VENDAS.perdido)

    // 4. Nova mensagem do mesmo número (SEM nono dígito, fora das 4h) grava em contatos_recebidos e NÃO cria interessado.
    agoraAtual = new Date('2026-12-28T18:30:00.000Z')
    const resp2 = await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.2', from: '552188881100', timestamp: unix('2026-12-28T18:30:00.000Z'), nomePerfil: 'Fornecedor Novo Nome' },
      ]),
    ])
    expect(resp2.status).toBe(200)

    const contatos = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, '+5521988881100')))
    expect(contatos).toHaveLength(2)

    const opsBanco = await banco.db
      .select()
      .from(oportunidades)
      .where(eq(oportunidades.espacoId, DEMO_IDS.espacoA))
    expect(opsBanco).toHaveLength(1)
    expect(opsBanco[0]!.responsavelNome).toBeNull()
    expect(opsBanco[0]!.naoInteressadoEm).not.toBeNull()

    // Nome do perfil saiu do corpo de privado.avisos_recebidos.
    const avisos = await banco.db.select().from(avisosRecebidos).where(eq(avisosRecebidos.espacoId, DEMO_IDS.espacoA))
    expect(JSON.stringify(avisos)).not.toContain('Fornecedor Novo Nome')
    expect(JSON.stringify(avisos)).not.toContain('Fornecedor Uniformes')

    // 5. Nova mensagem COM nono dígito passando pela tarefa de repetição (savepoint falhou antes, depois agendador roda):
    // continua sem criar interessado e limpa o nome do perfil de privado.avisos_recebidos.
    agoraAtual = new Date('2026-12-29T00:00:00.000Z')
    const avisoRetryId = gerarId()
    const contatoRetryId = contatos[1]!.id
    await banco.db.insert(avisosRecebidos).values({
      id: avisoRetryId,
      espacoId: DEMO_IDS.espacoA,
      origem: 'whatsapp',
      idExterno: 'atd8-retry-limpeza-perfil',
      corpo: {
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: NUMERO_A },
                  contacts: [{ wa_id: '5521988881100', profile: { name: 'Perfil Retido Na Repeticao' } }],
                  messages: [{ id: 'wamid.atd8.retry', from: '5521988881100', timestamp: unix('2026-12-28T18:30:00.000Z'), type: 'text' }],
                },
              },
            ],
          },
        ],
      },
    })
    await banco.db.insert(tarefas).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      tipo: 'atendimento.garantir_interessado_whatsapp',
      chaveIdempotencia: 'atd8:retry:limpeza',
      dados: {
        contatoId: contatoRetryId,
        avisoId: avisoRetryId,
        escritaEm: '2026-12-28T18:30:00.000Z',
        recebidaEm: '2026-12-28T18:30:00.000Z',
      },
      proximaTentativaEm: new Date('2026-12-28T18:30:00.000Z'),
    })
    await executarRodadaAgendadorNoBanco(banco.db, { gatilho: 'hora', agora: agoraAtual })

    const [avisoDepoisRetry] = await banco.db
      .select()
      .from(avisosRecebidos)
      .where(eq(avisosRecebidos.id, avisoRetryId))
    expect(JSON.stringify(avisoDepoisRetry?.corpo)).not.toContain('Perfil Retido Na Repeticao')
    expect(await banco.db.select().from(oportunidades).where(eq(oportunidades.espacoId, DEMO_IDS.espacoA))).toHaveLength(1)
  })

  it('CA3: "Voltar para a lista" reabre em novo com Responder para hoje e nova mensagem volta a ser tratada normalmente; "perdido" comum continua recriando', async () => {
    const cookieDono = await entrarComo(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.ca3.1', from: '5521988882200', timestamp: unix('2026-12-28T13:00:00.000Z'), nomePerfil: 'Joana Engano' },
      ]),
    ])
    const [op] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988882200'))
    expect((await pedir(`/api/interessados/${op!.id}/nao-interessado`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)

    // Volta para a lista no dia seguinte (fuso America/Sao_Paulo).
    agoraAtual = new Date('2026-12-29T14:00:00.000Z')
    const respVoltar = await pedir(`/api/interessados/${op!.id}/voltar`, { metodo: 'POST', cookie: cookieDono })
    expect(respVoltar.status).toBe(200)
    const voltado = (await respVoltar.json()) as InteressadoDto
    expect(voltado).toMatchObject({
      id: op!.id,
      etapa: 'novo',
      naoInteressadoEm: null,
      proximaAcao: 'responder',
      proximaAcaoEm: '2026-12-29',
    })

    // Nova mensagem preenche o nome do perfil (já que tinha sido limpo) e mantém aberto normalmente.
    agoraAtual = new Date('2026-12-29T14:05:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.ca3.2', from: '5521988882200', timestamp: unix('2026-12-29T14:05:00.000Z'), nomePerfil: 'Joana Voltou' },
      ]),
    ])
    const [reaberto] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, op!.id))
    expect(reaberto).toMatchObject({
      etapa: 'novo',
      responsavelNome: 'Joana Voltou',
      responsavelNomeAConfirmar: true,
      naoInteressadoEm: null,
    })

    // Se depois virar "perdido" comum (sem marca), nova mensagem cria um novo interessado normalmente.
    expect((await pedir(`/api/interessados/${op!.id}/perder`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)
    agoraAtual = new Date('2026-12-29T19:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.ca3.3', from: '5521988882200', timestamp: unix('2026-12-29T19:00:00.000Z'), nomePerfil: 'Joana De Novo' },
      ]),
    ])
    const opsTelefone = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, '+5521988882200')))
    expect(opsTelefone).toHaveLength(2)
    expect(opsTelefone.filter((o) => o.etapa === 'novo')).toHaveLength(1)
  })

  it('CA4 e isolamento com 4 usuários: outro espaço não é afetado pelo mesmo telefone e membro dos dois espaços ativo em B não acessa A', async () => {
    const cookieDonoA = await entrarComo(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieDonoB = await entrarComo(DEMO_EMAILS.donoB, DEMO_IDS.espacoB)
    const cookieMembroEmB = await entrarComo(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoB)

    // Mesmo número escreve na escola A e é marcado como "Não é interessado".
    const telCompartilhado = '5521988883300'
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.ca4.a1', from: telCompartilhado, timestamp: unix('2026-12-28T13:00:00.000Z'), nomePerfil: 'Comercial' },
      ]),
    ])
    const [opA] = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, `+${telCompartilhado}`)))
    expect((await pedir(`/api/interessados/${opA!.id}/nao-interessado`, { metodo: 'POST', cookie: cookieDonoA })).status).toBe(200)

    // Dono B e membro dos dois espaços (ativo em B) não conseguem marcar nem desfazer o registro de A (404).
    expect((await pedir(`/api/interessados/${opA!.id}/voltar`, { metodo: 'POST', cookie: cookieDonoB })).status).toBe(404)
    expect((await pedir(`/api/interessados/${opA!.id}/voltar`, { metodo: 'POST', cookie: cookieMembroEmB })).status).toBe(404)
    expect((await pedir(`/api/interessados/${opA!.id}/nao-interessado`, { metodo: 'POST', cookie: cookieMembroEmB })).status).toBe(404)

    // Mesmo número escreve na escola B: não é afetado pela marca de A e cria interessado em B!
    agoraAtual = new Date('2026-12-28T13:15:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_B, [
        { id: 'wamid.atd8.ca4.b1', from: telCompartilhado, timestamp: unix('2026-12-28T13:15:00.000Z'), nomePerfil: 'Comercial Em B' },
      ]),
    ])
    const abertosB = (await (await pedir('/api/interessados?situacao=abertos', { cookie: cookieDonoB })).json()) as ListaInteressadosDto
    expect(abertosB.itens).toHaveLength(1)
    expect(abertosB.itens[0]!.telefone).toBe(`+${telCompartilhado}`)

    // Escola A continua bloqueada.
    agoraAtual = new Date('2026-12-28T18:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.ca4.a2', from: telCompartilhado, timestamp: unix('2026-12-28T18:00:00.000Z'), nomePerfil: 'Bloqueado Em A' },
      ]),
    ])
    const abertosA = (await (await pedir('/api/interessados?situacao=abertos', { cookie: cookieDonoA })).json()) as ListaInteressadosDto
    expect(abertosA.itens).toHaveLength(0)
  })

  it('CA5: interessado aberto à mão depois da marca encerra o bloqueio (mesmo após perder depois), e pessoa cadastrada é reconhecida antes da marca', async () => {
    const cookieDono = await entrarComo(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    // Parte 1: interessado aberto à mão depois da marca encerra o bloqueio.
    const telManual = '5521988884401'
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.ca5.1', from: telManual, timestamp: unix('2026-12-28T13:00:00.000Z'), nomePerfil: 'Primeiro' },
      ]),
    ])
    const [opMarcado] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telManual}`))
    agoraAtual = new Date('2026-12-28T13:05:00.000Z')
    expect((await pedir(`/api/interessados/${opMarcado!.id}/nao-interessado`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)

    // Dono cria interessado à mão (usando o relógio da aplicação, para conferir ordem de criado_em).
    agoraAtual = new Date('2026-12-28T13:10:00.000Z')
    const respManual = await pedir('/api/interessados', {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: {
        responsavelNome: 'Carlos Manual',
        telefone: `+${telManual}`,
        criancaNome: 'Davi',
        criancaIdade: 8,
        origem: 'Indicação',
      },
    })
    expect(respManual.status).toBe(201)
    const opManual = (await respManual.json()) as InteressadoDto

    // Mesmo depois de o manual ser encerrado como perdido comum, o registro mais recente não tem a marca: bloqueio acabou.
    agoraAtual = new Date('2026-12-28T13:15:00.000Z')
    expect((await pedir(`/api/interessados/${opManual.id}/perder`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)

    agoraAtual = new Date('2026-12-28T18:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.ca5.2', from: telManual, timestamp: unix('2026-12-28T18:00:00.000Z'), nomePerfil: 'Carlos Voltou' },
      ]),
    ])
    const abertos = (await (await pedir('/api/interessados?situacao=abertos', { cookie: cookieDono })).json()) as ListaInteressadosDto
    expect(abertos.itens).toHaveLength(1)
    expect(abertos.itens[0]!.telefone).toBe(`+${telManual}`)
    expect(abertos.itens[0]!.responsavelNome).toBe('Carlos Voltou')

    // Parte 2: pessoa cadastrada com o telefone marcado é reconhecida antes de chegar à marca (não cria interessado e vira cadastro).
    const telPessoa = '5521988884402'
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.ca5.p1', from: telPessoa, timestamp: unix('2026-12-28T18:10:00.000Z'), nomePerfil: 'Futuro Cadastro' },
      ]),
    ])
    const [opPessoa] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telPessoa}`))
    expect((await pedir(`/api/interessados/${opPessoa!.id}/nao-interessado`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)

    const novaPessoaId = gerarId()
    await banco.db.insert(pessoas).values({
      id: novaPessoaId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Mãe Cadastrada Depois',
      telefone: `+${telPessoa}`,
    })
    agoraAtual = new Date('2026-12-29T00:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.ca5.p2', from: telPessoa, timestamp: unix('2026-12-29T00:00:00.000Z'), nomePerfil: 'Mãe Cadastrada' },
      ]),
    ])
    const contatosPessoa = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${telPessoa}`)))
    expect(contatosPessoa.some((c) => c.pessoaId === novaPessoaId && c.tipoReconhecido === 'cadastro')).toBe(true)
  })

  it('CA6 e app_sistema: equipe recebe 403 ao marcar e ao desfazer, não vê eventos vendas.*, e app_sistema segue sem acesso direto a oportunidades', async () => {
    const cookieDono = await entrarComo(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipe = await entrarComo(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.ca6.1', from: '5521988885500', timestamp: unix('2026-12-28T13:00:00.000Z'), nomePerfil: 'Propaganda' },
      ]),
    ])
    const [op] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, '+5521988885500'))

    expect((await pedir(`/api/interessados/${op!.id}/nao-interessado`, { metodo: 'POST', cookie: cookieEquipe })).status).toBe(403)
    expect((await pedir(`/api/interessados/${op!.id}/voltar`, { metodo: 'POST', cookie: cookieEquipe })).status).toBe(403)

    // Dono marca e desfaz; equipe não vê os eventos de vendas.* pela política restritiva da 0160.
    expect((await pedir(`/api/interessados/${op!.id}/nao-interessado`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)
    expect((await pedir(`/api/interessados/${op!.id}/voltar`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)

    const eventosEquipe = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx
        .select({ tipo: eventos.tipo })
        .from(eventos)
        .where(eq(eventos.alvoId, op!.id)),
    )
    expect(eventosEquipe).toEqual([])

    // app_sistema continua sem privilégio direto em public.oportunidades e função nova mantém SECURITY DEFINER + search_path vazio + grant só para app_sistema.
    const privsTabela = await banco.db.execute<{ sel: boolean; ins: boolean; upd: boolean; del: boolean }>(sql`
      select
        pg_catalog.has_table_privilege('app_sistema', 'public.oportunidades', 'SELECT') as sel,
        pg_catalog.has_table_privilege('app_sistema', 'public.oportunidades', 'INSERT') as ins,
        pg_catalog.has_table_privilege('app_sistema', 'public.oportunidades', 'UPDATE') as upd,
        pg_catalog.has_table_privilege('app_sistema', 'public.oportunidades', 'DELETE') as del
    `)
    expect(privsTabela.rows[0]).toEqual({ sel: false, ins: false, upd: false, del: false })

    const metaFuncao = await banco.db.execute<{ secdef: boolean; proconfig: string[] | null }>(sql`
      select p.prosecdef as secdef, p.proconfig
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado' and p.proname = 'garantir_interessado_whatsapp_sistema'
    `)
    expect(metaFuncao.rows[0]?.secdef).toBe(true)
    expect(metaFuncao.rows[0]?.proconfig).toContain('search_path=""')

    const privsFuncao = await banco.db.execute<{ papel: string; pode: boolean }>(sql`
      select p.papel,
        pg_catalog.has_function_privilege(
          p.papel,
          'privado.garantir_interessado_whatsapp_sistema(uuid, text, text, timestamptz, timestamptz)',
          'EXECUTE'
        ) as pode
      from (values ('app_auth'), ('app_publico'), ('app_sistema'), ('app_usuario')) as p(papel)
      order by p.papel
    `)
    expect(privsFuncao.rows).toEqual([
      { papel: 'app_auth', pode: false },
      { papel: 'app_publico', pode: false },
      { papel: 'app_sistema', pode: true },
      { papel: 'app_usuario', pode: false },
    ])

    let erroSistema: unknown
    try {
      await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) => tx.select().from(oportunidades))
    } catch (erro) {
      erroSistema = erro
    }
    expect(extrairCodigoErroBanco(erroSistema)).toBe('42501')
  })

  it('CA7 (LGPD): exportação do titular inclui naoInteressadoEm e exclusão (titular ou direta) apaga a marca e o registro', async () => {
    const cookieDono = await entrarComo(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const executar = <T>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    // Caso A: titular em public.pessoas com mesmo telefone (sem o 9º dígito).
    const telComNove = '5521988886601'
    const telSemNove = '+552188886601'
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.lgpd.1', from: telComNove, timestamp: unix('2026-12-28T13:00:00.000Z'), nomePerfil: 'Titular Descartado' },
      ]),
    ])
    const [opTitular] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telComNove}`))
    agoraAtual = new Date('2026-12-28T13:10:00.000Z')
    expect((await pedir(`/api/interessados/${opTitular!.id}/nao-interessado`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)

    const pessoaId = gerarId()
    await banco.db.insert(pessoas).values({
      id: pessoaId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Titular LGPD ATD8',
      telefone: telSemNove,
    })

    const previa = await executar(CENARIO_DEMO.donoA, (tx) => previaTitular(tx, CENARIO_DEMO.donoA, pessoaId))
    expect(previa.contagens.oportunidades).toBe(1)

    const exportacao = await executar(CENARIO_DEMO.donoA, (tx) =>
      exportarTitular(tx, CENARIO_DEMO.donoA, pessoaId, ['nucleo', 'pessoas']),
    )
    const opsExportadas = (exportacao.blocos.vendas?.oportunidades ?? []) as Array<Record<string, unknown>>
    expect(opsExportadas).toHaveLength(1)
    expect(opsExportadas[0]!.id).toBe(opTitular!.id)
    expect(opsExportadas[0]!.naoInteressadoEm).toBeTruthy()

    await executar(CENARIO_DEMO.donoA, (tx) => apagarTitular(tx, CENARIO_DEMO.donoA, pessoaId, 'Titular LGPD ATD8'))
    expect(await banco.db.select().from(oportunidades).where(eq(oportunidades.id, opTitular!.id))).toEqual([])

    // Caso B: contato sem cadastro apagado por "Apagar dados" remove a marca; nova mensagem volta à lista.
    const telDireto = '5521988886602'
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.lgpd.2', from: telDireto, timestamp: unix('2026-12-28T13:20:00.000Z'), nomePerfil: 'Sem Cadastro' },
      ]),
    ])
    const [opDireto] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telDireto}`))
    expect((await pedir(`/api/interessados/${opDireto!.id}/nao-interessado`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)
    expect((await pedir(`/api/interessados/${opDireto!.id}/apagar`, { metodo: 'POST', cookie: cookieDono })).status).toBe(200)
    expect(await banco.db.select().from(oportunidades).where(eq(oportunidades.id, opDireto!.id))).toEqual([])

    // Como foi apagado, se escrever de novo volta para a lista.
    agoraAtual = new Date('2026-12-28T19:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.lgpd.3', from: telDireto, timestamp: unix('2026-12-28T19:00:00.000Z'), nomePerfil: 'Voltou Apos Apagar' },
      ]),
    ])
    const [recriado] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${telDireto}`))
    expect(recriado).toMatchObject({ etapa: 'novo', naoInteressadoEm: null, responsavelNome: 'Voltou Apos Apagar' })
  })

  it('mensagem chegando durante a marcação (intercalações serializadas pela trava 4101 no PGlite)', async () => {
    const executar = <T>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    // Ordem 1: mensagem chega logo antes da marcação -> marcação apaga o nome novo e bloqueia a próxima mensagem.
    const tel1 = '5521988887701'
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.corr.1a', from: tel1, timestamp: unix('2026-12-28T13:00:00.000Z'), nomePerfil: null },
      ]),
    ])
    const [op1] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${tel1}`))
    await Promise.all([
      enviarWebhookMeta([
        mudancaMensagem(NUMERO_A, [
          { id: 'wamid.atd8.corr.1b', from: tel1, timestamp: unix('2026-12-28T13:01:00.000Z'), nomePerfil: 'Nome Na Corrida' },
        ]),
      ]),
      marcarNaoInteressado(executar, CENARIO_DEMO.donoA, op1!.id, new Date('2026-12-28T13:02:00.000Z')),
    ])
    const [op1Depois] = await banco.db.select().from(oportunidades).where(eq(oportunidades.id, op1!.id))
    expect(op1Depois).toMatchObject({ etapa: 'perdido', responsavelNome: null, responsavelNomeAConfirmar: false })
    expect(op1Depois!.naoInteressadoEm).not.toBeNull()

    // Ordem 2: marcação termina antes da mensagem -> mensagem não recria e limpa perfil do aviso.
    const tel2 = '5521988887702'
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.corr.2a', from: tel2, timestamp: unix('2026-12-28T13:00:00.000Z'), nomePerfil: 'Inicial' },
      ]),
    ])
    const [op2] = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${tel2}`))
    await Promise.all([
      marcarNaoInteressado(executar, CENARIO_DEMO.donoA, op2!.id, new Date('2026-12-28T13:01:00.000Z')),
      enviarWebhookMeta([
        mudancaMensagem(NUMERO_A, [
          { id: 'wamid.atd8.corr.2b', from: tel2, timestamp: unix('2026-12-28T13:02:00.000Z'), nomePerfil: 'Nome Durante Marca' },
        ]),
      ]),
    ])
    const opsTel2 = await banco.db.select().from(oportunidades).where(eq(oportunidades.telefone, `+${tel2}`))
    expect(opsTel2).toHaveLength(1)
    expect(opsTel2[0]!.naoInteressadoEm).not.toBeNull()
    expect(opsTel2[0]!.responsavelNome).toBeNull()
  })
})

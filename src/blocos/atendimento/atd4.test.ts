import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { executarEncaixesHoje } from '../../encaixes/index.ts'
import { INDICADORES_PRODUCAO } from '../../indicadores/index.ts'
import type { RespostaHoje } from '../../lib/hoje.ts'
import type { RespostaIndicadoresDto } from '../../lib/indicadores.ts'
import {
  formatarTempoEspera,
  type RespostaListaPendentesDto,
  type RespostaResolverPendenteDto,
} from '../../lib/pendentes.ts'
import {
  criarEncaixeHojePendentes,
  FONTES_PENDENTES_PRODUCAO,
  montarFontesPendentes,
  type FontePendentes,
} from '../../pendentes/index.ts'
import {
  criarFontePendentesComFalhaSql,
  criarFontePendentesExemplo,
} from '../../pendentes/teste.ts'
import { processarTarefaAgoraNoBanco } from '../../servidor/agendador.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import { assinarCorpoHmacSha256 } from '../../servidor/hmac.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  comTransacaoSistemaSemEspacoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { CABECALHO_ASSINATURA_META, conexoes } from '../integracoes/index.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import { criarInteressado, marcarNaoInteressado, oportunidades, voltarInteressado } from '../vendas/index.ts'
import {
  contatosRecebidos,
  FONTE_PENDENTES_ATENDIMENTO,
  TIPOS_EVENTO_ATENDIMENTO,
} from './index.ts'

const CONTA_ID = '200000000000404'
const NUMERO_A = '100000000000404'
const NUMERO_B = '100000000000405'
const SEGREDO_APP = ['segredo', 'ficticio', 'atd4'].join('-')

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }

const unix = (iso: string) => String(Math.floor(new Date(iso).getTime() / 1000))

describe('ATD.4: Pendentes, resolução manual, Hoje, fontes plugáveis e indicador 24h', () => {
  let banco: BancoTeste
  let env: Bindings
  let app: ReturnType<typeof criarApp>
  let agoraAtual: Date
  const tarefasSegundoPlano: Promise<unknown>[] = []
  const codigos = new Map<string, string>()

  function criarAppTeste(fontesPendentes?: readonly FontePendentes[]) {
    return criarApp({
      agora: () => agoraAtual,
      fontesPendentes,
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
      processarTarefaAgora: (_env, alvo, opcoes) => processarTarefaAgoraNoBanco(banco.db, alvo, opcoes),
      fetchEmail: async (_url, init) => {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
        const match = corpo.text?.match(/\b(\d{6})\b/)
        if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0].toLowerCase(), match[1])
        return new Response(JSON.stringify({ id: 'email_atd4' }), { status: 200 })
      },
      agendarSegundoPlano: (promessa) => {
        tarefasSegundoPlano.push(promessa)
      },
    })
  }

  async function gravarConexaoWhatsapp(espacoId: string, numeroExternoId: string) {
    await banco.db.insert(conexoes).values({
      id: gerarId(),
      espacoId,
      tipo: 'whatsapp',
      provedor: 'meta',
      credencialCifrada: `v1:${'A'.repeat(16)}:${'B'.repeat(40)}`,
      contaExternaId: CONTA_ID,
      numeroExternoId,
      numeroExibicao: '+55 21 90000-0404',
    })
  }

  async function enviarWebhookMeta(mudancas: unknown[], appAlvo = app): Promise<Response> {
    const corpo = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ id: CONTA_ID, changes: mudancas }],
    })
    const assinatura = await assinarCorpoHmacSha256(SEGREDO_APP, new TextEncoder().encode(corpo))
    const resposta = await appAlvo.request(
      '/webhooks/whatsapp',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.94',
          [CABECALHO_ASSINATURA_META]: assinatura,
        },
        body: corpo,
      },
      env,
    )
    await Promise.all(tarefasSegundoPlano.splice(0))
    return resposta
  }

  function mudancaMensagem(
    numeroId: string,
    itens: Array<{ id: string; from: string; timestamp: string }>,
  ) {
    return {
      field: 'messages',
      value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: '5521900000404', phone_number_id: numeroId },
        contacts: itens.map((item) => ({ wa_id: item.from, profile: { name: 'Perfil Teste' } })),
        messages: itens.map((item) => ({
          id: item.id,
          from: item.from,
          timestamp: item.timestamp,
          type: 'text',
          text: { body: 'Texto sigiloso nunca salvo' },
        })),
      },
    }
  }

  function mudancaEco(
    numeroId: string,
    itens: Array<{ id: string; to: string; timestamp: string }>,
  ) {
    return {
      field: 'smb_message_echoes',
      value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: '5521900000404', phone_number_id: numeroId },
        message_echoes: itens.map((item) => ({
          id: item.id,
          from: '5521900000404',
          to: item.to,
          timestamp: item.timestamp,
          type: 'text',
          text: { body: 'Resposta do celular' },
        })),
      },
    }
  }

  async function pedir(
    caminho: string,
    opcoes: { metodo?: string; cookie?: string; corpo?: unknown; appAlvo?: ReturnType<typeof criarApp> } = {},
  ) {
    const alvo = opcoes.appAlvo ?? app
    return alvo.request(
      caminho,
      {
        method: opcoes.metodo ?? 'GET',
        headers: {
          'CF-Connecting-IP': '198.51.100.95',
          ...(opcoes.cookie ? { Cookie: opcoes.cookie } : {}),
          ...(opcoes.corpo === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: opcoes.corpo === undefined ? undefined : JSON.stringify(opcoes.corpo),
      },
      env,
    )
  }

  async function autenticar(email: string, espacoId?: string, appAlvo = app): Promise<string> {
    await pedir('/api/auth/pedir-codigo', { metodo: 'POST', corpo: { email }, appAlvo })
    await Promise.all(tarefasSegundoPlano.splice(0))
    const resposta = await pedir('/api/auth/verificar-codigo', {
      metodo: 'POST',
      corpo: { email, codigo: codigos.get(email.toLowerCase()) },
      appAlvo,
    })
    expect(resposta.status).toBe(200)
    const cookieSessao = await concluirSegundoFatorSeNecessarioHttp({
      app: appAlvo,
      env,
      banco,
      email,
      respostaVerificarCodigo: resposta,
      ip: '198.51.100.95',
    })
    const partes = [cookieSessao]
    if (espacoId) partes.push(`espaco_ativo=${espacoId}`)
    return partes.join('; ')
  }

  async function limparContatosEspacos() {
    await banco.db.delete(contatosRecebidos)
  }

  beforeEach(async () => {
    agoraAtual = new Date('2026-12-28T15:00:00.000Z')
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await gravarConexaoWhatsapp(DEMO_IDS.espacoA, NUMERO_A)
    await gravarConexaoWhatsapp(DEMO_IDS.espacoB, NUMERO_B)
    env = {
      AMBIENTE: 'teste',
      BETTER_AUTH_SECRET: 'segredo-atd4-'.padEnd(40, '0'),
      RESEND_API_KEY: 're_teste_atd4',
      EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
      LIMITE_SAUDE: { limit: async () => ({ success: true }) },
      LIMITE_WEBHOOK: { limit: async () => ({ success: true }) },
      WHATSAPP_APP_SEGREDO: SEGREDO_APP,
    }
    app = criarAppTeste()
  })

  afterEach(async () => {
    codigos.clear()
    tarefasSegundoPlano.splice(0)
    await banco.fechar()
  })

  it('CA1 e CA2: contato sem resposta aparece com "há 25 min" e link wa.me, e some sozinho após eco do celular', async () => {
    await limparContatosEspacos()
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    // Carla (responsável de Ana Souza) escreve às 14:35 UTC.
    agoraAtual = new Date('2026-12-28T14:35:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.ca1.1', from: '5521999990020', timestamp: unix('2026-12-28T14:35:00.000Z') },
      ]),
    ])

    // 25 minutos depois (15:00 UTC), dono abre Pendentes.
    agoraAtual = new Date('2026-12-28T15:00:00.000Z')
    const resLista = await pedir('/api/pendentes', { cookie: cookieDono })
    expect(resLista.status).toBe(200)
    const lista = (await resLista.json()) as RespostaListaPendentesDto
    expect(lista.total).toBe(1)
    expect(lista.fontesComFalha).toEqual([])
    expect(lista.podeResolver).toBe(true)
    expect(lista.itens).toHaveLength(1)
    const item = lista.itens[0]!
    expect(item.fonte).toBe('atendimento')
    expect(item.titulo).toBe('Carla Souza')
    expect(item.tipo).toBe('Responsável de Ana Souza e Bento Souza')
    expect(item.linkConversa).toBe('https://wa.me/5521999990020')
    expect(formatarTempoEspera(item.esperandoDesde, lista.agora)).toBe('há 25 min')

    // CA2: dono responde pelo celular às 15:05 UTC (eco smb_message_echoes) -> some de Pendentes sozinho.
    agoraAtual = new Date('2026-12-28T15:05:00.000Z')
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [
        { id: 'wamid.ca2.eco1', to: '5521999990020', timestamp: unix('2026-12-28T15:05:00.000Z') },
      ]),
    ])

    const resDepoisEco = await pedir('/api/pendentes', { cookie: cookieDono })
    expect(resDepoisEco.status).toBe(200)
    const depoisEco = (await resDepoisEco.json()) as RespostaListaPendentesDto
    expect(depoisEco.total).toBe(0)
    expect(depoisEco.itens).toEqual([])
  })

  it('CA3, clique repetido, funil intacto, trava 4101 e evento sem dados pessoais: "Resolvido" grava autor, não muda situacao nem oportunidades', async () => {
    await limparContatosEspacos()
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    // Número desconhecido escreve -> cria contato pendente e interessado no funil (ATD.2).
    const telefoneTeste = '5521988881001'
    agoraAtual = new Date('2026-12-28T14:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.ca3.1', from: telefoneTeste, timestamp: unix('2026-12-28T14:00:00.000Z') },
      ]),
    ])

    const [oportunidadeAntes] = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, `+${telefoneTeste}`)))
    expect(oportunidadeAntes).toBeDefined()
    expect(oportunidadeAntes!.etapa).toBe('novo')
    expect(oportunidadeAntes!.proximaAcao).toBe('responder')

    agoraAtual = new Date('2026-12-28T14:30:00.000Z')
    const listaAntes = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(listaAntes.total).toBe(1)
    const item = listaAntes.itens[0]!
    expect(item.titulo).toBe('(21) 98888-1001')
    expect(item.tipo).toBe('Desconhecido')

    // Verifica que a trava por telefone (semente 4101) é adquirida na transação de resolução.
    let travaAdquirida = false
    await comTransacaoNoBanco(banco.db, DONO_A, async (tx) => {
      const resResolver = await FONTE_PENDENTES_ATENDIMENTO.resolver(
        {
          espacoId: DEMO_IDS.espacoA,
          usuarioId: DEMO_IDS.donoA,
          papel: 'dono',
          fuso: 'America/Sao_Paulo',
          dataHoje: '2026-12-28',
          agora: agoraAtual,
          blocosLigados: ['nucleo', 'pessoas'],
          t: () => 'aluno',
          tx: tx as unknown as TransacaoNodePg,
        },
        { itemId: item.id, vistoAte: new Date(item.vistoAte) },
      )
      expect(resResolver).toEqual({ ok: true, jaResolvido: false })

      const locks = await tx.execute<{ total: number }>(sql`
        select count(*)::int as total
        from pg_catalog.pg_locks
        where locktype = 'advisory'
          and pid = pg_catalog.pg_backend_pid()
          and granted = true
      `)
      travaAdquirida = Number(locks.rows[0]?.total ?? 0) > 0
    })
    expect(travaAdquirida).toBe(true)

    // Contato continua com situacao = 'pendente', mas resolvido_por, resolvido_em e resolvido_ate preenchidos.
    const [linhaBanco] = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, item.id))
    expect(linhaBanco?.situacao).toBe('pendente')
    expect(linhaBanco?.respondidoHumanoEm).toBeNull()
    expect(linhaBanco?.resolvidoPor).toBe(DEMO_IDS.donoA)
    expect(linhaBanco?.resolvidoEm?.toISOString()).toBe('2026-12-28T14:30:00.000Z')
    expect(linhaBanco?.resolvidoAte?.toISOString()).toBe('2026-12-28T14:00:00.000Z')

    // Funil de interessados não mudou.
    const [oportunidadeDepois] = await banco.db
      .select()
      .from(oportunidades)
      .where(eq(oportunidades.id, oportunidadeAntes!.id))
    expect(oportunidadeDepois?.etapa).toBe('novo')
    expect(oportunidadeDepois?.proximaAcao).toBe('responder')

    // Sumiu da lista.
    const listaDepois = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(listaDepois.total).toBe(0)
    expect(listaDepois.itens).toEqual([])

    // Evento próprio só com IDs (sem telefone nem nome).
    const eventosResolvido = await banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, TIPOS_EVENTO_ATENDIMENTO.contatoResolvido),
        ),
      )
    expect(eventosResolvido).toHaveLength(1)
    expect(eventosResolvido[0]!.alvoId).toBe(item.id)
    const textoDados = JSON.stringify(eventosResolvido[0]!.dados)
    expect(textoDados).not.toContain(telefoneTeste)
    expect(textoDados).not.toContain('Perfil Teste')

    // Clique repetido via HTTP: idempotente e não grava outro evento.
    const resRepetido = await pedir(`/api/pendentes/atendimento/${item.id}/resolver`, {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: { vistoAte: item.vistoAte },
    })
    expect(resRepetido.status).toBe(200)
    const corpoRepetido = (await resRepetido.json()) as RespostaResolverPendenteDto
    expect(corpoRepetido).toEqual({ resolvido: true, jaResolvido: true })

    const eventosAposRepetido = await banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, TIPOS_EVENTO_ATENDIMENTO.contatoResolvido),
        ),
      )
    expect(eventosAposRepetido).toHaveLength(1)
  })

  it('nova mensagem depois de "Resolvido" (dentro e fora das 4h) volta sozinha para a lista e conta espera da nova mensagem', async () => {
    await limparContatosEspacos()
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const telefone = '5521988881002'

    // 1) Chega mensagem às 10:00 e dono resolve às 10:15.
    agoraAtual = new Date('2026-12-28T10:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.reabrir.1', from: telefone, timestamp: unix('2026-12-28T10:00:00.000Z') },
      ]),
    ])
    agoraAtual = new Date('2026-12-28T10:15:00.000Z')
    const l1 = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(l1.total).toBe(1)
    const r1 = await pedir(`/api/pendentes/atendimento/${l1.itens[0]!.id}/resolver`, {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: { vistoAte: l1.itens[0]!.vistoAte },
    })
    expect(r1.status).toBe(200)

    // 2) Pessoa escreve de novo às 11:00 (dentro das 4h -> mesmo contato): volta para a lista com espera desde 11:00!
    agoraAtual = new Date('2026-12-28T11:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.reabrir.2', from: telefone, timestamp: unix('2026-12-28T11:00:00.000Z') },
      ]),
    ])

    agoraAtual = new Date('2026-12-28T11:25:00.000Z')
    const l2 = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(l2.total).toBe(1)
    expect(l2.itens[0]!.esperandoDesde).toBe('2026-12-28T11:00:00.000Z')
    expect(formatarTempoEspera(l2.itens[0]!.esperandoDesde, l2.agora)).toBe('há 25 min')

    // Resolve novamente às 11:30.
    agoraAtual = new Date('2026-12-28T11:30:00.000Z')
    const r2 = await pedir(`/api/pendentes/atendimento/${l2.itens[0]!.id}/resolver`, {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: { vistoAte: l2.itens[0]!.vistoAte },
    })
    expect(r2.status).toBe(200)

    // 3) Depois de 5 horas (16:00), pessoa escreve de novo (novo contato): volta para a lista.
    agoraAtual = new Date('2026-12-28T16:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.reabrir.3', from: telefone, timestamp: unix('2026-12-28T16:00:00.000Z') },
      ]),
    ])
    agoraAtual = new Date('2026-12-28T16:10:00.000Z')
    const l3 = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(l3.total).toBe(1)
    expect(l3.itens[0]!.esperandoDesde).toBe('2026-12-28T16:00:00.000Z')
  })

  it('mensagem que chega entre abrir a tela e tocar em "Resolvido" continua pendente (mesmo contato 409 e novo contato preservado)', async () => {
    await limparContatosEspacos()
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const telefone = '5521988881003'

    // Contato 1 chega às 10:00. Dono carrega a tela e vê vistoAte = 10:00.
    agoraAtual = new Date('2026-12-28T10:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.corrida.1', from: telefone, timestamp: unix('2026-12-28T10:00:00.000Z') },
      ]),
    ])
    const vista1 = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    const itemVista1 = vista1.itens[0]!

    // Antes de o dono clicar, chega nova mensagem às 10:05 (mesmo contato dentro das 4h).
    agoraAtual = new Date('2026-12-28T10:05:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.corrida.2', from: telefone, timestamp: unix('2026-12-28T10:05:00.000Z') },
      ]),
    ])

    // Dono clica "Resolvido" com o vistoAte antigo (10:00): servidor compara horas e recusa com 409.
    agoraAtual = new Date('2026-12-28T10:06:00.000Z')
    const res409 = await pedir(`/api/pendentes/atendimento/${itemVista1.id}/resolver`, {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: { vistoAte: itemVista1.vistoAte },
    })
    expect(res409.status).toBe(409)

    // Contato continua pendente!
    const vista2 = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(vista2.total).toBe(1)
    const itemVista2 = vista2.itens[0]!
    expect(itemVista2.vistoAte).toBe('2026-12-28T10:05:00.000Z')

    // Agora chega um segundo contato 5 horas depois (15:10), antes do clique com vistoAte = 10:05.
    agoraAtual = new Date('2026-12-28T15:10:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.corrida.3', from: telefone, timestamp: unix('2026-12-28T15:10:00.000Z') },
      ]),
    ])

    // Dono clica com vistoAte = 10:05: resolve o contato 1, mas contato 2 (15:10) continua pendente!
    agoraAtual = new Date('2026-12-28T15:11:00.000Z')
    const resParcial = await pedir(`/api/pendentes/atendimento/${itemVista2.id}/resolver`, {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: { vistoAte: itemVista2.vistoAte },
    })
    expect(resParcial.status).toBe(200)
    const corpoParcial = (await resParcial.json()) as RespostaResolverPendenteDto
    expect(corpoParcial).toEqual({ resolvido: true, jaResolvido: false, temMaisRecente: true })

    const vista3 = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(vista3.total).toBe(1)
    expect(vista3.itens[0]!.esperandoDesde).toBe('2026-12-28T15:10:00.000Z')
  })

  it('dois contatos do mesmo telefone em dias diferentes viram 1 item com a espera mais antiga e "Resolvido" resolve ambos', async () => {
    await limparContatosEspacos()
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const telefone = '5521988881004'

    agoraAtual = new Date('2026-12-26T10:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.dois.1', from: telefone, timestamp: unix('2026-12-26T10:00:00.000Z') },
      ]),
    ])
    agoraAtual = new Date('2026-12-28T09:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.dois.2', from: telefone, timestamp: unix('2026-12-28T09:00:00.000Z') },
      ]),
    ])

    const contatosNoBanco = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${telefone}`)))
    expect(contatosNoBanco).toHaveLength(2)

    agoraAtual = new Date('2026-12-28T10:00:00.000Z')
    const lista = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(lista.total).toBe(1)
    expect(lista.itens).toHaveLength(1)
    expect(lista.itens[0]!.esperandoDesde).toBe('2026-12-26T10:00:00.000Z')
    expect(lista.itens[0]!.vistoAte).toBe('2026-12-28T09:00:00.000Z')
    expect(formatarTempoEspera(lista.itens[0]!.esperandoDesde, lista.agora)).toBe('há 2 dias')

    const resResolver = await pedir(`/api/pendentes/atendimento/${lista.itens[0]!.id}/resolver`, {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: { vistoAte: lista.itens[0]!.vistoAte },
    })
    expect(resResolver.status).toBe(200)

    const listaDepois = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(listaDepois.total).toBe(0)

    const contatosDepois = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(and(eq(contatosRecebidos.espacoId, DEMO_IDS.espacoA), eq(contatosRecebidos.telefone, `+${telefone}`)))
    expect(contatosDepois.every((c) => c.resolvidoPor === DEMO_IDS.donoA && c.resolvidoEm !== null)).toBe(true)
  })

  it('número marcado como "Não é interessado" (ATD.8) não aparece em Pendentes (com ou sem nono dígito) enquanto a marca valer', async () => {
    await limparContatosEspacos()
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    // Chega contato de número sem o nono dígito (gravado canônico com 9 em contatos_recebidos e oportunidade).
    agoraAtual = new Date('2026-12-28T13:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.atd8.1', from: '552188881005', timestamp: unix('2026-12-28T13:00:00.000Z') },
      ]),
    ])

    // Guarda oportunidade sem o nono dígito no telefone para provar equivalência nos dois lados.
    const [op] = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, '+5521988881005')))
    expect(op).toBeDefined()
    await banco.db
      .update(oportunidades)
      .set({ telefone: '+552188881005' })
      .where(eq(oportunidades.id, op!.id))

    const antesMarcar = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(antesMarcar.total).toBe(1)

    // Marca como "Não é interessado" via serviço do bloco vendas.
    const marcada = await marcarNaoInteressado(executar, DONO_A, op!.id, new Date('2026-12-28T13:10:00.000Z'))
    expect(marcada.ok).toBe(true)

    const depoisMarcar = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(depoisMarcar.total).toBe(0)
    expect(depoisMarcar.itens).toEqual([])

    // Ao voltar para a lista (desfazer a marca), o contato volta a aparecer em Pendentes.
    const voltou = await voltarInteressado(executar, DONO_A, op!.id, new Date('2026-12-28T13:20:00.000Z'))
    expect(voltou.ok).toBe(true)

    const depoisVoltar = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(depoisVoltar.total).toBe(1)

    // Marca novamente e cria interessado manual depois da marca -> marca deixa de valer e volta a aparecer.
    await marcarNaoInteressado(executar, DONO_A, op!.id, new Date('2026-12-28T13:30:00.000Z'))
    expect(((await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto).total).toBe(0)

    const criadoManual = await criarInteressado(
      executar,
      DONO_A,
      { telefone: '+5521988881005', origem: 'Indicação', responsavelNome: 'Marcos' },
      new Date('2026-12-28T13:40:00.000Z'),
    )
    expect(criadoManual.ok).toBe(true)
    expect(((await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto).total).toBe(1)
  })

  it('CA4: Hoje mostra "3 pendentes", "1 pendente" no singular, some com zero, só para dono e Rahz (nunca equipe)', async () => {
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieRahz = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    // Seed já tem 3 pendentes em espacoA.
    const hojeDono3 = (await (await pedir('/api/hoje', { cookie: cookieDono })).json()) as RespostaHoje
    const cartao3 = hojeDono3.cartoes.find((c) => c.id === 'pendentes.resumo')
    expect(cartao3).toMatchObject({
      titulo: '3 pendentes',
      acao: { destino: '/pendentes' },
    })

    // Rahz também vê o cartão no Hoje.
    const hojeRahz3 = (await (await pedir('/api/hoje', { cookie: cookieRahz })).json()) as RespostaHoje
    expect(hojeRahz3.cartoes.find((c) => c.id === 'pendentes.resumo')?.titulo).toBe('3 pendentes')

    // Equipe não vê o cartão no Hoje.
    const hojeEquipe = (await (await pedir('/api/hoje', { cookie: cookieEquipe })).json()) as RespostaHoje
    expect(hojeEquipe.cartoes.find((c) => c.id === 'pendentes.resumo')).toBeUndefined()

    // Deixa só 1 pendente -> singular "1 pendente".
    await limparContatosEspacos()
    agoraAtual = new Date('2026-12-28T14:35:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.hoje.1', from: '5521988881010', timestamp: unix('2026-12-28T14:35:00.000Z') },
      ]),
    ])
    const hojeDono1 = (await (await pedir('/api/hoje', { cookie: cookieDono })).json()) as RespostaHoje
    expect(hojeDono1.cartoes.find((c) => c.id === 'pendentes.resumo')).toMatchObject({
      titulo: '1 pendente',
      acao: { destino: '/pendentes' },
    })

    // Zero pendentes -> sem cartão.
    await limparContatosEspacos()
    const hojeDono0 = (await (await pedir('/api/hoje', { cookie: cookieDono })).json()) as RespostaHoje
    expect(hojeDono0.cartoes.find((c) => c.id === 'pendentes.resumo')).toBeUndefined()
  })

  it('CA5 e savepoint: fonte de exemplo aparece na mesma lista/contagem e falha em uma fonte não derruba as outras', async () => {
    await limparContatosEspacos()

    // Registro de produção só tem atendimento.
    expect(FONTES_PENDENTES_PRODUCAO.map((f) => f.id)).toEqual(['atendimento'])

    // Cria 1 contato real no atendimento às 14:30.
    agoraAtual = new Date('2026-12-28T14:30:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.ca5.1', from: '5521988881020', timestamp: unix('2026-12-28T14:30:00.000Z') },
      ]),
    ])

    // Fonte de exemplo com 1 item mais antigo (14:00) e outra fonte que falha em SQL (savepoint).
    const fonteExemplo = criarFontePendentesExemplo([
      {
        id: 'exemplo-1',
        titulo: 'Aviso de cuidado de teste',
        tipo: 'Retenção (teste)',
        esperandoDesde: new Date('2026-12-28T14:00:00.000Z'),
        linkConversa: 'https://wa.me/5521988881099',
      },
    ])
    const fonteFalha = criarFontePendentesComFalhaSql('fonte_quebrada')
    const fontesCombinadas = montarFontesPendentes([
      ...FONTES_PENDENTES_PRODUCAO,
      fonteExemplo,
      fonteFalha,
    ])

    const appCombinado = criarAppTeste(fontesCombinadas)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA, appCombinado)

    agoraAtual = new Date('2026-12-28T15:00:00.000Z')
    const resLista = await pedir('/api/pendentes', { cookie: cookieDono, appAlvo: appCombinado })
    expect(resLista.status).toBe(200)
    const lista = (await resLista.json()) as RespostaListaPendentesDto
    expect(lista.total).toBe(2)
    expect(lista.fontesComFalha).toEqual(['fonte_quebrada'])
    // Ordenados do mais antigo para o mais recente: primeiro exemplo (14:00), depois atendimento (14:30).
    expect(lista.itens.map((i) => i.fonte)).toEqual(['exemplo_teste', 'atendimento'])
    expect(lista.itens[0]!.titulo).toBe('Aviso de cuidado de teste')

    // No Hoje, a contagem também inclui a fonte de exemplo (2 pendentes).
    const hoje = (await (await pedir('/api/hoje', { cookie: cookieDono, appAlvo: appCombinado })).json()) as RespostaHoje
    expect(hoje.cartoes.find((c) => c.id === 'pendentes.resumo')?.titulo).toBe('2 pendentes')

    // Quando a única fonte falha no Hoje, o cartão vira erro (nunca zero pendentes).
    const hojeSoFalha = await comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: DONO_A,
        espaco: {
          id: DEMO_IDS.espacoA,
          nome: 'Judô Exemplo',
          pacoteId: 'artes-marciais',
          blocosLigados: ['nucleo'],
          dicionario: {},
        },
        agora: agoraAtual,
        encaixes: [criarEncaixeHojePendentes([fonteFalha])],
      }),
    )
    expect(hojeSoFalha.cartoes).toHaveLength(1)
    expect(hojeSoFalha.cartoes[0]!.erro).toBe(true)
  })

  it('papéis e isolamento entre escolas: equipe 403, Rahz lê mas 403 ao resolver, mesmo telefone em outra escola intacto e paginação', async () => {
    await limparContatosEspacos()
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieRahzA = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoA)
    const cookieEquipeA = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieDonoB = await autenticar(DEMO_EMAILS.donoB, DEMO_IDS.espacoB)

    // Mesmo telefone escreve na escola A e na escola B.
    const telefoneComum = '5521988881030'
    agoraAtual = new Date('2026-12-28T10:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.iso.a1', from: telefoneComum, timestamp: unix('2026-12-28T10:00:00.000Z') },
      ]),
      mudancaMensagem(NUMERO_B, [
        { id: 'wamid.iso.b1', from: telefoneComum, timestamp: unix('2026-12-28T10:00:00.000Z') },
      ]),
    ])
    // Mais dois contatos em A para testar ordenação e paginação.
    agoraAtual = new Date('2026-12-28T12:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.iso.a2', from: '5521988881031', timestamp: unix('2026-12-28T11:00:00.000Z') },
        { id: 'wamid.iso.a3', from: '5521988881032', timestamp: unix('2026-12-28T12:00:00.000Z') },
      ]),
    ])

    // Paginação (limite=2): página 0 tem os 2 mais antigos e proximaPagina=1; página 1 tem o 3º e proximaPagina=null.
    const pag0 = (await (await pedir('/api/pendentes?pagina=0&limite=2', { cookie: cookieDonoA })).json()) as RespostaListaPendentesDto
    expect(pag0.total).toBe(3)
    expect(pag0.itens).toHaveLength(2)
    expect(pag0.proximaPagina).toBe(1)
    expect(pag0.itens[0]!.esperandoDesde).toBe('2026-12-28T10:00:00.000Z')
    expect(pag0.itens[1]!.esperandoDesde).toBe('2026-12-28T11:00:00.000Z')

    const pag1 = (await (await pedir('/api/pendentes?pagina=1&limite=2', { cookie: cookieDonoA })).json()) as RespostaListaPendentesDto
    expect(pag1.itens).toHaveLength(1)
    expect(pag1.proximaPagina).toBeNull()
    expect(pag1.itens[0]!.esperandoDesde).toBe('2026-12-28T12:00:00.000Z')

    const itemComumA = pag0.itens[0]!

    // Equipe recebe 403 tanto na leitura quanto na resolução.
    expect((await pedir('/api/pendentes', { cookie: cookieEquipeA })).status).toBe(403)
    expect(
      (
        await pedir(`/api/pendentes/atendimento/${itemComumA.id}/resolver`, {
          metodo: 'POST',
          cookie: cookieEquipeA,
          corpo: { vistoAte: itemComumA.vistoAte },
        })
      ).status,
    ).toBe(403)

    // Rahz lê com podeResolver=false e recebe 403 ao tentar resolver.
    const resRahz = await pedir('/api/pendentes', { cookie: cookieRahzA })
    expect(resRahz.status).toBe(200)
    const corpoRahz = (await resRahz.json()) as RespostaListaPendentesDto
    expect(corpoRahz.total).toBe(3)
    expect(corpoRahz.podeResolver).toBe(false)
    expect(
      (
        await pedir(`/api/pendentes/atendimento/${itemComumA.id}/resolver`, {
          metodo: 'POST',
          cookie: cookieRahzA,
          corpo: { vistoAte: itemComumA.vistoAte },
        })
      ).status,
    ).toBe(403)

    // Dono A resolve o telefone comum em A -> B continua com o mesmo telefone pendente!
    const resResolverA = await pedir(`/api/pendentes/atendimento/${itemComumA.id}/resolver`, {
      metodo: 'POST',
      cookie: cookieDonoA,
      corpo: { vistoAte: itemComumA.vistoAte },
    })
    expect(resResolverA.status).toBe(200)

    const listaB = (await (await pedir('/api/pendentes', { cookie: cookieDonoB })).json()) as RespostaListaPendentesDto
    expect(listaB.total).toBe(1)
    expect(listaB.itens[0]!.linkConversa).toBe(`https://wa.me/${telefoneComum}`)
  })

  it('indicador "Contatos com resposta humana em até 24 horas": sem base é null, borda exata 24h, exclui resolvidos sem resposta e ATD.8, respeita fuso e papel', async () => {
    await limparContatosEspacos()
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    expect(INDICADORES_PRODUCAO.some((i) => i.id === 'atendimento.respostas_em_24h')).toBe(true)

    const consultarIndicador = async (mes: string, cookie = cookieDono) => {
      const res = await pedir(`/api/indicadores?periodo=${mes}`, { cookie })
      expect(res.status).toBe(200)
      const corpo = (await res.json()) as RespostaIndicadoresDto
      return corpo.indicadores.find((i) => i.id === 'atendimento.respostas_em_24h')
    }

    // 1) Sem contatos no mês: valor null (nunca 0%).
    agoraAtual = new Date('2026-12-20T15:00:00.000Z')
    const semBase = await consultarIndicador('2026-12')
    expect(semBase).toMatchObject({
      id: 'atendimento.respostas_em_24h',
      nome: 'Contatos com resposta humana em até 24 horas',
      unidade: 'percentual',
      sentidoBom: 'subir',
      valor: null,
    })

    // Equipe não vê o indicador.
    expect(await consultarIndicador('2026-12', cookieEquipe)).toBeUndefined()

    // 2) Contato recebido há 23h59m59s (ainda no prazo e sem resposta) -> base continua vazia (null).
    await banco.db.insert(contatosRecebidos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      canal: 'whatsapp',
      telefone: '+5521988882001',
      pessoaId: null,
      tipoReconhecido: 'desconhecido',
      recebidoEm: new Date('2026-12-19T15:00:01.000Z'),
      ultimaMensagemEm: new Date('2026-12-19T15:00:01.000Z'),
      situacao: 'pendente',
    })
    expect((await consultarIndicador('2026-12'))?.valor).toBeNull()

    // 3) Contato em 2026-12-01T01:30:00Z = 30/11 22:30 em America/Sao_Paulo -> pertence a 2026-11, não a 2026-12!
    await banco.db.insert(contatosRecebidos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      canal: 'whatsapp',
      telefone: '+5521988882002',
      pessoaId: null,
      tipoReconhecido: 'desconhecido',
      recebidoEm: new Date('2026-12-01T01:30:00.000Z'),
      ultimaMensagemEm: new Date('2026-12-01T01:30:00.000Z'),
      respondidoHumanoEm: new Date('2026-12-01T02:00:00.000Z'),
      situacao: 'respondido',
    })
    expect((await consultarIndicador('2026-12'))?.valor).toBeNull()
    expect((await consultarIndicador('2026-11'))?.valor).toBe(100)

    // 4) Em 2026-12, montamos os casos de borda exatos:
    // - Respondido exatamente em 24h00m00s -> conta no numerador e denominador (1/1).
    // - Respondido em 24h00m01s -> conta no denominador, fora do numerador (1/2).
    // - Sem resposta exatamente com 24h00m00s completas -> conta no denominador, fora do numerador (1/3).
    // - Resolvido sem resposta há 48h -> fora da conta!
    // - Número "Não é interessado" (ATD.8, sem 9º dígito na oportunidade) sem resposta há 48h -> fora da conta!
    const telNaoInteressado = '+5521988882099'
    const opNaoIntId = gerarId()
    await banco.db.insert(oportunidades).values({
      id: opNaoIntId,
      espacoId: DEMO_IDS.espacoA,
      etapa: 'novo',
      telefone: '+552188882099', // sem o nono dígito
      origem: 'WhatsApp',
      proximaAcao: 'responder',
      proximaAcaoEm: '2026-12-18',
      criadoEm: new Date('2026-12-18T10:00:00.000Z'),
    })
    await marcarNaoInteressado(executar, DONO_A, opNaoIntId, new Date('2026-12-18T11:00:00.000Z'))

    await banco.db.insert(contatosRecebidos).values([
      // Exatamente 24h -> DENTRO do prazo (numerador +1, denominador +1)
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        canal: 'whatsapp',
        telefone: '+5521988882010',
        pessoaId: null,
        tipoReconhecido: 'desconhecido',
        recebidoEm: new Date('2026-12-10T12:00:00.000Z'),
        ultimaMensagemEm: new Date('2026-12-10T12:00:00.000Z'),
        respondidoHumanoEm: new Date('2026-12-11T12:00:00.000Z'),
        situacao: 'respondido',
      },
      // 24h + 1s -> FORA do prazo (denominador +1)
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        canal: 'whatsapp',
        telefone: '+5521988882011',
        pessoaId: null,
        tipoReconhecido: 'desconhecido',
        recebidoEm: new Date('2026-12-10T12:00:00.000Z'),
        ultimaMensagemEm: new Date('2026-12-10T12:00:00.000Z'),
        respondidoHumanoEm: new Date('2026-12-11T12:00:01.000Z'),
        situacao: 'respondido',
      },
      // Sem resposta exatamente 24h atrás (agora = 2026-12-20T15:00:00Z) -> denominador +1
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        canal: 'whatsapp',
        telefone: '+5521988882012',
        pessoaId: null,
        tipoReconhecido: 'desconhecido',
        recebidoEm: new Date('2026-12-19T15:00:00.000Z'),
        ultimaMensagemEm: new Date('2026-12-19T15:00:00.000Z'),
        situacao: 'pendente',
      },
      // Resolvido sem resposta -> FORA da conta
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        canal: 'whatsapp',
        telefone: '+5521988882013',
        pessoaId: null,
        tipoReconhecido: 'desconhecido',
        recebidoEm: new Date('2026-12-18T12:00:00.000Z'),
        ultimaMensagemEm: new Date('2026-12-18T12:00:00.000Z'),
        situacao: 'pendente',
        resolvidoPor: DEMO_IDS.donoA,
        resolvidoEm: new Date('2026-12-18T13:00:00.000Z'),
        resolvidoAte: new Date('2026-12-18T12:00:00.000Z'),
      },
      // Marcado "Não é interessado" -> FORA da conta
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        canal: 'whatsapp',
        telefone: telNaoInteressado,
        pessoaId: null,
        tipoReconhecido: 'desconhecido',
        recebidoEm: new Date('2026-12-18T10:00:00.000Z'),
        ultimaMensagemEm: new Date('2026-12-18T10:00:00.000Z'),
        situacao: 'pendente',
      },
    ])

    // 1 dentro do prazo / 3 na base = 33%
    expect((await consultarIndicador('2026-12'))?.valor).toBe(33)
  })

  it('LGPD: exportação inclui resolvidoPor, resolvidoEm, resolvidoAte, primeiraRespostaHumanaEm e pendenteDesde e exclusão apaga contatos resolvidos do titular', async () => {
    const contatoId = DEMO_IDS.contatoRecebidoResponsavelA
    const [linhaOriginal] = await banco.db
      .select({ ultimaMensagemEm: contatosRecebidos.ultimaMensagemEm })
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, contatoId))
    await comTransacaoNoBanco(banco.db, DONO_A, async (tx) => {
      await tx
        .update(contatosRecebidos)
        .set({
          resolvidoPor: DEMO_IDS.donoA,
          resolvidoEm: new Date('2026-12-28T14:00:00.000Z'),
          resolvidoAte: linhaOriginal!.ultimaMensagemEm,
        })
        .where(eq(contatosRecebidos.id, contatoId))
    })

    const exportacao = await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      exportarTitular(
        tx as unknown as TransacaoNodePg,
        DONO_A,
        DEMO_IDS.carlaA,
        ['nucleo', 'pessoas'],
      ),
    )
    const listaExportada = (exportacao.blocos.atendimento?.contatos_recebidos ?? []) as Array<
      Record<string, unknown>
    >
    const exportado = listaExportada.find((item) => item.id === contatoId)
    expect(exportado).toBeDefined()
    expect(exportado?.resolvidoPor).toBe(DEMO_IDS.donoA)
    expect(exportado?.resolvidoEm).toBeTruthy()
    expect(exportado?.resolvidoAte).toBeTruthy()
    expect('primeiraRespostaHumanaEm' in exportado!).toBe(true)
    expect(exportado?.pendenteDesde).toBeTruthy()

    // Cria pessoa sem impedimento de exclusão e um contato resolvido dela para provar a exclusão.
    const pessoaExcluirId = gerarId()
    const contatoExcluirId = gerarId()
    await banco.db.execute(sql`
      insert into public.pessoas (id, espaco_id, nome, telefone)
      values (${pessoaExcluirId}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Titular Resolvido Teste', '+5521988883001')
    `)
    await banco.db.insert(contatosRecebidos).values({
      id: contatoExcluirId,
      espacoId: DEMO_IDS.espacoA,
      canal: 'whatsapp',
      telefone: '+5521988883001',
      pessoaId: pessoaExcluirId,
      tipoReconhecido: 'cadastro',
      recebidoEm: new Date('2026-12-28T10:00:00.000Z'),
      ultimaMensagemEm: new Date('2026-12-28T10:00:00.000Z'),
      pendenteDesde: new Date('2026-12-28T10:00:00.000Z'),
      situacao: 'pendente',
      resolvidoPor: DEMO_IDS.donoA,
      resolvidoEm: new Date('2026-12-28T10:30:00.000Z'),
      resolvidoAte: new Date('2026-12-28T10:00:00.000Z'),
    })

    const previa = await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      previaTitular(tx as unknown as TransacaoNodePg, DONO_A, pessoaExcluirId),
    )
    expect(previa.contagens.contatos_recebidos).toBe(1)

    await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      apagarTitular(tx as unknown as TransacaoNodePg, DONO_A, pessoaExcluirId, 'Titular Resolvido Teste'),
    )
    const restantes = await banco.db
      .select()
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, contatoExcluirId))
    expect(restantes).toEqual([])
  })

  it('S1: mensagem escrita antes do "Resolvido" e entregue depois reabre o contato na lista e no indicador', async () => {
    await limparContatosEspacos()
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const telefone = '5521988887001'

    // Mensagem 1 escrita e entregue às 10:00.
    agoraAtual = new Date('2026-12-28T10:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.s1.1', from: telefone, timestamp: unix('2026-12-28T10:00:00.000Z') },
      ]),
    ])

    // Dono lista às 10:20 e marca "Resolvido" às 10:30 (vistoAte = 10:00).
    agoraAtual = new Date('2026-12-28T10:20:00.000Z')
    const l1 = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(l1.total).toBe(1)

    agoraAtual = new Date('2026-12-28T10:30:00.000Z')
    const r1 = await pedir(`/api/pendentes/atendimento/${l1.itens[0]!.id}/resolver`, {
      metodo: 'POST',
      cookie: cookieDono,
      corpo: { vistoAte: l1.itens[0]!.vistoAte },
    })
    expect(r1.status).toBe(200)

    // Mensagem 2 foi escrita às 10:25, mas só chegou pelo webhook às 11:00.
    agoraAtual = new Date('2026-12-28T11:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.s1.2', from: telefone, timestamp: unix('2026-12-28T10:25:00.000Z') },
      ]),
    ])

    // Às 11:05 o contato precisa voltar a aparecer em Pendentes, esperando desde 10:25.
    agoraAtual = new Date('2026-12-28T11:05:00.000Z')
    const depois = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(depois.total).toBe(1)
    expect(depois.itens[0]!.esperandoDesde).toBe('2026-12-28T10:25:00.000Z')
    expect(formatarTempoEspera(depois.itens[0]!.esperandoDesde, depois.agora)).toBe('há 40 min')

    // Depois de 24h sem resposta, esse contato não está mais "resolvido sem resposta" e entra na base do indicador (0%).
    agoraAtual = new Date('2026-12-29T11:00:00.000Z')
    const indRes = (await (await pedir('/api/indicadores?periodo=2026-12', { cookie: cookieDono })).json()) as RespostaIndicadoresDto
    expect(indRes.indicadores.find((i) => i.id === 'atendimento.respostas_em_24h')?.valor).toBe(0)
  })

  it('S2: pessoa cadastrada fora do cartão depois da marca do ATD.8 volta a aparecer em Pendentes e no indicador', async () => {
    await limparContatosEspacos()
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const telefone = '5521988887002'
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    // 20/12: número desconhecido escreve e dono marca como "Não é interessado".
    agoraAtual = new Date('2026-12-20T10:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.s2.1', from: telefone, timestamp: unix('2026-12-20T10:00:00.000Z') },
      ]),
    ])
    const [op] = await banco.db
      .select()
      .from(oportunidades)
      .where(and(eq(oportunidades.espacoId, DEMO_IDS.espacoA), eq(oportunidades.telefone, `+${telefone}`)))
    expect(op).toBeDefined()
    expect((await marcarNaoInteressado(executar, DONO_A, op!.id, new Date('2026-12-20T10:10:00.000Z'))).ok).toBe(true)

    // Depois a pessoa é cadastrada fora do cartão (em public.pessoas), mantendo a marca antiga em oportunidades.
    await banco.db.execute(sql`
      insert into public.pessoas (id, espaco_id, nome, telefone)
      values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Paula Cadastrada', ${`+${telefone}`})
    `)

    // 28/12: a pessoa cadastrada volta a escrever (chega como tipo_reconhecido = 'cadastro').
    agoraAtual = new Date('2026-12-28T10:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.s2.2', from: telefone, timestamp: unix('2026-12-28T10:00:00.000Z') },
      ]),
    ])

    agoraAtual = new Date('2026-12-28T10:30:00.000Z')
    const depois = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(depois.total).toBe(1)
    expect(depois.itens[0]!.titulo).toBe('Paula Cadastrada')
    expect(depois.itens[0]!.esperandoDesde).toBe('2026-12-28T10:00:00.000Z')

    // Ao responder em 45 min, o contato de cadastro entra no indicador (100%), enquanto o desconhecido antigo fica fora.
    agoraAtual = new Date('2026-12-28T10:45:00.000Z')
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [
        { id: 'wamid.s2.eco', to: telefone, timestamp: unix('2026-12-28T10:45:00.000Z') },
      ]),
    ])
    const indRes = (await (await pedir('/api/indicadores?periodo=2026-12', { cookie: cookieDono })).json()) as RespostaIndicadoresDto
    expect(indRes.indicadores.find((i) => i.id === 'atendimento.respostas_em_24h')?.valor).toBe(100)
  })

  it('S3: indicador de 24 horas usa a primeira resposta humana mesmo após reabertura e segunda resposta no dia seguinte (e aceita eco anterior atrasado)', async () => {
    await limparContatosEspacos()
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const telefone = '5521988887003'

    const consultarIndicador = async (iso: string) => {
      agoraAtual = new Date(iso)
      const r = (await (await pedir('/api/indicadores?periodo=2026-12', { cookie: cookieDono })).json()) as RespostaIndicadoresDto
      return r.indicadores.find((i) => i.id === 'atendimento.respostas_em_24h')?.valor
    }

    // Contato às 10:00, respondido em 10 min (10:10) -> 100%.
    agoraAtual = new Date('2026-12-20T10:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.s3.1', from: telefone, timestamp: unix('2026-12-20T10:00:00.000Z') },
      ]),
    ])
    agoraAtual = new Date('2026-12-20T10:10:00.000Z')
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [
        { id: 'wamid.s3.e1', to: telefone, timestamp: unix('2026-12-20T10:10:00.000Z') },
      ]),
    ])
    expect(await consultarIndicador('2026-12-20T10:15:00.000Z')).toBe(100)

    // Pessoa escreve de novo às 10:20 (dentro das 4h) e dono responde só no dia seguinte às 13:00 (> 24h).
    agoraAtual = new Date('2026-12-20T10:20:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.s3.2', from: telefone, timestamp: unix('2026-12-20T10:20:00.000Z') },
      ]),
    ])
    expect(await consultarIndicador('2026-12-21T12:00:00.000Z')).toBe(100)

    agoraAtual = new Date('2026-12-21T13:00:00.000Z')
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [
        { id: 'wamid.s3.e2', to: telefone, timestamp: unix('2026-12-21T13:00:00.000Z') },
      ]),
    ])
    // A primeira resposta foi em 10 minutos, então o indicador continua em 100%!
    expect(await consultarIndicador('2026-12-21T13:05:00.000Z')).toBe(100)

    // Segundo contato: eco inicial chega depois de 25h (0%), mas depois chega eco anterior atrasado de 2h -> corrige para 100%.
    const telefone2 = '5521988887004'
    agoraAtual = new Date('2026-12-22T10:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.s3.3', from: telefone2, timestamp: unix('2026-12-22T10:00:00.000Z') },
      ]),
    ])
    agoraAtual = new Date('2026-12-23T11:00:00.000Z')
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [
        { id: 'wamid.s3.e3', to: telefone2, timestamp: unix('2026-12-23T11:00:00.000Z') },
      ]),
    ])
    expect(await consultarIndicador('2026-12-23T11:05:00.000Z')).toBe(50)

    agoraAtual = new Date('2026-12-23T11:10:00.000Z')
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [
        { id: 'wamid.s3.e4', to: telefone2, timestamp: unix('2026-12-22T12:00:00.000Z') },
      ]),
    ])
    expect(await consultarIndicador('2026-12-23T11:15:00.000Z')).toBe(100)
  })

  it('S4: espera após reabertura (depois de resposta ou de "Resolvido") conta da primeira mensagem sem tratamento e não reinicia a cada nova mensagem', async () => {
    await limparContatosEspacos()
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    // 1) Reabertura após resposta humana pelo celular.
    const tel1 = '5521988887005'
    agoraAtual = new Date('2026-12-28T10:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.s4.1', from: tel1, timestamp: unix('2026-12-28T10:00:00.000Z') },
      ]),
    ])
    agoraAtual = new Date('2026-12-28T10:05:00.000Z')
    await enviarWebhookMeta([
      mudancaEco(NUMERO_A, [
        { id: 'wamid.s4.e1', to: tel1, timestamp: unix('2026-12-28T10:05:00.000Z') },
      ]),
    ])
    // Pessoa escreve às 11:00, 14:30 e 18:00 (cada uma < 4h da anterior, mantendo 1 contato).
    for (const [id, iso] of [
      ['wamid.s4.2', '2026-12-28T11:00:00.000Z'],
      ['wamid.s4.3', '2026-12-28T14:30:00.000Z'],
      ['wamid.s4.4', '2026-12-28T18:00:00.000Z'],
    ] as const) {
      agoraAtual = new Date(iso)
      await enviarWebhookMeta([mudancaMensagem(NUMERO_A, [{ id, from: tel1, timestamp: unix(iso) }])])
    }

    agoraAtual = new Date('2026-12-28T18:10:00.000Z')
    const lResp = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(lResp.total).toBe(1)
    expect(lResp.itens[0]!.esperandoDesde).toBe('2026-12-28T11:00:00.000Z')
    expect(formatarTempoEspera(lResp.itens[0]!.esperandoDesde, lResp.agora)).toBe('há 7 horas')

    // 2) Reabertura após "Resolvido".
    await limparContatosEspacos()
    const tel2 = '5521988887006'
    agoraAtual = new Date('2026-12-28T10:00:00.000Z')
    await enviarWebhookMeta([
      mudancaMensagem(NUMERO_A, [
        { id: 'wamid.s4.r1', from: tel2, timestamp: unix('2026-12-28T10:00:00.000Z') },
      ]),
    ])
    const antesRes = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    agoraAtual = new Date('2026-12-28T10:05:00.000Z')
    expect(
      (
        await pedir(`/api/pendentes/atendimento/${antesRes.itens[0]!.id}/resolver`, {
          metodo: 'POST',
          cookie: cookieDono,
          corpo: { vistoAte: antesRes.itens[0]!.vistoAte },
        })
      ).status,
    ).toBe(200)

    // Pessoa escreve às 11:00, 14:30 e 18:00 após o "Resolvido": espera precisa continuar contando de 11:00.
    for (const [id, iso] of [
      ['wamid.s4.r2', '2026-12-28T11:00:00.000Z'],
      ['wamid.s4.r3', '2026-12-28T14:30:00.000Z'],
      ['wamid.s4.r4', '2026-12-28T18:00:00.000Z'],
    ] as const) {
      agoraAtual = new Date(iso)
      await enviarWebhookMeta([mudancaMensagem(NUMERO_A, [{ id, from: tel2, timestamp: unix(iso) }])])
    }

    agoraAtual = new Date('2026-12-28T18:10:00.000Z')
    const lResolv = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(lResolv.total).toBe(1)
    expect(lResolv.itens[0]!.esperandoDesde).toBe('2026-12-28T11:00:00.000Z')
    expect(formatarTempoEspera(lResolv.itens[0]!.esperandoDesde, lResolv.agora)).toBe('há 7 horas')

    // 3) Compatibilidade com o Worker anterior: linha sem pendente_desde usa recebido_em e linha sem primeira_resposta_humana_em usa respondido_humano_em.
    await limparContatosEspacos()
    await banco.db.insert(contatosRecebidos).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        canal: 'whatsapp',
        telefone: '+5521988887098',
        pessoaId: null,
        tipoReconhecido: 'desconhecido',
        recebidoEm: new Date('2026-12-28T17:45:00.000Z'),
        ultimaMensagemEm: new Date('2026-12-28T18:05:00.000Z'),
        pendenteDesde: null,
        situacao: 'pendente',
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        canal: 'whatsapp',
        telefone: '+5521988887099',
        pessoaId: null,
        tipoReconhecido: 'desconhecido',
        recebidoEm: new Date('2026-12-28T10:00:00.000Z'),
        ultimaMensagemEm: new Date('2026-12-28T10:00:00.000Z'),
        respondidoHumanoEm: new Date('2026-12-28T10:30:00.000Z'),
        primeiraRespostaHumanaEm: null,
        situacao: 'respondido',
      },
    ])
    const lLegado = (await (await pedir('/api/pendentes', { cookie: cookieDono })).json()) as RespostaListaPendentesDto
    expect(lLegado.total).toBe(1)
    expect(lLegado.itens[0]!.esperandoDesde).toBe('2026-12-28T17:45:00.000Z')
    expect(formatarTempoEspera(lLegado.itens[0]!.esperandoDesde, lLegado.agora)).toBe('há 25 min')
    const indLegado = (await (await pedir('/api/indicadores?periodo=2026-12', { cookie: cookieDono })).json()) as RespostaIndicadoresDto
    expect(indLegado.indicadores.find((i) => i.id === 'atendimento.respostas_em_24h')?.valor).toBe(100)
  })
})

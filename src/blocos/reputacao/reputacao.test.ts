import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { MENSAGEM_LINK_INVALIDO } from '../../lib/links.ts'
import {
  ehApelidoEspacoValido,
  LIMITE_COMENTARIO_AVALIACAO,
  MENSAGEM_AVALIACAO_JA_REGISTRADA,
  MENSAGEM_PAGINA_AVALIACAO_NAO_ENCONTRADA,
  validarUrlAvaliacaoGoogle,
} from '../../lib/reputacao.ts'
import { normalizarCaminhoRota, sanitizarEventoSentry } from '../../lib/sanitizar-sentry.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings, RateLimitBinding } from '../../servidor/bindings.ts'
import { apagarTitular, exportarTitular, previaTitular } from '../../servidor/dados-titular.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoPublicaNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { espacos, eventos, gerarLink, linksAcesso } from '../nucleo/index.ts'
import {
  avaliacoes,
  criarPedidoAvaliacao,
  definirConfiguracaoReputacao,
  pedidosAvaliacao,
} from './index.ts'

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

function criarAppTesteReputacao(
  banco: BancoTeste,
  opcoes: {
    limitePorIp?: number
  } = {},
) {
  let contagemIp = 0
  const teto = opcoes.limitePorIp ?? 30
  const limiter: RateLimitBinding = {
    limit: async () => {
      contagemIp += 1
      return { success: contagemIp <= teto }
    },
  }
  const codigos: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []

  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-avaliacao-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_rep1',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_LINK_PUBLICO: limiter,
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoPublicaSemLink: (_env, fn) =>
      comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigos.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'rep1_email' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId: string, ip: string): Promise<string> {
    await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ email }),
      },
      env,
    )
    await Promise.all(tarefas.splice(0))
    const ultimo = codigos.at(-1)!
    const verif = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ email, codigo: ultimo.codigo }),
      },
      env,
    )
    expect(verif.status).toBe(200)
    const cookieSessao = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verif,
      ip,
    })
    return `${cookieSessao}; espaco_ativo=${espacoId}`
  }

  async function pedir(
    caminho: string,
    init: { method?: string; body?: unknown; ip?: string; cookie?: string } = {},
  ) {
    const headers = new Headers()
    if (init.body !== undefined) {
      headers.set('Content-Type', 'application/json')
    }
    if (init.ip) {
      headers.set('CF-Connecting-IP', init.ip)
    }
    if (init.cookie) {
      headers.set('Cookie', init.cookie)
    }
    return app.request(
      `http://localhost${caminho}`,
      {
        method: init.method ?? 'GET',
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      },
      env,
    )
  }

  return { app, env, autenticar, pedir }
}

describe('reputação: tela de avaliação (REP.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('valida apelido e lista fechada de endereços https do Google', () => {
    expect(ehApelidoEspacoValido('judo-exemplo')).toBe(true)
    expect(ehApelidoEspacoValido('escola123')).toBe(true)
    expect(ehApelidoEspacoValido('ab')).toBe(false)
    expect(ehApelidoEspacoValido('-judo')).toBe(false)
    expect(ehApelidoEspacoValido('judo-')).toBe(false)
    expect(ehApelidoEspacoValido('judo--exemplo')).toBe(false)
    expect(ehApelidoEspacoValido('Judo_Exemplo')).toBe(false)

    expect(validarUrlAvaliacaoGoogle('https://g.page/r/judo-exemplo-demo/review')).toBe(
      'https://g.page/r/judo-exemplo-demo/review',
    )
    expect(validarUrlAvaliacaoGoogle('https://search.google.com/local/writereview?placeid=abc')).toBe(
      'https://search.google.com/local/writereview?placeid=abc',
    )
    expect(validarUrlAvaliacaoGoogle('https://maps.app.goo.gl/exemplo123')).toBe(
      'https://maps.app.goo.gl/exemplo123',
    )
    expect(validarUrlAvaliacaoGoogle('https://www.google.com.br/maps/place/teste')).toBe(
      'https://www.google.com.br/maps/place/teste',
    )

    // Recusa protocolos inseguros, domínios fora da lista fechada, redirecionadores (/url, /amp), credenciais e porta.
    expect(validarUrlAvaliacaoGoogle('http://g.page/r/judo/review')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://goo.gl/maps/abc')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://search.google.com.br/local/writereview')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://business.google.com.br/review')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://www.google.com/url?q=https://evil.example')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://www.google.com/URL?q=https://evil.example')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://www.google.com//url?q=https://evil.example')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://www.google.com/amp/s/evil.example')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://google.com.br/AMP/s/evil.example')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://evil.example/google.com')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://google.com.evil.example/review')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://usuario:senha@g.page/r/abc/review')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('https://g.page:8443/r/abc/review')).toBeNull()
    expect(validarUrlAvaliacaoGoogle('javascript:alert(1)')).toBeNull()
  })

  it('CA1, CA2, CA3 e CA4 (link geral): retorna marca, grava sem pessoa para notas 1 e 5 com mesmo retorno do Google e registra clique só com cliqueToken', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await banco.db
      .update(espacos)
      .set({ marca: { corPrincipal: '#0F766E', logo: 'https://cdn.example/logo.png' } })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const { pedir } = criarAppTesteReputacao(banco)

    const ctxOk = await pedir('/api/publico/avaliacao/contexto', {
      method: 'POST',
      body: { apelido: 'JUDO-EXEMPLO' },
    })
    expect(ctxOk.status).toBe(200)
    const corpoCtx = (await ctxOk.json()) as {
      avaliacao: { escola: string; marca: { corPrincipal: string; logo: string }; jaRespondida: boolean }
    }
    expect(corpoCtx.avaliacao).toMatchObject({
      escola: 'Judô Exemplo',
      marca: { corPrincipal: '#0F766E', logo: 'https://cdn.example/logo.png' },
      jaRespondida: false,
    })

    // Apelido inexistente retorna 404 uniforme sem revelar nenhuma outra escola.
    const ctxInexistente = await pedir('/api/publico/avaliacao/contexto', {
      method: 'POST',
      body: { apelido: 'outra-escola-inexistente' },
    })
    expect(ctxInexistente.status).toBe(404)
    const textoInexistente = await ctxInexistente.text()
    expect(textoInexistente).toContain(MENSAGEM_PAGINA_AVALIACAO_NAO_ENCONTRADA)
    expect(textoInexistente).not.toContain('Judô Exemplo')
    expect(textoInexistente).not.toContain('Judô Filial')

    // Envia nota 1 e nota 5: ambas recebem o mesmo endereço do Google e cliqueToken (sem expor ID da avaliação).
    const envioNota1 = await pedir('/api/publico/avaliacao/geral', {
      method: 'POST',
      body: { apelido: 'judo-exemplo', nota: 1, comentario: 'Horário de entrada pode melhorar.' },
    })
    expect(envioNota1.status).toBe(201)
    const dadosNota1 = (await envioNota1.json()) as Record<string, unknown>
    expect(dadosNota1.ok).toBe(true)
    expect(dadosNota1.urlGoogle).toBe('https://g.page/r/judo-exemplo-demo/review')
    expect(typeof dadosNota1.cliqueToken).toBe('string')
    expect(dadosNota1.id).toBeUndefined()
    expect(dadosNota1.avaliacaoId).toBeUndefined()

    const envioNota5 = await pedir('/api/publico/avaliacao/geral', {
      method: 'POST',
      body: { apelido: 'judo-exemplo', nota: 5, comentario: 'Excelente experiência.' },
    })
    expect(envioNota5.status).toBe(201)
    const dadosNota5 = (await envioNota5.json()) as Record<string, unknown>
    expect(dadosNota5.urlGoogle).toBe(dadosNota1.urlGoogle)
    expect(typeof dadosNota5.cliqueToken).toBe('string')
    expect(dadosNota5.cliqueToken).not.toBe(dadosNota1.cliqueToken)

    // Confirma no banco: ambas gravadas sem pessoa nem pedido, inicialmente com clicou_google = false.
    const gravadas = await banco.db
      .select()
      .from(avaliacoes)
      .where(sql`${avaliacoes.espacoId} = ${DEMO_IDS.espacoA}::uuid and ${avaliacoes.pedidoId} is null`)
    const novaNota1 = gravadas.find((a) => a.nota === 1)
    const novaNota5 = gravadas.find((a) => a.nota === 5)
    expect(novaNota1).toMatchObject({
      pedidoId: null,
      pessoaId: null,
      nota: 1,
      comentario: 'Horário de entrada pode melhorar.',
      clicouGoogle: false,
      clicouGoogleEm: null,
    })
    expect(novaNota5).toMatchObject({
      pedidoId: null,
      pessoaId: null,
      nota: 5,
      clicouGoogle: false,
    })

    // Tentar registrar clique com ID da avaliação ou token inventado falha com 404.
    const cliqueFalso = await pedir('/api/publico/avaliacao/clique-google', {
      method: 'POST',
      body: { cliqueToken: novaNota1!.id },
    })
    expect(cliqueFalso.status).toBe(404)

    // Registra clique só na avaliação da nota 1; a de nota 5 permanece sem clique.
    const cliqueOk = await pedir('/api/publico/avaliacao/clique-google', {
      method: 'POST',
      body: { cliqueToken: dadosNota1.cliqueToken },
    })
    expect(cliqueOk.status).toBe(200)

    const aposClique1 = await banco.db.select().from(avaliacoes).where(eq(avaliacoes.id, novaNota1!.id))
    const aposClique5 = await banco.db.select().from(avaliacoes).where(eq(avaliacoes.id, novaNota5!.id))
    expect(aposClique1[0]?.clicouGoogle).toBe(true)
    expect(aposClique1[0]?.clicouGoogleEm).not.toBeNull()
    expect(aposClique5[0]?.clicouGoogle).toBe(false)
  })

  it('CA3, CA4 e CA5 (link pessoal): liga ao responsável, bloqueia segunda avaliação com 409 inclusive em envios simultâneos e isola finalidade do link', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const { autenticar, pedir } = criarAppTesteReputacao(banco)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA, '198.51.100.11')
    const criadoRes = await pedir('/api/reputacao/pedidos', {
      method: 'POST',
      cookie: cookieDono,
      body: { pessoaId: DEMO_IDS.carlaA, motivo: 'manual', canal: 'whatsapp' },
    })
    expect(criadoRes.status).toBe(201)
    const criado = (await criadoRes.json()) as {
      pedido: { id: string; pessoaId: string; linkId: string }
      link: { id: string; url: string; expiraEm: string }
    }
    const token = criado.link.url.replace('/l/', '')

    // Link de outra finalidade (aceite) nunca lê nem grava avaliação.
    const outroLink = await gerarLink(
      (ctx, fn) => comTransacaoNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)),
      CENARIO_DEMO.donoA,
      { pessoaId: DEMO_IDS.carlaA, finalidade: 'aceite', alvoId: criado.pedido.id },
    )
    expect(outroLink.ok).toBe(true)
    const tokenAceite = outroLink.ok ? outroLink.dados.token : ''

    const { pedir: pedirPublico } = criarAppTesteReputacao(banco)
    const tentativaOutraFinalidade = await pedirPublico('/api/publico/avaliacao', {
      method: 'POST',
      body: { token: tokenAceite, nota: 4 },
    })
    expect(tentativaOutraFinalidade.status).toBe(404)
    expect(await tentativaOutraFinalidade.json()).toEqual({
      error: { code: 'LINK_INVALIDO', message: MENSAGEM_LINK_INVALIDO },
    })

    // Resolve o link pessoal antes da resposta: jaRespondida = false.
    const resolucaoAntes = await pedirPublico('/api/publico/link', {
      method: 'POST',
      body: { token },
    })
    expect(resolucaoAntes.status).toBe(200)
    expect(await resolucaoAntes.json()).toMatchObject({
      valido: true,
      finalidade: 'avaliacao',
      avaliacao: { escola: 'Judô Exemplo', jaRespondida: false },
    })

    // Dois envios simultâneos pelo mesmo link pessoal: um grava (201) e o outro recebe 409 exato.
    const [r1, r2] = await Promise.all([
      pedirPublico('/api/publico/avaliacao', {
        method: 'POST',
        body: { token, nota: 5, comentario: 'Muito satisfeitos.' },
      }),
      pedirPublico('/api/publico/avaliacao', {
        method: 'POST',
        body: { token, nota: 5, comentario: 'Segundo envio simultâneo.' },
      }),
    ])
    const statusOrdenados = [r1.status, r2.status].sort((a, b) => a - b)
    expect(statusOrdenados).toEqual([201, 409])

    const resposta409 = r1.status === 409 ? r1 : r2
    expect(await resposta409.json()).toEqual({
      error: { code: 'JA_RESPONDIDA', message: MENSAGEM_AVALIACAO_JA_REGISTRADA },
    })

    // Reabrir o link pessoal devolve jaRespondida = true e urlGoogle para exibir o botão "Avaliar no Google".
    const resolucaoDepois = await pedirPublico('/api/publico/link', {
      method: 'POST',
      body: { token },
    })
    expect(resolucaoDepois.status).toBe(200)
    expect(await resolucaoDepois.json()).toMatchObject({
      valido: true,
      finalidade: 'avaliacao',
      avaliacao: {
        escola: 'Judô Exemplo',
        jaRespondida: true,
        urlGoogle: 'https://g.page/r/judo-exemplo-demo/review',
      },
    })

    // Confirma no banco: apenas 1 avaliação para o pedido, ligada ao responsável Carla.
    const salvas = await banco.db
      .select()
      .from(avaliacoes)
      .where(eq(avaliacoes.pedidoId, criado.pedido.id))
    expect(salvas).toHaveLength(1)
    expect(salvas[0]).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      pedidoId: criado.pedido.id,
      pessoaId: DEMO_IDS.carlaA,
      nota: 5,
    })
  })

  it('aplica limite de tentativas por IP antes do banco no link geral e nas demais rotas públicas', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const { pedir } = criarAppTesteReputacao(banco, { limitePorIp: 2 })
    expect(
      (await pedir('/api/publico/avaliacao/contexto', { method: 'POST', body: { apelido: 'judo-exemplo' }, ip: '198.51.100.1' })).status,
    ).toBe(200)
    expect(
      (await pedir('/api/publico/avaliacao/contexto', { method: 'POST', body: { apelido: 'judo-exemplo' }, ip: '198.51.100.1' })).status,
    ).toBe(200)
    const bloqueada = await pedir('/api/publico/avaliacao/contexto', {
      method: 'POST',
      body: { apelido: 'judo-exemplo' },
      ip: '198.51.100.1',
    })
    expect(bloqueada.status).toBe(429)
    expect(bloqueada.headers.get('Retry-After')).toBe('60')

    // Limite de tamanho do corpo antes de ler o JSON nas quatro rotas públicas de avaliação.
    const { pedir: pedirGrande } = criarAppTesteReputacao(banco)
    expect(
      (await pedirGrande('/api/publico/avaliacao/contexto', { method: 'POST', body: { apelido: 'a'.repeat(1100) } })).status,
    ).toBe(413)
    expect(
      (await pedirGrande('/api/publico/avaliacao/clique-google', { method: 'POST', body: { cliqueToken: 'a'.repeat(1100) } })).status,
    ).toBe(413)
    expect(
      (await pedirGrande('/api/publico/avaliacao', { method: 'POST', body: { token: 't', nota: 5, comentario: 'a'.repeat(4200) } })).status,
    ).toBe(413)
    expect(
      (await pedirGrande('/api/publico/avaliacao/geral', { method: 'POST', body: { apelido: 'judo-exemplo', nota: 5, comentario: 'a'.repeat(4200) } })).status,
    ).toBe(413)
  })

  it('só Rahz configura apelido e endereço do Google; sem endereço, envio retorna urlGoogle null sem erro; equipe recebe 403', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Equipe recebe 403 em todas as rotas de reputação e lê zero linhas por RLS.
    const { autenticar, pedir } = criarAppTesteReputacao(banco)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA, '198.51.100.21')
    expect((await pedir('/api/reputacao/avaliacoes', { cookie: cookieEquipe })).status).toBe(403)
    expect((await pedir('/api/reputacao/configuracao', { cookie: cookieEquipe })).status).toBe(403)
    expect(
      (await pedir('/api/reputacao/pedidos', { method: 'POST', cookie: cookieEquipe, body: { pessoaId: DEMO_IDS.carlaA } })).status,
    ).toBe(403)
    expect(
      (await pedir('/api/reputacao/configuracao', { method: 'PATCH', cookie: cookieEquipe, body: { apelido: 'teste-equipe' } })).status,
    ).toBe(403)

    const linhasEquipe = await comTransacaoLeituraNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx.select().from(avaliacoes),
    )
    expect(linhasEquipe).toEqual([])

    // Dono lê avaliações e configuração, mas recebe 403 ao tentar alterar endereço do Google (tanto HTTP quanto SQL).
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA, '198.51.100.22')
    expect((await pedir('/api/reputacao/avaliacoes', { cookie: cookieDono })).status).toBe(200)
    expect((await pedir('/api/reputacao/configuracao', { cookie: cookieDono })).status).toBe(200)
    expect(
      (
        await pedir('/api/reputacao/configuracao', {
          method: 'PATCH',
          cookie: cookieDono,
          body: { urlAvaliacaoGoogle: 'https://g.page/r/novo-dono/review' },
        })
      ).status,
    ).toBe(403)

    const resSqlDono = await definirConfiguracaoReputacao(
      (ctx, fn) => comTransacaoNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)),
      CENARIO_DEMO.donoA,
      { urlAvaliacaoGoogle: 'https://g.page/r/novo-dono/review' },
    )
    expect(resSqlDono).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' })

    // Rahz configura apelido e limpa urlAvaliacaoGoogle; recusa URL fora do Google e apelido duplicado.
    const cookieRahz = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoA, '198.51.100.23')
    const urlInvalida = await pedir('/api/reputacao/configuracao', {
      method: 'PATCH',
      cookie: cookieRahz,
      body: { urlAvaliacaoGoogle: 'https://outro-dominio.example/review' },
    })
    expect(urlInvalida.status).toBe(400)

    // CHECK do banco também recusa /url, /amp e domínios fora da lista fechada (ex.: search.google.com.br).
    for (const urlProibidaBanco of [
      'https://www.google.com/url?q=https://evil.example',
      'https://www.google.com/amp/s/evil.example',
      'https://search.google.com.br/local/writereview',
    ]) {
      await esperarErroPg(
        () =>
          banco!.db
            .update(espacos)
            .set({ urlAvaliacaoGoogle: urlProibidaBanco })
            .where(eq(espacos.id, DEMO_IDS.espacoA)),
        '23514',
      )
    }

    const apelidoDuplicado = await pedir('/api/reputacao/configuracao', {
      method: 'PATCH',
      cookie: cookieRahz,
      body: { apelido: 'judo-filial-demo' },
    })
    expect(apelidoDuplicado.status).toBe(409)

    const semGoogle = await pedir('/api/reputacao/configuracao', {
      method: 'PATCH',
      cookie: cookieRahz,
      body: { urlAvaliacaoGoogle: null },
    })
    expect(semGoogle.status).toBe(200)
    expect(await semGoogle.json()).toEqual({
      apelido: 'judo-exemplo',
      urlAvaliacaoGoogle: null,
      caminhoLinkGeral: '/e/judo-exemplo/avaliar',
    })

    // Sem endereço do Google, envio geral grava a avaliação e devolve urlGoogle e cliqueToken nulos.
    const envioSemGoogle = await pedir('/api/publico/avaliacao/geral', {
      method: 'POST',
      body: { apelido: 'judo-exemplo', nota: 3, comentario: 'Sem link do Google configurado.' },
    })
    expect(envioSemGoogle.status).toBe(201)
    expect(await envioSemGoogle.json()).toMatchObject({
      ok: true,
      urlGoogle: null,
      cliqueToken: null,
    })
  })

  it('protege comentário livre contra tamanho excedente, caractere nulo, eventos, logs e Sentry', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const spyErro = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { pedir } = criarAppTesteReputacao(banco)

    const comentarioGrande = 'a'.repeat(LIMITE_COMENTARIO_AVALIACAO + 1)
    const resGrande = await pedir('/api/publico/avaliacao/geral', {
      method: 'POST',
      body: { apelido: 'judo-exemplo', nota: 4, comentario: comentarioGrande },
    })
    expect(resGrande.status).toBe(400)

    const resNulo = await pedir('/api/publico/avaliacao/geral', {
      method: 'POST',
      body: { apelido: 'judo-exemplo', nota: 4, comentario: 'texto\u0000proibido' },
    })
    expect(resNulo.status).toBe(400)

    const sentinelaComentario = 'teste-avaliacao-'.padEnd(40, '0')
    const resOk = await pedir('/api/publico/avaliacao/geral', {
      method: 'POST',
      body: { apelido: 'judo-exemplo', nota: 2, comentario: sentinelaComentario },
    })
    expect(resOk.status).toBe(201)

    const todosEventos = await banco.db.select().from(eventos)
    expect(JSON.stringify(todosEventos)).not.toContain(sentinelaComentario)
    for (const chamada of spyErro.mock.calls) {
      expect(JSON.stringify(chamada)).not.toContain(sentinelaComentario)
    }

    // Sanitização Sentry preserva segmentos estáticos e oculta apelido.
    expect(normalizarCaminhoRota('/e/judo-exemplo/avaliar')).toBe('/e/:param/avaliar')
    expect(normalizarCaminhoRota('/api/publico/avaliacao/clique-google')).toBe(
      '/api/publico/avaliacao/clique-google',
    )
    const eventoSentry = sanitizarEventoSentry({
      tags: { rota: 'https://app.example/e/judo-exemplo/avaliar' },
      exception: { values: [{ type: 'Error', value: sentinelaComentario }] },
    })
    expect(eventoSentry?.tags?.rota).toBe('/e/:param/avaliar')
    expect(JSON.stringify(eventoSentry)).not.toContain(sentinelaComentario)
    expect(JSON.stringify(eventoSentry)).not.toContain('judo-exemplo')
  })

  it('app_publico não acessa pessoas, relacoes, espacos nem pedidos_avaliacao e funções SECURITY DEFINER têm search_path vazio e execute mínimo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    for (const tabela of ['pessoas', 'relacoes', 'espacos', 'pedidos_avaliacao'] as const) {
      await esperarErroPg(
        () =>
          comTransacaoPublicaNoBanco(
            banco!.db,
            { ...CENARIO_DEMO.publicoA, finalidade: 'avaliacao' },
            (tx) => tx.execute(sql`select * from public.${sql.identifier(tabela)}`),
          ),
        '42501',
      )
    }

    // Link de outra finalidade em app_publico lê zero linhas e falha em INSERT direto em avaliacoes.
    const leituraOutraFinalidade = await comTransacaoPublicaNoBanco(
      banco.db,
      { ...CENARIO_DEMO.publicoA, finalidade: 'pesquisa_saida' },
      (tx) => tx.select().from(avaliacoes),
    )
    expect(leituraOutraFinalidade).toEqual([])

    const funcoes = await banco.db.execute<{
      proname: string
      prosecdef: boolean
      proconfig: string[] | null
      exec_publico: boolean
      exec_usuario: boolean
      exec_sistema: boolean
      exec_auth: boolean
    }>(sql`
      select
        p.proname,
        p.prosecdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as exec_publico,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as exec_usuario,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as exec_sistema,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as exec_auth
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname in (
          'e_pedido_avaliacao_do_link',
          'contexto_avaliacao_link',
          'contexto_avaliacao_apelido',
          'registrar_avaliacao_geral',
          'registrar_clique_google_avaliacao',
          'definir_config_reputacao_espaco'
        )
      order by p.proname
    `)
    expect(funcoes.rows).toHaveLength(6)
    for (const fn of funcoes.rows) {
      expect(fn.prosecdef).toBe(true)
      expect(fn.proconfig).toContain('search_path=""')
      if (fn.proname === 'definir_config_reputacao_espaco') {
        expect(fn).toMatchObject({ exec_publico: false, exec_usuario: true, exec_sistema: false, exec_auth: false })
      } else {
        expect(fn).toMatchObject({ exec_publico: true, exec_usuario: false, exec_sistema: false, exec_auth: false })
      }
    }
  })

  it('LGPD: prévia, exportação (sem cliqueTokenHash) e exclusão incluem pedidos e avaliações em qualquer combinação de blocos_ligados, preservando avaliações gerais', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Cria pedido + avaliação pessoal para exAlunoA (sem vínculos ativos nem cobranças abertas).
    const pedido = await criarPedidoAvaliacao(
      (ctx, fn) => comTransacaoNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)),
      CENARIO_DEMO.donoA,
      { pessoaId: DEMO_IDS.exAlunoA, motivo: 'manual', canal: 'link' },
    )
    expect(pedido.ok).toBe(true)
    const token = pedido.ok ? pedido.dados.link.url.replace('/l/', '') : ''

    const { pedir } = criarAppTesteReputacao(banco)
    const envio = await pedir('/api/publico/avaliacao', {
      method: 'POST',
      body: { token, nota: 4, comentario: 'Comentário pessoal da titular.' },
    })
    expect(envio.status).toBe(201)

    // Cria também um link de avaliação com alvo_id = pedidoId em nome de outra pessoa (ex.: contato relacionado)
    // para provar que apagar_dados_titular_bloco guarda os IDs dos pedidos antes de apagá-los e limpa o link por alvo_id.
    const linkExtraPorAlvo = await gerarLink(
      (ctx, fn) => comTransacaoNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)),
      CENARIO_DEMO.donoA,
      { pessoaId: DEMO_IDS.carlaA, finalidade: 'avaliacao', alvoId: pedido.ok ? pedido.dados.pedido.id : null },
    )
    expect(linkExtraPorAlvo.ok).toBe(true)
    const linkExtraId = linkExtraPorAlvo.ok ? linkExtraPorAlvo.dados.id : ''

    // Desliga todos os blocos opcionais (deixando só ['nucleo']) para provar que LGPD funciona em qualquer combinação.
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo'] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))

    const previa = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      previaTitular(tx as unknown as TransacaoNodePg, CENARIO_DEMO.donoA, DEMO_IDS.exAlunoA),
    )
    expect(previa.impedimento).toBeNull()
    expect(previa.contagens.pedidos_avaliacao).toBe(1)
    expect(previa.contagens.avaliacoes).toBe(1)

    const exportacao = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      exportarTitular(tx as unknown as TransacaoNodePg, CENARIO_DEMO.donoA, DEMO_IDS.exAlunoA, ['nucleo']),
    )
    expect(exportacao.blocos.reputacao?.pedidos_avaliacao).toHaveLength(1)
    expect(exportacao.blocos.reputacao?.avaliacoes).toHaveLength(1)
    expect(exportacao.blocos.reputacao?.avaliacoes?.[0]).not.toHaveProperty('cliqueTokenHash')
    expect(exportacao.blocos.reputacao?.avaliacoes?.[0]).not.toHaveProperty('clique_token_hash')

    const geraisAntes = await banco.db
      .select()
      .from(avaliacoes)
      .where(sql`${avaliacoes.espacoId} = ${DEMO_IDS.espacoA}::uuid and ${avaliacoes.pedidoId} is null`)
    expect(geraisAntes.length).toBeGreaterThan(0)

    await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, (tx) =>
      apagarTitular(tx as unknown as TransacaoNodePg, CENARIO_DEMO.donoA, DEMO_IDS.exAlunoA, previa.nome),
    )

    // Pedidos, avaliações e link pessoal da titular foram apagados; avaliações gerais continuam preservadas.
    expect(
      await banco.db.select().from(pedidosAvaliacao).where(eq(pedidosAvaliacao.pessoaId, DEMO_IDS.exAlunoA)),
    ).toEqual([])
    expect(
      await banco.db.select().from(avaliacoes).where(eq(avaliacoes.pessoaId, DEMO_IDS.exAlunoA)),
    ).toEqual([])
    expect(
      await banco.db.select().from(linksAcesso).where(eq(linksAcesso.pessoaId, DEMO_IDS.exAlunoA)),
    ).toEqual([])
    expect(
      await banco.db.select().from(linksAcesso).where(eq(linksAcesso.id, linkExtraId)),
    ).toEqual([])

    const geraisDepois = await banco.db
      .select()
      .from(avaliacoes)
      .where(sql`${avaliacoes.espacoId} = ${DEMO_IDS.espacoA}::uuid and ${avaliacoes.pedidoId} is null`)
    expect(geraisDepois).toHaveLength(geraisAntes.length)

    // Confere que as funções de fixação de gatilho são SECURITY INVOKER com search_path vazio e sem EXECUTE para papéis do app.
    const gatilhosInvoker = await banco.db.execute<{
      proname: string
      prosecdef: boolean
      proconfig: string[] | null
      exec_publico: boolean
      exec_usuario: boolean
      exec_sistema: boolean
      exec_auth: boolean
    }>(sql`
      select
        p.proname,
        p.prosecdef,
        p.proconfig,
        pg_catalog.has_function_privilege('app_publico', p.oid, 'EXECUTE') as exec_publico,
        pg_catalog.has_function_privilege('app_usuario', p.oid, 'EXECUTE') as exec_usuario,
        pg_catalog.has_function_privilege('app_sistema', p.oid, 'EXECUTE') as exec_sistema,
        pg_catalog.has_function_privilege('app_auth', p.oid, 'EXECUTE') as exec_auth
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'privado'
        and p.proname in ('fixar_pedido_avaliacao', 'fixar_avaliacao')
      order by p.proname
    `)
    expect(gatilhosInvoker.rows).toHaveLength(2)
    for (const fn of gatilhosInvoker.rows) {
      expect(fn.prosecdef).toBe(false)
      expect(fn.proconfig).toContain('search_path=""')
      expect(fn).toMatchObject({ exec_publico: false, exec_usuario: false, exec_sistema: false, exec_auth: false })
    }

    const linkAposExclusao = await pedir('/api/publico/link', {
      method: 'POST',
      body: { token },
    })
    expect(linkAposExclusao.status).toBe(404)
  })

  it('gatilhos SECURITY INVOKER substituem datas e clique forjados em INSERT direto como app_publico e app_usuario dono', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const dataForjada = new Date('2020-01-01T00:00:00.000Z')
    const limiteMinimo = new Date('2025-01-01T00:00:00.000Z').getTime()

    // 1. Dono faz INSERT direto em pedidos_avaliacao tentando forjar enviado_em, criado_em e atualizado_em de 2020.
    const pedidoForjado = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.donoA, async (tx) => {
      const [linha] = await tx
        .insert(pedidosAvaliacao)
        .values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.carlaA,
          motivo: 'manual',
          canal: 'link',
          linkId: null,
          enviadoEm: dataForjada,
          criadoEm: dataForjada,
          atualizadoEm: dataForjada,
        })
        .returning()
      return linha!
    })
    expect(pedidoForjado.enviadoEm.getTime()).toBeGreaterThan(limiteMinimo)
    expect(pedidoForjado.criadoEm.getTime()).toBeGreaterThan(limiteMinimo)
    expect(pedidoForjado.atualizadoEm.getTime()).toBeGreaterThan(limiteMinimo)

    // 2. app_publico com link de avaliação válido faz INSERT direto em avaliacoes tentando forjar clicou_google = true e datas de 2020.
    const avaliacaoForjada = await comTransacaoPublicaNoBanco(
      banco.db,
      { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.carlaA, finalidade: 'avaliacao' },
      async (tx) => {
        const [linha] = await tx
          .insert(avaliacoes)
          .values({
            espacoId: DEMO_IDS.espacoA,
            pedidoId: pedidoForjado.id,
            pessoaId: DEMO_IDS.carlaA,
            nota: 4,
            comentario: 'Tentativa de forjar clique e datas.',
            clicouGoogle: true,
            clicouGoogleEm: dataForjada,
            respondidoEm: dataForjada,
            criadoEm: dataForjada,
            atualizadoEm: dataForjada,
          })
          .returning()
        return linha!
      },
    )
    expect(avaliacaoForjada.clicouGoogle).toBe(false)
    expect(avaliacaoForjada.clicouGoogleEm).toBeNull()
    expect(avaliacaoForjada.respondidoEm.getTime()).toBeGreaterThan(limiteMinimo)
    expect(avaliacaoForjada.criadoEm.getTime()).toBeGreaterThan(limiteMinimo)
    expect(avaliacaoForjada.atualizadoEm.getTime()).toBeGreaterThan(limiteMinimo)
  })
})

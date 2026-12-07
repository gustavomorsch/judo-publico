import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { normalizarCaminhoRota } from '../../lib/sanitizar-sentry.ts'
import { MENSAGEM_MOTIVO_OBRIGATORIO, TIPO_EVENTO_SUPORTE_INICIADO } from '../../lib/suporte.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { acessosSuporte, eventos, membros } from './esquema.ts'
import { gerarId } from './id.ts'
import { abrirAcessoSuporteComoOperador } from './suporte.ts'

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

function mesclarCookies(atual: string, resposta: Response): string {
  const mapa = new Map<string, string>()
  for (const parte of atual.split(';')) {
    const trimmed = parte.trim()
    if (!trimmed) continue
    const idx = trimmed.indexOf('=')
    if (idx > 0) mapa.set(trimmed.slice(0, idx), trimmed.slice(idx + 1))
  }
  const setCookies =
    typeof resposta.headers.getSetCookie === 'function'
      ? resposta.headers.getSetCookie()
      : resposta.headers.get('set-cookie')
        ? [resposta.headers.get('set-cookie') as string]
        : []
  for (const header of setCookies) {
    const [par, ...atributos] = header.split(';')
    if (!par) continue
    const idx = par.indexOf('=')
    if (idx <= 0) continue
    const nome = par.slice(0, idx).trim()
    const valor = par.slice(idx + 1).trim()
    const removeu = atributos.some((a) => a.trim().toLowerCase() === 'max-age=0') || valor === ''
    if (removeu) {
      mapa.delete(nome)
    } else {
      mapa.set(nome, valor)
    }
  }
  return Array.from(mapa.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
}

async function prepararAppHttp(banco: BancoTeste) {
  const codigos = new Map<string, string>()
  const pendentes: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    RESEND_API_KEY: 're_' + 'x'.repeat(20),
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigos.set(corpo.to[0], match[1])
      }
      return new Response(JSON.stringify({ id: 'email_nuc9' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      pendentes.push(promessa)
    },
  })

  async function autenticar(email: string): Promise<string> {
    const resPedir = await app.fetch(
      new Request('http://localhost/api/auth/pedir-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
        body: JSON.stringify({ email }),
      }),
      env,
    )
    expect(resPedir.status).toBe(200)
    await Promise.all(pendentes.splice(0))

    const codigo = codigos.get(email.trim().toLowerCase())
    expect(codigo).toBeDefined()

    const resVerificar = await app.fetch(
      new Request('http://localhost/api/auth/verificar-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
        body: JSON.stringify({ email, codigo }),
      }),
      env,
    )
    expect(resVerificar.status).toBe(200)
    return concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: resVerificar,
      ip: '198.51.100.77',
    })
  }

  return { app, env, autenticar }
}

describe('acesso de suporte com registro (NUC.9)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1, CA2, CA3 e trava de âncora vencida: abre suporte, grava evento sem PII, dono lê histórico, vencimento dá 403 e recusa alterar_bloco, alterar_dicionario e escrita comum', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const { app, env, autenticar } = await prepararAppHttp(banco)
    const cookieSuporte = await autenticar(DEMO_EMAILS.operadorSuporte)
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA)
    const cookieEquipeA = await autenticar(DEMO_EMAILS.equipeA)

    // Antes de abrir suporte, operadorSuporte tem apenas a âncora somente_suporte e acesso histórico encerrado:
    // GET /api/espacos devolve lista vazia.
    const resEspacosAntes = await app.fetch(
      new Request('http://localhost/api/espacos', { headers: { Cookie: cookieSuporte } }),
      env,
    )
    expect(resEspacosAntes.status).toBe(200)
    expect(await resEspacosAntes.json()).toEqual({ espacos: [] })

    // CA1: operador entra em modo suporte no espaço A com motivo.
    const motivo = 'Ajudar o mestre a ajustar os locais da unidade'
    const resAbrir = await app.fetch(
      new Request(`http://localhost/api/rahz/espacos/${DEMO_IDS.espacoA}/suporte`, {
        method: 'POST',
        headers: { Cookie: cookieSuporte, 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo }),
      }),
      env,
    )
    expect(resAbrir.status).toBe(201)
    const corpoAberto = (await resAbrir.json()) as {
      acesso: { id: string; espacoId: string; espacoNome: string; inicioEm: string; fimEm: string }
    }
    expect(corpoAberto.acesso.espacoId).toBe(DEMO_IDS.espacoA)
    expect(corpoAberto.acesso.espacoNome).toBe('Judô Exemplo')
    const diferencaMs =
      new Date(corpoAberto.acesso.fimEm).getTime() - new Date(corpoAberto.acesso.inicioEm).getTime()
    expect(diferencaMs).toBe(2 * 60 * 60 * 1000)

    const cookieComSuporte = mesclarCookies(cookieSuporte, resAbrir)
    expect(cookieComSuporte).toContain(`espaco_ativo=${DEMO_IDS.espacoA}`)

    // Evento nucleo.suporte_iniciado gravado na mesma transação sem motivo nem e-mail nos dados.
    const eventosSuporte = await banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, TIPO_EVENTO_SUPORTE_INICIADO),
          eq(eventos.alvoId, corpoAberto.acesso.id),
        ),
      )
    expect(eventosSuporte).toHaveLength(1)
    expect(eventosSuporte[0]?.atorId).toBe(DEMO_IDS.operadorSuporte)
    expect(eventosSuporte[0]?.alvoTipo).toBe('acesso_suporte')
    expect(eventosSuporte[0]?.dados).toEqual({
      acessoSuporteId: corpoAberto.acesso.id,
      inicioEm: corpoAberto.acesso.inicioEm,
      fimEm: corpoAberto.acesso.fimEm,
    })
    expect(JSON.stringify(eventosSuporte[0]?.dados)).not.toContain(motivo)
    expect(JSON.stringify(eventosSuporte[0]?.dados)).not.toContain(DEMO_EMAILS.operadorSuporte)

    // GET /api/espacos/ativo retorna modoSuporte: true vindo do servidor e esconde âncora da lista de membros.
    const resAtivo = await app.fetch(
      new Request('http://localhost/api/espacos/ativo', { headers: { Cookie: cookieComSuporte } }),
      env,
    )
    expect(resAtivo.status).toBe(200)
    const corpoAtivo = (await resAtivo.json()) as {
      espaco: { id: string; nome: string; papel: string; modoSuporte?: boolean; suporteFimEm?: string }
      membros: Array<{ usuarioId: string; nome: string }>
    }
    expect(corpoAtivo.espaco).toMatchObject({
      id: DEMO_IDS.espacoA,
      nome: 'Judô Exemplo',
      papel: 'rahz',
      modoSuporte: true,
      suporteFimEm: corpoAberto.acesso.fimEm,
    })
    expect(corpoAtivo.membros.some((m) => m.usuarioId === DEMO_IDS.operadorSuporte)).toBe(false)

    // Operador consegue operar dentro do espaço enquanto vigente (ex.: GET /api/hoje e criar local).
    const resHojeAtivo = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieComSuporte } }),
      env,
    )
    expect(resHojeAtivo.status).toBe(200)

    const resCriarLocalVigente = await app.fetch(
      new Request('http://localhost/api/locais', {
        method: 'POST',
        headers: { Cookie: cookieComSuporte, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Sala de Apoio Suporte', tipo: 'sede' }),
      }),
      env,
    )
    expect(resCriarLocalVigente.status).toBe(201)

    // CA2: dono vê a data, o operador e o motivo em GET /api/nucleo/acessos-suporte (sem e-mail); equipe recebe 403.
    const resHistoricoDono = await app.fetch(
      new Request('http://localhost/api/nucleo/acessos-suporte', { headers: { Cookie: cookieDonoA } }),
      env,
    )
    expect(resHistoricoDono.status).toBe(200)
    const corpoHistorico = (await resHistoricoDono.json()) as {
      fuso: string
      acessos: Array<{
        id: string
        operadorNome: string
        motivo: string
        inicioEm: string
        fimEm: string
        vigente: boolean
      }>
    }
    expect(corpoHistorico.fuso).toBe('America/Sao_Paulo')
    expect(corpoHistorico.acessos.length).toBeGreaterThanOrEqual(2)
    expect(corpoHistorico.acessos[0]).toMatchObject({
      id: corpoAberto.acesso.id,
      operadorNome: 'Suporte Rahz',
      motivo,
      inicioEm: corpoAberto.acesso.inicioEm,
      fimEm: corpoAberto.acesso.fimEm,
      vigente: true,
    })
    expect(JSON.stringify(corpoHistorico)).not.toContain(DEMO_EMAILS.operadorSuporte)

    const resHistoricoEquipe = await app.fetch(
      new Request('http://localhost/api/nucleo/acessos-suporte', {
        headers: { Cookie: cookieEquipeA },
      }),
      env,
    )
    expect(resHistoricoEquipe.status).toBe(403)

    // CA3: depois de 2 horas, vencimento no relógio do banco (mantendo a âncora somente_suporte = true em membros).
    await banco.db.execute(sql`
      update public.acessos_suporte
      set inicio_em = pg_catalog.now() - interval '3 hours',
          fim_em = pg_catalog.now() - interval '1 hour'
      where id = ${corpoAberto.acesso.id}::uuid
    `)

    // Confirma que a linha âncora somente_suporte continua existindo em public.membros.
    const ancoras = await banco.db
      .select()
      .from(membros)
      .where(
        and(
          eq(membros.espacoId, DEMO_IDS.espacoA),
          eq(membros.usuarioId, DEMO_IDS.operadorSuporte),
        ),
      )
    expect(ancoras).toHaveLength(1)
    expect(ancoras[0]?.somenteSuporte).toBe(true)
    expect(ancoras[0]?.papel).toBe('rahz')

    // Próxima chamada HTTP com cookie do espaço A devolve 403 e limpa o cookie espaco_ativo.
    const resHojeVencido = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieComSuporte } }),
      env,
    )
    expect(resHojeVencido.status).toBe(403)
    const setCookiesVencido =
      typeof resHojeVencido.headers.getSetCookie === 'function'
        ? resHojeVencido.headers.getSetCookie()
        : [resHojeVencido.headers.get('set-cookie') ?? '']
    expect(setCookiesVencido.some((c) => c.includes('espaco_ativo=') && c.includes('Max-Age=0'))).toBe(
      true,
    )

    // Ajuste 1: operador com acesso vencido e âncora somente_suporte recebe recusa em:
    // 1) alterar_bloco (HTTP e SQL), 2) alterar_dicionario (HTTP e SQL), 3) escrita comum (criar local HTTP e SQL).
    const resBlocoVencido = await app.fetch(
      new Request('http://localhost/api/nucleo/blocos/presenca', {
        method: 'PATCH',
        headers: { Cookie: cookieComSuporte, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ligado: false }),
      }),
      env,
    )
    expect(resBlocoVencido.status).toBe(403)

    const resDicionarioVencido = await app.fetch(
      new Request('http://localhost/api/nucleo/dicionario/cliente', {
        method: 'PATCH',
        headers: { Cookie: cookieComSuporte, 'Content-Type': 'application/json' },
        body: JSON.stringify({ singular: 'praticante', plural: 'praticantes', genero: 'm' }),
      }),
      env,
    )
    expect(resDicionarioVencido.status).toBe(403)

    const resLocalVencido = await app.fetch(
      new Request('http://localhost/api/locais', {
        method: 'POST',
        headers: { Cookie: cookieComSuporte, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Local Indevido Após Vencimento', tipo: 'sede' }),
      }),
      env,
    )
    expect(resLocalVencido.status).toBe(403)

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(
          banco!.db,
          { usuarioId: DEMO_IDS.operadorSuporte, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
          (tx) => tx.execute(sql`select privado.alterar_bloco('presenca', false)`),
        ),
      '42501',
    )

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(
          banco!.db,
          { usuarioId: DEMO_IDS.operadorSuporte, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
          (tx) =>
            tx.execute(
              sql`select privado.alterar_dicionario('cliente', 'praticante', 'praticantes', 'm')`,
            ),
        ),
      '42501',
    )

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(
          banco!.db,
          { usuarioId: DEMO_IDS.operadorSuporte, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
          (tx) =>
            tx.execute(sql`
              insert into public.locais (espaco_id, id, nome, tipo)
              values (${DEMO_IDS.espacoA}::uuid, ${gerarId()}::uuid, 'Local Bloqueado RLS', 'sede')
            `),
        ),
      '42501',
    )
  })

  it('CA4, 409 para rahz permanente, 403 para não operador, 404 para espaço inexistente e validação direta no banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const { app, env, autenticar } = await prepararAppHttp(banco)
    const cookieSuporte = await autenticar(DEMO_EMAILS.operadorSuporte)
    const cookiePermanente = await autenticar(DEMO_EMAILS.membroAmbos)
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA)

    // CA4: motivo ausente, vazio ou só espaços devolve 400 com "Informe o motivo do acesso".
    for (const corpo of [{}, { motivo: '' }, { motivo: '   ' }]) {
      const res = await app.fetch(
        new Request(`http://localhost/api/rahz/espacos/${DEMO_IDS.espacoA}/suporte`, {
          method: 'POST',
          headers: { Cookie: cookieSuporte, 'Content-Type': 'application/json' },
          body: JSON.stringify(corpo),
        }),
        env,
      )
      expect(res.status).toBe(400)
      const json = (await res.json()) as { error: { message: string } }
      expect(json.error.message).toBe(MENSAGEM_MOTIVO_OBRIGATORIO)
    }

    // Banco também recusa motivo em branco com 22023.
    await esperarErroPg(
      () =>
        comTransacaoUsuarioNoBanco(banco!.db, DEMO_IDS.operadorSuporte, (tx) =>
          tx.execute(sql`
            select * from privado.abrir_acesso_suporte(
              ${gerarId()}::uuid,
              ${DEMO_IDS.espacoA}::uuid,
              '   ',
              ${gerarId()}::uuid
            )
          `),
        ),
      '22023',
    )

    // Ajuste 4: operador que já é rahz permanente no espaço recebe 409 e não ativa modoSuporte.
    const resConflito = await app.fetch(
      new Request(`http://localhost/api/rahz/espacos/${DEMO_IDS.espacoA}/suporte`, {
        method: 'POST',
        headers: { Cookie: cookiePermanente, 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: 'Tentativa em espaço onde já é permanente' }),
      }),
      env,
    )
    expect(resConflito.status).toBe(409)

    const resSelecionar = await app.fetch(
      new Request('http://localhost/api/espacos/ativo', {
        method: 'POST',
        headers: { Cookie: cookiePermanente, 'Content-Type': 'application/json' },
        body: JSON.stringify({ espacoId: DEMO_IDS.espacoA }),
      }),
      env,
    )
    expect(resSelecionar.status).toBe(200)
    const cookiePermanenteAtivo = mesclarCookies(cookiePermanente, resSelecionar)
    const resAtivoPermanente = await app.fetch(
      new Request('http://localhost/api/espacos/ativo', {
        headers: { Cookie: cookiePermanenteAtivo },
      }),
      env,
    )
    expect(resAtivoPermanente.status).toBe(200)
    const corpoAtivoPermanente = (await resAtivoPermanente.json()) as {
      espaco: { modoSuporte?: boolean }
    }
    expect(corpoAtivoPermanente.espaco.modoSuporte).toBeUndefined()

    // Não operador recebe 403 no HTTP e 42501 direto na função SQL.
    const resNaoOperador = await app.fetch(
      new Request(`http://localhost/api/rahz/espacos/${DEMO_IDS.espacoA}/suporte`, {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: 'Dono tentando abrir suporte' }),
      }),
      env,
    )
    expect(resNaoOperador.status).toBe(403)

    await esperarErroPg(
      () =>
        comTransacaoUsuarioNoBanco(banco!.db, DEMO_IDS.donoA, (tx) =>
          tx.execute(sql`
            select * from privado.abrir_acesso_suporte(
              ${gerarId()}::uuid,
              ${DEMO_IDS.espacoA}::uuid,
              'Tentativa sem permissão',
              ${gerarId()}::uuid
            )
          `),
        ),
      '42501',
    )

    // Espaço inexistente devolve 404; ID malformado devolve 400.
    const executarComoUsuario = <T>(usuarioId: string, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg))

    const resInexistente = await abrirAcessoSuporteComoOperador(
      executarComoUsuario,
      DEMO_IDS.operadorSuporte,
      gerarId(),
      { motivo: 'Espaço que não existe' },
    )
    expect(resInexistente.ok).toBe(false)
    if (!resInexistente.ok) expect(resInexistente.status).toBe(404)

    const resIdInvalido = await abrirAcessoSuporteComoOperador(
      executarComoUsuario,
      DEMO_IDS.operadorSuporte,
      'nao-e-uuid',
      { motivo: 'UUID inválido' },
    )
    expect(resIdInvalido.ok).toBe(false)
    if (!resIdInvalido.ok) expect(resIdInvalido.status).toBe(400)

    // Nenhum acesso novo foi gravado além dos dois históricos do seed.
    const totalAcessos = await banco.db.select().from(acessosSuporte)
    expect(totalAcessos).toHaveLength(2)
  })

  it('Sentry preserva os segmentos de rota de suporte e acessos da Rahz', () => {
    expect(
      normalizarCaminhoRota(`/rahz/espacos/${DEMO_IDS.espacoA}/suporte`),
    ).toBe('/rahz/espacos/:param/suporte')
    expect(
      normalizarCaminhoRota(`/api/rahz/espacos/${DEMO_IDS.espacoA}/suporte`),
    ).toBe('/api/rahz/espacos/:param/suporte')
    expect(normalizarCaminhoRota('/api/nucleo/acessos-suporte')).toBe('/api/nucleo/acessos-suporte')
    expect(normalizarCaminhoRota('/configuracoes/acessos-rahz')).toBe('/configuracoes/acessos-rahz')
  })
})

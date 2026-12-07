import { and, eq, ne, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { demoMarcacoes, gerarId } from '../blocos/nucleo/index.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../tests/banco/segundo-fator-teste.ts'
import { criarApp } from './app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from './autenticacao.ts'
import type { Bindings } from './bindings.ts'
import { criarRotasFila } from './fila.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from './transacao.ts'

const SEGREDO_FILA = 'segredo-de-teste-com-mais-de-32-caracteres-fun10-fila'

async function criarAmbienteFila() {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db)

  const codigos = new Map<string, string>()
  const tarefasBg: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_FILA,
    RESEND_API_KEY: 're_teste_fun10',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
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
      return new Response(JSON.stringify({ id: 'msg_fila' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefasBg.push(promessa)
    },
  })

  async function autenticar(email: string): Promise<string> {
    const pedir = await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      env,
    )
    expect(pedir.status).toBe(200)
    await Promise.all(tarefasBg.splice(0))
    const codigo = codigos.get(email)
    const verificar = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, codigo }),
      },
      env,
    )
    expect(verificar.status).toBe(200)
    return concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
    })
  }

  return { banco, app, env, autenticar }
}

describe('API de fila sem sinal (FUN.10)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('exige sessão (401), papel rahz (403), tipo registrado (404), espaço igual ao contexto (409) e valida limites de lote e tamanho (400)', async () => {
    const ctx = await criarAmbienteFila()
    banco = ctx.banco

    // Sem sessão -> 401.
    const semSessao = await ctx.app.request(
      'http://localhost/api/fila/demo-marcacao',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
      ctx.env,
    )
    expect(semSessao.status).toBe(401)

    // Papel dono e equipe -> 403 em POST e GET.
    const cookieDono = `${await ctx.autenticar(DEMO_EMAILS.donoA)}; espaco_ativo=${DEMO_IDS.espacoA}`
    const cookieEquipe = `${await ctx.autenticar(DEMO_EMAILS.equipeA)}; espaco_ativo=${DEMO_IDS.espacoA}`
    for (const cookie of [cookieDono, cookieEquipe]) {
      const postNegado = await ctx.app.request(
        'http://localhost/api/fila/demo-marcacao',
        {
          method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ espacoId: DEMO_IDS.espacoA, itens: [] }),
        },
        ctx.env,
      )
      expect(postNegado.status).toBe(403)

      const getNegado = await ctx.app.request(
        'http://localhost/api/fila/demo-marcacao',
        { headers: { Cookie: cookie } },
        ctx.env,
      )
      expect(getNegado.status).toBe(403)
    }

    const cookieRahzA = `${await ctx.autenticar(DEMO_EMAILS.membroAmbos)}; espaco_ativo=${DEMO_IDS.espacoA}`

    // Tipo desconhecido e nomes herdados do Object.prototype -> 404.
    for (const tipoInvalido of ['tipo-inexistente', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const respTipoInexistente = await ctx.app.request(
        `http://localhost/api/fila/${tipoInvalido}`,
        {
          method: 'POST',
          headers: { Cookie: cookieRahzA, 'Content-Type': 'application/json' },
          body: JSON.stringify({ espacoId: DEMO_IDS.espacoA, itens: [] }),
        },
        ctx.env,
      )
      expect(respTipoInexistente.status).toBe(404)
    }

    // Espaço divergente (cookie é A, corpo declara B) -> 409 sem gravar nada.
    const itemDivergente = {
      id: gerarId(),
      criadoEm: '2026-11-21T15:00:00.000Z',
      dados: { itemCodigo: 'demo-01', marcado: true, marcadoEm: '2026-11-21T15:00:00.000Z' },
    }
    const divergente = await ctx.app.request(
      'http://localhost/api/fila/demo-marcacao',
      {
        method: 'POST',
        headers: { Cookie: cookieRahzA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ espacoId: DEMO_IDS.espacoB, itens: [itemDivergente] }),
      },
      ctx.env,
    )
    expect(divergente.status).toBe(409)
    expect(await divergente.json()).toMatchObject({ error: { code: 'ESPACO_DIVERGENTE' } })
    expect(await banco.db.select().from(demoMarcacoes).where(eq(demoMarcacoes.id, itemDivergente.id))).toHaveLength(0)

    // Lote com mais de 50 itens -> 400.
    const muitosItens = Array.from({ length: 51 }, (_, idx) => ({
      id: gerarId(),
      criadoEm: '2026-11-21T15:00:00.000Z',
      dados: { itemCodigo: `demo-${String((idx % 10) + 1).padStart(2, '0')}`, marcado: true, marcadoEm: '2026-11-21T15:00:00.000Z' },
    }))
    const loteGrande = await ctx.app.request(
      'http://localhost/api/fila/demo-marcacao',
      {
        method: 'POST',
        headers: { Cookie: cookieRahzA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ espacoId: DEMO_IDS.espacoA, itens: muitosItens }),
      },
      ctx.env,
    )
    expect(loteGrande.status).toBe(400)

    // Corpo maior que 64 KB -> 400.
    const corpoGigante = JSON.stringify({
      espacoId: DEMO_IDS.espacoA,
      itens: [{ id: gerarId(), criadoEm: '2026-11-21T15:00:00.000Z', dados: { lixo: 'x'.repeat(70_000) } }],
    })
    const grandeDemais = await ctx.app.request(
      'http://localhost/api/fila/demo-marcacao',
      {
        method: 'POST',
        headers: { Cookie: cookieRahzA, 'Content-Type': 'application/json' },
        body: corpoGigante,
      },
      ctx.env,
    )
    expect(grandeDemais.status).toBe(400)
  })

  it('garante idempotência (aceito -> repetido), devolve recusado para ID existente em outro espaço sem vazar e isola erros por item no lote', async () => {
    const ctx = await criarAmbienteFila()
    banco = ctx.banco
    const sessaoRahz = await ctx.autenticar(DEMO_EMAILS.membroAmbos)
    const cookieRahzA = `${sessaoRahz}; espaco_ativo=${DEMO_IDS.espacoA}`
    const cookieRahzB = `${sessaoRahz}; espaco_ativo=${DEMO_IDS.espacoB}`

    const itens = Array.from({ length: 5 }, (_, idx) => ({
      id: gerarId(),
      criadoEm: '2026-11-21T15:00:00.000Z',
      dados: {
        itemCodigo: `demo-${String(idx + 1).padStart(2, '0')}`,
        marcado: true,
        marcadoEm: '2026-11-21T15:00:00.000Z',
      },
    }))

    // 1º envio no espaço A -> todos aceito.
    const primeiro = await ctx.app.request(
      'http://localhost/api/fila/demo-marcacao',
      {
        method: 'POST',
        headers: { Cookie: cookieRahzA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ espacoId: DEMO_IDS.espacoA, itens }),
      },
      ctx.env,
    )
    expect(primeiro.status).toBe(200)
    expect(await primeiro.json()).toEqual({
      resultados: itens.map((item) => ({ id: item.id, situacao: 'aceito' })),
    })

    // 2º envio idêntico no espaço A -> todos repetido e banco continua com 5 marcações.
    const segundo = await ctx.app.request(
      'http://localhost/api/fila/demo-marcacao',
      {
        method: 'POST',
        headers: { Cookie: cookieRahzA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ espacoId: DEMO_IDS.espacoA, itens }),
      },
      ctx.env,
    )
    expect(segundo.status).toBe(200)
    expect(await segundo.json()).toEqual({
      resultados: itens.map((item) => ({ id: item.id, situacao: 'repetido' })),
    })

    const gravadasA = await banco.db
      .select()
      .from(demoMarcacoes)
      .where(and(eq(demoMarcacoes.espacoId, DEMO_IDS.espacoA), ne(demoMarcacoes.itemCodigo, 'demo-seed')))
    expect(gravadasA).toHaveLength(5)

    // GET /api/fila/demo-marcacao lista só as 5 do espaço A.
    const listaA = await ctx.app.request(
      'http://localhost/api/fila/demo-marcacao',
      { headers: { Cookie: cookieRahzA } },
      ctx.env,
    )
    expect(listaA.status).toBe(200)
    const corpoListaA = (await listaA.json()) as { marcacoes: Array<{ id: string; itemCodigo: string }> }
    expect(corpoListaA.marcacoes).toHaveLength(5)

    // Mesmo ID de um item que já existe no espaço A enviado no espaço B -> recusado, sem gravar e sem revelar espaço A.
    const idColisao = itens[0]!.id
    const idValidoB = gerarId()
    const idInvalidoB = gerarId()
    const loteMistoB = await ctx.app.request(
      'http://localhost/api/fila/demo-marcacao',
      {
        method: 'POST',
        headers: { Cookie: cookieRahzB, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoB,
          itens: [
            {
              id: idColisao,
              criadoEm: '2026-11-21T15:01:00.000Z',
              dados: { itemCodigo: 'demo-01', marcado: true, marcadoEm: '2026-11-21T15:01:00.000Z' },
            },
            {
              id: idInvalidoB,
              criadoEm: '2026-11-21T15:01:00.000Z',
              dados: { itemCodigo: 'codigo-fora-da-lista', marcado: true, marcadoEm: '2026-11-21T15:01:00.000Z' },
            },
            {
              id: idValidoB,
              criadoEm: '2026-11-21T15:01:00.000Z',
              dados: { itemCodigo: 'demo-02', marcado: true, marcadoEm: '2026-11-21T15:01:00.000Z' },
            },
          ],
        }),
      },
      ctx.env,
    )
    expect(loteMistoB.status).toBe(200)
    const respMistoB = (await loteMistoB.json()) as {
      resultados: Array<{ id: string; situacao: string; codigo?: string; mensagem?: string }>
    }
    expect(respMistoB.resultados).toEqual([
      {
        id: idColisao,
        situacao: 'recusado',
        codigo: 'ITEM_RECUSADO',
        mensagem: 'Item não pôde ser registrado.',
      },
      {
        id: idInvalidoB,
        situacao: 'recusado',
        codigo: 'VALIDATION_FAILED',
        mensagem: 'Dados do item inválidos.',
      },
      {
        id: idValidoB,
        situacao: 'aceito',
      },
    ])

    // Item de A continua pertencendo ao espaço A; espaço B só recebeu o idValidoB.
    const linhaOriginalA = await banco.db.select().from(demoMarcacoes).where(eq(demoMarcacoes.id, idColisao))
    expect(linhaOriginalA).toHaveLength(1)
    expect(linhaOriginalA[0]?.espacoId).toBe(DEMO_IDS.espacoA)

    const gravadasB = await banco.db
      .select()
      .from(demoMarcacoes)
      .where(and(eq(demoMarcacoes.espacoId, DEMO_IDS.espacoB), ne(demoMarcacoes.itemCodigo, 'demo-seed')))
    expect(gravadasB.map((m) => m.id)).toEqual([idValidoB])
  })

  it('PRE.5: POST /api/fila/observacao exige equipe/bloco pessoas, grava com idempotência e recusa texto inválido ou cruzado sem vazar texto', async () => {
    const ctx = await criarAmbienteFila()
    banco = ctx.banco

    const aulaId = gerarId()
    await banco.db.execute(sql`
      insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, tipo)
      values (${aulaId}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, date '2026-11-19', time '17:00', 60, 'extra')
    `)

    const cookieEquipe = await ctx.autenticar(DEMO_EMAILS.equipeA)
    const idOk = gerarId()
    const idInvalido = gerarId()
    const textoSensivelInvalido = 'x'.repeat(1001)

    const envio1 = await ctx.app.request(
      'http://localhost/api/fila/observacao',
      {
        method: 'POST',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoA,
          itens: [
            {
              id: idOk,
              criadoEm: '2026-11-19T20:05:00.000Z',
              dados: {
                pessoaId: DEMO_IDS.filhoA1,
                compromissoId: aulaId,
                texto: 'Anotação de saúde pela fila.',
                saude: true,
              },
            },
            {
              id: idInvalido,
              criadoEm: '2026-11-19T20:06:00.000Z',
              dados: {
                pessoaId: DEMO_IDS.filhoA1,
                compromissoId: aulaId,
                texto: textoSensivelInvalido,
                saude: true,
              },
            },
          ],
        }),
      },
      ctx.env,
    )
    expect(envio1.status).toBe(200)
    expect(envio1.headers.get('Cache-Control')).toBe('no-store')
    const textoResp1 = await envio1.text()
    expect(textoResp1).not.toContain('xxxx')
    expect(JSON.parse(textoResp1)).toEqual({
      resultados: [
        { id: idOk, situacao: 'aceito' },
        {
          id: idInvalido,
          situacao: 'recusado',
          codigo: 'VALIDATION_FAILED',
          mensagem: 'Dados do item inválidos.',
        },
      ],
    })

    // Reenvio do mesmo item -> repetido (sem duplicar).
    const envio2 = await ctx.app.request(
      'http://localhost/api/fila/observacao',
      {
        method: 'POST',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoA,
          itens: [
            {
              id: idOk,
              criadoEm: '2026-11-19T20:05:00.000Z',
              dados: {
                pessoaId: DEMO_IDS.filhoA1,
                compromissoId: aulaId,
                texto: 'Anotação de saúde pela fila.',
                saude: true,
              },
            },
          ],
        }),
      },
      ctx.env,
    )
    expect(envio2.status).toBe(200)
    expect(await envio2.json()).toEqual({
      resultados: [{ id: idOk, situacao: 'repetido' }],
    })

    // Sem sessão -> 401.
    const semSessao = await ctx.app.request(
      'http://localhost/api/fila/observacao',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ espacoId: DEMO_IDS.espacoA, itens: [] }),
      },
      ctx.env,
    )
    expect(semSessao.status).toBe(401)

    // Papel abaixo de equipe (sem papel válido no contexto) -> 403.
    const appFila = criarRotasFila({
      executarTransacao: async () => {
        throw new Error('Não deveria consultar o banco')
      },
    })
    const semPapel = await appFila.request('/observacao', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ espacoId: DEMO_IDS.espacoA, itens: [] }),
    })
    expect(semPapel.status).toBe(403)
    expect(await semPapel.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })

    // Bloco pessoas desligado -> 404 (exigirBloco oculta bloco desligado).
    await banco.db.execute(sql`
      update public.espacos
      set blocos_ligados = array_remove(blocos_ligados, 'pessoas')
      where id = ${DEMO_IDS.espacoA}::uuid
    `)
    const semBloco = await ctx.app.request(
      'http://localhost/api/fila/observacao',
      {
        method: 'POST',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoA,
          itens: [
            {
              id: gerarId(),
              criadoEm: '2026-11-19T20:07:00.000Z',
              dados: {
                pessoaId: DEMO_IDS.filhoA1,
                compromissoId: aulaId,
                texto: 'Não deve gravar sem bloco.',
                saude: false,
              },
            },
          ],
        }),
      },
      ctx.env,
    )
    expect(semBloco.status).toBe(404)
  })
})

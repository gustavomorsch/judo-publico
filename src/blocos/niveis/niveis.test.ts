import { vincularPessoasAlocadas } from '../../../tests/banco/alocacoes-teste.ts'
import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { GANCHOS_CRIACAO_ESPACO } from '../../ganchos/index.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../pacotes/artes-marciais/index.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { criarEspacoComoOperador, gerarId } from '../nucleo/index.ts'
import { lerConfiguracaoNiveisPacote } from './config.ts'
import { niveis, progressoes } from './esquema.ts'
import {
  atualizarNivel,
  listarNiveis,
  listarProgressoes,
  nivelAtual,
  registrarProgressao,
  reordenarNiveis,
  TIPO_EVENTO_PROGRESSAO_REGISTRADA,
} from './servico.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const RAHZ_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }

const AGORA = new Date('2026-11-28T15:00:00.000Z')
const SEGREDO_TESTE = 'segredo-teste-niveis-faixas-com-mais-de-32-caracteres-123'

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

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

async function idNivel(banco: BancoTeste, espacoId: string, nome: string): Promise<string> {
  const linhas = await banco.db
    .select({ id: niveis.id })
    .from(niveis)
    .where(and(eq(niveis.espacoId, espacoId), eq(niveis.nome, nome)))
  expect(linhas).toHaveLength(1)
  return linhas[0]!.id
}

function extrairCookies(resposta: Response): string {
  const getSetCookie = (resposta.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  const lista = typeof getSetCookie === 'function' ? getSetCookie.call(resposta.headers) : []
  return lista.map((item) => item.split(';', 1)[0]!).filter(Boolean).join('; ')
}

function mesclarCookies(atual: string, novo: string): string {
  const mapa = new Map<string, string>()
  for (const bloco of [atual, novo]) {
    for (const parte of bloco.split(';')) {
      const limpo = parte.trim()
      if (!limpo) continue
      const idx = limpo.indexOf('=')
      if (idx > 0) mapa.set(limpo.slice(0, idx), limpo.slice(idx + 1))
    }
  }
  return [...mapa.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

async function prepararAppHttp(banco: BancoTeste) {
  const codigos: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: 're_teste_niveis',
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
      if (corpo.to?.[0] && match?.[1]) codigos.push({ email: corpo.to[0], codigo: match[1] })
      return new Response(JSON.stringify({ id: 'msg_niveis' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId: string): Promise<string> {
    const pedir = await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.41' },
        body: JSON.stringify({ email }),
      },
      env,
    )
    expect(pedir.status).toBe(200)
    await Promise.all(tarefas.splice(0))
    const codigo = codigos.findLast((item) => item.email === email)?.codigo
    expect(codigo).toMatch(/^\d{6}$/)

    const verificar = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.41' },
        body: JSON.stringify({ email, codigo }),
      },
      env,
    )
    expect(verificar.status).toBe(200)
    let cookie = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
    })

    const selecionar = await app.request(
      'http://localhost/api/espacos/ativo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ espacoId }),
      },
      env,
    )
    expect(selecionar.status).toBe(200)
    cookie = mesclarCookies(cookie, extrairCookies(selecionar))
    return cookie
  }

  return { app, env, autenticar }
}

describe('bloco niveis: faixas e graduações (NIV.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('o pacote de artes marciais traz a escala do judô infantil em ordem, começando pela branca', () => {
    const configuracao = lerConfiguracaoNiveisPacote(PACOTE_ARTES_MARCIAIS)
    expect(configuracao?.escala).toBe('judo_infantil')
    expect(configuracao?.niveis[0]?.nome).toBe('Branca')
    expect(configuracao?.niveis.map((n) => n.nome)).toContain('Branca ponta cinza')
    expect(lerConfiguracaoNiveisPacote({ configuracao: {} })).toBeNull()
    expect(() => lerConfiguracaoNiveisPacote({ configuracao: { niveis: { escala: 'judo', niveis: [] } } })).toThrow()
  })

  it('CA1: um espaço novo do pacote de artes marciais grava a escala em ordem pelo aoCriarEspaco, começando pela branca', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executarComoUsuario = <T>(usuarioId: string, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg))

    const criado = await criarEspacoComoOperador(
      executarComoUsuario,
      DEMO_IDS.membroAmbos,
      { nome: 'Escola Nova de Judô', pacoteId: PACOTE_ARTES_MARCIAIS.id, donoEmail: 'dono-niveis@demo.example' },
      { ganchos: GANCHOS_CRIACAO_ESPACO },
    )
    expect(criado.ok).toBe(true)
    if (!criado.ok) return

    const espacoId = criado.dados.espaco.id
    const gravados = await banco.db
      .select({ nome: niveis.nome, ordem: niveis.ordem, escala: niveis.escala, ativo: niveis.ativo })
      .from(niveis)
      .where(eq(niveis.espacoId, espacoId))
      .orderBy(niveis.ordem)
    const esperado = lerConfiguracaoNiveisPacote(PACOTE_ARTES_MARCIAIS)!.niveis.map((n) => n.nome)
    expect(gravados.map((n) => n.nome)).toEqual(esperado)
    expect(gravados[0]).toEqual({ nome: 'Branca', ordem: 1, escala: 'judo_infantil', ativo: true })
    expect(gravados.map((n) => n.ordem)).toEqual(esperado.map((_, i) => i + 1))

    // O dono do espaço novo enxerga a escala pela camada de serviço, sob RLS.
    const donoNovo = await banco.db.execute<{ usuario_id: string }>(
      sql`select usuario_id::text as usuario_id from public.membros where espaco_id = ${espacoId}::uuid and papel = 'dono'`,
    )
    const contextoDonoNovo: ContextoSessao = { usuarioId: donoNovo.rows[0]!.usuario_id, espacoId, papel: 'dono' }
    const lista = await listarNiveis(criarExecutor(banco), contextoDonoNovo)
    expect(lista.map((n) => n.nome)).toEqual(esperado)
  })

  it('CA2: nivelAtual devolve a faixa da progressão mais recente e há quantos meses, no fuso do espaço', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await vincularPessoasAlocadas(banco, [DEMO_IDS.pessoaA1, DEMO_IDS.pessoaA2])
    const executar = criarExecutor(banco)

    // Seed: Lucas tem Branca em 10/03/2025 e Amarela em 20/06/2026.
    const atual = await nivelAtual(executar, EQUIPE_A, DEMO_IDS.pessoaA1, { agora: AGORA })
    expect(atual).toMatchObject({ nivel: { nome: 'Amarela', ativo: true }, concedidaEm: '2026-06-20', meses: 5 })

    // 20/12 às 02:00 UTC ainda é 19/12 em São Paulo: continuam 5 meses completos.
    const fuso = await nivelAtual(executar, EQUIPE_A, DEMO_IDS.pessoaA1, {
      agora: new Date('2026-12-20T02:00:00.000Z'),
    })
    expect(fuso?.meses).toBe(5)
    const virada = await nivelAtual(executar, EQUIPE_A, DEMO_IDS.pessoaA1, {
      agora: new Date('2026-12-20T12:00:00.000Z'),
    })
    expect(virada?.meses).toBe(6)

    // Duas progressões no mesmo dia: vale a gravada por último.
    const laranja = await idNivel(banco, DEMO_IDS.espacoA, 'Amarela ponta laranja')
    const laranjaCheia = await idNivel(banco, DEMO_IDS.espacoA, 'Laranja')
    for (const nivelId of [laranja, laranjaCheia]) {
      const r = await registrarProgressao(
        executar,
        DONO_A,
        { pessoaId: DEMO_IDS.pessoaA1, nivelId, concedidaEm: '2026-11-28', origem: 'manual' },
        { agora: AGORA },
      )
      expect(r.ok).toBe(true)
    }
    const mesmoDia = await nivelAtual(executar, DONO_A, DEMO_IDS.pessoaA1, { agora: AGORA })
    expect(mesmoDia).toMatchObject({ nivel: { nome: 'Laranja' }, concedidaEm: '2026-11-28', meses: 0 })

    // Sem progressão: null. Pessoa de outro espaço: null (RLS), sem vazar a faixa do espaço B.
    expect(await nivelAtual(executar, DONO_A, DEMO_IDS.maeA, { agora: AGORA })).toBeNull()
    expect(await nivelAtual(executar, DONO_A, DEMO_IDS.pessoaB1, { agora: AGORA })).toBeNull()
    expect(await nivelAtual(executar, DONO_B, DEMO_IDS.pessoaB1, { agora: AGORA })).toMatchObject({
      nivel: { nome: 'Cinza' },
    })
  })

  it('CA3: o banco recusa uma progressão para um nível de outro espaço, mesmo sem RLS no caminho', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const nivelB = await idNivel(banco, DEMO_IDS.espacoB, 'Branca')
    const linha = {
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: DEMO_IDS.pessoaA1,
      nivelId: nivelB,
      concedidaEm: '2026-11-01',
      concedidaPor: DEMO_IDS.donoA,
      origem: 'manual' as const,
    }

    // Conexão dona do banco (sem RLS): a chave estrangeira composta barra sozinha.
    await esperarErroPg(() => banco!.db.insert(progressoes).values(linha), '23503')
    // Pela sessão do dono A, também.
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, DONO_A, (tx) => tx.insert(progressoes).values({ ...linha, id: gerarId() })),
      '23503',
    )
    // Pela camada de serviço, o nível de B nem é encontrado no espaço A.
    const r = await registrarProgressao(
      criarExecutor(banco),
      DONO_A,
      { pessoaId: DEMO_IDS.pessoaA1, nivelId: nivelB, concedidaEm: '2026-11-01', origem: 'manual' },
      { agora: AGORA },
    )
    expect(r).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' })
    const total = await banco.db.select().from(progressoes).where(eq(progressoes.nivelId, nivelB))
    expect(total).toHaveLength(0)
  })

  it('CA4: faixa desativada pelo dono some das novas graduações e continua no histórico de quem a teve', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await vincularPessoasAlocadas(banco, [DEMO_IDS.pessoaA1, DEMO_IDS.pessoaA2])
    const executar = criarExecutor(banco)
    const ponta = await idNivel(banco, DEMO_IDS.espacoA, 'Branca ponta cinza')

    // Seed: Marina tem a Branca ponta cinza.
    const desativado = await atualizarNivel(executar, DONO_A, ponta, { ativo: false })
    expect(desativado).toMatchObject({ ok: true, dados: { id: ponta, ativo: false } })

    const ativos = await listarNiveis(executar, EQUIPE_A)
    expect(ativos.map((n) => n.id)).not.toContain(ponta)
    const todos = await listarNiveis(executar, DONO_A, { incluirInativos: true })
    expect(todos.find((n) => n.id === ponta)).toMatchObject({ ativo: false })

    const nova = await registrarProgressao(
      executar,
      DONO_A,
      { pessoaId: DEMO_IDS.pessoaA1, nivelId: ponta, concedidaEm: '2026-11-20', origem: 'exame' },
      { agora: AGORA },
    )
    expect(nova).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    // Histórico intacto: Marina continua com a faixa desativada como atual e no histórico.
    expect(await nivelAtual(executar, DONO_A, DEMO_IDS.pessoaA2, { agora: AGORA })).toMatchObject({
      nivel: { id: ponta, ativo: false },
    })
    const historico = await listarProgressoes(executar, EQUIPE_A, DEMO_IDS.pessoaA2)
    expect(historico.map((p) => p.nivel.id)).toEqual([ponta])

    // A importação pode trazer quem já teve a faixa antiga.
    const importada = await registrarProgressao(
      executar,
      DONO_A,
      { pessoaId: DEMO_IDS.pessoaA1, nivelId: ponta, concedidaEm: '2025-09-01', origem: 'importacao', concedidaPor: null },
      { agora: AGORA },
    )
    expect(importada.ok).toBe(true)

    const reativado = await atualizarNivel(executar, DONO_A, ponta, { ativo: true })
    expect(reativado).toMatchObject({ ok: true, dados: { ativo: true } })
  })

  it('registrarProgressao grava quem concedeu, recusa data futura e avisa com evento sem a observação', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const azul = await idNivel(banco, DEMO_IDS.espacoA, 'Azul')

    const futura = await registrarProgressao(
      executar,
      DONO_A,
      { pessoaId: DEMO_IDS.pessoaA2, nivelId: azul, concedidaEm: '2026-11-29', origem: 'manual' },
      { agora: AGORA },
    )
    expect(futura).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    const gravada = await registrarProgressao(
      executar,
      RAHZ_A,
      {
        pessoaId: DEMO_IDS.pessoaA2,
        nivelId: azul,
        concedidaEm: '2026-11-28',
        origem: 'exame',
        concedidaPor: DEMO_IDS.donoA,
        observacao: '  Exame de dezembro  ',
      },
      { agora: AGORA },
    )
    expect(gravada.ok).toBe(true)
    if (!gravada.ok) return

    const [linha] = await banco.db.select().from(progressoes).where(eq(progressoes.id, gravada.dados.id))
    expect(linha).toMatchObject({ concedidaPor: DEMO_IDS.donoA, origem: 'exame', observacao: 'Exame de dezembro' })

    const semConcedente = await registrarProgressao(
      executar,
      DONO_A,
      { pessoaId: DEMO_IDS.pessoaA1, nivelId: azul, concedidaEm: '2026-11-27', origem: 'manual' },
      { agora: AGORA },
    )
    expect(semConcedente.ok).toBe(true)
    if (!semConcedente.ok) return
    const [linhaPadrao] = await banco.db.select().from(progressoes).where(eq(progressoes.id, semConcedente.dados.id))
    expect(linhaPadrao?.concedidaPor).toBe(DEMO_IDS.donoA)

    const eventos = await banco.db.execute<{ tipo: string; pessoa_id: string; alvo_id: string; dados: Record<string, unknown> }>(
      sql`select tipo, pessoa_id::text as pessoa_id, alvo_id::text as alvo_id, dados from public.eventos where alvo_id = ${gravada.dados.id}::uuid`,
    )
    expect(eventos.rows).toEqual([
      {
        tipo: TIPO_EVENTO_PROGRESSAO_REGISTRADA,
        pessoa_id: DEMO_IDS.pessoaA2,
        alvo_id: gravada.dados.id,
        dados: { nivelId: azul, origem: 'exame' },
      },
    ])
    expect(JSON.stringify(eventos.rows)).not.toContain('dezembro')

    // Concedente que não é membro do espaço é recusado pela chave composta.
    const estranho = await registrarProgressao(
      executar,
      DONO_A,
      { pessoaId: DEMO_IDS.pessoaA1, nivelId: azul, concedidaEm: '2026-11-27', origem: 'manual', concedidaPor: DEMO_IDS.donoB },
      { agora: AGORA },
    )
    expect(estranho).toMatchObject({ ok: false, status: 404 })
  })

  it('reordena a escala inteira numa transação e recusa lista incompleta, repetida ou de outro espaço', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const atuais = await listarNiveis(executar, DONO_A, { incluirInativos: true })
    const ids = atuais.map((n) => n.id)
    const invertidos = [...ids].reverse()

    const ok = await reordenarNiveis(executar, DONO_A, { escala: 'judo_infantil', ids: invertidos })
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(ok.dados.map((n) => n.id)).toEqual(invertidos)
    expect(ok.dados.map((n) => n.ordem)).toEqual(invertidos.map((_, i) => i + 1))

    expect(await reordenarNiveis(executar, DONO_A, { escala: 'judo_infantil', ids: ids.slice(1) })).toMatchObject({
      ok: false,
      status: 409,
    })
    expect(
      await reordenarNiveis(executar, DONO_A, { escala: 'judo_infantil', ids: [ids[0]!, ids[0]!] }),
    ).toMatchObject({ ok: false, status: 400 })
    expect(await reordenarNiveis(executar, DONO_B, { escala: 'judo_infantil', ids })).toMatchObject({
      ok: false,
      status: 409,
    })
    expect(await reordenarNiveis(executar, DONO_A, { escala: 'outra_escala', ids })).toMatchObject({
      ok: false,
      status: 404,
    })

    // Espaço B segue com a ordem original.
    const b = await listarNiveis(executar, DONO_B)
    expect(b[0]?.nome).toBe('Branca')
  })

  it('RLS: equipe lê mas não grava; ninguém apaga; progressões não se editam; espaco_id não muda', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await vincularPessoasAlocadas(banco, [DEMO_IDS.pessoaA1, DEMO_IDS.pessoaA2])
    const executar = criarExecutor(banco)
    const branca = await idNivel(banco, DEMO_IDS.espacoA, 'Branca')

    expect((await listarNiveis(executar, EQUIPE_A)).length).toBeGreaterThan(0)
    expect(await listarProgressoes(executar, EQUIPE_A, DEMO_IDS.pessoaA1)).toHaveLength(2)

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, EQUIPE_A, (tx) =>
          tx.insert(niveis).values({ espacoId: DEMO_IDS.espacoA, escala: 'judo_infantil', nome: 'Extra', ordem: 99 }),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, EQUIPE_A, (tx) =>
          tx.insert(progressoes).values({
            espacoId: DEMO_IDS.espacoA,
            pessoaId: DEMO_IDS.pessoaA2,
            nivelId: branca,
            concedidaEm: '2026-11-01',
            concedidaPor: DEMO_IDS.equipeA,
            origem: 'manual',
          }),
        ),
      '42501',
    )
    // Equipe não enxerga a linha para atualizar: o serviço responde 404 e nada muda.
    expect(await atualizarNivel(executar, EQUIPE_A, branca, { ativo: false })).toMatchObject({ ok: false, status: 404 })
    const [aindaAtivo] = await banco.db.select({ ativo: niveis.ativo }).from(niveis).where(eq(niveis.id, branca))
    expect(aindaAtivo?.ativo).toBe(true)

    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, DONO_A, (tx) => tx.delete(niveis).where(eq(niveis.id, branca))),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, DONO_A, (tx) => tx.delete(progressoes).where(eq(progressoes.espacoId, DEMO_IDS.espacoA))),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.update(progressoes).set({ concedidaEm: '2020-01-01' }).where(eq(progressoes.espacoId, DEMO_IDS.espacoA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () => comTransacaoNoBanco(banco!.db, DONO_A, (tx) => tx.execute(sql`truncate table public.niveis`)),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.update(niveis).set({ espacoId: DEMO_IDS.espacoB }).where(eq(niveis.id, branca)),
        ),
      '42501',
    )
    // Mesmo pela conexão dona, o gatilho impede trocar o espaço.
    await esperarErroPg(() => banco!.db.update(niveis).set({ espacoId: DEMO_IDS.espacoB }).where(eq(niveis.id, branca)), '42501')
  })

  it('rotas: equipe lista só as ativas e recebe 403 ao desativar ou reordenar; dono desativa e reordena', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = await prepararAppHttp(banco)
    const branca = await idNivel(banco, DEMO_IDS.espacoA, 'Branca')
    const ponta = await idNivel(banco, DEMO_IDS.espacoA, 'Branca ponta cinza')

    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const pedir = (cookie: string, caminho: string, init: RequestInit = {}) =>
      app.request(
        `http://localhost${caminho}`,
        { ...init, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(init.headers ?? {}) } },
        env,
      )

    const desativar = await pedir(cookieDono, `/api/niveis/${ponta}`, { method: 'PATCH', body: JSON.stringify({ ativo: false }) })
    expect(desativar.status).toBe(200)
    expect(((await desativar.json()) as { nivel: { ativo: boolean } }).nivel.ativo).toBe(false)

    const listaEquipe = await pedir(cookieEquipe, '/api/niveis')
    expect(listaEquipe.status).toBe(200)
    const corpoEquipe = (await listaEquipe.json()) as { niveis: Array<{ id: string }> }
    expect(corpoEquipe.niveis.map((n) => n.id)).not.toContain(ponta)
    expect(corpoEquipe.niveis[0]?.id).toBe(branca)

    const listaDono = await pedir(cookieDono, '/api/niveis?incluirInativos=true')
    const corpoDono = (await listaDono.json()) as { niveis: Array<{ id: string; ativo: boolean }> }
    expect(corpoDono.niveis.find((n) => n.id === ponta)?.ativo).toBe(false)

    expect(
      (await pedir(cookieEquipe, `/api/niveis/${branca}`, { method: 'PATCH', body: JSON.stringify({ ativo: false }) })).status,
    ).toBe(403)
    const ids = corpoDono.niveis.map((n) => n.id)
    expect(
      (await pedir(cookieEquipe, '/api/niveis/ordem', { method: 'PUT', body: JSON.stringify({ escala: 'judo_infantil', ids }) }))
        .status,
    ).toBe(403)

    const trocados = [ids[1]!, ids[0]!, ...ids.slice(2)]
    const reordenar = await pedir(cookieDono, '/api/niveis/ordem', {
      method: 'PUT',
      body: JSON.stringify({ escala: 'judo_infantil', ids: trocados }),
    })
    expect(reordenar.status).toBe(200)
    expect(((await reordenar.json()) as { niveis: Array<{ id: string }> }).niveis.map((n) => n.id)).toEqual(trocados)

    expect((await pedir(cookieDono, '/api/niveis/nao-e-id', { method: 'PATCH', body: JSON.stringify({ ativo: true }) })).status).toBe(400)
    expect((await pedir(cookieDono, `/api/niveis/${branca}`, { method: 'PATCH', body: JSON.stringify({ nome: 'X' }) })).status).toBe(400)
    expect(
      (await pedir(cookieDono, `/api/niveis/${gerarId()}`, { method: 'PATCH', body: JSON.stringify({ ativo: true }) })).status,
    ).toBe(404)
  })
})

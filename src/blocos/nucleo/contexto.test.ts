import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { esquemaSelecionarEspaco } from '../../lib/validacao-espaco.ts'
import { comBancoAuthNoBanco } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import { comTransacaoUsuarioNoBanco } from '../../servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import {
  lerCookieEspacoAtivo,
  listarMeusEspacosNoBanco,
  listarMeusEspacosComPacoteNoBanco,
  montarCookieEspacoAtivo,
  montarCookieLimparEspacoAtivo,
  obterContexto,
  selecionarEspacoAtivo,
} from './contexto.ts'
import { BLOCOS } from '../../pacotes/tipos.ts'
import { espacos, membros } from './esquema.ts'

const configuracaoPadrao = { pacoteId: 'artes-marciais', pacoteVersao: '1.0.0', blocosLigados: [...BLOCOS] }

describe('privado.meus_espacos() e nucleo.obterContexto()', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('privado.meus_espacos() devolve só espaços do usuário e nunca vaza espaço alheio', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const espacosDonoA = await comTransacaoUsuarioNoBanco(banco.db, DEMO_IDS.donoA, listarMeusEspacosNoBanco)
    expect(espacosDonoA).toEqual([
      { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'dono' },
    ])

    const espacosDonoB = await comTransacaoUsuarioNoBanco(banco.db, DEMO_IDS.donoB, listarMeusEspacosNoBanco)
    expect(espacosDonoB).toEqual([
      { id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo', papel: 'dono' },
    ])

    const espacosAmbos = await comTransacaoUsuarioNoBanco(banco.db, DEMO_IDS.membroAmbos, listarMeusEspacosNoBanco)
    expect(espacosAmbos).toEqual([
      { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'rahz' },
      { id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo', papel: 'rahz' },
    ])

    // Sem app.usuario_id ou com valor inválido, devolve zero linhas.
    const semSessao = await banco.db.transaction(async (tx) => {
      await tx.execute(sql`set local role app_usuario`)
      const vazio = await listarMeusEspacosNoBanco(tx)
      await tx.execute(sql`select pg_catalog.set_config('app.usuario_id', 'invalido', true)`)
      const invalido = await listarMeusEspacosNoBanco(tx)
      return { vazio, invalido }
    })
    expect(semSessao).toEqual({ vazio: [], invalido: [] })

    // Dentro de comTransacaoUsuario (sem app.espaco_id), SELECT direto em espacos continua bloqueado pela RLS.
    const direto = await comTransacaoUsuarioNoBanco(banco.db, DEMO_IDS.donoA, (tx) => tx.select().from(espacos))
    expect(direto).toEqual([])

    // Papel app_auth não tem permissão para executar privado.meus_espacos().
    let erroAppAuth: unknown
    try {
      await comBancoAuthNoBanco(banco.db, (tx) => tx.execute(sql`select * from privado.meus_espacos()`))
    } catch (erro) {
      erroAppAuth = erro
    }
    expect(extrairCodigoErroBanco(erroAppAuth)).toBe('42501')
  })

  it('a leitura expandida respeita os quatro usuários e fecha sem identidade válida', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    for (const [usuarioId, esperados] of [
      [DEMO_IDS.donoA, [{ id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'dono' }]],
      [DEMO_IDS.equipeA, [{ id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'equipe' }]],
      [DEMO_IDS.donoB, [{ id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo', papel: 'dono' }]],
      [DEMO_IDS.membroAmbos, [
        { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'rahz' },
        { id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo', papel: 'rahz' },
      ]],
    ] as const) {
      expect(await comTransacaoUsuarioNoBanco(banco.db, usuarioId, listarMeusEspacosComPacoteNoBanco))
        .toEqual(esperados.map((espaco) => ({ ...espaco, ...configuracaoPadrao })))
    }
    for (const usuario of ['', 'invalido', '019a0000-0000-7000-8000-000000009999']) {
      const lista = await banco.db.transaction(async (tx) => {
        await tx.execute(sql`set local role app_usuario`)
        await tx.execute(sql`select pg_catalog.set_config('app.usuario_id', ${usuario}, true)`)
        return listarMeusEspacosComPacoteNoBanco(tx)
      })
      expect(lista).toEqual([])
    }
    expect(await comTransacaoUsuarioNoBanco(banco.db, DEMO_IDS.donoA, (tx) => tx.select().from(espacos))).toEqual([])
  })

  it('valida o cookie espaco_ativo como UUID antes de ir ao banco e retorna 403 limpando o cookie', async () => {
    const executarComoUsuario = vi.fn()
    const resultado = await obterContexto({
      usuarioId: DEMO_IDS.donoA,
      headers: new Headers({ cookie: 'espaco_ativo=nao-e-um-uuid' }),
      executarComoUsuario,
    })

    expect(resultado).toEqual({ ok: false, tipo: 'FORBIDDEN', limparCookie: true })
    expect(executarComoUsuario).not.toHaveBeenCalled()
  })

  it('sem cookie, seleciona automaticamente quando há 1 espaço e pede escolha quando há 2', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const resultadoUnico = await obterContexto({
      usuarioId: DEMO_IDS.donoA,
      headers: new Headers(),
      executarComoUsuario: (uid, fn) => comTransacaoUsuarioNoBanco(banco!.db, uid, fn),
    })
    expect(resultadoUnico).toEqual({
      ok: true,
      contexto: { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' },
      espaco: { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'dono', ...configuracaoPadrao, dicionario: {} },
      definirCookie: true,
    })

    const resultadoMultiplos = await obterContexto({
      usuarioId: DEMO_IDS.membroAmbos,
      headers: new Headers(),
      executarComoUsuario: (uid, fn) => comTransacaoUsuarioNoBanco(banco!.db, uid, fn),
    })
    expect(resultadoMultiplos).toEqual({
      ok: false,
      tipo: 'ESPACO_NAO_SELECIONADO',
      limparCookie: false,
    })
  })

  it('recusa com FORBIDDEN e limpa cookie quando o espaço é alheio ou o vínculo foi removido', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const alheio = await obterContexto({
      usuarioId: DEMO_IDS.donoA,
      headers: new Headers({ cookie: `espaco_ativo=${DEMO_IDS.espacoB}` }),
      executarComoUsuario: (uid, fn) => comTransacaoUsuarioNoBanco(banco!.db, uid, fn),
    })
    expect(alheio).toEqual({ ok: false, tipo: 'FORBIDDEN', limparCookie: true })

    // Remove o vínculo de membroAmbos no espaço B e confirma recusa imediata.
    await banco.db
      .delete(membros)
      .where(and(eq(membros.espacoId, DEMO_IDS.espacoB), eq(membros.usuarioId, DEMO_IDS.membroAmbos)))

    const revogado = await obterContexto({
      usuarioId: DEMO_IDS.membroAmbos,
      headers: new Headers({ cookie: `espaco_ativo=${DEMO_IDS.espacoB}` }),
      executarComoUsuario: (uid, fn) => comTransacaoUsuarioNoBanco(banco!.db, uid, fn),
    })
    expect(revogado).toEqual({ ok: false, tipo: 'FORBIDDEN', limparCookie: true })
  })

  it('selecionarEspacoAtivo só aceita espaços em que o usuário é membro e usa o papel do banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const ok = await selecionarEspacoAtivo({
      usuarioId: DEMO_IDS.membroAmbos,
      espacoId: DEMO_IDS.espacoB,
      executarComoUsuario: (uid, fn) => comTransacaoUsuarioNoBanco(banco!.db, uid, fn),
    })
    expect(ok).toEqual({
      ok: true,
      espaco: { id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo', papel: 'rahz', ...configuracaoPadrao, dicionario: {} },
    })

    const negado = await selecionarEspacoAtivo({
      usuarioId: DEMO_IDS.donoA,
      espacoId: DEMO_IDS.espacoB,
      executarComoUsuario: (uid, fn) => comTransacaoUsuarioNoBanco(banco!.db, uid, fn),
    })
    expect(negado).toEqual({ ok: false, tipo: 'FORBIDDEN', limparCookie: true })
  })

  it('carrega o pacote do espaço escolhido na única consulta de contexto, sem incluir marca', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await banco.db.update(espacos).set({ blocosLigados: ['nucleo', 'agenda'], marca: { telefone: '+5500000000000' } })
      .where(eq(espacos.id, DEMO_IDS.espacoA))
    await banco.db.update(espacos).set({ blocosLigados: ['nucleo', 'pessoas'] })
      .where(eq(espacos.id, DEMO_IDS.espacoB))

    const consultas = vi.fn()
    const executarComoUsuario = <T,>(uid: string, fn: (tx: { execute: (query: ReturnType<typeof sql>) => Promise<unknown> }) => Promise<T>) =>
      comTransacaoUsuarioNoBanco(banco!.db, uid, (tx) => fn({ execute: (query) => {
        consultas()
        return tx.execute(query)
      } }))
    const contextoA = await obterContexto({
      usuarioId: DEMO_IDS.membroAmbos,
      headers: new Headers({ cookie: `espaco_ativo=${DEMO_IDS.espacoA}` }),
      executarComoUsuario,
    })
    expect(consultas).toHaveBeenCalledTimes(1)
    expect(contextoA).toEqual({
      ok: true, contexto: { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' },
      espaco: { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'rahz', ...configuracaoPadrao, blocosLigados: ['nucleo', 'agenda'], dicionario: {} },
      definirCookie: false,
    })
    const contextoB = await selecionarEspacoAtivo({ usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, executarComoUsuario })
    expect(consultas).toHaveBeenCalledTimes(2)
    expect(contextoB).toEqual({
      ok: true,
      espaco: { id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo', papel: 'rahz', ...configuracaoPadrao, blocosLigados: ['nucleo', 'pessoas'], dicionario: {} },
    })
  })

  it('monta e lê o cookie espaco_ativo só com o UUID e atributos de segurança', () => {
    const seguro = montarCookieEspacoAtivo(DEMO_IDS.espacoA, true)
    expect(seguro).toBe(`espaco_ativo=${DEMO_IDS.espacoA}; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax; Secure`)

    const local = montarCookieEspacoAtivo(DEMO_IDS.espacoA, false)
    expect(local).toBe(`espaco_ativo=${DEMO_IDS.espacoA}; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax`)

    const limpo = montarCookieLimparEspacoAtivo(true)
    expect(limpo).toBe('espaco_ativo=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax; Secure')

    expect(lerCookieEspacoAtivo(new Headers({ cookie: `outro=1; espaco_ativo=${DEMO_IDS.espacoB}` }))).toBe(
      DEMO_IDS.espacoB,
    )
    expect(lerCookieEspacoAtivo(new Headers())).toBeUndefined()
    expect(esquemaSelecionarEspaco.safeParse({ espacoId: DEMO_IDS.espacoA }).success).toBe(true)
    expect(esquemaSelecionarEspaco.safeParse({ espacoId: 'invalido' }).success).toBe(false)
  })
})

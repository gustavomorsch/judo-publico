import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import {
  comTransacaoNoBanco,
  comTransacaoSistemaNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import {
  atualizarConexao,
  conexoes,
  gerarChaveCifraConexaoBase64,
  listarConexoes,
  obterConexaoAtiva,
  obterCredencialConexaoSistemaNoBanco,
  salvarConexao,
  TIPOS_EVENTO_INTEGRACOES,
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

describe('serviço, criptografia e isolamento da tabela conexoes (INT.1, PGlite)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  function criarExecutor(db: BancoTeste['db']) {
    return <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
  }

  it('CA3: cifra credencial antes de gravar em conexoes, não expõe texto aberto no banco nem nos logs e decifra apenas sob app_sistema', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    const chave = gerarChaveCifraConexaoBase64()
    const credencialAberta = ['token', 'provedor', 'sentinela', gerarId()].join('_')
    const spyLog = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const spyError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const spyWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    const executar = criarExecutor(banco.db)
    const resultado = await salvarConexao(
      executar,
      CENARIO_DEMO.donoA,
      {
        tipo: 'whatsapp',
        provedor: 'meta',
        credencial: credencialAberta,
        situacao: 'ativa',
      },
      { chaveCifra: chave },
    )

    expect(resultado.ok).toBe(true)
    if (!resultado.ok) return
    expect(resultado.dados).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      tipo: 'whatsapp',
      provedor: 'meta',
      situacao: 'ativa',
    })
    // Resposta do serviço nunca inclui credencialCifrada nem o texto aberto.
    expect('credencialCifrada' in resultado.dados).toBe(false)
    expect(JSON.stringify(resultado.dados)).not.toContain(credencialAberta)

    // Inspeção direta no banco (como dono das tabelas): valor armazenado está cifrado no envelope v1.
    const [linhaBruta] = await banco.db
      .select()
      .from(conexoes)
      .where(eq(conexoes.id, resultado.dados.id))
    expect(linhaBruta?.credencialCifrada).toMatch(/^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/)
    expect(linhaBruta?.credencialCifrada).not.toContain(credencialAberta)
    expect(linhaBruta?.credencialCifrada).not.toContain(btoa(credencialAberta))

    // Evento gravado na mesma transação não contém credencial nem ciphertext.
    const [eventoSalvo] = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.alvoId, resultado.dados.id))
    expect(eventoSalvo?.tipo).toBe(TIPOS_EVENTO_INTEGRACOES.conexaoSalva)
    expect(JSON.stringify(eventoSalvo?.dados)).not.toContain(credencialAberta)
    expect(JSON.stringify(eventoSalvo?.dados)).not.toContain(linhaBruta!.credencialCifrada!)

    // Somente app_sistema lê e decifra a credencial sob RLS do próprio espaço.
    const decifradaA = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      obterCredencialConexaoSistemaNoBanco(
        tx as unknown as TransacaoNodePg,
        DEMO_IDS.espacoA,
        'whatsapp',
        chave,
      ),
    )
    expect(decifradaA?.credencial).toBe(credencialAberta)
    expect(decifradaA?.conexao.id).toBe(resultado.dados.id)

    // app_sistema no espaço B não enxerga a conexão do espaço A.
    const decifradaB = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoB, (tx) =>
      obterCredencialConexaoSistemaNoBanco(
        tx as unknown as TransacaoNodePg,
        DEMO_IDS.espacoB,
        'whatsapp',
        chave,
      ),
    )
    expect(decifradaB).toBeNull()

    // Nada da credencial nem da chave foi emitido em logs.
    const saidasConsole = [
      ...spyLog.mock.calls,
      ...spyError.mock.calls,
      ...spyWarn.mock.calls,
    ].map((args) => args.map(String).join(' ')).join('\n')
    expect(saidasConsole).not.toContain(credencialAberta)
    expect(saidasConsole).not.toContain(chave)
  })

  it('defesa em profundidade: app_usuario nunca lê credencial_cifrada (42501) e banco recusa texto aberto (23514)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const conexoesAntes = await banco.db.select().from(conexoes)

    // Mesmo dono e rahz recebem 42501 ao tentar SELECT credencial_cifrada ou SELECT *.
    for (const contexto of [CENARIO_DEMO.donoA, CENARIO_DEMO.membroAmbosAtivoA]) {
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`select credencial_cifrada from public.conexoes`),
          ),
        '42501',
      )
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`select * from public.conexoes`),
          ),
        '42501',
      )
    }

    // Banco recusa texto aberto direto na coluna credencial_cifrada e recusa NULL fora do provedor falso.
    await esperarErroPg(
      () =>
        banco!.db.insert(conexoes).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          tipo: 'whatsapp',
          provedor: 'meta',
          credencialCifrada: 'texto-aberto-proibido-sem-envelope',
          situacao: 'inativa',
        }),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.insert(conexoes).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          tipo: 'whatsapp',
          provedor: 'meta',
          credencialCifrada: null,
          situacao: 'inativa',
        }),
      '23514',
    )

    expect(await banco.db.select().from(conexoes)).toEqual(conexoesAntes)
  })

  it('CA4: com papel equipe, conexoes devolve zero linhas, gravação é bloqueada e eventos de integração ficam ocultos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco.db)
    const chave = gerarChaveCifraConexaoBase64()

    // Dono vê a conexão semeada do espaço A e grava uma nova conexão de WhatsApp.
    const listaDono = await listarConexoes(executar, CENARIO_DEMO.donoA)
    expect(listaDono.length).toBeGreaterThan(0)
    expect(listaDono.every((c) => c.espacoId === DEMO_IDS.espacoA)).toBe(true)

    const salva = await salvarConexao(
      executar,
      CENARIO_DEMO.donoA,
      { tipo: 'whatsapp', provedor: 'meta', credencial: ['cred', gerarId()].join('_') },
      { chaveCifra: chave },
    )
    expect(salva.ok).toBe(true)

    // Equipe recebe zero linhas pelo serviço e por SQL direto sob RLS.
    expect(await listarConexoes(executar, CENARIO_DEMO.equipeA)).toEqual([])
    expect(await obterConexaoAtiva(executar, CENARIO_DEMO.equipeA, 'pagamento')).toBeNull()
    const linhasEquipe = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx.execute(sql`select id from public.conexoes`),
    )
    expect(linhasEquipe.rows).toEqual([])

    // Equipe não consegue gravar via serviço (403) nem via SQL direto (42501).
    const tentativaServico = await salvarConexao(
      executar,
      CENARIO_DEMO.equipeA,
      { tipo: 'google', provedor: 'falso' },
    )
    expect(tentativaServico).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' })

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, CENARIO_DEMO.equipeA, (tx) =>
          tx.insert(conexoes).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            tipo: 'google',
            provedor: 'falso',
            credencialCifrada: null,
            situacao: 'inativa',
          }),
        ),
      '42501',
    )

    // Equipe não enxerga eventos de conexões na tabela eventos.
    const eventosEquipe = await comTransacaoNoBanco(banco.db, CENARIO_DEMO.equipeA, (tx) =>
      tx
        .select({ tipo: eventos.tipo })
        .from(eventos)
        .where(eq(eventos.tipo, TIPOS_EVENTO_INTEGRACOES.conexaoSalva)),
    )
    expect(eventosEquipe).toEqual([])
  })

  it('falha fechado sem CONEXOES_CHAVE_CIFRA para provedor real, mas funciona para provedor falso e rotaciona credencial com novo IV', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco.db)

    // Sem chave: provedor real falha fechado com 503.
    const semChave = await salvarConexao(executar, CENARIO_DEMO.donoA, {
      tipo: 'whatsapp',
      provedor: 'meta',
      credencial: ['cred', gerarId()].join('_'),
    })
    expect(semChave).toMatchObject({ ok: false, status: 503, code: 'SERVICO_INDISPONIVEL' })

    // Sem chave: provedor falso grava sem credencial e lê normalmente sob app_sistema.
    const falsoGoogle = await salvarConexao(executar, CENARIO_DEMO.donoA, {
      tipo: 'google',
      provedor: 'falso',
      situacao: 'ativa',
    })
    expect(falsoGoogle.ok).toBe(true)

    const leituraSistemaFalso = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      obterCredencialConexaoSistemaNoBanco(
        tx as unknown as TransacaoNodePg,
        DEMO_IDS.espacoA,
        'pagamento',
        undefined,
      ),
    )
    expect(leituraSistemaFalso).toMatchObject({
      conexao: { id: DEMO_IDS.conexaoPagamentoFalsoA, provedor: 'falso', situacao: 'ativa' },
      credencial: null,
    })

    // Conflito quando já existe conexão ativa do mesmo tipo (409).
    const duplicadaAtiva = await salvarConexao(executar, CENARIO_DEMO.donoA, {
      tipo: 'pagamento',
      provedor: 'falso',
      situacao: 'ativa',
    })
    expect(duplicadaAtiva).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    // Rotação de credencial gera novo ciphertext/IV mantendo a integridade.
    const chave = gerarChaveCifraConexaoBase64()
    const cred1 = ['cred', 'um', gerarId()].join('_')
    const cred2 = ['cred', 'dois', gerarId()].join('_')
    const criada = await salvarConexao(
      executar,
      CENARIO_DEMO.donoA,
      { tipo: 'whatsapp', provedor: 'meta', credencial: cred1 },
      { chaveCifra: chave },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    const [antes] = await banco.db.select().from(conexoes).where(eq(conexoes.id, criada.dados.id))
    const atualizada = await atualizarConexao(
      executar,
      CENARIO_DEMO.donoA,
      criada.dados.id,
      { credencial: cred2 },
      { chaveCifra: chave },
    )
    expect(atualizada.ok).toBe(true)
    const [depois] = await banco.db.select().from(conexoes).where(eq(conexoes.id, criada.dados.id))
    expect(depois?.credencialCifrada).not.toBe(antes?.credencialCifrada)

    const lidaDepois = await comTransacaoSistemaNoBanco(banco.db, DEMO_IDS.espacoA, (tx) =>
      obterCredencialConexaoSistemaNoBanco(
        tx as unknown as TransacaoNodePg,
        DEMO_IDS.espacoA,
        'whatsapp',
        chave,
      ),
    )
    expect(lidaDepois?.credencial).toBe(cred2)
  })
})

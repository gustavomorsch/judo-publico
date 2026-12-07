import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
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
import { atualizarLocal } from '../agenda/index.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import { ofertas, precosOferta } from './esquema.ts'
import { deslocarDataIso } from '../../lib/agenda.ts'
import {
  ehDataIsoValida,
  LIMITE_MAX_VALOR_CENTAVOS,
  LIMITE_NOME_OFERTA,
  resolverPrecoVigente,
  resolverProximoReajuste,
} from '../../lib/dinheiro.ts'
import {
  atualizarOferta,
  criarOferta,
  listarOfertas,
  obterOferta,
  obterPrecoVigente,
  registrarPrecoOferta,
  TIPOS_EVENTO_OFERTA,
} from './servico.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const RAHZ_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }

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

async function prepararAppHttp(banco: BancoTeste, agora?: () => Date) {
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-dinheiro-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_dinheiro',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    agora,
    executarBancoAuth: (_env, fn) =>
      comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0], match[1])
      return new Response(JSON.stringify({ id: 'msg_dinheiro' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId?: string): Promise<string> {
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
    await Promise.all(tarefas.splice(0))
    const codigo = codigos.get(email)
    expect(codigo).toBeDefined()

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
    const sessao = await concluirSegundoFatorSeNecessarioHttp({
      app,
      env,
      banco,
      email,
      respostaVerificarCodigo: verificar,
      origem: 'http://localhost',
    })
    return espacoId ? `${sessao}; espaco_ativo=${espacoId}` : sessao
  }

  return { app, env, autenticar }
}

describe('lógica pura de preços e datas (DIN.1)', () => {
  it('resolve preço vigente e próximo reajuste com múltiplos registros fora de ordem e casos extremos', () => {
    const precos = [
      { id: '3', valorCentavos: 22000, valeDesde: '2028-01-01' },
      { id: '1', valorCentavos: 18000, valeDesde: '2026-01-01' },
      { id: '2', valorCentavos: 20000, valeDesde: '2027-01-01' },
    ]

    // Antes do primeiro preço: sem vigente, próximo é o primeiro.
    expect(resolverPrecoVigente(precos, '2025-12-31')).toBeNull()
    expect(resolverProximoReajuste(precos, '2025-12-31')?.id).toBe('1')

    // No limite exato da vigência inicial.
    expect(resolverPrecoVigente(precos, '2026-01-01')?.valorCentavos).toBe(18000)
    expect(resolverProximoReajuste(precos, '2026-01-01')?.valorCentavos).toBe(20000)

    // Véspera do primeiro reajuste.
    expect(resolverPrecoVigente(precos, '2026-12-31')?.valorCentavos).toBe(18000)
    expect(resolverProximoReajuste(precos, '2026-12-31')?.valeDesde).toBe('2027-01-01')

    // Dia exato do primeiro reajuste.
    expect(resolverPrecoVigente(precos, '2027-01-01')?.valorCentavos).toBe(20000)
    expect(resolverProximoReajuste(precos, '2027-01-01')?.valeDesde).toBe('2028-01-01')

    // Após o último reajuste: sem próximo reajuste.
    expect(resolverPrecoVigente(precos, '2028-01-01')?.valorCentavos).toBe(22000)
    expect(resolverProximoReajuste(precos, '2028-01-01')).toBeNull()
  })

  it('valida datas ISO reais incluindo anos bissextos e recusa datas inexistentes', () => {
    expect(ehDataIsoValida('2026-12-31')).toBe(true)
    expect(ehDataIsoValida('2028-02-29')).toBe(true)
    expect(ehDataIsoValida('2026-02-29')).toBe(false)
    expect(ehDataIsoValida('2026-04-31')).toBe(false)
    expect(ehDataIsoValida('2026-13-01')).toBe(false)
    expect(ehDataIsoValida('31/12/2026')).toBe(false)
  })
})

describe('bloco dinheiro: planos e preços com histórico (DIN.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1 e CA2: grava "Mensal Sede" (R$ 180,00), devolve vigente hoje no fuso do espaço e preserva R$ 180,00 até 31/12/2026 após reajuste para R$ 200,00 em 01/01/2027', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // 2026-12-05 22:30 em America/Sao_Paulo = 2026-12-06T01:30:00Z (em UTC já seria dia 06).
    const agoraNoiteSp = new Date('2026-12-06T01:30:00.000Z')

    const criada = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'Mensal Sede Novo',
        tipo: 'recorrente',
        periodicidade: 'mensal',
        localId: DEMO_IDS.localA,
        valorCentavos: 18000,
      },
      { agora: agoraNoiteSp },
    )

    expect(criada.ok).toBe(true)
    if (!criada.ok) return

    expect(criada.dados.nome).toBe('Mensal Sede Novo')
    expect(criada.dados.tipo).toBe('recorrente')
    expect(criada.dados.periodicidade).toBe('mensal')
    expect(criada.dados.localId).toBe(DEMO_IDS.localA)
    expect(criada.dados.localNome).toBe('Sede Judô Exemplo')
    expect(criada.dados.ativa).toBe(true)
    expect(criada.dados.dataReferencia).toBe('2026-12-05')
    expect(criada.dados.precoVigente?.valorCentavos).toBe(18000)
    expect(criada.dados.precoVigente?.valeDesde).toBe('2026-12-05')
    expect(criada.dados.proximoReajuste).toBeNull()

    // Consulta vigente hoje usando o fuso do espaço.
    const vigenteHoje = await obterPrecoVigente(executar, DONO_A, criada.dados.id, {
      agora: agoraNoiteSp,
    })
    expect(vigenteHoje.ok).toBe(true)
    if (!vigenteHoje.ok) return
    expect(vigenteHoje.dados.dataReferencia).toBe('2026-12-05')
    expect(vigenteHoje.dados.precoVigente?.valorCentavos).toBe(18000)

    // CA2: programa reajuste para R$ 200,00 a partir de 01/01/2027.
    const reajuste = await registrarPrecoOferta(
      executar,
      DONO_A,
      criada.dados.id,
      { valorCentavos: 20000, valeDesde: '2027-01-01' },
      { agora: agoraNoiteSp },
    )
    expect(reajuste.ok).toBe(true)
    if (!reajuste.ok) return
    expect(reajuste.dados.preco.valorCentavos).toBe(20000)
    expect(reajuste.dados.preco.valeDesde).toBe('2027-01-01')
    expect(reajuste.dados.oferta.precoVigente?.valorCentavos).toBe(18000)
    expect(reajuste.dados.oferta.proximoReajuste?.valorCentavos).toBe(20000)
    expect(reajuste.dados.oferta.proximoReajuste?.valeDesde).toBe('2027-01-01')
    expect(reajuste.dados.oferta.precos).toHaveLength(2)

    // Em 31/12/2026 continua vigente R$ 180,00.
    const em31Dez = await obterPrecoVigente(executar, DONO_A, criada.dados.id, {
      data: '2026-12-31',
    })
    expect(em31Dez.ok).toBe(true)
    if (!em31Dez.ok) return
    expect(em31Dez.dados.precoVigente?.valorCentavos).toBe(18000)
    expect(em31Dez.dados.proximoReajuste?.valorCentavos).toBe(20000)

    // Em 01/01/2027 passa a valer R$ 200,00, mantendo a linha de 2026 intacta no histórico.
    const em01Jan = await obterOferta(executar, DONO_A, criada.dados.id, {
      data: '2027-01-01',
    })
    expect(em01Jan.ok).toBe(true)
    if (!em01Jan.ok) return
    expect(em01Jan.dados.precoVigente?.valorCentavos).toBe(20000)
    expect(em01Jan.dados.proximoReajuste).toBeNull()
    expect(em01Jan.dados.precos.map((p) => ({ valor: p.valorCentavos, valeDesde: p.valeDesde }))).toEqual([
      { valor: 20000, valeDesde: '2027-01-01' },
      { valor: 18000, valeDesde: '2026-12-05' },
    ])

    // Virada de meia-noite no fuso America/Sao_Paulo: 01/01/2027 02:30Z ainda é 31/12/2026 23:30 em SP.
    const antesMeiaNoiteSp = await obterPrecoVigente(executar, DONO_A, criada.dados.id, {
      agora: new Date('2027-01-01T02:30:00.000Z'),
    })
    const depoisMeiaNoiteSp = await obterPrecoVigente(executar, DONO_A, criada.dados.id, {
      agora: new Date('2027-01-01T03:30:00.000Z'),
    })
    expect(antesMeiaNoiteSp.ok && antesMeiaNoiteSp.dados.precoVigente?.valorCentavos).toBe(18000)
    expect(depoisMeiaNoiteSp.ok && depoisMeiaNoiteSp.dados.precoVigente?.valorCentavos).toBe(20000)

    // Segundo preço na mesma data é recusado com 409 CONFLICT.
    const duplicado = await registrarPrecoOferta(
      executar,
      DONO_A,
      criada.dados.id,
      { valorCentavos: 21000, valeDesde: '2027-01-01' },
      { agora: agoraNoiteSp },
    )
    expect(duplicado).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' })

    // Eventos gravados na mesma transação sem nome livre nem dado pessoal.
    const eventosOferta = await banco.db
      .select({ tipo: eventos.tipo, dados: eventos.dados, pessoaId: eventos.pessoaId })
      .from(eventos)
      .where(and(eq(eventos.espacoId, DEMO_IDS.espacoA), eq(eventos.alvoId, criada.dados.id)))

    expect(eventosOferta.map((e) => e.tipo).sort()).toEqual([
      TIPOS_EVENTO_OFERTA.criada,
      TIPOS_EVENTO_OFERTA.precoRegistrado,
    ])
    for (const ev of eventosOferta) {
      expect(ev.pessoaId).toBeNull()
      expect(JSON.stringify(ev.dados)).not.toContain('Mensal Sede Novo')
    }
  })

  it('CA3: grava pacote de créditos com quantidade e validade e recusa configurações inválidas no serviço e no banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const agora = new Date('2026-12-05T15:00:00.000Z')

    // Pacote válido de créditos.
    const pacoteOk = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'Pacote 8 sessões',
        tipo: 'creditos',
        creditos: 8,
        validadeDias: 60,
        valorCentavos: 28000,
      },
      { agora },
    )
    expect(pacoteOk.ok).toBe(true)
    if (!pacoteOk.ok) return
    expect(pacoteOk.dados.tipo).toBe('creditos')
    expect(pacoteOk.dados.creditos).toBe(8)
    expect(pacoteOk.dados.validadeDias).toBe(60)
    expect(pacoteOk.dados.periodicidade).toBeNull()
    expect(pacoteOk.dados.precoVigente?.valorCentavos).toBe(28000)

    // Avulsa válida com valor zero (gratuita / isenta) e limites máximos válidos.
    const avulsaGratuita = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'A'.repeat(LIMITE_NOME_OFERTA),
        tipo: 'avulsa',
        idadeMin: 0,
        idadeMax: 120,
        valorCentavos: 0,
        valeDesde: '2026-12-05',
      },
      { agora },
    )
    expect(avulsaGratuita.ok).toBe(true)

    const valorMaximo = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'Anual VIP',
        tipo: 'recorrente',
        periodicidade: 'anual',
        valorCentavos: LIMITE_MAX_VALOR_CENTAVOS,
      },
      { agora },
    )
    expect(valorMaximo.ok).toBe(true)

    // CA3: recusa pacote de créditos sem quantidade, com quantidade zero ou sem validade.
    for (const entradaInvalida of [
      { nome: 'Sem créditos', tipo: 'creditos' as const, validadeDias: 60, valorCentavos: 10000 },
      { nome: 'Créditos zero', tipo: 'creditos' as const, creditos: 0, validadeDias: 60, valorCentavos: 10000 },
      { nome: 'Sem validade', tipo: 'creditos' as const, creditos: 10, valorCentavos: 10000 },
      { nome: 'Recorrente sem periodicidade', tipo: 'recorrente' as const, valorCentavos: 10000 },
      { nome: 'Avulsa com créditos', tipo: 'avulsa' as const, creditos: 5, valorCentavos: 10000 },
      { nome: 'Valor negativo', tipo: 'avulsa' as const, valorCentavos: -1 },
      { nome: 'Valor decimal', tipo: 'avulsa' as const, valorCentavos: 180.5 },
      { nome: 'Data inexistente', tipo: 'avulsa' as const, valorCentavos: 5000, valeDesde: '2026-02-29' },
      { nome: 'Idades invertidas', tipo: 'avulsa' as const, idadeMin: 12, idadeMax: 8, valorCentavos: 5000 },
    ]) {
      const res = await criarOferta(executar, DONO_A, entradaInvalida, { agora })
      expect(res.ok, JSON.stringify(entradaInvalida)).toBe(false)
      if (!res.ok) expect(res.status).toBe(400)
    }

    // Integridade no banco (CHECKs recusam com 23514 mesmo fora do serviço).
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.ofertas (id, espaco_id, nome, tipo, creditos, validade_dias)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Pacote sem qtd', 'creditos', null, 90)
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.ofertas (id, espaco_id, nome, tipo, creditos, validade_dias)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Pacote zero', 'creditos', 0, 90)
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.ofertas (id, espaco_id, nome, tipo, periodicidade)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Recorrente sem per', 'recorrente', null)
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.ofertas (id, espaco_id, nome, tipo)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'Tipo estranho', 'pacote')
        `),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.precos_oferta (id, espaco_id, oferta_id, valor_centavos, vale_desde)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.ofertaMensalSedeA}::uuid, -50, '2029-01-01')
        `),
      '23514',
    )
  })

  it('CA5: banco recusa com 23503 oferta ligada a local de outro espaço e preço ligado a oferta de outro espaço', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // Serviço recusa com 404 ao tentar ligar oferta do espaço A a local do espaço B.
    const peloServico = await criarOferta(executar, DONO_A, {
      nome: 'Plano cruzado',
      tipo: 'recorrente',
      periodicidade: 'mensal',
      localId: DEMO_IDS.localB,
      valorCentavos: 18000,
    })
    expect(peloServico).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' })

    // Banco recusa direto na FK composta ofertas_espaco_local_fk com 23503 (INSERT e UPDATE).
    await esperarErroPg(
      () =>
        banco!.db.insert(ofertas).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          nome: 'Oferta local alheio',
          tipo: 'avulsa',
          localId: DEMO_IDS.localB,
        }),
      '23503',
    )
    await esperarErroPg(
      () =>
        banco!.db
          .update(ofertas)
          .set({ localId: DEMO_IDS.localB })
          .where(eq(ofertas.id, DEMO_IDS.ofertaMensalSedeA)),
      '23503',
    )

    // Banco recusa preço no espaço A apontando para oferta do espaço B (precos_oferta_espaco_oferta_fk).
    await esperarErroPg(
      () =>
        banco!.db.insert(precosOferta).values({
          id: gerarId(),
          espacoId: DEMO_IDS.espacoA,
          ofertaId: DEMO_IDS.ofertaMensalB,
          valorCentavos: 15000,
          valeDesde: '2026-12-05',
        }),
      '23503',
    )

    // Serviço também recusa vincular oferta a local inativo do próprio espaço.
    await atualizarLocal(executar, DONO_A, DEMO_IDS.localColegioX, { ativo: false })
    const localInativo = await criarOferta(executar, DONO_A, {
      nome: 'Plano local inativo',
      tipo: 'avulsa',
      localId: DEMO_IDS.localColegioX,
      valorCentavos: 10000,
    })
    expect(localInativo).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
  })

  it('permite editar e desativar oferta sem excluir e oculta inativas da listagem padrão', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const agora = new Date('2026-12-05T15:00:00.000Z')

    const atualizada = await atualizarOferta(
      executar,
      DONO_A,
      DEMO_IDS.ofertaAvulsaA,
      { nome: 'Taxa de graduação', ativa: false, idadeMin: 5, idadeMax: 14 },
      { agora },
    )
    expect(atualizada.ok).toBe(true)
    if (!atualizada.ok) return
    expect(atualizada.dados.nome).toBe('Taxa de graduação')
    expect(atualizada.dados.ativa).toBe(false)
    expect(atualizada.dados.idadeMin).toBe(5)
    expect(atualizada.dados.idadeMax).toBe(14)

    const ativas = await listarOfertas(executar, DONO_A, { agora })
    expect(ativas.ok).toBe(true)
    if (!ativas.ok) return
    expect(ativas.dados.some((o) => o.id === DEMO_IDS.ofertaAvulsaA)).toBe(false)

    const todas = await listarOfertas(executar, DONO_A, { incluirInativas: true, agora })
    expect(todas.ok).toBe(true)
    if (!todas.ok) return
    expect(todas.dados.some((o) => o.id === DEMO_IDS.ofertaAvulsaA && !o.ativa)).toBe(true)

    // Dono B não enxerga nem altera oferta do espaço A.
    const leituraAlheia = await obterOferta(executar, DONO_B, DEMO_IDS.ofertaMensalSedeA, { agora })
    expect(leituraAlheia).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' })
    const edicaoAlheia = await atualizarOferta(executar, DONO_B, DEMO_IDS.ofertaMensalSedeA, { ativa: false }, { agora })
    expect(edicaoAlheia).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' })

    // Equipe não lê ofertas nem pelo serviço direto (RLS devolve lista vazia).
    const leituraEquipe = await listarOfertas(executar, EQUIPE_A, { incluirInativas: true, agora })
    expect(leituraEquipe).toEqual({ ok: true, dados: [] })
  })

  it('API HTTP: dono e rahz criam plano, programam reajuste e consultam preço em duas datas; equipe recebe 403 e bloco desligado devolve 404', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = await prepararAppHttp(
      banco,
      () => new Date('2026-12-05T15:00:00.000Z'),
    )

    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieRahz = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoA)

    // Equipe recebe 403 em todas as rotas de /api/ofertas.
    for (const [metodo, caminho, corpo] of [
      ['GET', '/api/ofertas', undefined],
      ['GET', `/api/ofertas/${DEMO_IDS.ofertaMensalSedeA}`, undefined],
      ['POST', '/api/ofertas', { nome: 'Bloqueado', tipo: 'avulsa', valorCentavos: 5000 }],
      ['PATCH', `/api/ofertas/${DEMO_IDS.ofertaMensalSedeA}`, { ativa: false }],
      ['POST', `/api/ofertas/${DEMO_IDS.ofertaMensalSedeA}/precos`, { valorCentavos: 21000, valeDesde: '2027-06-01' }],
    ] as const) {
      const resp = await app.request(
        `http://localhost${caminho}`,
        {
          method: metodo,
          headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
          body: corpo ? JSON.stringify(corpo) : undefined,
        },
        env,
      )
      expect(resp.status, `equipe ${metodo} ${caminho}`).toBe(403)
    }

    // Dono cria o plano "Mensal Sede HTTP" com R$ 180,00.
    const criarResp = await app.request(
      'http://localhost/api/ofertas',
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: 'Mensal Sede HTTP',
          tipo: 'recorrente',
          periodicidade: 'mensal',
          localId: DEMO_IDS.localA,
          valorCentavos: 18000,
        }),
      },
      env,
    )
    expect(criarResp.status).toBe(201)
    const { oferta } = (await criarResp.json()) as {
      oferta: { id: string; precoVigente: { valorCentavos: number } }
    }
    expect(oferta.precoVigente.valorCentavos).toBe(18000)

    // Dono programa reajuste para R$ 200,00 em 2027-01-01.
    const reajusteResp = await app.request(
      `http://localhost/api/ofertas/${oferta.id}/precos`,
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ valorCentavos: 20000, valeDesde: '2027-01-01' }),
      },
      env,
    )
    expect(reajusteResp.status).toBe(201)

    // Rahz programa segundo reajuste futuro em 2027-07-01 (valida acesso de rahz no POST /:id/precos).
    const reajusteRahz = await app.request(
      `http://localhost/api/ofertas/${oferta.id}/precos`,
      {
        method: 'POST',
        headers: { Cookie: cookieRahz, 'Content-Type': 'application/json' },
        body: JSON.stringify({ valorCentavos: 22000, valeDesde: '2027-07-01' }),
      },
      env,
    )
    expect(reajusteRahz.status).toBe(201)

    // Consulta o preço vigente em 31/12/2026 e em 01/01/2027.
    const em2026 = await app.request(
      `http://localhost/api/ofertas/${oferta.id}?data=2026-12-31`,
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(em2026.status).toBe(200)
    expect((await em2026.json()).oferta.precoVigente.valorCentavos).toBe(18000)

    const em2027 = await app.request(
      `http://localhost/api/ofertas/${oferta.id}?data=2027-01-01`,
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(em2027.status).toBe(200)
    expect((await em2027.json()).oferta.precoVigente.valorCentavos).toBe(20000)

    // Desligar o bloco dinheiro via privado.alterar_bloco bloqueia a rota com 404 sem perder dados; religar restaura.
    await comTransacaoNoBanco(banco.db, RAHZ_A, (tx) =>
      tx.execute(sql`select privado.alterar_bloco('dinheiro', false)`),
    )
    const desligado = await app.request(
      'http://localhost/api/ofertas',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(desligado.status).toBe(404)

    await comTransacaoNoBanco(banco.db, RAHZ_A, (tx) =>
      tx.execute(sql`select privado.alterar_bloco('dinheiro', true)`),
    )
    const religado = await app.request(
      `http://localhost/api/ofertas/${oferta.id}?data=2026-12-31`,
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(religado.status).toBe(200)
    expect((await religado.json()).oferta.precoVigente.valorCentavos).toBe(18000)
  })

  it('reajuste recusa data anterior a hoje no fuso do espaço (serviço e rota) sem gravar em precos_oferta, mas aceita hoje e data futura', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // 2026-12-05 22:30 em America/Sao_Paulo (em UTC já é 06/12): hoje no espaço é 2026-12-05.
    const agoraFixo = new Date('2026-12-06T01:30:00.000Z')
    const hojeNoEspaco = '2026-12-05'
    const passadoInicial = deslocarDataIso(hojeNoEspaco, -30)
    const ontem = deslocarDataIso(hojeNoEspaco, -1)
    const futuro = deslocarDataIso(hojeNoEspaco, 30)

    // criarOferta continua aceitando data passada para o preço inicial.
    const criada = await criarOferta(
      executar,
      DONO_A,
      {
        nome: 'Mensal Histórico',
        tipo: 'recorrente',
        periodicidade: 'mensal',
        valorCentavos: 18000,
        valeDesde: passadoInicial,
      },
      { agora: agoraFixo },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return
    expect(criada.dados.dataReferencia).toBe(hojeNoEspaco)

    // Serviço: ontem devolve 400 com detalhe em valeDesde e não grava nada em precos_oferta.
    const reajusteOntem = await registrarPrecoOferta(
      executar,
      DONO_A,
      criada.dados.id,
      { valorCentavos: 19500, valeDesde: ontem },
      { agora: agoraFixo },
    )
    expect(reajusteOntem).toEqual({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'A data do reajuste não pode ser anterior a hoje.',
      details: {
        valeDesde: ['A data do reajuste não pode ser anterior a hoje.'],
      },
    })

    const precosAposRecusaServico = await banco.db
      .select({ id: precosOferta.id, valeDesde: precosOferta.valeDesde })
      .from(precosOferta)
      .where(eq(precosOferta.ofertaId, criada.dados.id))
    expect(precosAposRecusaServico).toHaveLength(1)
    expect(precosAposRecusaServico[0]?.valeDesde).toBe(passadoInicial)

    // Rota HTTP com agora fixado: ontem devolve 400 com details.valeDesde e não grava nada.
    const { app, env, autenticar } = await prepararAppHttp(banco, () => agoraFixo)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const httpOntem = await app.request(
      `http://localhost/api/ofertas/${criada.dados.id}/precos`,
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ valorCentavos: 19500, valeDesde: ontem }),
      },
      env,
    )
    expect(httpOntem.status).toBe(400)
    expect(await httpOntem.json()).toEqual({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'A data do reajuste não pode ser anterior a hoje.',
        details: {
          valeDesde: ['A data do reajuste não pode ser anterior a hoje.'],
        },
      },
    })

    const precosAposRecusaHttp = await banco.db
      .select({ id: precosOferta.id })
      .from(precosOferta)
      .where(eq(precosOferta.ofertaId, criada.dados.id))
    expect(precosAposRecusaHttp).toHaveLength(1)

    // Hoje (no fuso do espaço) é permitido.
    const httpHoje = await app.request(
      `http://localhost/api/ofertas/${criada.dados.id}/precos`,
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ valorCentavos: 19000, valeDesde: hojeNoEspaco }),
      },
      env,
    )
    expect(httpHoje.status).toBe(201)
    const corpoHoje = (await httpHoje.json()) as {
      preco: { valorCentavos: number; valeDesde: string }
      oferta: { precoVigente: { valorCentavos: number } }
    }
    expect(corpoHoje.preco).toMatchObject({ valorCentavos: 19000, valeDesde: hojeNoEspaco })
    expect(corpoHoje.oferta.precoVigente.valorCentavos).toBe(19000)

    // Data futura é permitida e aparece como próximo reajuste.
    const httpFuturo = await app.request(
      `http://localhost/api/ofertas/${criada.dados.id}/precos`,
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ valorCentavos: 21000, valeDesde: futuro }),
      },
      env,
    )
    expect(httpFuturo.status).toBe(201)
    const corpoFuturo = (await httpFuturo.json()) as {
      oferta: { proximoReajuste: { valorCentavos: number; valeDesde: string } | null }
    }
    expect(corpoFuturo.oferta.proximoReajuste).toMatchObject({
      valorCentavos: 21000,
      valeDesde: futuro,
    })

    const precosFinais = await banco.db
      .select({ id: precosOferta.id })
      .from(precosOferta)
      .where(eq(precosOferta.ofertaId, criada.dados.id))
    expect(precosFinais).toHaveLength(3)
  })
})

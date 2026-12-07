import { and, eq } from 'drizzle-orm'
import { uuidv7 } from 'uuidv7'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import type { ListaPresencaCompromissoDto } from '../../lib/presencas.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { compromissos } from '../agenda/index.ts'
import { niveis, progressoes } from '../niveis/index.ts'
import { espacos, gerarId } from '../nucleo/index.ts'
import { pessoas, vinculos } from '../pessoas/index.ts'
import { presencas } from './esquema.ts'
import { obterListaPresencaCompromisso } from './servico.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }

const AGORA = new Date('2026-11-28T15:00:00.000Z')
const SEGREDO_TESTE = 'segredo-teste-pre2-fazer-chamada-com-mais-de-32-caracteres-123'

function criarExecutorLeitura(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function autenticarHttp(
  app: ReturnType<typeof criarApp>,
  env: Bindings,
  email: string,
  codigos: Map<string, string>,
  tarefas: Promise<unknown>[],
): Promise<string> {
  const resPedir = await app.fetch(
    new Request('http://localhost/api/auth/pedir-codigo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    }),
    env,
  )
  expect(resPedir.status).toBe(200)
  await Promise.all(tarefas.splice(0))
  const codigo = codigos.get(email)
  expect(codigo).toBeDefined()

  const resVerificar = await app.fetch(
    new Request('http://localhost/api/auth/verificar-codigo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, codigo }),
    }),
    env,
  )
  expect(resVerificar.status).toBe(200)
  const cookies = (resVerificar.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? []
  return cookies.map((c) => c.split(';')[0]).join('; ')
}

describe('leitura da chamada (PRE.2)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('lista apenas vínculos ativos na data da aula em ordem alfabética com nível atual e situação em presenca_atual, em 1 única consulta SQL', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA })

    // Aula em 2026-11-28 (hoje) no grupoA.
    const aulaHojeId = gerarId()
    await banco.db.insert(compromissos).values({
      id: aulaHojeId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: '2026-11-28',
      horaInicio: '17:00',
      duracaoMin: 60,
      situacao: 'prevista',
      tipo: 'extra',
    })

    // 1) Pessoa com acento que entra antes de "Davi" e "Gabriel" na ordem alfabética PT-BR, com faixa.
    const pessoaAgataId = gerarId()
    await banco.db.insert(pessoas).values({
      id: pessoaAgataId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Ágata Lima',
      telefone: '+5521999111111',
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: pessoaAgataId,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-11-28',
      fimEm: null,
    })

    // 2) CA4: aluno que entrou DEPOIS da data da aula (2026-11-29) NÃO deve aparecer.
    const pessoaDepoisId = gerarId()
    await banco.db.insert(pessoas).values({
      id: pessoaDepoisId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Bruno Futuro',
      telefone: '+5521999222222',
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: pessoaDepoisId,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-11-29',
      fimEm: null,
    })

    // 3) Aluno encerrado NO dia da aula (fim_em exclusivo = 2026-11-28) NÃO deve aparecer.
    const pessoaEncerradaId = gerarId()
    await banco.db.insert(pessoas).values({
      id: pessoaEncerradaId,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Carlos Encerrado',
      telefone: '+5521999333333',
    })
    await banco.db.insert(vinculos).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: pessoaEncerradaId,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      inicioEm: '2026-01-10',
      fimEm: '2026-11-28',
      motivoSaida: 'horario',
    })

    // Faixas de Ágata (Branca em 2025 e Amarela em 2026 -> deve trazer só Amarela).
    const listaNiveis = await banco.db
      .select({ id: niveis.id, nome: niveis.nome })
      .from(niveis)
      .where(eq(niveis.espacoId, DEMO_IDS.espacoA))
    const branca = listaNiveis.find((n) => n.nome === 'Branca')!
    const amarela = listaNiveis.find((n) => n.nome === 'Amarela')!
    await banco.db.insert(progressoes).values([
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: pessoaAgataId,
        nivelId: branca.id,
        concedidaEm: '2025-03-01',
        concedidaPor: DEMO_IDS.donoA,
        origem: 'importacao',
      },
      {
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: pessoaAgataId,
        nivelId: amarela.id,
        concedidaEm: '2026-08-15',
        concedidaPor: DEMO_IDS.donoA,
        origem: 'exame',
      },
    ])

    // Instrumenta tx.execute para comprovar exatamente 1 consulta SQL.
    let consultasExecutadas = 0
    const executorInstrumentado = <T>(
      contexto: ContextoSessao,
      fn: (tx: TransacaoNodePg) => Promise<T>,
    ) =>
      comTransacaoLeituraNoBanco(banco!.db, contexto, (tx) => {
        const proxy = new Proxy(tx, {
          get(alvo, prop, receptor) {
            if (prop === 'execute') {
              return (...args: Parameters<typeof alvo.execute>) => {
                consultasExecutadas += 1
                return alvo.execute(...args)
              }
            }
            return Reflect.get(alvo, prop, receptor)
          },
        })
        return fn(proxy as unknown as TransacaoNodePg)
      })

    const resultado = await obterListaPresencaCompromisso(
      executorInstrumentado,
      EQUIPE_A,
      aulaHojeId,
      { agora: () => AGORA },
    )
    expect(consultasExecutadas).toBe(1)
    expect(resultado.ok).toBe(true)
    if (!resultado.ok) return

    expect(resultado.dados.padraoSituacao).toBe('presente')
    expect(resultado.dados.aulaFutura).toBe(false)
    expect(resultado.dados.prazoEquipeEncerrado).toBe(false)
    expect(resultado.dados.jaRegistrada).toBe(false)
    expect(resultado.dados.compromisso).toMatchObject({
      id: aulaHojeId,
      grupoId: DEMO_IDS.grupoA,
      grupoNome: 'Infantil 6 a 9',
      localNome: 'Colégio X',
      dia: '2026-11-28',
      horaInicio: '17:00',
      situacao: 'prevista',
      tipo: 'extra',
    })
    // Ordem alfabética em português: Ágata Lima -> Davi Exemplo -> Gabriel Exemplo (sem Bruno Futuro nem Carlos Encerrado).
    expect(resultado.dados.pessoas.map((p) => p.nome)).toEqual([
      'Ágata Lima',
      'Davi Exemplo',
      'Gabriel Exemplo',
    ])
    expect(resultado.dados.pessoas[0]?.nivel?.nome).toBe('Amarela')
    expect(resultado.dados.pessoas.every((p) => p.situacaoAtual === null)).toBe(true)

    // Reabertura: grava duas marcações para Ágata (falta e depois presente) e confirma a mais recente em presenca_atual.
    await banco.db.insert(presencas).values([
      {
        id: uuidv7(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: aulaHojeId,
        pessoaId: pessoaAgataId,
        nomeVisitante: null,
        situacao: 'falta',
        marcadoEm: new Date('2026-11-28T17:10:00.000Z'),
      },
      {
        id: uuidv7(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: aulaHojeId,
        pessoaId: pessoaAgataId,
        nomeVisitante: null,
        situacao: 'presente',
        marcadoEm: new Date('2026-11-28T17:20:00.000Z'),
      },
      {
        id: uuidv7(),
        espacoId: DEMO_IDS.espacoA,
        compromissoId: aulaHojeId,
        pessoaId: DEMO_IDS.filhoA1,
        nomeVisitante: null,
        situacao: 'falta_justificada',
        marcadoEm: new Date('2026-11-28T17:10:00.000Z'),
      },
    ])

    const reaberta = await obterListaPresencaCompromisso(
      criarExecutorLeitura(banco),
      DONO_A,
      aulaHojeId,
      { agora: () => AGORA },
    )
    expect(reaberta.ok).toBe(true)
    if (!reaberta.ok) return
    expect(reaberta.dados.jaRegistrada).toBe(true)
    expect(reaberta.dados.compromisso.situacao).toBe('realizada')
    expect(reaberta.dados.pessoas.find((p) => p.pessoaId === pessoaAgataId)?.situacaoAtual).toBe('presente')
    expect(reaberta.dados.pessoas.find((p) => p.pessoaId === DEMO_IDS.filhoA1)?.situacaoAtual).toBe(
      'falta_justificada',
    )

    // Com o bloco niveis desligado, nivel volta null.
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo', 'pessoas', 'agenda', 'presenca'] })
      .where(and(eq(espacos.id, DEMO_IDS.espacoA)))
    const semNiveis = await obterListaPresencaCompromisso(
      criarExecutorLeitura(banco),
      EQUIPE_A,
      aulaHojeId,
      { agora: () => AGORA },
    )
    expect(semNiveis.ok).toBe(true)
    if (!semNiveis.ok) return
    expect(semNiveis.dados.pessoas[0]?.nivel).toBeNull()
  })

  it('aplica 401 sem sessão, 403 fora do espaço, 404 para aula de outro espaço (RLS) e 200 com no-store para equipe', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA })

    const codigos = new Map<string, string>()
    const tarefas: Promise<unknown>[] = []
    const env: Bindings = {
      AMBIENTE: 'teste',
      BETTER_AUTH_SECRET: SEGREDO_TESTE,
      RESEND_API_KEY: 're_teste_pre2',
      EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
      LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    }
    const app = criarApp({
      executarBancoAuth: (_env, fn) =>
        comBancoAuthNoBanco(banco!.db, (tx) => fn(tx as unknown as TransacaoAuth)),
      executarTransacaoUsuario: (_env, usuarioId, fn) =>
        comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
      executarTransacao: (_env, contexto, fn) =>
        comTransacaoNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
      fetchEmail: async (_url, init) => {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
        const match = corpo.text?.match(/\b(\d{6})\b/)
        if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0], match[1])
        return new Response(JSON.stringify({ id: 'pre2_ok' }), { status: 200 })
      },
      agendarSegundoPlano: (p) => {
        tarefas.push(p)
      },
      agora: () => AGORA,
    })

    // 401 sem sessão.
    const resAnon = await app.fetch(
      new Request(`http://localhost/api/presencas/compromissos/${DEMO_IDS.aulaPassadaA}`),
      env,
    )
    expect(resAnon.status).toBe(401)

    // Equipe do espaço A lê aula do espaço A (200 + Cache-Control: no-store).
    const cookieEquipeA = await autenticarHttp(app, env, DEMO_EMAILS.equipeA, codigos, tarefas)
    const resEquipe = await app.fetch(
      new Request(`http://localhost/api/presencas/compromissos/${DEMO_IDS.aulaPassadaA}`, {
        headers: { Cookie: cookieEquipeA },
      }),
      env,
    )
    expect(resEquipe.status).toBe(200)
    expect(resEquipe.headers.get('cache-control')).toBe('no-store')
    const corpo = (await resEquipe.json()) as ListaPresencaCompromissoDto
    expect(corpo.compromisso.id).toBe(DEMO_IDS.aulaPassadaA)
    expect(corpo.prazoEquipeEncerrado).toBe(true)

    // Equipe do espaço A tentando forçar cookie de espaço B (não membro de B) -> 403.
    const resNaoMembro = await app.fetch(
      new Request(`http://localhost/api/presencas/compromissos/${DEMO_IDS.aulaPassadaB}`, {
        headers: { Cookie: `${cookieEquipeA}; espaco_ativo=${DEMO_IDS.espacoB}` },
      }),
      env,
    )
    expect(resNaoMembro.status).toBe(403)

    // Isolamento RLS: dono do espaço B não enxerga aula do espaço A (404).
    const cookieDonoB = await autenticarHttp(app, env, DEMO_EMAILS.donoB, codigos, tarefas)
    const resCruzado = await app.fetch(
      new Request(`http://localhost/api/presencas/compromissos/${DEMO_IDS.aulaPassadaA}`, {
        headers: { Cookie: cookieDonoB },
      }),
      env,
    )
    expect(resCruzado.status).toBe(404)

    // E dono B acessa sua própria aula B no serviço (RLS).
    const propriaB = await obterListaPresencaCompromisso(
      criarExecutorLeitura(banco),
      DONO_B,
      DEMO_IDS.aulaPassadaB,
      { agora: () => AGORA },
    )
    expect(propriaB.ok).toBe(true)
    if (!propriaB.ok) return
    expect(propriaB.dados.pessoas.map((p) => p.nome)).toEqual(['Sofia Filial'])
  })
})

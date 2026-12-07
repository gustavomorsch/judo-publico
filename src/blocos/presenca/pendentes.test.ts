import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { uuidv7 } from 'uuidv7'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { ENCAIXES_PRODUCAO, executarEncaixesHoje } from '../../encaixes/index.ts'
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
import { listarCompromissosSemPresenca, percentualComChamada } from './index.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }

// Terça-feira 01/12/2026 às 18:15 em America/Sao_Paulo (-03:00): aula das 17:00 terminou há 15 minutos.
const TERCA_18H15 = new Date('2026-12-01T21:15:00.000Z')
const TERCA_17H59 = new Date('2026-12-01T20:59:00.000Z')
const QUARTA_10H00 = new Date('2026-12-02T13:00:00.000Z')
const QUINTA_10H00 = new Date('2026-12-03T13:00:00.000Z')

function espacoComBlocos(
  id: string,
  blocosLigados: readonly ('nucleo' | 'pessoas' | 'agenda' | 'presenca' | 'documentos' | 'equipe')[] = [
    'nucleo',
    'pessoas',
    'agenda',
    'presenca',
    'equipe',
  ],
  dicionario: Record<string, { singular: string; plural: string; genero: 'm' | 'f' }> = {},
) {
  return {
    id,
    nome: id === DEMO_IDS.espacoA ? 'Judô Exemplo' : 'Judô Filial Demo',
    pacoteId: 'artes-marciais' as const,
    blocosLigados,
    dicionario,
  }
}

async function prepararAppHttp(banco: BancoTeste, agora: () => Date) {
  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-pre6-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_pre6',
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
      return new Response(JSON.stringify({ id: 'msg_pre6' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId: string) {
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
    const cookies = verificar.headers.getSetCookie().map((c) => c.split(';')[0]!)
    cookies.push(`espaco_ativo=${espacoId}`)
    return cookies.join('; ')
  }

  return { app, env, autenticar }
}

describe('PRE.6: chamada esquecida, lembretes no Hoje, lista do dono e percentualComChamada', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1 e CA2: aula terminada há 15 min aparece como Chamada pendente sem duplicar cartão e fazer a chamada limpa a pendência', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: TERCA_18H15 })

    // Localiza a aula das 17:00 de terça (gerada pela recorrência do grupoA).
    const resAula17 = await banco.db.execute<{ id: string }>(sql`
      select id::text as id
      from public.compromissos
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and dia = '2026-12-01'::date
        and hora_inicio = '17:00'::time
      limit 1
    `)
    const aula17Id = resAula17.rows[0]?.id
    expect(aula17Id).toBeDefined()

    // Antes de terminar (17:59): ainda aparece como "Chamada a fazer".
    const antesFim = await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: EQUIPE_A,
        espaco: espacoComBlocos(DEMO_IDS.espacoA),
        agora: TERCA_17H59,
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    const cartaoAntes = antesFim.cartoes.find((c) => c.id === `agenda.compromisso:${aula17Id}`)
    expect(cartaoAntes?.conteudo).toMatchObject({
      itens: expect.arrayContaining([expect.objectContaining({ titulo: 'Chamada a fazer' })]),
    })

    // Às 18:15 (15 min após o término): aparece como "Chamada pendente" com botão e sem duplicação.
    const depoisFim = await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: EQUIPE_A,
        espaco: espacoComBlocos(DEMO_IDS.espacoA),
        agora: TERCA_18H15,
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    const cartoesDaAula17 = depoisFim.cartoes.filter(
      (c) =>
        c.id === `agenda.compromisso:${aula17Id}` ||
        (c.conteudo.tipo === 'lista' && c.conteudo.itens.some((i) => i.id === aula17Id)),
    )
    expect(cartoesDaAula17).toHaveLength(1)
    expect(cartoesDaAula17[0]).toMatchObject({
      id: `agenda.compromisso:${aula17Id}`,
      horario: '17:00',
      conteudo: {
        itens: expect.arrayContaining([expect.objectContaining({ titulo: 'Chamada pendente' })]),
      },
      acao: {
        rotulo: 'Fazer chamada',
        destino: `/compromissos/${aula17Id}/chamada`,
      },
    })
    // A aula das 18:30 ainda não terminou -> continua "Chamada a fazer".
    const cartao1830 = depoisFim.cartoes.find((c) => c.horario === '18:30')
    expect(cartao1830?.conteudo).toMatchObject({
      itens: expect.arrayContaining([expect.objectContaining({ titulo: 'Chamada a fazer' })]),
    })
    // Equipe nunca recebe o cartão exclusivo do dono ("Aulas sem chamada").
    expect(depoisFim.cartoes.some((c) => c.encaixeId === 'presenca.sem_registro')).toBe(false)

    // CA2: registrar presença na aula das 17:00 tira ela de "Chamada pendente" (passa a "Chamada feita").
    // Grava como dono: o gatilho do banco confere o prazo da equipe pela data real (0052), e a aula
    // fixa de 01/12 sai desse prazo dois dias depois. O dono não tem prazo; o cartão só olha se há presença.
    await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      tx.execute(sql`
        insert into public.presencas (id, espaco_id, compromisso_id, pessoa_id, situacao, marcado_em)
        values (
          ${uuidv7()}::uuid,
          ${DEMO_IDS.espacoA}::uuid,
          ${aula17Id}::uuid,
          ${DEMO_IDS.filhoA1}::uuid,
          'presente',
          ${TERCA_18H15.toISOString()}::timestamptz
        )
      `),
    )

    const aposChamada = await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: EQUIPE_A,
        espaco: espacoComBlocos(DEMO_IDS.espacoA),
        agora: TERCA_18H15,
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    const cartaoFeito = aposChamada.cartoes.find((c) => c.id === `agenda.compromisso:${aula17Id}`)
    expect(cartaoFeito?.conteudo).toMatchObject({
      itens: expect.arrayContaining([expect.objectContaining({ titulo: 'Chamada feita' })]),
    })
    expect(JSON.stringify(cartaoFeito)).not.toContain('Chamada pendente')
  })

  it('CA3: no dia seguinte fica em Chamada pendente no Hoje do professor; passado o prazo sai do Hoje do professor e entra em Aulas sem chamada do dono', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: TERCA_18H15 })

    // Remove outras aulas previstas de 01/12 exceto a das 17:00, e remove aulaSemPresencaA para isolar o ciclo da aula de 01/12.
    const resAula17 = await banco.db.execute<{ id: string }>(sql`
      select id::text as id
      from public.compromissos
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and dia = '2026-12-01'::date
        and hora_inicio = '17:00'::time
      limit 1
    `)
    const aula17Id = resAula17.rows[0]!.id
    await banco.db.execute(sql`
      delete from public.compromissos
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and situacao = 'prevista'
        and id <> ${aula17Id}::uuid
    `)

    // Dia seguinte (quarta 02/12, hoje <= dia + 1): ainda dentro da janela da equipe.
    const quartaEquipe = await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: EQUIPE_A,
        espaco: espacoComBlocos(DEMO_IDS.espacoA),
        agora: QUARTA_10H00,
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    const cartaoPendentes = quartaEquipe.cartoes.find((c) => c.id === 'presenca.pendentes')
    expect(cartaoPendentes).toMatchObject({
      titulo: 'Chamada pendente',
      conteudo: {
        tipo: 'lista',
        itens: [
          {
            id: aula17Id,
            titulo: 'Infantil 6 a 9',
            detalhe: 'Ontem, 17:00 · Colégio X',
            acao: {
              rotulo: 'Fazer chamada',
              destino: `/compromissos/${aula17Id}/chamada`,
            },
          },
        ],
      },
    })

    // Ainda na quarta (dentro da janela), o dono ainda não vê essa aula em "Aulas sem chamada".
    const quartaDono = await comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: DONO_A,
        espaco: espacoComBlocos(DEMO_IDS.espacoA),
        agora: QUARTA_10H00,
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    expect(quartaDono.cartoes.some((c) => c.id === 'presenca.sem_registro')).toBe(false)

    // Virada de fuso: 03/12 às 02:30 UTC ainda é 02/12 23:30 em America/Sao_Paulo -> ainda dentro da janela!
    const antesMeiaNoiteSp = await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: EQUIPE_A,
        espaco: espacoComBlocos(DEMO_IDS.espacoA),
        agora: new Date('2026-12-03T02:30:00.000Z'),
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    expect(antesMeiaNoiteSp.cartoes.some((c) => c.id === 'presenca.pendentes')).toBe(true)

    // Quinta 03/12 (hoje > dia + 1): prazo encerrado! Sai do Hoje do professor e entra em "Aulas sem chamada" do dono.
    const quintaEquipe = await comTransacaoLeituraNoBanco(banco.db, EQUIPE_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: EQUIPE_A,
        espaco: espacoComBlocos(DEMO_IDS.espacoA),
        agora: QUINTA_10H00,
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    expect(quintaEquipe.cartoes.some((c) => c.id === 'presenca.pendentes')).toBe(false)
    expect(quintaEquipe.cartoes.some((c) => c.id === 'presenca.sem_registro')).toBe(false)

    const quintaDono = await comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: DONO_A,
        espaco: espacoComBlocos(DEMO_IDS.espacoA),
        agora: QUINTA_10H00,
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    expect(quintaDono.cartoes.some((c) => c.id === 'presenca.pendentes')).toBe(false)
    expect(quintaDono.cartoes.find((c) => c.id === 'presenca.sem_registro')).toMatchObject({
      titulo: 'Aulas sem chamada',
      conteudo: {
        tipo: 'indicador',
        valor: '1',
        descricao: 'aula após o prazo de correção',
      },
      acao: {
        rotulo: 'Ver aulas',
        destino: '/presencas/sem-registro',
      },
    })

    // Dicionário personalizado altera os títulos dos cartões.
    await banco.db.execute(sql`
      update public.espacos
      set dicionario = '{"compromisso":{"singular":"treino","plural":"treinos","genero":"m"},"presenca":{"singular":"lista","plural":"listas","genero":"f"}}'::jsonb
      where id = ${DEMO_IDS.espacoA}::uuid
    `)
    const quintaDicionario = await comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: DONO_A,
        espaco: espacoComBlocos(DEMO_IDS.espacoA),
        agora: QUINTA_10H00,
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    expect(quintaDicionario.cartoes.find((c) => c.id === 'presenca.sem_registro')).toMatchObject({
      titulo: 'Treinos sem lista',
      conteudo: { valor: '1', descricao: 'treino após o prazo de correção' },
      acao: { rotulo: 'Ver treinos', destino: '/presencas/sem-registro' },
    })

    // Quando o dono faz a chamada atrasada, sai da lista "Aulas sem chamada".
    await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      tx.execute(sql`
        insert into public.presencas (id, espaco_id, compromisso_id, pessoa_id, situacao, marcado_em)
        values (
          ${uuidv7()}::uuid,
          ${DEMO_IDS.espacoA}::uuid,
          ${aula17Id}::uuid,
          ${DEMO_IDS.filhoA1}::uuid,
          'presente',
          ${QUINTA_10H00.toISOString()}::timestamptz
        )
      `),
    )
    const aposDonoCorrigir = await comTransacaoLeituraNoBanco(banco.db, DONO_A, (tx) =>
      executarEncaixesHoje({
        tx: tx as unknown as TransacaoNodePg,
        contexto: DONO_A,
        espaco: espacoComBlocos(DEMO_IDS.espacoA),
        agora: QUINTA_10H00,
        encaixes: ENCAIXES_PRODUCAO,
      }),
    )
    expect(aposDonoCorrigir.cartoes.some((c) => c.id === 'presenca.sem_registro')).toBe(false)
  })

  it('rota GET /api/presencas/sem-registro exige dono (403 para equipe) e devolve aula de 3 dias atrás do seed', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: TERCA_18H15 })
    const { app, env, autenticar } = await prepararAppHttp(banco, () => TERCA_18H15)

    // Sem sessão -> 401.
    const semSessao = await app.request('http://localhost/api/presencas/sem-registro', {}, env)
    expect(semSessao.status).toBe(401)

    // Equipe -> 403.
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const resEquipe = await app.request(
      'http://localhost/api/presencas/sem-registro',
      { headers: { Cookie: cookieEquipe } },
      env,
    )
    expect(resEquipe.status).toBe(403)

    // Dono -> 200 com a aula de 3 dias atrás do seed (2026-11-28 17:00).
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const resDono = await app.request(
      'http://localhost/api/presencas/sem-registro',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(resDono.status).toBe(200)
    expect(resDono.headers.get('cache-control')).toBe('no-store')
    expect(await resDono.json()).toEqual({
      hojeLocal: '2026-12-01',
      total: 1,
      itens: [
        {
          id: DEMO_IDS.aulaSemPresencaA,
          grupoId: DEMO_IDS.grupoA,
          grupoNome: 'Infantil 6 a 9',
          localId: DEMO_IDS.localColegioX,
          localNome: 'Colégio X',
          dia: '2026-11-28',
          horaInicio: '17:00',
          duracaoMin: 60,
        },
      ],
    })

    // Dono B vê só a aula do espaço B.
    const resultadoB = await listarCompromissosSemPresenca(
      (ctx, fn) => comTransacaoLeituraNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg)),
      DONO_B,
      { agora: () => TERCA_18H15 },
    )
    expect(resultadoB).toEqual({
      ok: true,
      dados: {
        hojeLocal: '2026-12-01',
        total: 1,
        itens: [
          expect.objectContaining({
            id: DEMO_IDS.aulaSemPresencaB,
            grupoNome: 'Juvenil Filial',
            localNome: 'Sede Judô Filial',
            dia: '2026-11-28',
            horaInicio: '18:00',
          }),
        ],
      },
    })
  })

  it('CA4: percentualComChamada da semana devolve 80 quando 8 de 10 aulas realizadas têm chamada, ignorando canceladas e futuras', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste', agora: TERCA_18H15 })

    // Limpa compromissos da semana de 2026-11-02 a 2026-11-08 (segunda a domingo) no espaço A.
    await banco.db.execute(sql`
      delete from public.presencas_ligacoes
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and presenca_id in (
          select p.id from public.presencas p
          join public.compromissos c
            on c.espaco_id = p.espaco_id and c.id = p.compromisso_id
          where p.espaco_id = ${DEMO_IDS.espacoA}::uuid
            and c.dia between '2026-11-02'::date and '2026-11-08'::date
        )
    `)
    await banco.db.execute(sql`
      delete from public.presencas
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and compromisso_id in (
          select id from public.compromissos
          where espaco_id = ${DEMO_IDS.espacoA}::uuid
            and dia between '2026-11-02'::date and '2026-11-08'::date
        )
    `)
    await banco.db.execute(sql`
      delete from public.compromissos
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and dia between '2026-11-02'::date and '2026-11-08'::date
    `)

    // Cria 10 aulas que aconteceram (8 com chamada, 2 sem chamada), 1 cancelada e 2 futuras (ainda não terminaram).
    const agoraSemana = new Date('2026-11-06T18:00:00.000Z') // Sexta 06/11 às 15:00 em SP.
    const idsComChamada: string[] = []
    for (let i = 0; i < 8; i += 1) {
      const id = uuidv7()
      idsComChamada.push(id)
      const dia = i < 4 ? '2026-11-02' : '2026-11-04'
      const hora = `${String(8 + (i % 4) * 2).padStart(2, '0')}:00`
      await banco.db.execute(sql`
        insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo)
        values (${id}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, ${dia}::date, ${hora}::time, 60, 'prevista', 'extra')
      `)
      await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
        tx.execute(sql`
          insert into public.presencas (id, espaco_id, compromisso_id, pessoa_id, situacao, marcado_em)
          values (${uuidv7()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${id}::uuid, ${DEMO_IDS.filhoA1}::uuid, 'presente', ${agoraSemana.toISOString()}::timestamptz)
        `),
      )
    }
    // 2 aulas já terminadas sem chamada (quinta 05/11 às 17:00 e sexta 06/11 às 13:00 -> terminou às 14:00).
    for (const [dia, hora] of [
      ['2026-11-05', '17:00'],
      ['2026-11-06', '13:00'],
    ] as const) {
      await banco.db.execute(sql`
        insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo)
        values (${uuidv7()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, ${dia}::date, ${hora}::time, 60, 'prevista', 'extra')
      `)
    }
    // 1 aula cancelada (não conta no denominador).
    await banco.db.execute(sql`
      insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo, motivo_cancelamento)
      values (${uuidv7()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-11-05'::date, '10:00'::time, 60, 'cancelada', 'extra', 'chuva')
    `)
    // 2 aulas futuras ou em andamento na mesma semana (sexta 14:30 -> termina 15:30, sábado 07/11 10:00 -> não entram).
    for (const [dia, hora] of [
      ['2026-11-06', '14:30'],
      ['2026-11-07', '10:00'],
    ] as const) {
      await banco.db.execute(sql`
        insert into public.compromissos (id, espaco_id, grupo_id, local_id, dia, hora_inicio, duracao_min, situacao, tipo)
        values (${uuidv7()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, ${dia}::date, ${hora}::time, 60, 'prevista', 'extra')
      `)
    }

    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoLeituraNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    const resSemana = await percentualComChamada(
      executar,
      DONO_A,
      { inicio: '2026-11-02', fim: '2026-11-08' },
      { agora: () => agoraSemana },
    )
    expect(resSemana).toEqual({
      ok: true,
      dados: {
        periodo: { inicio: '2026-11-02', fim: '2026-11-08' },
        comPresenca: 8,
        realizadas: 10,
        percentual: 80,
      },
    })

    // Sem período informado usa a semana corrente (segunda a domingo) no fuso do espaço.
    const resSemanaPadrao = await percentualComChamada(executar, DONO_A, undefined, {
      agora: () => agoraSemana,
    })
    expect(resSemanaPadrao).toEqual(resSemana)

    // Período sem aulas acontecidas devolve percentual null.
    const resVazio = await percentualComChamada(
      executar,
      DONO_A,
      { inicio: '2025-01-06', fim: '2025-01-12' },
      { agora: () => agoraSemana },
    )
    expect(resVazio).toEqual({
      ok: true,
      dados: {
        periodo: { inicio: '2025-01-06', fim: '2025-01-12' },
        comPresenca: 0,
        realizadas: 0,
        percentual: null,
      },
    })

    // Período inválido devolve 400.
    const resInvalido = await percentualComChamada(
      executar,
      DONO_A,
      { inicio: '2026-11-10', fim: '2026-11-02' },
      { agora: () => agoraSemana },
    )
    expect(resInvalido).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
  })
})

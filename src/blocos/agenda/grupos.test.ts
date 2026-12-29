import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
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
import { eventos, gerarId } from '../nucleo/index.ts'
import { grupos } from './esquema.ts'
import {
  atualizarGrupo,
  atualizarLocal,
  criarGrupo,
  encerrarGrupo,
  listarGrupos,
  listarLocais,
  TIPOS_EVENTO_GRUPO,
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
    BETTER_AUTH_SECRET: 'teste-grupos-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_grupos',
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
      return new Response(JSON.stringify({ id: 'msg_grupos' }), { status: 200 })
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
    expect(codigo).toBeTruthy()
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
    const setCookies = verificar.headers.getSetCookie?.() ?? []
    const base = setCookies.map((item) => item.split(';')[0]!).join('; ')
    return espacoId ? `${base}; espaco_ativo=${espacoId}` : base
  }

  return { app, env, autenticar }
}

describe('bloco agenda: turmas / grupos (AGD.2)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1: cria "Infantil 6 a 9" no Colégio X com sobreposição permitida, inicio_em no fuso do espaço e evento na mesma transação', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // 2026-11-28T02:30:00Z é 2026-11-27 23:30 em America/Sao_Paulo.
    const instante = new Date('2026-11-28T02:30:00.000Z')
    const criado = await criarGrupo(
      executar,
      DONO_A,
      {
        localId: DEMO_IDS.localColegioX,
        nome: '  Infantil 6 a 9  ',
        diasSemana: [4, 2],
        horaInicio: '17:00',
        duracaoMin: 60,
        idadeMin: 6,
        idadeMax: 9,
      },
      { agora: instante },
    )

    expect(criado.ok).toBe(true)
    if (!criado.ok) return
    expect(criado.dados).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      localId: DEMO_IDS.localColegioX,
      localNome: 'Colégio X',
      nome: 'Infantil 6 a 9',
      diasSemana: [2, 4],
      horaInicio: '17:00',
      duracaoMin: 60,
      idadeMin: 6,
      idadeMax: 9,
      capacidade: null,
      inicioEm: '2026-11-27',
      fimEm: null,
      ativa: true,
    })

    // Evento agenda.grupo_criado gravado na mesma transação, sem pessoa_id e sem dados pessoais.
    const eventosCriados = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.alvoId, criado.dados.id))
    expect(eventosCriados).toHaveLength(1)
    expect(eventosCriados[0]).toMatchObject({
      espacoId: DEMO_IDS.espacoA,
      tipo: TIPOS_EVENTO_GRUPO.criado,
      pessoaId: null,
      alvoTipo: 'grupo',
      alvoId: criado.dados.id,
      atorId: DEMO_IDS.donoA,
      dados: { localId: DEMO_IDS.localColegioX, diasSemana: [2, 4], duracaoMin: 60 },
    })
    expect(JSON.stringify(eventosCriados[0]!.dados)).not.toContain('Infantil 6 a 9')

    // Sobreposição no mesmo local, dias e horário é permitida (outro tatame).
    const sobreposto = await criarGrupo(
      executar,
      DONO_A,
      {
        localId: DEMO_IDS.localColegioX,
        nome: 'Infantil 6 a 9 Tatame 2',
        diasSemana: [2, 4],
        horaInicio: '17:00',
        duracaoMin: 60,
      },
      { agora: instante },
    )
    expect(sobreposto.ok).toBe(true)
  })

  it('CA2 e CHECKs: recusa turma sem dias com "Escolha pelo menos um dia" e valida todos os CHECKs no banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const semDias = await criarGrupo(executar, DONO_A, {
      localId: DEMO_IDS.localColegioX,
      nome: 'Sem Dias',
      diasSemana: [],
      horaInicio: '17:00',
      duracaoMin: 60,
    })
    expect(semDias.ok).toBe(false)
    if (!semDias.ok) {
      expect(semDias.status).toBe(400)
      expect(semDias.message).toBe('Escolha pelo menos um dia')
      expect(semDias.details?.diasSemana).toContain('Escolha pelo menos um dia')
    }

    const casosInvalidosBanco: Array<[string, ReturnType<typeof sql>]> = [
      [
        'nome com espaço sobrando',
        sql`insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, ' Infantil', array[2]::smallint[], '17:00', 60, '2026-11-28')`,
      ],
      [
        'nome com 121 caracteres',
        sql`insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, ${'a'.repeat(121)}, array[2]::smallint[], '17:00', 60, '2026-11-28')`,
      ],
      [
        'dias_semana vazio',
        sql`insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, 'Vazio', '{}'::smallint[], '17:00', 60, '2026-11-28')`,
      ],
      [
        'dias_semana com valor 8',
        sql`insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, 'Dia 8', array[2, 8]::smallint[], '17:00', 60, '2026-11-28')`,
      ],
      [
        'dias_semana com repetição',
        sql`insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, 'Repetido', array[2, 2]::smallint[], '17:00', 60, '2026-11-28')`,
      ],
      [
        'duracao_min abaixo de 15',
        sql`insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, 'Curta', array[2]::smallint[], '17:00', 10, '2026-11-28')`,
      ],
      [
        'idade_min > idade_max',
        sql`insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, idade_min, idade_max, inicio_em)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, 'Idades', array[2]::smallint[], '17:00', 60, 10, 8, '2026-11-28')`,
      ],
      [
        'capacidade zero',
        sql`insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, capacidade, inicio_em)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, 'Cap 0', array[2]::smallint[], '17:00', 60, 0, '2026-11-28')`,
      ],
      [
        'fim_em anterior a inicio_em',
        sql`insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em, fim_em)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, 'Invertida', array[2]::smallint[], '17:00', 60, '2026-11-28', '2026-11-27')`,
      ],
    ]

    for (const [motivo, consulta] of casosInvalidosBanco) {
      let capturado: unknown
      try {
        await banco!.db.execute(consulta)
      } catch (erro) {
        capturado = erro
      }
      expect(extrairCodigoErroBanco(capturado), motivo).toBe('23514')
    }
  })

  it('CA3: banco recusa com 23503 turma ligada a local de outro espaço no INSERT e no UPDATE', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
          values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localB}::uuid, 'Cruzada', array[2]::smallint[], '17:00', 60, '2026-11-28')
        `),
      '23503',
    )

    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          update public.grupos set local_id = ${DEMO_IDS.localB}::uuid
          where id = ${DEMO_IDS.grupoA}::uuid
        `),
      '23503',
    )

    // Gatilho impedir_troca_de_espaco recusa mudar espaco_id com 42501.
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          update public.grupos set espaco_id = ${DEMO_IDS.espacoB}::uuid
          where id = ${DEMO_IDS.grupoA}::uuid
        `),
      '42501',
    )
  })

  it('CA4, local inativo, virada do dia no fuso do espaço e consulta única de locais', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // Recusa criar em local inativo e mover para local inativo.
    await atualizarLocal(executar, DONO_A, DEMO_IDS.localA, { ativo: false })
    const emLocalInativo = await criarGrupo(executar, DONO_A, {
      localId: DEMO_IDS.localA,
      nome: 'No Local Inativo',
      diasSemana: [1],
      horaInicio: '10:00',
      duracaoMin: 60,
    })
    expect(emLocalInativo.ok).toBe(false)
    if (!emLocalInativo.ok) expect(emLocalInativo.status).toBe(400)

    const moverInativo = await atualizarGrupo(executar, DONO_A, DEMO_IDS.grupoA, {
      localId: DEMO_IDS.localA,
    })
    expect(moverInativo.ok).toBe(false)
    if (!moverInativo.ok) expect(moverInativo.status).toBe(400)

    // Editar não aceita fimEm (recusado) e grava agenda.grupo_alterado quando válido.
    const editado = await atualizarGrupo(executar, DONO_A, DEMO_IDS.grupoA, {
      capacidade: 24,
      duracaoMin: 75,
    })
    expect(editado.ok).toBe(true)
    if (!editado.ok) return
    expect(editado.dados.capacidade).toBe(24)

    const eventosAlterado = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.alvoId, DEMO_IDS.grupoA))
    expect(eventosAlterado.some((e) => e.tipo === TIPOS_EVENTO_GRUPO.alterado)).toBe(true)

    // Agendar encerramento para 2026-11-28 enquanto em SP ainda é 2026-11-27 23:30 (2026-11-28T02:30:00Z).
    const antesDaMeiaNoiteSp = new Date('2026-11-28T02:30:00.000Z')
    const depoisDaMeiaNoiteSp = new Date('2026-11-28T03:30:00.000Z')

    // Recusa encerrar com data anterior a hoje no fuso do espaço (2026-11-26 < 2026-11-27).
    const fimPassado = await encerrarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.grupoA,
      { fimEm: '2026-11-26' },
      { agora: antesDaMeiaNoiteSp },
    )
    expect(fimPassado.ok).toBe(false)
    if (!fimPassado.ok) expect(fimPassado.status).toBe(400)

    // PES.3: recusa encerrar grupo com vínculos abertos (409 com mensagem via dicionário do espaço).
    const bloqueadoPorVinculos = await encerrarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.grupoA,
      { fimEm: '2026-11-28' },
      { agora: antesDaMeiaNoiteSp },
    )
    expect(bloqueadoPorVinculos).toEqual({
      ok: false,
      status: 409,
      code: 'CONFLICT',
      message: 'Esta turma tem 2 alunos ativos',
    })

    // Encerra os dois vínculos abertos da semente para seguir com o teste de encerramento do grupo.
    await banco.db.execute(sql`
      update public.vinculos
      set fim_em = '2026-11-27', motivo_saida = 'outro'
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and grupo_id = ${DEMO_IDS.grupoA}::uuid
        and fim_em is null
    `)

    // Grava fim_em = '2026-11-28' (amanhã em SP, hoje em UTC).
    const agendado = await encerrarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.grupoA,
      { fimEm: '2026-11-28' },
      { agora: antesDaMeiaNoiteSp },
    )
    expect(agendado.ok).toBe(true)
    if (!agendado.ok) return
    expect(agendado.dados.fimEm).toBe('2026-11-28')
    expect(agendado.dados.ativa).toBe(true)

    // Às 02:30Z (23:30 em SP, dia 27): ainda ativa em listarGrupos, contada em listarLocais e editável!
    const ativasAntes = await listarGrupos(executar, DONO_A, { agora: antesDaMeiaNoiteSp })
    expect(ativasAntes.map((g) => g.id)).toContain(DEMO_IDS.grupoA)

    // Prova que listarLocais executa 1 única consulta trazendo gruposAtivos.
    let totalConsultasLocais = 0
    const locaisAntes = await listarLocais(
      async (ctx, fn) =>
        comTransacaoNoBanco(banco!.db, ctx, (tx) => {
          const selectOriginal = tx.select.bind(tx)
          const txContado = new Proxy(tx, {
            get(alvo, prop) {
              if (prop === 'select') {
                return (...args: Parameters<typeof selectOriginal>) => {
                  totalConsultasLocais += 1
                  return selectOriginal(...args)
                }
              }
              return Reflect.get(alvo, prop)
            },
          })
          return fn(txContado as unknown as TransacaoNodePg)
        }),
      DONO_A,
      { agora: antesDaMeiaNoiteSp },
    )
    expect(totalConsultasLocais).toBe(1)
    expect(locaisAntes.find((l) => l.id === DEMO_IDS.localColegioX)?.gruposAtivos).toBe(2)

    // Ainda editável antes da virada do dia em SP.
    const edicaoAindaAtiva = await atualizarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.grupoA,
      { capacidade: 26 },
      { agora: antesDaMeiaNoiteSp },
    )
    expect(edicaoAindaAtiva.ok).toBe(true)

    // Às 03:30Z (00:30 em SP, dia 28): fim_em <= hoje_espaco -> some das ativas, reduz contagem e recusa edição!
    const ativasDepois = await listarGrupos(executar, DONO_A, { agora: depoisDaMeiaNoiteSp })
    expect(ativasDepois.map((g) => g.id)).not.toContain(DEMO_IDS.grupoA)

    const todasComEncerradas = await listarGrupos(executar, DONO_A, {
      incluirEncerrados: true,
      agora: depoisDaMeiaNoiteSp,
    })
    expect(todasComEncerradas.find((g) => g.id === DEMO_IDS.grupoA)?.ativa).toBe(false)

    const locaisDepois = await listarLocais(executar, DONO_A, { agora: depoisDaMeiaNoiteSp })
    expect(locaisDepois.find((l) => l.id === DEMO_IDS.localColegioX)?.gruposAtivos).toBe(1)

    const edicaoBloqueada = await atualizarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.grupoA,
      { capacidade: 30 },
      { agora: depoisDaMeiaNoiteSp },
    )
    expect(edicaoBloqueada.ok).toBe(false)
    if (!edicaoBloqueada.ok) expect(edicaoBloqueada.status).toBe(409)

    // Evento agenda.grupo_encerrado gravado com fimEm.
    const eventosFim = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.alvoId, DEMO_IDS.grupoA))
    expect(eventosFim.some((e) => e.tipo === TIPOS_EVENTO_GRUPO.encerrado)).toBe(true)
  })

  it('RLS e HTTP: equipe não cria nem edita (42501 no banco e 403 na API), dono A não altera B, rahz opera e PATCH recusa fimEm em edição', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // Banco: equipe não insere nem atualiza mesmo forjando app.papel = 'dono'.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(
          banco!.db,
          { ...EQUIPE_A, papel: 'dono' },
          (tx) =>
            tx.insert(grupos).values({
              espacoId: DEMO_IDS.espacoA,
              localId: DEMO_IDS.localColegioX,
              nome: 'Bloqueada',
              diasSemana: [1],
              horaInicio: '10:00',
              duracaoMin: 60,
              inicioEm: '2026-11-28',
            }),
        ),
      '42501',
    )

    const atualizadasEquipe = await comTransacaoNoBanco(
      banco.db,
      { ...EQUIPE_A, papel: 'dono' },
      (tx) =>
        tx
          .update(grupos)
          .set({ capacidade: 99 })
          .where(eq(grupos.id, DEMO_IDS.grupoA))
          .returning({ id: grupos.id }),
    )
    expect(atualizadasEquipe).toEqual([])

    // Dono de A não altera o grupo de B mesmo sabendo o id.
    const atualizadasCruzado = await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      tx
        .update(grupos)
        .set({ capacidade: 99 })
        .where(eq(grupos.id, DEMO_IDS.grupoB))
        .returning({ id: grupos.id }),
    )
    expect(atualizadasCruzado).toEqual([])
    const grupoBIntacto = await listarGrupos(executar, DONO_B)
    expect(grupoBIntacto.find((g) => g.id === DEMO_IDS.grupoB)?.capacidade).toBe(20)

    // Rahz cria, edita e encerra.
    const criadoRahz = await criarGrupo(executar, RAHZ_A, {
      localId: DEMO_IDS.localColegioX,
      nome: 'Adulto Noite',
      diasSemana: [1, 3, 5],
      horaInicio: '19:30',
      duracaoMin: 90,
    })
    expect(criadoRahz.ok).toBe(true)
    if (!criadoRahz.ok) return
    const encerradoRahz = await encerrarGrupo(executar, RAHZ_A, criadoRahz.dados.id)
    expect(encerradoRahz.ok).toBe(true)
    if (!encerradoRahz.ok) return
    expect(encerradoRahz.dados.ativa).toBe(false)

    // HTTP: equipe lê GET /api/grupos (200), recebe 403 em POST e PATCH.
    const { app, env, autenticar } = await prepararAppHttp(
      banco,
      () => new Date('2026-11-28T15:00:00.000Z'),
    )
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const getEquipe = await app.request(
      'http://localhost/api/grupos',
      { headers: { Cookie: cookieEquipe } },
      env,
    )
    expect(getEquipe.status).toBe(200)

    const postEquipe = await app.request(
      'http://localhost/api/grupos',
      {
        method: 'POST',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          localId: DEMO_IDS.localColegioX,
          nome: 'Tentativa Equipe',
          diasSemana: [2],
          horaInicio: '17:00',
          duracaoMin: 60,
        }),
      },
      env,
    )
    expect(postEquipe.status).toBe(403)

    const patchEquipe = await app.request(
      `http://localhost/api/grupos/${DEMO_IDS.grupoA}`,
      {
        method: 'PATCH',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({ encerrar: true }),
      },
      env,
    )
    expect(patchEquipe.status).toBe(403)

    // PATCH de edição não pode alterar fimEm (recusado com 400).
    const patchFimInvalido = await app.request(
      `http://localhost/api/grupos/${DEMO_IDS.grupoA}`,
      {
        method: 'PATCH',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Alterado', fimEm: '2026-12-31' }),
      },
      env,
    )
    expect(patchFimInvalido.status).toBe(400)

    // POST com diasSemana vazio devolve 400 com "Escolha pelo menos um dia".
    const postSemDias = await app.request(
      'http://localhost/api/grupos',
      {
        method: 'POST',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          localId: DEMO_IDS.localColegioX,
          nome: 'Sem Dias HTTP',
          diasSemana: [],
          horaInicio: '17:00',
          duracaoMin: 60,
        }),
      },
      env,
    )
    expect(postSemDias.status).toBe(400)
    expect(await postSemDias.json()).toMatchObject({
      error: { code: 'VALIDATION_FAILED', message: 'Escolha pelo menos um dia' },
    })

    // PES.3: encerrar via HTTP com vínculos abertos devolve 409 com mensagem pelo dicionário.
    const encerrarComVinculosHttp = await app.request(
      `http://localhost/api/grupos/${DEMO_IDS.grupoA}`,
      {
        method: 'PATCH',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ encerrar: true }),
      },
      env,
    )
    expect(encerrarComVinculosHttp.status).toBe(409)
    expect(await encerrarComVinculosHttp.json()).toMatchObject({
      error: { code: 'CONFLICT', message: 'Esta turma tem 2 alunos ativos' },
    })

    // Encerra os vínculos abertos do seed para validar o encerramento do grupo via HTTP.
    await banco.db.execute(sql`
      update public.vinculos
      set fim_em = '2026-11-28', motivo_saida = 'outro'
      where espaco_id = ${DEMO_IDS.espacoA}::uuid
        and grupo_id = ${DEMO_IDS.grupoA}::uuid
        and fim_em is null
    `)

    // Encerrar via PATCH grava fimEm = hoje em SP (2026-11-28) e tira da lista de ativos.
    const encerrarHttp = await app.request(
      `http://localhost/api/grupos/${DEMO_IDS.grupoA}`,
      {
        method: 'PATCH',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ encerrar: true }),
      },
      env,
    )
    expect(encerrarHttp.status).toBe(200)
    expect(await encerrarHttp.json()).toMatchObject({
      grupo: { id: DEMO_IDS.grupoA, fimEm: '2026-11-28', ativa: false },
    })

    // Reabrir (fimEm: null) é recusado com 400.
    const reabrirHttp = await app.request(
      `http://localhost/api/grupos/${DEMO_IDS.grupoA}`,
      {
        method: 'PATCH',
        headers: { Cookie: cookieDono, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fimEm: null }),
      },
      env,
    )
    expect(reabrirHttp.status).toBe(400)

    // Bloco agenda desligado devolve 404 em todas as rotas de /api/grupos.
    await banco.db.execute(
      sql`update public.espacos set blocos_ligados = array['nucleo']::text[] where id = ${DEMO_IDS.espacoA}::uuid`,
    )
    const getDesligado = await app.request(
      'http://localhost/api/grupos',
      { headers: { Cookie: cookieDono } },
      env,
    )
    expect(getDesligado.status).toBe(404)
  })
})

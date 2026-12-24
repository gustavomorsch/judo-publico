import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { idNivelDemo } from '../../../scripts/seed/niveis.ts'
import { CONTAGENS_VOLUME, DEMO_VOLUME_IDS, semearVolumePessoas } from '../../../scripts/seed/volume-pessoas.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import type { FiltrosSegmento } from '../../lib/segmentos.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../pacotes/artes-marciais/index.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { grupos, locais } from '../agenda/index.ts'
import { FILTROS_LISTA_PESSOAS_NIVEIS, niveis, progressoes } from '../niveis/index.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import { pessoas, segmentos } from './esquema.ts'
import { listarPessoasFiltradas } from './lista.ts'
import { apagarSegmento, criarSegmento, listarSegmentos, membrosDoSegmento } from './segmentos.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const AMBOS_A: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoA, papel: 'rahz' }
const AMBOS_B: ContextoSessao = { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' }
const DONO_VOLUME: ContextoSessao = {
  usuarioId: DEMO_VOLUME_IDS.dono,
  espacoId: DEMO_VOLUME_IDS.espaco,
  papel: 'dono',
}

const AGORA = new Date('2026-12-24T15:00:00.000Z')
const AMARELA_A = idNivelDemo(1, 6)
const OPCOES = {
  blocosLigados: [...PACOTE_ARTES_MARCIAIS.blocos],
  filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS,
  agora: () => AGORA,
}

describe('listas salvas (PES.10)', () => {
  let banco: BancoTeste
  const executar = <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await semearVolumePessoas(banco.db)
    // O banco de teste não tem autovacuum: sem estatísticas, o filtro por turma escolhe um plano dezenas de vezes mais lento.
    await banco.db.execute(sql`analyze`)
  })
  afterAll(async () => {
    await banco.fechar()
  })
  // Cada caso começa só com as listas do seed e com os filtros usados aqui valendo.
  beforeEach(async () => {
    await banco.db.delete(segmentos).where(sql`${segmentos.id} not in (${DEMO_IDS.segmentoFaixasAmarelasA}, ${DEMO_IDS.segmentoAtivosB})`)
    await banco.db.update(niveis).set({ ativo: true }).where(eq(niveis.id, AMARELA_A))
    await banco.db.update(grupos).set({ fimEm: null }).where(eq(grupos.id, DEMO_IDS.grupoA))
    await banco.db.update(locais).set({ ativo: true }).where(eq(locais.id, DEMO_IDS.localColegioX))
  })

  async function salvar(contexto: ContextoSessao, nome: string, filtros: FiltrosSegmento) {
    const resultado = await criarSegmento(executar, contexto, { nome, filtros }, OPCOES)
    if (!resultado.ok) throw new Error(resultado.message)
    return resultado.dados
  }
  async function idsDosMembros(contexto: ContextoSessao, id: string) {
    const resultado = await membrosDoSegmento(executar, contexto, id, OPCOES)
    if (!resultado.ok) throw new Error(resultado.message)
    return resultado.dados.membros.map((m) => m.id)
  }

  it('CA1: salva os filtros com nome, a lista aparece no menu e o evento não leva o nome', async () => {
    const criada = await salvar(DONO_A, '  Amarelas ativas ', { nivel: AMARELA_A.toUpperCase(), situacao: 'ativos' })
    expect(criada).toEqual({
      id: criada.id,
      nome: 'Amarelas ativas',
      filtros: { nivel: AMARELA_A, situacao: 'ativos' },
      problemas: [],
    })
    const listas = await listarSegmentos(executar, DONO_A, OPCOES)
    expect(listas.map((l) => l.nome)).toEqual(['Amarelas ativas', 'Todos com faixa amarela'])
    expect(listas[0]).toEqual(criada)

    const [gravada] = await banco.db.select().from(segmentos).where(eq(segmentos.id, criada.id))
    expect(gravada).toMatchObject({ espacoId: DEMO_IDS.espacoA, criadoPor: DEMO_IDS.donoA })
    const registrados = await banco.db.select().from(eventos).where(eq(eventos.alvoId, criada.id))
    expect(registrados.map((e) => [e.tipo, e.dados])).toEqual([
      ['pessoas.segmento_criado', { filtros: ['situacao', 'nivel'] }],
    ])
  })

  it('CA2: a lista é calculada na hora e inclui quem passou a atender aos filtros depois de criada', async () => {
    const lista = await salvar(DONO_A, 'Amarelas ativas', { nivel: AMARELA_A, situacao: 'ativos' })
    expect(await idsDosMembros(DONO_A, lista.id)).not.toContain(DEMO_IDS.filhoA1)

    const progressaoId = gerarId()
    await banco.db.insert(progressoes).values({
      id: progressaoId,
      espacoId: DEMO_IDS.espacoA,
      pessoaId: DEMO_IDS.filhoA1,
      nivelId: AMARELA_A,
      concedidaEm: '2026-12-20',
      concedidaPor: DEMO_IDS.donoA,
      origem: 'exame',
    })
    try {
      expect(await idsDosMembros(DONO_A, lista.id)).toContain(DEMO_IDS.filhoA1)
    } finally {
      await banco.db.delete(progressoes).where(eq(progressoes.id, progressaoId))
    }
  })

  it('CA3 (serviço): devolve todos os membros, além da primeira página, iguais aos da tela', async () => {
    const lista = await salvar(DONO_VOLUME, 'Infantil ativos', {
      grupo: DEMO_VOLUME_IDS.grupoInfantil6a9,
      situacao: 'ativos',
    })
    const ids = await idsDosMembros(DONO_VOLUME, lista.id)
    expect(ids).toHaveLength(CONTAGENS_VOLUME.ativosInfantil6a9)

    const daTela: string[] = []
    for (const pagina of [1, 2]) {
      const resposta = await listarPessoasFiltradas(executar, DONO_VOLUME, { ...lista.filtros, pagina }, OPCOES)
      if (!resposta.ok) throw new Error(resposta.message)
      daTela.push(...resposta.dados.itens.map((i) => i.id))
    }
    expect(ids).toEqual(daTela)
  })

  it('CA4: apagar a lista não apaga nenhuma pessoa', async () => {
    const lista = await salvar(DONO_A, 'Para apagar', { situacao: 'ativos' })
    const antes = await banco.db.select().from(pessoas).orderBy(pessoas.id)
    expect(await apagarSegmento(executar, DONO_A, lista.id)).toEqual({ ok: true, dados: { id: lista.id } })
    expect(await banco.db.select().from(pessoas).orderBy(pessoas.id)).toEqual(antes)
    expect((await listarSegmentos(executar, DONO_A, OPCOES)).map((l) => l.id)).not.toContain(lista.id)
    expect(await apagarSegmento(executar, DONO_A, lista.id)).toMatchObject({ ok: false, status: 404 })
  })

  const DESLIGADO = (bloco: string) => ({
    ...OPCOES,
    blocosLigados: OPCOES.blocosLigados.filter((b) => b !== bloco),
  })

  it.each([
    { caso: 'bloco de níveis desligado', filtros: { nivel: AMARELA_A } as FiltrosSegmento, filtro: 'nivel', motivo: 'bloco_desligado', opcoes: DESLIGADO('niveis') },
    { caso: 'agenda desligada', filtros: { grupo: DEMO_IDS.grupoA } as FiltrosSegmento, filtro: 'grupo', motivo: 'bloco_desligado', opcoes: DESLIGADO('agenda') },
    { caso: 'filtro de outro bloco não registrado', filtros: { nivel: AMARELA_A } as FiltrosSegmento, filtro: 'nivel', motivo: 'filtro_invalido', opcoes: { ...OPCOES, filtrosExternos: [] } },
    { caso: 'nível desativado', filtros: { nivel: AMARELA_A } as FiltrosSegmento, filtro: 'nivel', motivo: 'valor_indisponivel', mudar: () => banco.db.update(niveis).set({ ativo: false }).where(eq(niveis.id, AMARELA_A)) },
    { caso: 'grupo encerrado hoje', filtros: { grupo: DEMO_IDS.grupoA } as FiltrosSegmento, filtro: 'grupo', motivo: 'valor_indisponivel', mudar: () => banco.db.update(grupos).set({ fimEm: '2026-12-24' }).where(eq(grupos.id, DEMO_IDS.grupoA)) },
    { caso: 'local desativado', filtros: { local: DEMO_IDS.localColegioX } as FiltrosSegmento, filtro: 'local', motivo: 'valor_indisponivel', mudar: () => banco.db.update(locais).set({ ativo: false }).where(eq(locais.id, DEMO_IDS.localColegioX)) },
  ])('filtro que deixou de valer mostra o problema e não devolve ninguém: $caso', async ({ filtros, filtro, motivo, mudar, opcoes }) => {
    const lista = await salvar(DONO_A, 'Com filtro frágil', { ...filtros, situacao: 'ativos' })
    await mudar?.()
    const usadas = opcoes ?? OPCOES
    const listada = (await listarSegmentos(executar, DONO_A, usadas)).find((l) => l.id === lista.id)
    expect(listada?.problemas).toEqual([{ filtro, motivo }])
    expect(await membrosDoSegmento(executar, DONO_A, lista.id, usadas)).toMatchObject({
      ok: false,
      status: 409,
      code: 'CONFLICT',
      details: { filtros: [filtro] },
    })
  })

  it('valida de novo ao ler: conteúdo gravado com campo desconhecido não vira público maior', async () => {
    const id = gerarId()
    await banco.db.insert(segmentos).values({
      id,
      espacoId: DEMO_IDS.espacoA,
      nome: 'Adulterada',
      filtros: { situacao: 'ativos', mensalidade: 'atrasada' },
      criadoPor: DEMO_IDS.donoA,
    })
    const listada = (await listarSegmentos(executar, DONO_A, OPCOES)).find((l) => l.id === id)
    expect(listada).toMatchObject({ filtros: {}, problemas: [{ filtro: 'mensalidade', motivo: 'filtro_invalido' }] })
    expect(await membrosDoSegmento(executar, DONO_A, id, OPCOES)).toMatchObject({ ok: false, status: 409 })
  })

  it.each([
    ['sem nome', { nome: '  ', filtros: { situacao: 'ativos' } }],
    ['nome longo demais', { nome: 'a'.repeat(81), filtros: { situacao: 'ativos' } }],
    ['sem filtro', { nome: 'X', filtros: {} }],
    ['campo desconhecido no filtro', { nome: 'X', filtros: { situacao: 'ativos', espacoId: DEMO_IDS.espacoB } }],
    ['campo desconhecido no corpo', { nome: 'X', filtros: { situacao: 'ativos' }, criadoPor: DEMO_IDS.donoB }],
    ['busca por nome', { nome: 'X', filtros: { busca: 'joao', situacao: 'ativos' } }],
    ['idade invertida', { nome: 'X', filtros: { idadeMin: 10, idadeMax: 5 } }],
    ['nível fora do formato', { nome: 'X', filtros: { nivel: 'amarela' } }],
    ['nível de outro espaço', { nome: 'X', filtros: { nivel: idNivelDemo(2, 6) } }],
    ['grupo de outro espaço', { nome: 'X', filtros: { grupo: DEMO_IDS.grupoB } }],
    ['local de outro espaço', { nome: 'X', filtros: { local: DEMO_IDS.localB } }],
  ])('recusa ao salvar: %s', async (_caso, entrada) => {
    expect(await criarSegmento(executar, DONO_A, entrada, OPCOES)).toMatchObject({ ok: false, status: 400 })
    expect(await listarSegmentos(executar, DONO_A, OPCOES)).toHaveLength(1)
  })

  it('nome repetido no mesmo espaço dá conflito, sem diferenciar maiúscula, e vale em outro espaço', async () => {
    expect(
      await criarSegmento(executar, DONO_A, { nome: 'TODOS com FAIXA amarela', filtros: { situacao: 'ativos' } }, OPCOES),
    ).toMatchObject({ ok: false, status: 409, message: 'Já existe uma lista com esse nome.' })
    await salvar(DONO_B, 'Todos com faixa amarela', { situacao: 'ativos' })
  })

  it('isolamento e papéis: quatro usuários só alcançam as listas do espaço ativo e só o dono grava', async () => {
    const nomes = async (contexto: ContextoSessao) =>
      (await listarSegmentos(executar, contexto, OPCOES)).map((l) => l.nome)
    expect(await nomes(DONO_A)).toEqual(['Todos com faixa amarela'])
    expect(await nomes(EQUIPE_A)).toEqual(['Todos com faixa amarela'])
    expect(await nomes(DONO_B)).toEqual(['Ativos'])
    expect(await nomes(AMBOS_A)).toEqual(['Todos com faixa amarela'])
    expect(await nomes(AMBOS_B)).toEqual(['Ativos'])

    for (const contexto of [DONO_B, AMBOS_B]) {
      expect(await membrosDoSegmento(executar, contexto, DEMO_IDS.segmentoFaixasAmarelasA, OPCOES)).toMatchObject({ ok: false, status: 404 })
      expect(await apagarSegmento(executar, contexto, DEMO_IDS.segmentoFaixasAmarelasA)).toMatchObject({ ok: false, status: 404 })
    }
    // A equipe é barrada no serviço e também no banco, sem passar pelo serviço.
    expect(await criarSegmento(executar, EQUIPE_A, { nome: 'X', filtros: { situacao: 'ativos' } }, OPCOES)).toMatchObject({ ok: false, status: 403 })
    expect(await apagarSegmento(executar, EQUIPE_A, DEMO_IDS.segmentoFaixasAmarelasA)).toMatchObject({ ok: false, status: 403 })
    expect(await membrosDoSegmento(executar, EQUIPE_A, DEMO_IDS.segmentoFaixasAmarelasA, OPCOES)).toMatchObject({ ok: false, status: 403 })
    const inserirDireto = (contexto: ContextoSessao, espacoId: string, criadoPor: string) =>
      executar(contexto, (tx) =>
        tx.insert(segmentos).values({ espacoId, nome: 'Direto', filtros: { situacao: 'ativos' }, criadoPor }),
      )
    const recusado = { cause: { code: '42501' } }
    await expect(inserirDireto(EQUIPE_A, DEMO_IDS.espacoA, DEMO_IDS.equipeA)).rejects.toMatchObject(recusado)
    await expect(inserirDireto(DONO_A, DEMO_IDS.espacoB, DEMO_IDS.donoA)).rejects.toMatchObject(recusado)
    await expect(inserirDireto(DONO_A, DEMO_IDS.espacoA, DEMO_IDS.equipeA)).rejects.toMatchObject(recusado)
    await expect(
      executar(DONO_A, (tx) => tx.update(segmentos).set({ nome: 'Outro' })),
    ).rejects.toMatchObject(recusado)
    for (const [contexto, id] of [
      [EQUIPE_A, DEMO_IDS.segmentoFaixasAmarelasA],
      [DONO_A, DEMO_IDS.segmentoAtivosB],
    ] as const) {
      expect(
        await executar(contexto, (tx) => tx.delete(segmentos).where(eq(segmentos.id, id)).returning()),
      ).toEqual([])
    }
    expect(await banco.db.select().from(segmentos)).toHaveLength(2)
  })

  it('rotas: equipe vê as listas e recebe 403 ao criar e apagar; dono cria e apaga; sem sessão recebe 401', async () => {
    const codigos = new Map<string, string>()
    const tarefas: Promise<unknown>[] = []
    const env: Bindings = {
      AMBIENTE: 'teste',
      BETTER_AUTH_SECRET: 'segredo-teste-listas-salvas-pes10-com-mais-de-32-caracteres',
      RESEND_API_KEY: 're_teste_listas',
      EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
      LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    }
    const app = criarApp({
      executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
      executarTransacaoUsuario: (_env, usuarioId, fn) =>
        comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
      executarTransacao: (_env, contexto, fn) => executar(contexto, fn),
      fetchEmail: async (_url, init) => {
        const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
        const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1]
        if (corpo.to?.[0] && codigo) codigos.set(corpo.to[0], codigo)
        return new Response('{"id":"ok"}', { status: 200 })
      },
      agendarSegundoPlano: (promessa) => {
        tarefas.push(promessa)
      },
      agora: () => AGORA,
    })
    const pedir = (metodo: string, caminho: string, cookie = '', corpo?: unknown) =>
      app.fetch(
        new Request(`http://localhost${caminho}`, {
          method: metodo,
          headers: { cookie, 'Content-Type': 'application/json' },
          body: corpo === undefined ? undefined : JSON.stringify(corpo),
        }),
        env,
      )
    const entrar = async (email: string) => {
      await pedir('POST', '/api/auth/pedir-codigo', '', { email })
      await Promise.all(tarefas.splice(0))
      const resposta = await pedir('POST', '/api/auth/verificar-codigo', '', { email, codigo: codigos.get(email) })
      expect(resposta.status).toBe(200)
      return resposta.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
    }
    const url = '/api/pessoas/segmentos'
    const corpo = { nome: 'Pela rota', filtros: { situacao: 'ativos' } }

    expect((await pedir('GET', url)).status).toBe(401)

    const equipe = await entrar(DEMO_EMAILS.equipeA)
    const vistas = await pedir('GET', url, equipe)
    expect(vistas.status).toBe(200)
    expect(((await vistas.json()) as { segmentos: { nome: string }[] }).segmentos.map((s) => s.nome)).toEqual(['Todos com faixa amarela'])
    expect((await pedir('POST', url, equipe, corpo)).status).toBe(403)
    expect((await pedir('DELETE', `${url}/${DEMO_IDS.segmentoFaixasAmarelasA}`, equipe)).status).toBe(403)

    const dono = await entrar(DEMO_EMAILS.donoA)
    const criada = await pedir('POST', url, dono, corpo)
    expect(criada.status).toBe(201)
    const { segmento } = (await criada.json()) as { segmento: { id: string } }
    expect((await pedir('POST', url, dono, corpo)).status).toBe(409)
    expect((await pedir('DELETE', `${url}/${segmento.id}`, dono)).status).toBe(200)
    expect((await pedir('DELETE', `${url}/nao-e-uuid`, dono)).status).toBe(404)
  })

  it('os membros vêm sempre do espaço ativo, inclusive para quem é membro dos dois', async () => {
    const daB = await idsDosMembros(AMBOS_B, DEMO_IDS.segmentoAtivosB)
    expect(daB).toEqual([DEMO_IDS.filhoB1])
    expect(await idsDosMembros(DONO_B, DEMO_IDS.segmentoAtivosB)).toEqual(daB)
    expect(await idsDosMembros(DONO_A, DEMO_IDS.segmentoFaixasAmarelasA)).toEqual([DEMO_IDS.pessoaA1])
  })
})

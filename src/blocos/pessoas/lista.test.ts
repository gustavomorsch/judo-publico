import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import {
  CONTAGENS_VOLUME,
  DEMO_VOLUME_EMAILS,
  DEMO_VOLUME_IDS,
  idNivelVolume,
  semearVolumePessoas,
} from '../../../scripts/seed/volume-pessoas.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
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
import { FILTROS_LISTA_PESSOAS_NIVEIS, progressoes } from '../niveis/index.ts'
import { gerarId } from '../nucleo/index.ts'
import { pessoas } from './esquema.ts'
import { listarPessoasFiltradas } from './lista.ts'
import { atualizar, criar } from './servico.ts'

const DONO_VOLUME: ContextoSessao = {
  usuarioId: DEMO_VOLUME_IDS.dono,
  espacoId: DEMO_VOLUME_IDS.espaco,
  papel: 'dono',
}

const EQUIPE_VOLUME: ContextoSessao = {
  usuarioId: DEMO_VOLUME_IDS.equipe,
  espacoId: DEMO_VOLUME_IDS.espaco,
  papel: 'equipe',
}

const DONO_A: ContextoSessao = {
  usuarioId: DEMO_IDS.donoA,
  espacoId: DEMO_IDS.espacoA,
  papel: 'dono',
}

const AGORA = new Date('2026-11-28T15:00:00.000Z')
const SEGREDO_TESTE = 'segredo-teste-lista-pessoas-pes5-com-mais-de-32-caracteres-123'
const BLOCOS_COMPLETOS = [...PACOTE_ARTES_MARCIAIS.blocos]

function criarExecutorLeitura(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, async (tx) => {
      await tx.execute(sql`set local transaction_read_only = on`)
      return fn(tx as unknown as TransacaoNodePg)
    })
}

function criarExecutorEscrita(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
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

describe('lista e busca de pessoas (PES.5)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('busca por início de qualquer palavra no nome ou no responsável sem diferenciar acento, mantendo escapes de LIKE e gatilho de nome_busca', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await semearVolumePessoas(banco.db)

    const executar = criarExecutorLeitura(banco)
    const executarEscrita = criarExecutorEscrita(banco)

    // CA1: "joao" acha "João Pedro", "João Carlos" e a criança "Helena Costa" cujo responsável é "João Carlos".
    const buscaJoao = await listarPessoasFiltradas(
      executar,
      DONO_VOLUME,
      { busca: 'joao' },
      { blocosLigados: BLOCOS_COMPLETOS, filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(buscaJoao.ok).toBe(true)
    if (!buscaJoao.ok) return
    expect(buscaJoao.dados.total).toBe(CONTAGENS_VOLUME.buscaJoao)
    expect(buscaJoao.dados.itens.map((i) => i.nome)).toEqual([
      'Helena Costa',
      'João Carlos',
      'João Pedro',
    ])
    const helena = buscaJoao.dados.itens.find((i) => i.nome === 'Helena Costa')
    expect(helena?.responsaveis).toEqual([
      {
        id: DEMO_VOLUME_IDS.pessoaJoaoCarlos,
        nome: 'João Carlos',
        tipo: 'pai',
        contatoPrincipal: true,
      },
    ])

    // Ajuste 1: "souza" acha "Maria Souza" (começo da segunda palavra), e "dro" não casa meio de palavra.
    const buscaSouza = await listarPessoasFiltradas(
      executar,
      DONO_VOLUME,
      { busca: 'SOUZA' },
      { blocosLigados: BLOCOS_COMPLETOS, filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(buscaSouza.ok).toBe(true)
    if (!buscaSouza.ok) return
    expect(buscaSouza.dados.total).toBe(CONTAGENS_VOLUME.buscaSouza)
    expect(buscaSouza.dados.itens.map((i) => i.nome)).toEqual(['Maria Souza'])

    const buscaMeioPalavra = await listarPessoasFiltradas(
      executar,
      DONO_VOLUME,
      { busca: 'dro' },
      { blocosLigados: BLOCOS_COMPLETOS, filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(buscaMeioPalavra.ok).toBe(true)
    if (!buscaMeioPalavra.ok) return
    expect(buscaMeioPalavra.dados.total).toBe(0)

    // Escapes de LIKE: "%" e "_" não funcionam como curingas.
    const buscaCuringa = await listarPessoasFiltradas(
      executar,
      DONO_VOLUME,
      { busca: '%_\\' },
      { blocosLigados: BLOCOS_COMPLETOS, filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(buscaCuringa.ok).toBe(true)
    if (!buscaCuringa.ok) return
    expect(buscaCuringa.dados.total).toBe(0)

    // Gatilho BEFORE INSERT / UPDATE mantém nome_busca sincronizado.
    const criada = await criar(
      executarEscrita,
      DONO_A,
      { nome: 'Érica Conceição', telefone: '+5521999110000' },
      { pacoteId: PACOTE_ARTES_MARCIAIS.id, agora: () => AGORA },
    )
    expect(criada.ok).toBe(true)
    if (!criada.ok) return
    const [linhaCriada] = await banco.db
      .select({ nomeBusca: pessoas.nomeBusca })
      .from(pessoas)
      .where(and(eq(pessoas.espacoId, DEMO_IDS.espacoA), eq(pessoas.id, criada.dados.id)))
    expect(linhaCriada?.nomeBusca).toBe('erica conceicao')

    const atualizada = await atualizar(
      executarEscrita,
      DONO_A,
      criada.dados.id,
      { nome: '  Ângelo   Moura  ' },
      { pacoteId: PACOTE_ARTES_MARCIAIS.id, agora: () => AGORA },
    )
    expect(atualizada.ok).toBe(true)
    const [linhaAtualizada] = await banco.db
      .select({ nomeBusca: pessoas.nomeBusca })
      .from(pessoas)
      .where(and(eq(pessoas.espacoId, DEMO_IDS.espacoA), eq(pessoas.id, criada.dados.id)))
    expect(linhaAtualizada?.nomeBusca).toBe('angelo moura')
  })

  it('filtra por grupo + ativos, local, situação (ativos + inativos = todos), faixa etária e nível atual em 1 única consulta SQL', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await semearVolumePessoas(banco.db)

    // Adiciona uma progressão mais antiga para João Pedro (Branca em 2024) e confirma que o filtro de nível usa só a atual (Amarela em 2026).
    await banco.db.insert(progressoes).values({
      id: gerarId(),
      espacoId: DEMO_VOLUME_IDS.espaco,
      pessoaId: DEMO_VOLUME_IDS.pessoaJoaoPedro,
      nivelId: idNivelVolume(0),
      concedidaEm: '2024-03-01',
      concedidaPor: DEMO_VOLUME_IDS.dono,
      origem: 'importacao',
      observacao: null,
    })

    const executar = criarExecutorLeitura(banco)

    // Partição completa: ativos + inativos = todos (500).
    const todos = await listarPessoasFiltradas(executar, DONO_VOLUME, {}, {
      blocosLigados: BLOCOS_COMPLETOS,
      filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS,
      agora: () => AGORA,
    })
    const ativos = await listarPessoasFiltradas(executar, DONO_VOLUME, { situacao: 'ativos' }, {
      blocosLigados: BLOCOS_COMPLETOS,
      filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS,
      agora: () => AGORA,
    })
    const inativos = await listarPessoasFiltradas(executar, DONO_VOLUME, { situacao: 'inativos' }, {
      blocosLigados: BLOCOS_COMPLETOS,
      filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS,
      agora: () => AGORA,
    })
    expect(todos.ok && ativos.ok && inativos.ok).toBe(true)
    if (!todos.ok || !ativos.ok || !inativos.ok) return
    expect(todos.dados.total).toBe(CONTAGENS_VOLUME.total)
    expect(todos.dados.itens).toHaveLength(50)
    expect(todos.dados.totalPaginas).toBe(10)
    expect(ativos.dados.total).toBe(CONTAGENS_VOLUME.ativos)
    expect(inativos.dados.total).toBe(CONTAGENS_VOLUME.inativos)
    expect(ativos.dados.total + inativos.dados.total).toBe(todos.dados.total)
    expect(inativos.dados.itens.every((i) => !i.ativo && i.vinculosAtivos.length === 0)).toBe(true)

    // CA2: Infantil 6 a 9 + Ativos devolve só quem tem vínculo aberto nesse grupo (95, excluindo ex-alunos encerrados).
    const infantilAtivos = await listarPessoasFiltradas(
      executar,
      DONO_VOLUME,
      { grupo: DEMO_VOLUME_IDS.grupoInfantil6a9, situacao: 'ativos' },
      { blocosLigados: BLOCOS_COMPLETOS, filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(infantilAtivos.ok).toBe(true)
    if (!infantilAtivos.ok) return
    expect(infantilAtivos.dados.total).toBe(CONTAGENS_VOLUME.ativosInfantil6a9)
    expect(infantilAtivos.dados.itens).toHaveLength(50)
    expect(
      infantilAtivos.dados.itens.every(
        (i) =>
          i.ativo &&
          i.vinculosAtivos.some((v) => v.grupoId === DEMO_VOLUME_IDS.grupoInfantil6a9),
      ),
    ).toBe(true)

    // Filtro por local (Colégio Parceiro Volume -> somente grupo Juvenil 10 a 13).
    const localColegio = await listarPessoasFiltradas(
      executar,
      DONO_VOLUME,
      { local: DEMO_VOLUME_IDS.localColegio, situacao: 'ativos' },
      { blocosLigados: BLOCOS_COMPLETOS, filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(localColegio.ok).toBe(true)
    if (!localColegio.ok) return
    expect(localColegio.dados.total).toBe(94)
    expect(
      localColegio.dados.itens.every((i) =>
        i.vinculosAtivos.some((v) => v.localId === DEMO_VOLUME_IDS.localColegio),
      ),
    ).toBe(true)

    // Filtro de nível atual: João Pedro tem Branca (2024) e Amarela (2026); buscando "joao" + Branca NÃO traz João Pedro, + Amarela traz.
    const joaoBranca = await listarPessoasFiltradas(
      executar,
      DONO_VOLUME,
      { busca: 'joao', nivel: idNivelVolume(0) },
      { blocosLigados: BLOCOS_COMPLETOS, filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(joaoBranca.ok).toBe(true)
    if (!joaoBranca.ok) return
    expect(joaoBranca.dados.itens.map((i) => i.nome)).toEqual(['Helena Costa'])

    const joaoAmarela = await listarPessoasFiltradas(
      executar,
      DONO_VOLUME,
      { busca: 'joao', nivel: idNivelVolume(6) },
      { blocosLigados: BLOCOS_COMPLETOS, filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(joaoAmarela.ok).toBe(true)
    if (!joaoAmarela.ok) return
    expect(joaoAmarela.dados.itens.map((i) => i.nome)).toEqual(['João Pedro'])
    expect(joaoAmarela.dados.itens[0]?.extras.nivel?.nome).toBe('Amarela')

    // Quando o bloco niveis está desligado, filtro de nivel é ignorado e extras não inclui nivel.
    const semNiveis = await listarPessoasFiltradas(
      executar,
      DONO_VOLUME,
      { busca: 'joao', nivel: idNivelVolume(6) },
      { blocosLigados: ['nucleo', 'pessoas', 'agenda'], filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(semNiveis.ok).toBe(true)
    if (!semNiveis.ok) return
    expect(semNiveis.dados.total).toBe(CONTAGENS_VOLUME.buscaJoao)
    expect(semNiveis.dados.itens[0]?.extras).toEqual({})

    // Faixa etária + validação de intervalo invertido.
    const faixaEtaria = await listarPessoasFiltradas(
      executar,
      DONO_VOLUME,
      { idadeMin: 6, idadeMax: 9, situacao: 'ativos' },
      { blocosLigados: BLOCOS_COMPLETOS, filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(faixaEtaria.ok).toBe(true)
    if (!faixaEtaria.ok) return
    expect(faixaEtaria.dados.total).toBeGreaterThan(0)
    expect(
      faixaEtaria.dados.itens.every((i) => i.idade !== null && i.idade >= 6 && i.idade <= 9),
    ).toBe(true)

    const idadeInvertida = await listarPessoasFiltradas(
      executar,
      DONO_VOLUME,
      { idadeMin: 12, idadeMax: 6 },
      { blocosLigados: BLOCOS_COMPLETOS, filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(idadeInvertida.ok).toBe(false)
    if (idadeInvertida.ok) return
    expect(idadeInvertida.status).toBe(400)

    // Prova de 1 única consulta SQL com todos os filtros combinados.
    let consultasExecutadas = 0
    const executorInstrumentado = <T>(
      contexto: ContextoSessao,
      fn: (tx: TransacaoNodePg) => Promise<T>,
    ) =>
      comTransacaoNoBanco(banco!.db, contexto, async (tx) => {
        await tx.execute(sql`set local transaction_read_only = on`)
        const txInstrumentada = new Proxy(tx, {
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
        return fn(txInstrumentada as unknown as TransacaoNodePg)
      })

    const resultadoInstrumentado = await listarPessoasFiltradas(
      executorInstrumentado,
      EQUIPE_VOLUME,
      {
        busca: 'joao',
        grupo: DEMO_VOLUME_IDS.grupoInfantil6a9,
        local: DEMO_VOLUME_IDS.localSede,
        situacao: 'ativos',
        idadeMin: 6,
        idadeMax: 9,
        nivel: idNivelVolume(6),
      },
      { blocosLigados: BLOCOS_COMPLETOS, filtrosExternos: FILTROS_LISTA_PESSOAS_NIVEIS, agora: () => AGORA },
    )
    expect(resultadoInstrumentado.ok).toBe(true)
    expect(consultasExecutadas).toBe(1)
  })

  it('mantém seed de volume idempotente, bloqueada em produção, e aplica autenticação, privacidade da equipe e RLS na rota HTTP', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await semearVolumePessoas(banco.db)
    // Segunda execução é idempotente.
    await semearVolumePessoas(banco.db)

    // EQP.2: a equipe de volume precisa de contrato e alocações explícitas para ler os grupos da fixture.
    await banco.db.execute(sql`insert into public.pessoas(id,espaco_id,nome) values ('019b0000-0000-7000-8000-000000900001',${DEMO_VOLUME_IDS.espaco}::uuid,'Rodolfo Volume')`)
    await banco.db.execute(sql`insert into public.contratos_equipe(id,espaco_id,pessoa_id,usuario_id,funcao,forma,inicio_em) values ('019b0000-0000-7000-8000-000000900002',${DEMO_VOLUME_IDS.espaco}::uuid,'019b0000-0000-7000-8000-000000900001',${DEMO_VOLUME_IDS.equipe}::uuid,'principal','clt','2026-01-01')`)
    for (const [indice, grupoId] of [DEMO_VOLUME_IDS.grupoInfantil6a9,DEMO_VOLUME_IDS.grupoInfantil4a5,DEMO_VOLUME_IDS.grupoJuvenil,DEMO_VOLUME_IDS.grupoAdulto].entries()) {
      await banco.db.execute(sql`insert into public.alocacoes(id,espaco_id,pessoa_id,grupo_id,papel,inicio_em) values (${'019b0000-0000-7000-8000-00000090000'+(indice+3)}::uuid,${DEMO_VOLUME_IDS.espaco}::uuid,'019b0000-0000-7000-8000-000000900001',${grupoId}::uuid,'auxiliar','2026-01-01')`)
    }

    const ambienteAnterior = process.env.AMBIENTE
    try {
      process.env.AMBIENTE = 'producao'
      await expect(semearVolumePessoas(banco.db)).rejects.toThrow('Seed bloqueado neste ambiente')
    } finally {
      if (ambienteAnterior === undefined) delete process.env.AMBIENTE
      else process.env.AMBIENTE = ambienteAnterior
    }

    const codigos = new Map<string, string>()
    const tarefas: Promise<unknown>[] = []
    const env: Bindings = {
      AMBIENTE: 'teste',
      BETTER_AUTH_SECRET: SEGREDO_TESTE,
      RESEND_API_KEY: 're_teste_lista',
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
        return new Response(JSON.stringify({ id: 'lista_ok' }), { status: 200 })
      },
      agendarSegundoPlano: (promessa) => {
        tarefas.push(promessa)
      },
      agora: () => AGORA,
    })

    // Sem sessão: 401.
    const resAnonimo = await app.fetch(new Request('http://localhost/api/pessoas/lista'), env)
    expect(resAnonimo.status).toBe(401)

    // Equipe do espaço de volume: 200, Cache-Control: no-store, 500 no total, sem campos financeiros nem saúde.
    const cookieEquipeVolume = await autenticarHttp(app, env, DEMO_VOLUME_EMAILS.equipe, codigos, tarefas)
    const resEquipe = await app.fetch(
      new Request('http://localhost/api/pessoas/lista?busca=joao', {
        headers: { Cookie: cookieEquipeVolume },
      }),
      env,
    )
    expect(resEquipe.status).toBe(200)
    expect(resEquipe.headers.get('cache-control')).toBe('no-store')
    const corpoEquipe = (await resEquipe.json()) as {
      total: number
      itens: Array<Record<string, unknown>>
    }
    expect(corpoEquipe.total).toBe(CONTAGENS_VOLUME.buscaJoao)
    const serializadoEquipe = JSON.stringify(corpoEquipe)
    expect(serializadoEquipe).not.toContain('financeiro')
    expect(serializadoEquipe).not.toContain('saude')

    // Isolamento RLS: dono do espaço A nunca vê pessoas do espaço de volume nem do espaço B.
    const cookieDonoA = await autenticarHttp(app, env, DEMO_EMAILS.donoA, codigos, tarefas)
    const resDonoA = await app.fetch(
      new Request('http://localhost/api/pessoas/lista?busca=joao', {
        headers: { Cookie: cookieDonoA },
      }),
      env,
    )
    expect(resDonoA.status).toBe(200)
    const corpoDonoA = (await resDonoA.json()) as { total: number; itens: unknown[] }
    expect(corpoDonoA.total).toBe(0)
    expect(corpoDonoA.itens).toEqual([])
  })
})

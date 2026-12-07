import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../tests/banco/segundo-fator-teste.ts'
import { compromissos } from '../blocos/agenda/index.ts'
import { registrarProgressao } from '../blocos/niveis/index.ts'
import { gerarId } from '../blocos/nucleo/index.ts'
import { listarAtivos, listarVinculosPessoa, trocarGrupo, vinculos } from '../blocos/pessoas/index.ts'
import { obterListaPresencaCompromisso } from '../blocos/presenca/index.ts'
import { calcularSituacaoFicha, type FichaDto } from '../lib/ficha.ts'
import { MENSAGEM_ERRO_ENCAIXE } from '../lib/hoje.ts'
import { criarApp } from '../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../servidor/autenticacao.ts'
import type { Bindings } from '../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../servidor/transacao.ts'
import { DESCRITORES_EVENTOS_PRODUCAO, ENCAIXES_PRODUCAO, type DescritorEventos, type Encaixe } from './index.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const AGORA = new Date('2026-11-28T15:00:00.000Z')
const SEGREDO_TESTE = 'segredo-teste-ficha-do-aluno-com-mais-de-32-caracteres-1'
const NIVEL_AMARELA_A = '019a0000-0000-7000-8000-000000110007'

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function inserirGrupoDireto(banco: BancoTeste, nome: string, localId: string): Promise<string> {
  const id = gerarId()
  await banco.db.execute(sql`
    insert into public.grupos (id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, inicio_em)
    values (${id}::uuid, ${DEMO_IDS.espacoA}::uuid, ${localId}::uuid, ${nome}, array[1, 3]::smallint[], '18:00'::time, 60, '2026-01-01'::date)
  `)
  return id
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

async function prepararAppHttp(
  banco: BancoTeste,
  extras: { encaixesFicha?: readonly Encaixe[]; descritoresEventos?: readonly DescritorEventos[] } = {},
) {
  const codigos: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: 're_teste_ficha',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    ...extras,
    agora: () => AGORA,
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.push({ email: corpo.to[0], codigo: match[1] })
      return new Response(JSON.stringify({ id: 'msg_ficha' }), { status: 200 })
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
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.43' },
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
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.43' },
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

describe('ficha da pessoa (PES.6)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('calcularSituacaoFicha junta trocas de turma no mesmo período e mostra a saída de quem não tem matrícula aberta', () => {
    // CA1: matrícula aberta desde março de 2024, com troca de turma no meio: continua "ativo desde 03/2024".
    expect(
      calcularSituacaoFicha(
        [
          { inicioEm: '2024-03-10', fimEm: '2025-06-01' },
          { inicioEm: '2025-06-01', fimEm: null },
        ],
        '2026-11-28',
      ),
    ).toEqual({ ativo: true, desde: '2024-03-10' })
    // Saiu e voltou depois de um intervalo: conta a volta.
    expect(
      calcularSituacaoFicha(
        [
          { inicioEm: '2024-03-10', fimEm: '2024-12-01' },
          { inicioEm: '2026-02-01', fimEm: null },
        ],
        '2026-11-28',
      ),
    ).toEqual({ ativo: true, desde: '2026-02-01' })
    // Encerrada hoje já não está ativa (o fim é exclusivo, como no PES.3).
    expect(calcularSituacaoFicha([{ inicioEm: '2024-03-10', fimEm: '2026-11-28' }], '2026-11-28')).toEqual({
      ativo: false,
      saiuEm: '2026-11-28',
    })
    // Matrícula que começa no futuro ainda não conta.
    expect(calcularSituacaoFicha([{ inicioEm: '2026-12-10', fimEm: null }], '2026-11-28')).toEqual({ ativo: false, saiuEm: null })
    expect(calcularSituacaoFicha([], '2026-11-28')).toEqual({ ativo: false, saiuEm: null })
  })

  it('CA1 a CA3: cabeçalho, responsáveis e linha do tempo do mais novo ao mais antigo, com frases e autor', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const novoGrupo = await inserirGrupoDireto(banco, 'Juvenil 10 a 13', DEMO_IDS.localA)
    const troca = await trocarGrupo(
      executar,
      DONO_A,
      DEMO_IDS.filhoA1,
      DEMO_IDS.vinculoA1,
      { novoGrupoId: novoGrupo, data: '2026-11-28' },
      { agora: () => AGORA },
    )
    if (!troca.ok) throw new Error(`troca: ${troca.status} ${troca.message}`)
    const graduacao = await registrarProgressao(
      executar,
      DONO_A,
      { pessoaId: DEMO_IDS.filhoA1, nivelId: NIVEL_AMARELA_A, concedidaEm: '2026-11-25', origem: 'exame' },
      { agora: AGORA },
    )
    expect(graduacao).toMatchObject({ ok: true })

    const { app, env, autenticar } = await prepararAppHttp(banco)
    await banco.db.execute(sql`insert into public.alocacoes(id,espaco_id,pessoa_id,grupo_id,papel,inicio_em) select gen_random_uuid(),espaco_id,${DEMO_IDS.pessoaEquipeA}::uuid,id,'auxiliar','2026-01-10'::date from public.grupos where nome='Juvenil 10 a 13' and espaco_id=${DEMO_IDS.espacoA}::uuid`)
    const cookie = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const resposta = await app.request(`http://localhost/api/pessoas/${DEMO_IDS.filhoA1}/ficha`, { headers: { Cookie: cookie } }, env)
    expect(resposta.status).toBe(200)
    expect(resposta.headers.get('Cache-Control')).toBe('no-store')
    const ficha = (await resposta.json()) as FichaDto

    expect(ficha.pessoa).toMatchObject({ id: DEMO_IDS.filhoA1, nome: 'Gabriel Exemplo', idade: 8, dataNascimento: '2018-04-12' })
    // A troca de turma não interrompe a matrícula: ativo desde a primeira, em fevereiro.
    expect(ficha.situacao).toEqual({ ativo: true, desde: '2026-02-01' })
    expect(ficha.vinculos).toEqual([
      expect.objectContaining({ grupoNome: 'Juvenil 10 a 13', localNome: 'Sede Judô Exemplo', inicioEm: '2026-11-28' }),
    ])
    expect(ficha.responsaveis).toEqual([
      { pessoaId: DEMO_IDS.maeA, nome: 'Clara Exemplo', tipo: 'mae', telefone: '+5521999990010', contatoPrincipal: true },
    ])
    expect(ficha.secoes).toEqual([])

    const frases = ficha.linhaDoTempo.map((item) => item.frase)
    expect(frases.slice(0, 2)).toEqual([
      'Faixa Amarela',
      'Mudou de turma: Infantil 6 a 9 (Colégio X) para Juvenil 10 a 13 (Sede Judô Exemplo)',
    ])
    // A abertura do vínculo novo, gravada junto com a troca, não aparece de novo.
    expect(frases.filter((f) => f.startsWith('Entrou em Juvenil'))).toEqual([])
    expect(ficha.linhaDoTempo[0]?.autor).toBe('Mestre Exemplo')
    const datas = ficha.linhaDoTempo.map((item) => item.ocorridoEm)
    expect([...datas].sort().reverse()).toEqual(datas)
  })

  it('CA4: uma seção ou um descritor que falha mostra o aviso só naquela parte, e o resto da ficha aparece', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const encaixesFicha: Encaixe[] = [
      ...ENCAIXES_PRODUCAO,
      {
        id: 'teste.ficha-falha',
        tela: 'ficha',
        bloco: 'pessoas',
        prioridade: 10,
        papelMinimo: 'equipe',
        async carregar(contexto) {
          await contexto.tx.execute(sql`select * from public.tabela_que_nao_existe`)
          return []
        },
      },
      {
        id: 'teste.ficha-ok',
        tela: 'ficha',
        bloco: 'pessoas',
        prioridade: 20,
        papelMinimo: 'equipe',
        async carregar(contexto, parametros) {
          const res = await contexto.tx.execute<{ nome: string }>(
            sql`select nome from public.pessoas where id = ${parametros.pessoaId!}::uuid`,
          )
          return [
            {
              id: 'teste.ficha-ok:1',
              encaixeId: 'teste.ficha-ok',
              bloco: 'pessoas',
              prioridade: 20,
              titulo: 'Seção de prova',
              conteudo: { tipo: 'texto', mensagem: `Ficha de ${res.rows[0]?.nome}` },
            },
          ]
        },
      },
      {
        id: 'teste.ficha-so-dono',
        tela: 'ficha',
        bloco: 'pessoas',
        prioridade: 30,
        papelMinimo: 'dono',
        async carregar() {
          throw new Error('não deveria rodar para a equipe')
        },
      },
      {
        id: 'teste.ficha-bloco-desligado',
        tela: 'ficha',
        bloco: 'inexistente' as never,
        prioridade: 40,
        papelMinimo: 'equipe',
        async carregar() {
          throw new Error('não deveria rodar com o bloco desligado')
        },
      },
    ]
    const descritorQuebrado: DescritorEventos = {
      bloco: 'pessoas',
      tipos: ['pessoa.criada'],
      async descrever({ tx }) {
        await tx.execute(sql`select * from public.outra_tabela_que_nao_existe`)
        return new Map()
      },
    }
    const descritores = [descritorQuebrado, ...DESCRITORES_EVENTOS_PRODUCAO.filter((d) => d.bloco !== 'pessoas')]

    // Gera um evento de pessoa.criada para a Bia, que o descritor quebrado não consegue descrever.
    const executar = criarExecutor(banco)
    await executar(DONO_A, (tx) =>
      tx.execute(sql`
        insert into public.eventos (id, espaco_id, tipo, pessoa_id, alvo_tipo, alvo_id, dados)
        values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, 'pessoa.criada', ${DEMO_IDS.filhoA2}::uuid, 'pessoa', ${DEMO_IDS.filhoA2}::uuid, '{}'::jsonb)
      `),
    )

    const { app, env, autenticar } = await prepararAppHttp(banco, { encaixesFicha, descritoresEventos: descritores })
    const cookie = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const resposta = await app.request(`http://localhost/api/pessoas/${DEMO_IDS.filhoA2}/ficha`, { headers: { Cookie: cookie } }, env)
    expect(resposta.status).toBe(200)
    const ficha = (await resposta.json()) as FichaDto
    expect(ficha.secoes).toEqual([
      expect.objectContaining({ encaixeId: 'teste.ficha-falha', erro: true, conteudo: { tipo: 'erro', mensagem: MENSAGEM_ERRO_ENCAIXE } }),
      expect.objectContaining({ encaixeId: 'teste.ficha-ok', conteudo: { tipo: 'texto', mensagem: 'Ficha de Davi Exemplo' } }),
    ])
    expect(MENSAGEM_ERRO_ENCAIXE).toBe('Não foi possível carregar esta parte')
    expect(ficha.pessoa.nome).toBe('Davi Exemplo')
    expect(ficha.responsaveis.map((r) => r.nome)).toEqual(['Clara Exemplo'])
    expect(ficha.linhaDoTempo.map((item) => item.frase)).toContain('Registro no histórico')
  })

  it('CA5: pessoa de outro espaço dá 404, inclusive para o membro dos dois espaços com o outro ativo; sem sessão, 401', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = await prepararAppHttp(banco)

    const cookieDonoB = await autenticar(DEMO_EMAILS.donoB, DEMO_IDS.espacoB)
    expect((await app.request(`http://localhost/api/pessoas/${DEMO_IDS.filhoA1}/ficha`, { headers: { Cookie: cookieDonoB } }, env)).status).toBe(404)

    const cookieAmbosB = await autenticar(DEMO_EMAILS.membroAmbos, DEMO_IDS.espacoB)
    expect((await app.request(`http://localhost/api/pessoas/${DEMO_IDS.filhoA1}/ficha`, { headers: { Cookie: cookieAmbosB } }, env)).status).toBe(404)
    expect((await app.request(`http://localhost/api/pessoas/${DEMO_IDS.filhoB1}/ficha`, { headers: { Cookie: cookieAmbosB } }, env)).status).toBe(200)

    expect((await app.request(`http://localhost/api/pessoas/nao-e-id/ficha`, { headers: { Cookie: cookieDonoB } }, env)).status).toBe(404)
    expect((await app.request(`http://localhost/api/pessoas/${gerarId()}/ficha`, { headers: { Cookie: cookieDonoB } }, env)).status).toBe(404)
    expect((await app.request(`http://localhost/api/pessoas/${DEMO_IDS.filhoA1}/ficha`, {}, env)).status).toBe(401)
  })

  it('PES.8: dono troca de grupo, encerra e reabre pela API da ficha; quem saiu some dos ativos e da chamada depois da data; equipe recebe 403', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const { app, env, autenticar } = await prepararAppHttp(banco)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const pedir = (cookie: string, caminho: string, corpo?: unknown) =>
      app.request(
        `http://localhost${caminho}`,
        corpo === undefined
          ? { headers: { Cookie: cookie } }
          : { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) },
        env,
      )
    const ficha = async (pessoaId: string) => (await (await pedir(cookieDono, `/api/pessoas/${pessoaId}/ficha`)).json()) as FichaDto

    // CA4: a equipe não troca, não encerra e não reabre.
    const novoGrupo = await inserirGrupoDireto(banco, 'Infantil Sede', DEMO_IDS.localA)
    expect((await pedir(cookieEquipe, `/api/pessoas/${DEMO_IDS.filhoA1}/vinculos/${DEMO_IDS.vinculoA1}/trocar-grupo`, { novoGrupoId: novoGrupo, data: '2026-11-28' })).status).toBe(403)
    expect((await pedir(cookieEquipe, `/api/pessoas/${DEMO_IDS.filhoA2}/vinculos/${DEMO_IDS.vinculoA2}/encerrar`, { motivoSaida: 'mudou_de_cidade' })).status).toBe(403)
    expect((await pedir(cookieEquipe, `/api/pessoas/${DEMO_IDS.pessoaA1}/vinculos/reabrir`, { grupoId: DEMO_IDS.grupoA })).status).toBe(403)

    // CA1: trocar de grupo mostra o grupo novo na ficha e "Mudou de turma" na linha do tempo.
    const antes = await ficha(DEMO_IDS.filhoA1)
    expect(antes.vinculos).toEqual([expect.objectContaining({ id: DEMO_IDS.vinculoA1, grupoId: DEMO_IDS.grupoA })])
    const troca = await pedir(cookieDono, `/api/pessoas/${DEMO_IDS.filhoA1}/vinculos/${DEMO_IDS.vinculoA1}/trocar-grupo`, {
      novoGrupoId: novoGrupo,
      data: '2026-11-28',
    })
    expect(troca.status).toBe(200)
    const depoisTroca = await ficha(DEMO_IDS.filhoA1)
    expect(depoisTroca.vinculos).toEqual([
      expect.objectContaining({ grupoId: novoGrupo, grupoNome: 'Infantil Sede', localNome: 'Sede Judô Exemplo' }),
    ])
    expect(depoisTroca.situacao).toEqual({ ativo: true, desde: '2026-02-01' })
    expect(depoisTroca.linhaDoTempo[0]?.frase).toBe('Mudou de turma: Infantil 6 a 9 (Colégio X) para Infantil Sede (Sede Judô Exemplo)')

    // CA2: encerrar com saída em 30/11 tira o Davi dos ativos e da chamada das aulas depois dessa data.
    const encerrar = await pedir(cookieDono, `/api/pessoas/${DEMO_IDS.filhoA2}/vinculos/${DEMO_IDS.vinculoA2}/encerrar`, {
      motivoSaida: 'mudou_de_cidade',
      fimEm: '2026-11-30',
    })
    expect(encerrar.status).toBe(200)
    const ativosEm = async (dia: string) => {
      const res = await listarAtivos(executar, DONO_A, { grupoId: DEMO_IDS.grupoA, agora: () => new Date(`${dia}T15:00:00.000Z`) })
      return res.ok ? res.dados.map((p) => p.pessoaId) : []
    }
    expect(await ativosEm('2026-11-29')).toContain(DEMO_IDS.filhoA2)
    expect(await ativosEm('2026-12-01')).not.toContain(DEMO_IDS.filhoA2)
    const aulaEm = async (dia: string) => {
      const id = gerarId()
      await banco!.db.insert(compromissos).values({
        id, espacoId: DEMO_IDS.espacoA, grupoId: DEMO_IDS.grupoA, localId: DEMO_IDS.localColegioX,
        dia, horaInicio: '17:00', duracaoMin: 60, situacao: 'prevista', tipo: 'extra',
      })
      const lista = await obterListaPresencaCompromisso(executar, DONO_A, id, { agora: () => AGORA })
      return lista.ok ? lista.dados.pessoas.map((p) => p.pessoaId) : []
    }
    expect(await aulaEm('2026-11-29')).toContain(DEMO_IDS.filhoA2)
    expect(await aulaEm('2026-12-02')).not.toContain(DEMO_IDS.filhoA2)
    const linhaDavi = await ficha(DEMO_IDS.filhoA2)
    expect(linhaDavi.linhaDoTempo[0]?.frase).toBe('Saiu de Infantil 6 a 9 (Colégio X): Mudou de cidade')

    // CA3: quem está inativo pode reabrir; a matrícula nova entra e as antigas ficam no histórico.
    await banco.db.insert(vinculos).values({
      id: gerarId(), espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.pessoaA1, grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX, inicioEm: '2026-02-01', fimEm: '2026-10-01', motivoSaida: 'outro', observacaoSaida: null,
    })
    const inativo = await ficha(DEMO_IDS.pessoaA1)
    expect(inativo.vinculos).toEqual([])
    expect(inativo.situacao).toEqual({ ativo: false, saiuEm: '2026-10-01' })
    expect(inativo.ultimoGrupoId).toBe(DEMO_IDS.grupoA)
    const reabrir = await pedir(cookieDono, `/api/pessoas/${DEMO_IDS.pessoaA1}/vinculos/reabrir`, { grupoId: DEMO_IDS.grupoA, inicioEm: '2026-11-28' })
    expect(reabrir.status).toBe(201)
    const reaberto = await ficha(DEMO_IDS.pessoaA1)
    expect(reaberto.situacao).toEqual({ ativo: true, desde: '2026-11-28' })
    expect(reaberto.vinculos).toEqual([expect.objectContaining({ grupoId: DEMO_IDS.grupoA, inicioEm: '2026-11-28' })])
    expect(reaberto.linhaDoTempo[0]?.frase).toBe('Voltou para Infantil 6 a 9 (Colégio X)')
    const historico = await listarVinculosPessoa(executar, DONO_A, DEMO_IDS.pessoaA1, { agora: () => AGORA })
    expect(historico.ok && historico.dados.map((v) => [v.inicioEm, v.fimEm])).toEqual(
      expect.arrayContaining([['2026-02-01', '2026-10-01'], ['2026-11-28', null]]),
    )
  })
})

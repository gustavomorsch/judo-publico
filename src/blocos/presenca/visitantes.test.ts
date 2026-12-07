import { sql } from 'drizzle-orm'
import { uuidv7 } from 'uuidv7'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { formatarDiaCurtoIso, type DetalheVisitantePresencaDto, type ListaPresencaCompromissoDto } from '../../lib/presencas.ts'
import type { CadastroRapidoDto } from '../../lib/cadastro-rapido.ts'
import type { RespostaHoje } from '../../lib/hoje.ts'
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
import { gerarId } from '../nucleo/index.ts'
import { frequencia, frequenciaGrupo, percentualComChamada } from './index.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }

function extrairCookies(resposta: Response): string {
  return resposta.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

async function diaLocalBanco(banco: BancoTeste, espacoId: string, deslocamentoDias = 0): Promise<string> {
  const res = await banco.db.execute<{ dia: string }>(sql`
    select to_char(((pg_catalog.now() at time zone e.fuso)::date + ${deslocamentoDias}::integer), 'YYYY-MM-DD') as dia
    from public.espacos e
    where e.id = ${espacoId}::uuid
  `)
  return res.rows[0]!.dia
}

async function prepararCenario() {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db)

  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-pre4-visitante-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_pre4',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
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
      return new Response(JSON.stringify({ id: 'msg_pre4' }), { status: 200 })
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      env,
    )
    expect(pedir.status).toBe(200)
    await Promise.all(tarefas.splice(0))

    const verificar = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, codigo: codigos.get(email)! }),
      },
      env,
    )
    expect(verificar.status).toBe(200)
    const cookieSessao = extrairCookies(verificar)

    const ativar = await app.request(
      'http://localhost/api/espacos/ativo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieSessao },
        body: JSON.stringify({ espacoId }),
      },
      env,
    )
    expect(ativar.status).toBe(200)
    const cookieEspaco = extrairCookies(ativar)
    return [cookieSessao, cookieEspaco].filter(Boolean).join('; ')
  }

  return { banco, app, env, autenticar }
}

describe('visitante e aula experimental na chamada (PRE.4)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1, CA2 e CA3: grava experimental e visitante pela fila sem pessoa_id, mostra cartão no Hoje do dono, completa cadastro e liga a presença sem duplicar nem atualizar presencas', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const hoje = await diaLocalBanco(banco, DEMO_IDS.espacoA)
    const diaCurto = formatarDiaCurtoIso(hoje)
    const aulaId = gerarId()

    await banco.db.insert(compromissos).values({
      id: aulaId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: hoje,
      horaInicio: '17:00',
      duracaoMin: 60,
      tipo: 'extra',
    })

    const cookieEquipe = await cenario.autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieDono = await cenario.autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const idExperimental = uuidv7()
    const idVisitante = uuidv7()
    const marcadoEm = new Date(Date.now() - 30_000).toISOString()

    // CA1: equipe envia experimental e visitante pela fila com pessoaId: null e nomeVisitante preenchido.
    const lote = {
      espacoId: DEMO_IDS.espacoA,
      itens: [
        {
          id: idExperimental,
          criadoEm: marcadoEm,
          dados: {
            compromissoId: aulaId,
            pessoaId: null,
            nomeVisitante: 'Lucas',
            situacao: 'experimental',
            marcadoEm,
          },
        },
        {
          id: idVisitante,
          criadoEm: marcadoEm,
          dados: {
            compromissoId: aulaId,
            pessoaId: null,
            nomeVisitante: 'Pedro Visitante',
            situacao: 'visitante',
            marcadoEm,
          },
        },
      ],
    }

    const envio1 = await cenario.app.request(
      'http://localhost/api/fila/presenca',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
        body: JSON.stringify(lote),
      },
      cenario.env,
    )
    expect(envio1.status).toBe(200)
    expect(await envio1.json()).toEqual({
      resultados: [
        { id: idExperimental, situacao: 'aceito' },
        { id: idVisitante, situacao: 'aceito' },
      ],
    })

    // Idempotência: reenvio do mesmo lote devolve repetido sem duplicar.
    const envio2 = await cenario.app.request(
      'http://localhost/api/fila/presenca',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
        body: JSON.stringify(lote),
      },
      cenario.env,
    )
    expect(envio2.status).toBe(200)
    expect(await envio2.json()).toEqual({
      resultados: [
        { id: idExperimental, situacao: 'repetido' },
        { id: idVisitante, situacao: 'repetido' },
      ],
    })

    // A lista de chamada devolve os visitantes gravados na aula.
    const chamadaRes = await cenario.app.request(
      `http://localhost/api/presencas/compromissos/${aulaId}`,
      { headers: { Cookie: cookieEquipe } },
      cenario.env,
    )
    expect(chamadaRes.status).toBe(200)
    const chamadaDto = (await chamadaRes.json()) as ListaPresencaCompromissoDto
    expect(chamadaDto.jaRegistrada).toBe(true)
    expect(chamadaDto.visitantes?.map((v) => ({ id: v.id, nome: v.nome, situacao: v.situacao, pessoaId: v.pessoaId }))).toEqual([
      { id: idExperimental, nome: 'Lucas', situacao: 'experimental', pessoaId: null },
      { id: idVisitante, nome: 'Pedro Visitante', situacao: 'visitante', pessoaId: null },
    ])

    // Preparo do dia offline também inclui os visitantes (somente nome, situação e carimbo).
    const preparoRes = await cenario.app.request(
      'http://localhost/api/presencas/preparo-dia',
      { headers: { Cookie: cookieEquipe } },
      cenario.env,
    )
    expect(preparoRes.status).toBe(200)
    const preparoJson = (await preparoRes.json()) as {
      listas: Array<{ compromisso: { id: string }; visitantes?: Array<{ id: string; nome: string; situacao: string }> }>
    }
    const listaAula = preparoJson.listas.find((l) => l.compromisso.id === aulaId)
    expect(listaAula?.visitantes?.map((v) => ({ id: v.id, nome: v.nome, situacao: v.situacao }))).toEqual([
      { id: idExperimental, nome: 'Lucas', situacao: 'experimental' },
      { id: idVisitante, nome: 'Pedro Visitante', situacao: 'visitante' },
    ])

    // CA2: Hoje do dono mostra "Completar cadastro: Lucas (aula experimental em DD/MM)"; equipe não vê.
    const hojeEquipeRes = await cenario.app.request(
      'http://localhost/api/hoje',
      { headers: { Cookie: cookieEquipe } },
      cenario.env,
    )
    expect(hojeEquipeRes.status).toBe(200)
    const hojeEquipe = (await hojeEquipeRes.json()) as RespostaHoje
    expect(hojeEquipe.cartoes.some((c) => c.id === 'presenca.completar_cadastro')).toBe(false)

    const hojeDonoRes = await cenario.app.request(
      'http://localhost/api/hoje',
      { headers: { Cookie: cookieDono } },
      cenario.env,
    )
    expect(hojeDonoRes.status).toBe(200)
    const hojeDono = (await hojeDonoRes.json()) as RespostaHoje
    const cartaoCompletar = hojeDono.cartoes.find((c) => c.id === 'presenca.completar_cadastro')
    expect(cartaoCompletar).toBeDefined()
    expect(cartaoCompletar?.conteudo.tipo).toBe('lista')
    if (cartaoCompletar?.conteudo.tipo === 'lista') {
      const itemLucas = cartaoCompletar.conteudo.itens.find((i) => i.id === idExperimental)
      const itemPedro = cartaoCompletar.conteudo.itens.find((i) => i.id === idVisitante)
      expect(itemLucas).toMatchObject({
        id: idExperimental,
        titulo: `Completar cadastro: Lucas (aula experimental em ${diaCurto})`,
        detalhe: 'Infantil 6 a 9',
        acao: {
          rotulo: 'Completar cadastro',
          destino: `/clientes/novo?presencaId=${idExperimental}`,
        },
      })
      // Sem nome na URL.
      expect(itemLucas?.acao?.destino).not.toContain('Lucas')
      expect(itemPedro).toMatchObject({
        id: idVisitante,
        titulo: `Completar cadastro: Pedro Visitante (visitante em ${diaCurto})`,
      })
    }

    // Rota de detalhe do visitante exige papel dono (equipe recebe 403).
    const detalheEquipeRes = await cenario.app.request(
      `http://localhost/api/presencas/visitantes/${idExperimental}`,
      { headers: { Cookie: cookieEquipe } },
      cenario.env,
    )
    expect(detalheEquipeRes.status).toBe(403)

    const detalheDonoRes = await cenario.app.request(
      `http://localhost/api/presencas/visitantes/${idExperimental}`,
      { headers: { Cookie: cookieDono } },
      cenario.env,
    )
    expect(detalheDonoRes.status).toBe(200)
    expect(detalheDonoRes.headers.get('Cache-Control')).toBe('no-store')
    const detalhe = (await detalheDonoRes.json()) as DetalheVisitantePresencaDto
    expect(detalhe).toEqual({
      id: idExperimental,
      nome: 'Lucas',
      situacao: 'experimental',
      dia: hoje,
      compromissoId: aulaId,
      grupoId: DEMO_IDS.grupoA,
      grupoNome: 'Infantil 6 a 9',
      jaLigada: false,
    })

    // Equipe tentando completar cadastro com presencaId recebe 403 e não cria nenhuma pessoa.
    const pessoasAntesEquipe = await banco.db.execute<{ total: number }>(
      sql`select count(*)::int as total from public.pessoas where espaco_id = ${DEMO_IDS.espacoA}::uuid`,
    )
    const cadastroEquipeRes = await cenario.app.request(
      'http://localhost/api/pessoas/cadastro-rapido',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
        body: JSON.stringify({
          nome: 'Lucas',
          dataNascimento: '2018-05-10',
          grupoId: DEMO_IDS.grupoA,
          presencaId: idExperimental,
          responsavel: { nome: 'Marina Silva', telefone: '11988887777', tipo: 'mae' },
        }),
      },
      cenario.env,
    )
    expect(cadastroEquipeRes.status).toBe(403)
    const pessoasDepoisEquipe = await banco.db.execute<{ total: number }>(
      sql`select count(*)::int as total from public.pessoas where espaco_id = ${DEMO_IDS.espacoA}::uuid`,
    )
    expect(pessoasDepoisEquipe.rows[0]?.total).toBe(pessoasAntesEquipe.rows[0]?.total)

    // CA3: dono completa o cadastro pelo cartão, criando o aluno e ligando a presença daquela aula.
    const cadastroDonoRes = await cenario.app.request(
      'http://localhost/api/pessoas/cadastro-rapido',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          nome: 'Lucas',
          dataNascimento: '2018-05-10',
          grupoId: DEMO_IDS.grupoA,
          presencaId: idExperimental,
          responsavel: { nome: 'Marina Silva', telefone: '11988887777', tipo: 'mae' },
        }),
      },
      cenario.env,
    )
    expect(cadastroDonoRes.status).toBe(201)
    const cadastro = (await cadastroDonoRes.json()) as CadastroRapidoDto
    expect(cadastro.pessoa.nome).toBe('Lucas')
    expect(cadastro.presencaLigadaId).toBe(idExperimental)

    // A tabela public.presencas permanece intacta (pessoa_id continua NULL) e presenca_atual já expõe o aluno novo sem duplicar.
    const linhaOriginal = await banco.db.execute<{ pessoa_id: string | null; nome_visitante: string | null }>(sql`
      select pessoa_id::text as pessoa_id, nome_visitante
      from public.presencas
      where espaco_id = ${DEMO_IDS.espacoA}::uuid and id = ${idExperimental}::uuid
    `)
    expect(linhaOriginal.rows).toEqual([{ pessoa_id: null, nome_visitante: 'Lucas' }])

    const visaoAtual = await comTransacaoNoBanco(banco.db, DONO_A, async (tx) => {
      const res = await tx.execute<{ id: string; pessoa_id: string | null; situacao: string }>(sql`
        select id::text as id, pessoa_id::text as pessoa_id, situacao
        from public.presenca_atual
        where espaco_id = ${DEMO_IDS.espacoA}::uuid and compromisso_id = ${aulaId}::uuid
        order by id
      `)
      return res.rows
    })
    expect(visaoAtual).toEqual([
      { id: idExperimental, pessoa_id: cadastro.pessoa.id, situacao: 'experimental' },
      { id: idVisitante, pessoa_id: null, situacao: 'visitante' },
    ])

    // Repetir a ligação do mesmo presencaId devolve 409 e desfaz tudo.
    const pessoasAntesDup = await banco.db.execute<{ total: number }>(
      sql`select count(*)::int as total from public.pessoas where espaco_id = ${DEMO_IDS.espacoA}::uuid`,
    )
    const duplicadoRes = await cenario.app.request(
      'http://localhost/api/pessoas/cadastro-rapido',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          nome: 'Lucas Duplicado',
          dataNascimento: '2018-05-10',
          grupoId: DEMO_IDS.grupoA,
          presencaId: idExperimental,
          responsavel: { nome: 'Carlos Silva', telefone: '11988886666', tipo: 'pai' },
        }),
      },
      cenario.env,
    )
    expect(duplicadoRes.status).toBe(409)
    const pessoasDepoisDup = await banco.db.execute<{ total: number }>(
      sql`select count(*)::int as total from public.pessoas where espaco_id = ${DEMO_IDS.espacoA}::uuid`,
    )
    expect(pessoasDepoisDup.rows[0]?.total).toBe(pessoasAntesDup.rows[0]?.total)

    // No Hoje do dono, Lucas saiu do cartão (ficou apenas Pedro Visitante).
    const hojeDepoisRes = await cenario.app.request(
      'http://localhost/api/hoje',
      { headers: { Cookie: cookieDono } },
      cenario.env,
    )
    const hojeDepois = (await hojeDepoisRes.json()) as RespostaHoje
    const cartaoDepois = hojeDepois.cartoes.find((c) => c.id === 'presenca.completar_cadastro')
    expect(cartaoDepois?.conteudo.tipo).toBe('lista')
    if (cartaoDepois?.conteudo.tipo === 'lista') {
      expect(cartaoDepois.conteudo.itens.map((i) => i.id)).toEqual([idVisitante])
    }

    // Dicionário personalizado no espaço altera os rótulos no cartão (t('experiencia') e t('visitante')).
    await banco.db.execute(sql`
      update public.espacos
      set dicionario = jsonb_build_object(
        'experiencia', jsonb_build_object('singular', 'sessão teste', 'plural', 'sessões teste', 'genero', 'f'),
        'visitante', jsonb_build_object('singular', 'convidado', 'plural', 'convidados', 'genero', 'm')
      )
      where id = ${DEMO_IDS.espacoA}::uuid
    `)
    const idExp2 = uuidv7()
    const envioExp2 = await cenario.app.request(
      'http://localhost/api/fila/presenca',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoA,
          itens: [
            {
              id: idExp2,
              criadoEm: marcadoEm,
              dados: {
                compromissoId: aulaId,
                pessoaId: null,
                nomeVisitante: 'Sofia',
                situacao: 'experimental',
                marcadoEm,
              },
            },
          ],
        }),
      },
      cenario.env,
    )
    expect(envioExp2.status).toBe(200)
    const hojeDicionarioRes = await cenario.app.request(
      'http://localhost/api/hoje',
      { headers: { Cookie: cookieDono } },
      cenario.env,
    )
    const hojeDicionario = (await hojeDicionarioRes.json()) as RespostaHoje
    const cartaoDic = hojeDicionario.cartoes.find((c) => c.id === 'presenca.completar_cadastro')
    expect(cartaoDic?.conteudo.tipo).toBe('lista')
    if (cartaoDic?.conteudo.tipo === 'lista') {
      expect(cartaoDic.conteudo.itens.find((i) => i.id === idExp2)?.titulo).toBe(
        `Completar cadastro: Sofia (sessão teste em ${diaCurto})`,
      )
      expect(cartaoDic.conteudo.itens.find((i) => i.id === idVisitante)?.titulo).toBe(
        `Completar cadastro: Pedro Visitante (convidado em ${diaCurto})`,
      )
    }
  })

  it('revisão: completar cadastro no mesmo dia da aula devolve Lucas uma vez só (em pessoas, sem duplicar em visitantes); aula de ontem completada hoje permanece em visitantes com pessoaId', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const hoje = await diaLocalBanco(banco, DEMO_IDS.espacoA, 0)
    const ontem = await diaLocalBanco(banco, DEMO_IDS.espacoA, -1)

    const aulaHojeId = gerarId()
    const aulaOntemId = gerarId()
    await banco.db.insert(compromissos).values([
      {
        id: aulaHojeId,
        espacoId: DEMO_IDS.espacoA,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        dia: hoje,
        horaInicio: '15:00',
        duracaoMin: 60,
        tipo: 'extra',
      },
      {
        id: aulaOntemId,
        espacoId: DEMO_IDS.espacoA,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        dia: ontem,
        horaInicio: '15:00',
        duracaoMin: 60,
        tipo: 'extra',
      },
    ])

    const cookieDono = await cenario.autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const idLucasHoje = uuidv7()
    const idPedroOntem = uuidv7()
    const marcadoEm = new Date(Date.now() - 20_000).toISOString()

    const envio = await cenario.app.request(
      'http://localhost/api/fila/presenca',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoA,
          itens: [
            {
              id: idLucasHoje,
              criadoEm: marcadoEm,
              dados: {
                compromissoId: aulaHojeId,
                pessoaId: null,
                nomeVisitante: 'Lucas',
                situacao: 'experimental',
                marcadoEm,
              },
            },
            {
              id: idPedroOntem,
              criadoEm: marcadoEm,
              dados: {
                compromissoId: aulaOntemId,
                pessoaId: null,
                nomeVisitante: 'Pedro Ontem',
                situacao: 'experimental',
                marcadoEm,
              },
            },
          ],
        }),
      },
      cenario.env,
    )
    expect(envio.status).toBe(200)

    // Completa hoje o cadastro do Lucas (aula de hoje) e do Pedro Ontem (aula de ontem).
    const cadastroLucasRes = await cenario.app.request(
      'http://localhost/api/pessoas/cadastro-rapido',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          nome: 'Lucas',
          dataNascimento: '2018-05-10',
          grupoId: DEMO_IDS.grupoA,
          presencaId: idLucasHoje,
          responsavel: { nome: 'Marina Hoje', telefone: '11955551111', tipo: 'mae' },
        }),
      },
      cenario.env,
    )
    expect(cadastroLucasRes.status).toBe(201)
    const lucas = (await cadastroLucasRes.json()) as CadastroRapidoDto

    const cadastroPedroRes = await cenario.app.request(
      'http://localhost/api/pessoas/cadastro-rapido',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          nome: 'Pedro Ontem',
          dataNascimento: '2018-04-12',
          grupoId: DEMO_IDS.grupoA,
          presencaId: idPedroOntem,
          responsavel: { nome: 'Carlos Ontem', telefone: '11955552222', tipo: 'pai' },
        }),
      },
      cenario.env,
    )
    expect(cadastroPedroRes.status).toBe(201)
    const pedro = (await cadastroPedroRes.json()) as CadastroRapidoDto

    // Caso 1 (mesmo dia): Lucas entra em pessoas (com situacaoAtual 'experimental') e NÃO aparece em visitantes.
    const listaHojeRes = await cenario.app.request(
      `http://localhost/api/presencas/compromissos/${aulaHojeId}`,
      { headers: { Cookie: cookieDono } },
      cenario.env,
    )
    expect(listaHojeRes.status).toBe(200)
    const listaHoje = (await listaHojeRes.json()) as ListaPresencaCompromissoDto
    const lucasEmPessoas = listaHoje.pessoas.filter((p) => p.pessoaId === lucas.pessoa.id)
    expect(lucasEmPessoas).toHaveLength(1)
    expect(lucasEmPessoas[0]?.situacaoAtual).toBe('experimental')
    expect(listaHoje.visitantes).toEqual([])

    // Preparo offline do dia também não duplica Lucas em visitantes.
    const preparoRes = await cenario.app.request(
      'http://localhost/api/presencas/preparo-dia',
      { headers: { Cookie: cookieDono } },
      cenario.env,
    )
    expect(preparoRes.status).toBe(200)
    const preparoJson = (await preparoRes.json()) as {
      listas: Array<{
        compromisso: { id: string }
        pessoas: Array<{ pessoaId: string }>
        registros: Array<{ pessoaId: string; situacao: string }>
        visitantes?: Array<{ id: string }>
      }>
    }
    const listaPreparoHoje = preparoJson.listas.find((l) => l.compromisso.id === aulaHojeId)
    expect(listaPreparoHoje?.pessoas.some((p) => p.pessoaId === lucas.pessoa.id)).toBe(true)
    expect(
      listaPreparoHoje?.registros.find((r) => r.pessoaId === lucas.pessoa.id)?.situacao,
    ).toBe('experimental')
    expect(listaPreparoHoje?.visitantes).toEqual([])

    // Caso 2 (aula de ontem completada hoje): Pedro Ontem não tinha vínculo ontem, então permanece em visitantes com pessoaId preenchido.
    const listaOntemRes = await cenario.app.request(
      `http://localhost/api/presencas/compromissos/${aulaOntemId}`,
      { headers: { Cookie: cookieDono } },
      cenario.env,
    )
    expect(listaOntemRes.status).toBe(200)
    const listaOntem = (await listaOntemRes.json()) as ListaPresencaCompromissoDto
    expect(listaOntem.pessoas.some((p) => p.pessoaId === pedro.pessoa.id)).toBe(false)
    expect(listaOntem.visitantes).toEqual([
      expect.objectContaining({
        id: idPedroOntem,
        nome: 'Pedro Ontem',
        situacao: 'experimental',
        pessoaId: pedro.pessoa.id,
      }),
    ])
  })

  it('CA4: frequência da turma não conta visitante nem experimental (antes e depois de completar o cadastro), e percentualComChamada segue certo', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const hoje = await diaLocalBanco(banco, DEMO_IDS.espacoA)
    const periodo = { inicio: `${hoje.slice(0, 7)}-01`, fim: hoje }

    const executarLeitura = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoLeituraNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    const freqAntes = await frequenciaGrupo(executarLeitura, DONO_A, DEMO_IDS.grupoA, periodo)
    expect(freqAntes.ok).toBe(true)
    if (!freqAntes.ok) return

    const cookieDono = await cenario.autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    // Cria 1 aula hoje com alunos regulares (1 presente, 1 falta) + 1 visitante + 1 experimental.
    const aulaMistaId = gerarId()
    const aulaSoVisitanteId = gerarId()
    await banco.db.insert(compromissos).values([
      {
        id: aulaMistaId,
        espacoId: DEMO_IDS.espacoA,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        dia: hoje,
        horaInicio: '10:00',
        duracaoMin: 60,
        tipo: 'extra',
      },
      {
        id: aulaSoVisitanteId,
        espacoId: DEMO_IDS.espacoA,
        grupoId: DEMO_IDS.grupoA,
        localId: DEMO_IDS.localColegioX,
        dia: hoje,
        horaInicio: '14:00',
        duracaoMin: 60,
        tipo: 'extra',
      },
    ])

    const marcadoEm = new Date(Date.now() - 20_000).toISOString()
    const idExp = uuidv7()
    const idVis = uuidv7()
    const idSoVis = uuidv7()

    const envio = await cenario.app.request(
      'http://localhost/api/fila/presenca',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoA,
          itens: [
            {
              id: uuidv7(),
              criadoEm: marcadoEm,
              dados: { compromissoId: aulaMistaId, pessoaId: DEMO_IDS.filhoA1, nomeVisitante: null, situacao: 'presente', marcadoEm },
            },
            {
              id: uuidv7(),
              criadoEm: marcadoEm,
              dados: { compromissoId: aulaMistaId, pessoaId: DEMO_IDS.filhoA2, nomeVisitante: null, situacao: 'falta', marcadoEm },
            },
            {
              id: idExp,
              criadoEm: marcadoEm,
              dados: { compromissoId: aulaMistaId, pessoaId: null, nomeVisitante: 'Lucas', situacao: 'experimental', marcadoEm },
            },
            {
              id: idVis,
              criadoEm: marcadoEm,
              dados: { compromissoId: aulaMistaId, pessoaId: null, nomeVisitante: 'Visitante Extra', situacao: 'visitante', marcadoEm },
            },
            {
              id: idSoVis,
              criadoEm: marcadoEm,
              dados: { compromissoId: aulaSoVisitanteId, pessoaId: null, nomeVisitante: 'Só Visitante', situacao: 'visitante', marcadoEm },
            },
          ],
        }),
      },
      cenario.env,
    )
    expect(envio.status).toBe(200)

    // Na aula mista entraram apenas os 2 alunos regulares (+1 presença, +2 realizadas); a aula só com visitante não entra na média da turma.
    const freqDepoisVisitantes = await frequenciaGrupo(executarLeitura, DONO_A, DEMO_IDS.grupoA, periodo)
    expect(freqDepoisVisitantes.ok).toBe(true)
    if (!freqDepoisVisitantes.ok) return
    expect(freqDepoisVisitantes.dados.presencas).toBe(freqAntes.dados.presencas + 1)
    expect(freqDepoisVisitantes.dados.realizadas).toBe(freqAntes.dados.realizadas + 2)
    expect(freqDepoisVisitantes.dados.compromissosRealizados).toBe(freqAntes.dados.compromissosRealizados + 1)

    // Completa o cadastro do Lucas (experimental) no mesmo dia da aula:
    // nem a média da turma nem a frequência individual do Lucas ganham contagem pela aula experimental.
    const cadastroRes = await cenario.app.request(
      'http://localhost/api/pessoas/cadastro-rapido',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          nome: 'Lucas',
          dataNascimento: '2018-05-10',
          grupoId: DEMO_IDS.grupoA,
          presencaId: idExp,
          responsavel: { nome: 'Marina Silva', telefone: '11977776666', tipo: 'mae' },
        }),
      },
      cenario.env,
    )
    expect(cadastroRes.status).toBe(201)
    const cadastro = (await cadastroRes.json()) as CadastroRapidoDto

    const freqDepoisLigacao = await frequenciaGrupo(executarLeitura, DONO_A, DEMO_IDS.grupoA, periodo)
    expect(freqDepoisLigacao.ok).toBe(true)
    if (!freqDepoisLigacao.ok) return
    expect(freqDepoisLigacao.dados.presencas).toBe(freqDepoisVisitantes.dados.presencas)
    expect(freqDepoisLigacao.dados.realizadas).toBe(freqDepoisVisitantes.dados.realizadas)

    const freqLucas = await frequencia(executarLeitura, DONO_A, cadastro.pessoa.id, periodo)
    expect(freqLucas.ok).toBe(true)
    if (!freqLucas.ok) return
    expect(freqLucas.dados.presencas).toBe(0)
    expect(freqLucas.dados.realizadas).toBe(0)
    expect(freqLucas.dados.percentual).toBeNull()

    // percentualComChamada conta a aula só com visitante como tendo chamada (pois virou realizada com 1 marcação).
    const perc = await percentualComChamada(executarLeitura, DONO_A, { inicio: hoje, fim: hoje })
    expect(perc.ok).toBe(true)
    if (!perc.ok) return
    expect(perc.dados.comPresenca).toBeGreaterThanOrEqual(2)
  })

  it('NUC.14: exclusão do titular apaga presencas_ligacoes e a presença original do visitante sem deixar nome órfão', async () => {
    const cenario = await prepararCenario()
    banco = cenario.banco
    const hoje = await diaLocalBanco(banco, DEMO_IDS.espacoA)
    const aulaId = gerarId()
    await banco.db.insert(compromissos).values({
      id: aulaId,
      espacoId: DEMO_IDS.espacoA,
      grupoId: DEMO_IDS.grupoA,
      localId: DEMO_IDS.localColegioX,
      dia: hoje,
      horaInicio: '16:00',
      duracaoMin: 60,
      tipo: 'extra',
    })

    const cookieDono = await cenario.autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const idExp = uuidv7()
    const marcadoEm = new Date(Date.now() - 10_000).toISOString()

    await cenario.app.request(
      'http://localhost/api/fila/presenca',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoA,
          itens: [
            {
              id: idExp,
              criadoEm: marcadoEm,
              dados: { compromissoId: aulaId, pessoaId: null, nomeVisitante: 'Lucas Titular', situacao: 'experimental', marcadoEm },
            },
          ],
        }),
      },
      cenario.env,
    )

    const cadastroRes = await cenario.app.request(
      'http://localhost/api/pessoas/cadastro-rapido',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({
          nome: 'Lucas Titular',
          dataNascimento: '2018-05-10',
          grupoId: DEMO_IDS.grupoA,
          presencaId: idExp,
          responsavel: { nome: 'Marina Titular', telefone: '11966665555', tipo: 'mae' },
        }),
      },
      cenario.env,
    )
    expect(cadastroRes.status).toBe(201)
    const cadastro = (await cadastroRes.json()) as CadastroRapidoDto

    // Prévia de dados do titular conta a presença ligada.
    const previaRes = await cenario.app.request(
      `http://localhost/api/dados-titular/${cadastro.pessoa.id}`,
      { headers: { Cookie: cookieDono } },
      cenario.env,
    )
    expect(previaRes.status).toBe(200)
    const previa = (await previaRes.json()) as { contagens: { presencas: number } }
    expect(previa.contagens.presencas).toBe(1)

    // Exclusão remove a ligação e a presença original sem deixar visitante órfão no Hoje.
    const apagarRes = await cenario.app.request(
      `http://localhost/api/dados-titular/${cadastro.pessoa.id}/apagar`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({ nome: 'Lucas Titular' }),
      },
      cenario.env,
    )
    expect(apagarRes.status).toBe(200)

    const restante = await banco.db.execute<{ total: number }>(sql`
      select count(*)::int as total
      from public.presencas
      where espaco_id = ${DEMO_IDS.espacoA}::uuid and id = ${idExp}::uuid
    `)
    expect(restante.rows[0]?.total).toBe(0)

    // Confirma que espaço B nunca acessa visitante do espaço A.
    const cookieDonoB = await cenario.autenticar(DEMO_EMAILS.donoB, DEMO_IDS.espacoB)
    const visitaB = await cenario.app.request(
      `http://localhost/api/presencas/visitantes/${DEMO_IDS.presencaVisitanteA8}`,
      { headers: { Cookie: cookieDonoB } },
      cenario.env,
    )
    expect(visitaB.status).toBe(404)
    expect(DONO_B.espacoId).toBe(DEMO_IDS.espacoB)
  })
})

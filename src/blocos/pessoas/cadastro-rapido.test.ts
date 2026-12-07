import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { gerarId } from '../nucleo/index.ts'
import { buscarResponsavelPorTelefone, cadastrarCliente } from './cadastro-rapido.ts'
import { pessoas, relacoes, vinculos } from './esquema.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }
const HOJE = () => new Date('2026-11-28T15:00:00.000Z')

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function contarRegistros(banco: BancoTeste) {
  const res = await banco.db.execute<{ pessoas: number; relacoes: number; vinculos: number }>(sql`
    select
      (select count(*)::int from public.pessoas where espaco_id = ${DEMO_IDS.espacoA}::uuid) as pessoas,
      (select count(*)::int from public.relacoes where espaco_id = ${DEMO_IDS.espacoA}::uuid) as relacoes,
      (select count(*)::int from public.vinculos where espaco_id = ${DEMO_IDS.espacoA}::uuid) as vinculos
  `)
  return res.rows[0]
}

async function inserirGrupoEncerrado(banco: BancoTeste): Promise<string> {
  const id = gerarId()
  await banco.db.execute(sql`
    insert into public.grupos (
      id, espaco_id, local_id, nome, dias_semana, hora_inicio, duracao_min, capacidade, inicio_em, fim_em
    ) values (
      ${id}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.localA}::uuid, 'Grupo Encerrado',
      array[1, 3]::smallint[], '18:00'::time, 60, null, '2026-01-01'::date, '2026-11-27'::date
    )
  `)
  return id
}

async function prepararAppHttp(banco: BancoTeste) {
  const codigos = new Map<string, string>()
  const pendentes: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'teste-cadastro-rapido-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_cadastro_rapido',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    agora: HOJE,
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.set(corpo.to[0], match[1])
      return new Response(JSON.stringify({ id: 'email_cadastro_rapido' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      pendentes.push(promessa)
    },
  })

  function cookies(res: Response): string[] {
    const lista =
      typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') ?? '']
    return lista.map((c) => c.split(';', 1)[0] ?? '').filter(Boolean)
  }

  async function autenticar(email: string, espacoId: string): Promise<string> {
    const cabecalhos = { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.78' }
    const resPedir = await app.fetch(
      new Request('http://localhost/api/auth/pedir-codigo', { method: 'POST', headers: cabecalhos, body: JSON.stringify({ email }) }),
      env,
    )
    expect(resPedir.status).toBe(200)
    await Promise.all(pendentes.splice(0))
    const codigo = codigos.get(email)
    expect(codigo).toBeDefined()
    const resVerificar = await app.fetch(
      new Request('http://localhost/api/auth/verificar-codigo', {
        method: 'POST',
        headers: cabecalhos,
        body: JSON.stringify({ email, codigo }),
      }),
      env,
    )
    expect(resVerificar.status).toBe(200)
    const sessao = cookies(resVerificar)
    const resEspaco = await app.fetch(
      new Request('http://localhost/api/espacos/ativo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessao.join('; ') },
        body: JSON.stringify({ espacoId }),
      }),
      env,
    )
    expect(resEspaco.status).toBe(200)
    return [...sessao, ...cookies(resEspaco)].join('; ')
  }

  return { app, env, autenticar }
}

describe('cadastro rápido (PES.4)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1: responsável novo grava pessoa, responsável, relação e matrícula numa transação; telefone repetido dá 409', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const antes = await contarRegistros(banco)

    const resultado = await cadastrarCliente(
      executar,
      EQUIPE_A,
      {
        nome: 'Lia Exemplo',
        dataNascimento: '2019-03-02',
        grupoId: DEMO_IDS.grupoA,
        veioDe: 'indicacao',
        responsavel: { nome: 'Rui Exemplo', telefone: '(21) 98888-1234', tipo: 'pai' },
      },
      { agora: HOJE },
    )
    expect(resultado.ok).toBe(true)
    if (!resultado.ok) return
    expect(resultado.dados.responsavel.criado).toBe(true)
    expect(resultado.dados.vinculo.grupoId).toBe(DEMO_IDS.grupoA)
    expect(resultado.dados.vinculo.inicioEm).toBe('2026-11-28')

    const depois = await contarRegistros(banco)
    expect(depois).toEqual({
      pessoas: antes!.pessoas + 2,
      relacoes: antes!.relacoes + 1,
      vinculos: antes!.vinculos + 1,
    })

    const [responsavel] = await banco.db
      .select({ telefone: pessoas.telefone })
      .from(pessoas)
      .where(eq(pessoas.id, resultado.dados.responsavel.id))
    expect(responsavel?.telefone).toBe('+5521988881234')

    const [relacao] = await banco.db
      .select()
      .from(relacoes)
      .where(eq(relacoes.pessoaId, resultado.dados.pessoa.id))
    expect(relacao).toMatchObject({
      relacionadaId: resultado.dados.responsavel.id,
      tipo: 'pai',
      financeiro: true,
      contatoPrincipal: true,
    })

    // O mesmo telefone num responsável novo é recusado: a tela oferece ligar à pessoa que já existe.
    const repetido = await cadastrarCliente(
      executar,
      EQUIPE_A,
      {
        nome: 'Téo Exemplo',
        dataNascimento: '2020-01-10',
        grupoId: DEMO_IDS.grupoA,
        responsavel: { nome: 'Rui de Novo', telefone: '+5521988881234', tipo: 'pai' },
      },
      { agora: HOJE },
    )
    expect(repetido.ok).toBe(false)
    if (!repetido.ok) expect(repetido.status).toBe(409)
    expect(await contarRegistros(banco)).toEqual(depois)
  })

  it('CA2: busca pelo telefone mostra o responsável e os dependentes, e ligar ao responsável existente herda o tipo da relação', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const busca = await buscarResponsavelPorTelefone(executar, EQUIPE_A, '(21) 99999-0010')
    expect(busca).toEqual({
      ok: true,
      dados: [
        {
          id: DEMO_IDS.maeA,
          nome: 'Clara Exemplo',
          dependentes: [
            { id: DEMO_IDS.filhoA2, nome: 'Davi Exemplo', tipo: 'mae' },
            { id: DEMO_IDS.filhoA1, nome: 'Gabriel Exemplo', tipo: 'mae' },
          ],
        },
      ],
    })

    expect(await buscarResponsavelPorTelefone(executar, EQUIPE_A, '(21) 97777-0000')).toEqual({ ok: true, dados: [] })
    const invalido = await buscarResponsavelPorTelefone(executar, EQUIPE_A, '12')
    expect(invalido.ok).toBe(false)
    if (!invalido.ok) expect(invalido.status).toBe(400)

    // Outro espaço não enxerga a Clara.
    expect(await buscarResponsavelPorTelefone(executar, DONO_B, '+5521999990010')).toEqual({ ok: true, dados: [] })

    const antes = await contarRegistros(banco)
    const ligado = await cadastrarCliente(
      executar,
      DONO_A,
      {
        nome: 'Bia Exemplo',
        dataNascimento: '2021-07-20',
        grupoId: DEMO_IDS.grupoA,
        responsavel: { pessoaId: DEMO_IDS.maeA },
      },
      { agora: HOJE },
    )
    expect(ligado.ok).toBe(true)
    if (!ligado.ok) return
    expect(ligado.dados.responsavel).toEqual({ id: DEMO_IDS.maeA, nome: 'Clara Exemplo', criado: false })
    expect(await contarRegistros(banco)).toEqual({
      pessoas: antes!.pessoas + 1,
      relacoes: antes!.relacoes + 1,
      vinculos: antes!.vinculos + 1,
    })
    const [relacao] = await banco.db
      .select({ tipo: relacoes.tipo })
      .from(relacoes)
      .where(and(eq(relacoes.pessoaId, ligado.dados.pessoa.id), eq(relacoes.relacionadaId, DEMO_IDS.maeA)))
    expect(relacao?.tipo).toBe('mae')

    // Tipo informado vence o herdado.
    const comTipo = await cadastrarCliente(
      executar,
      DONO_A,
      {
        nome: 'Nina Exemplo',
        dataNascimento: '2021-08-20',
        grupoId: DEMO_IDS.grupoA,
        responsavel: { pessoaId: DEMO_IDS.maeA, tipo: 'responsavel_legal' },
      },
      { agora: HOJE },
    )
    expect(comTipo.ok).toBe(true)
    if (!comTipo.ok) return
    const [relacaoAvo] = await banco.db
      .select({ tipo: relacoes.tipo })
      .from(relacoes)
      .where(eq(relacoes.pessoaId, comTipo.dados.pessoa.id))
    expect(relacaoAvo?.tipo).toBe('responsavel_legal')

    // Responsável sem relação anterior e sem tipo informado: pede o tipo.
    const semTipo = await cadastrarCliente(
      executar,
      DONO_A,
      {
        nome: 'Caio Exemplo',
        dataNascimento: '2021-09-20',
        grupoId: DEMO_IDS.grupoA,
        responsavel: { pessoaId: DEMO_IDS.pessoaA1 },
      },
      { agora: HOJE },
    )
    expect(semTipo.ok).toBe(false)
    if (!semTipo.ok) {
      expect(semTipo.status).toBe(400)
      expect(semTipo.details).toHaveProperty(['responsavel.tipo'])
    }
  })

  it('CA3: matrícula recusada desfaz tudo (nenhuma pessoa, relação ou vínculo fica gravado), e ids de outro espaço dão 404', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)
    const grupoEncerradoId = await inserirGrupoEncerrado(banco)
    await banco.db.execute(sql`insert into public.alocacoes(id,espaco_id,pessoa_id,grupo_id,papel,inicio_em) values('019a0000-0000-7000-8000-000000009701'::uuid,${DEMO_IDS.espacoA}::uuid,${DEMO_IDS.pessoaEquipeA}::uuid,${grupoEncerradoId}::uuid,'auxiliar','2026-01-10')`)
    const antes = await contarRegistros(banco)

    const emEncerrado = await cadastrarCliente(
      executar,
      EQUIPE_A,
      {
        nome: 'Ana Exemplo',
        dataNascimento: '2019-03-02',
        grupoId: grupoEncerradoId,
        responsavel: { nome: 'Rita Exemplo', telefone: '+5521988885555', tipo: 'mae' },
      },
      { agora: HOJE },
    )
    expect(emEncerrado.ok).toBe(false)
    if (!emEncerrado.ok) expect(emEncerrado.status).toBe(409)
    expect(await contarRegistros(banco)).toEqual(antes)
    const fantasmas = await banco.db
      .select({ id: pessoas.id })
      .from(pessoas)
      .where(sql`${pessoas.nome} in ('Ana Exemplo', 'Rita Exemplo')`)
    expect(fantasmas).toEqual([])

    // Grupo do espaço B usado no espaço A.
    const grupoDeB = await cadastrarCliente(
      executar,
      EQUIPE_A,
      {
        nome: 'Ana Exemplo',
        dataNascimento: '2019-03-02',
        grupoId: DEMO_IDS.grupoB,
        responsavel: { pessoaId: DEMO_IDS.maeA },
      },
      { agora: HOJE },
    )
    expect(grupoDeB.ok).toBe(false)
    if (!grupoDeB.ok) expect(grupoDeB.status).toBe(404)

    // Responsável do espaço B usado no espaço A.
    const responsavelDeB = await cadastrarCliente(
      executar,
      EQUIPE_A,
      {
        nome: 'Ana Exemplo',
        dataNascimento: '2019-03-02',
        grupoId: DEMO_IDS.grupoA,
        responsavel: { pessoaId: DEMO_IDS.pessoaB1, tipo: 'pai' },
      },
      { agora: HOJE },
    )
    expect(responsavelDeB.ok).toBe(false)
    if (!responsavelDeB.ok) expect(responsavelDeB.status).toBe(404)
    expect(await contarRegistros(banco)).toEqual(antes)

    // Validação: data de nascimento é obrigatória e campos extras são recusados.
    const semData = await cadastrarCliente(
      executar,
      EQUIPE_A,
      { nome: 'Ana', grupoId: DEMO_IDS.grupoA, responsavel: { pessoaId: DEMO_IDS.maeA } } as never,
      { agora: HOJE },
    )
    expect(semData.ok).toBe(false)
    if (!semData.ok) expect(semData.status).toBe(400)
  })

  it('HTTP: equipe cadastra e busca pelo telefone, sem sessão dá 401, e a equipe continua sem encerrar matrícula', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = await prepararAppHttp(banco)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    const resBusca = await app.fetch(
      new Request(`http://localhost/api/pessoas/responsavel-por-telefone?telefone=${encodeURIComponent('21999990010')}`, {
        headers: { Cookie: cookieEquipe },
      }),
      env,
    )
    expect(resBusca.status).toBe(200)
    expect(resBusca.headers.get('Cache-Control')).toBe('no-store')
    const corpoBusca = (await resBusca.json()) as { responsaveis: Array<{ id: string }> }
    expect(corpoBusca.responsaveis.map((r) => r.id)).toEqual([DEMO_IDS.maeA])

    const resCadastro = await app.fetch(
      new Request('http://localhost/api/pessoas/cadastro-rapido', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
        body: JSON.stringify({
          nome: 'Bia Exemplo',
          dataNascimento: '2021-07-20',
          grupoId: DEMO_IDS.grupoA,
          responsavel: { pessoaId: DEMO_IDS.maeA },
        }),
      }),
      env,
    )
    expect(resCadastro.status).toBe(201)
    const corpo = (await resCadastro.json()) as { pessoa: { id: string }; vinculo: { id: string } }
    const [vinculo] = await banco.db
      .select({ pessoaId: vinculos.pessoaId })
      .from(vinculos)
      .where(eq(vinculos.id, corpo.vinculo.id))
    expect(vinculo?.pessoaId).toBe(corpo.pessoa.id)

    const resEncerrar = await app.fetch(
      new Request(`http://localhost/api/pessoas/${corpo.pessoa.id}/vinculos/${corpo.vinculo.id}/encerrar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
        body: JSON.stringify({ motivoSaida: 'outro' }),
      }),
      env,
    )
    expect(resEncerrar.status).toBe(403)

    const semSessao = await app.fetch(
      new Request('http://localhost/api/pessoas/cadastro-rapido', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      env,
    )
    expect(semSessao.status).toBe(401)

    const jsonInvalido = await app.fetch(
      new Request('http://localhost/api/pessoas/cadastro-rapido', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipe },
        body: '{',
      }),
      env,
    )
    expect(jsonInvalido.status).toBe(400)
  })
})

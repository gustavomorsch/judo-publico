import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { CENARIO_DEMO } from '../../../tests/isolamento/motor.ts'
import type { FichaDto } from '../../lib/ficha.ts'
import { MENSAGEM_CHAVE_DESCONHECIDA } from '../../lib/campos-extras.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { espacos, eventos, membros } from '../nucleo/index.ts'
import { cadastrarCliente } from './cadastro-rapido.ts'
import { pessoas } from './esquema.ts'
import { atualizar, atualizarCamposExtras, criar, obter } from './servico.ts'

const SEGREDO = 'segredo-teste-campos-extras-nuc11-com-mais-de-32-chars'
const AGORA = new Date('2026-12-01T15:00:00.000Z')

let banco: BancoTeste
const donoA = CENARIO_DEMO.donoA
const equipeA = CENARIO_DEMO.equipeA
const donoB = CENARIO_DEMO.donoB
const membroAmbosAtivoA = CENARIO_DEMO.membroAmbosAtivoA
const membroAmbosAtivoB = CENARIO_DEMO.membroAmbosAtivoB

function executar<T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) {
  return comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function criarAppTeste() {
  const codigos: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO,
    RESEND_API_KEY: 're_teste_nuc11',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }
  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) codigos.push({ email: corpo.to[0], codigo: match[1] })
      return new Response(JSON.stringify({ id: 'email_nuc11' }), { status: 200 })
    },
    agendarSegundoPlano: (p) => {
      tarefas.push(p)
    },
    agora: () => AGORA,
  })

  async function entrar(email: string, espacoId?: string): Promise<string> {
    await app.request(
      '/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      env,
    )
    await Promise.all(tarefas.splice(0))
    const ultimo = codigos.at(-1)!
    const res = await app.request(
      '/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, codigo: ultimo.codigo }),
      },
      env,
    )
    const getSetCookie = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
    const cookies = (typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : [])
      .map((c) => c.split(';')[0])
      .filter(Boolean)
    let headerCookie = cookies.join('; ')

    if (espacoId) {
      const sel = await app.request(
        '/api/espacos/ativo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: headerCookie },
          body: JSON.stringify({ espacoId }),
        },
        env,
      )
      const selCookies = (typeof getSetCookie === 'function' ? getSetCookie.call(sel.headers) : [])
        .map((c) => c.split(';')[0])
        .filter(Boolean)
      headerCookie = [...cookies, ...selCookies].join('; ')
    }
    return headerCookie
  }

  return { app, env, entrar }
}

describe('campos adicionais do pacote (NUC.11)', () => {
  beforeEach(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { ambiente: 'teste' })
  })

  afterEach(async () => {
    await banco?.fechar()
  })

  it('CA1: ficha de aluno da escola demo mostra "Registro na federação", dono preenche e evento grava só a chave sem o valor', async () => {
    const { app, env, entrar } = criarAppTeste()
    const cookieDono = await entrar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const fichaAntesRes = await app.request(`/api/pessoas/${DEMO_IDS.filhoA2}/ficha`, {
      headers: { Cookie: cookieDono },
    }, env)
    expect(fichaAntesRes.status).toBe(200)
    const fichaAntes = (await fichaAntesRes.json()) as FichaDto
    expect(fichaAntes.camposExtras).toEqual({
      definicoes: [
        { chave: 'registro_federacao', rotulo: 'Registro na federação', tipo: 'texto', maximo: 30 },
      ],
      valores: {},
    })

    const patchRes = await app.request(
      `/api/pessoas/${DEMO_IDS.filhoA2}/campos-extras`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({ camposExtras: { registro_federacao: 'RJ-12345' } }),
      },
      env,
    )
    expect(patchRes.status).toBe(200)
    expect(await patchRes.json()).toEqual({ camposExtras: { registro_federacao: 'RJ-12345' } })

    const fichaDepoisRes = await app.request(`/api/pessoas/${DEMO_IDS.filhoA2}/ficha`, {
      headers: { Cookie: cookieDono },
    }, env)
    const fichaDepois = (await fichaDepoisRes.json()) as FichaDto
    expect(fichaDepois.camposExtras?.valores).toEqual({ registro_federacao: 'RJ-12345' })
    expect(fichaDepois.linhaDoTempo[0]?.frase).toBe('Cadastro atualizado: informações adicionais')

    // Evento gravado na mesma transação leva apenas o nome da chave, nunca o valor do registro.
    const eventosPessoa = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.pessoaId, DEMO_IDS.filhoA2))
    const eventoAtualizacao = eventosPessoa.find((e) => e.tipo === 'pessoa.atualizada')
    expect(eventoAtualizacao?.dados).toEqual({
      camposAlterados: ['camposExtras'],
      chavesCamposExtras: ['registro_federacao'],
    })
    expect(JSON.stringify(eventoAtualizacao)).not.toContain('RJ-12345')

    // Limpar o campo remove a chave de campos_extras.
    const limparRes = await app.request(
      `/api/pessoas/${DEMO_IDS.filhoA2}/campos-extras`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({ camposExtras: { registro_federacao: '' } }),
      },
      env,
    )
    expect(limparRes.status).toBe(200)
    expect(await limparRes.json()).toEqual({ camposExtras: {} })
  })

  it('CA2: serviço e rota recusam registro com mais de 30 caracteres com "Use até 30 caracteres"', async () => {
    const longo = 'R'.repeat(40)
    const resServico = await atualizarCamposExtras(executar, donoA, DEMO_IDS.filhoA2, {
      registro_federacao: longo,
    })
    expect(resServico).toEqual({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Use até 30 caracteres',
      details: { registro_federacao: ['Use até 30 caracteres'] },
    })

    const { app, env, entrar } = criarAppTeste()
    const cookieDono = await entrar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const resHttp = await app.request(
      `/api/pessoas/${DEMO_IDS.filhoA2}/campos-extras`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieDono },
        body: JSON.stringify({ camposExtras: { registro_federacao: 'X'.repeat(31) } }),
      },
      env,
    )
    expect(resHttp.status).toBe(400)
    const corpo = (await resHttp.json()) as { error: { code: string; message: string; details: Record<string, string[]> } }
    expect(corpo.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      message: 'Use até 30 caracteres',
      details: { registro_federacao: ['Use até 30 caracteres'] },
    })

    // Banco segue intacto.
    const pessoa = await obter(executar, donoA, DEMO_IDS.filhoA2)
    expect(pessoa.ok && pessoa.dados.camposExtras).toEqual({})
  })

  it('CA3: serviço e rotas recusam chave não declarada pelo pacote', async () => {
    const resCampos = await atualizarCamposExtras(executar, donoA, DEMO_IDS.filhoA2, {
      chave_inexistente: 'valor',
    })
    expect(resCampos).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: MENSAGEM_CHAVE_DESCONHECIDA,
      details: { chave_inexistente: [MENSAGEM_CHAVE_DESCONHECIDA] },
    })

    const resCriar = await criar(executar, donoA, {
      nome: 'Pessoa Teste',
      telefone: '+5521988881111',
      camposExtras: { outra_chave: '123' },
    })
    expect(resCriar).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })

    const resAtualizar = await atualizar(executar, donoA, DEMO_IDS.filhoA2, {
      camposExtras: { outra_chave: '123' },
    })
    expect(resAtualizar).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_FAILED' })
  })

  it('CA4: ficha de espaço com outro pacote (sem campos extras) devolve lista vazia e serviço recusa registro_federacao', async () => {
    await banco.db
      .update(espacos)
      .set({ pacoteId: 'outro-pacote' })
      .where(eq(espacos.id, DEMO_IDS.espacoB))

    const { app, env, entrar } = criarAppTeste()
    const cookieDonoB = await entrar(DEMO_EMAILS.donoB, DEMO_IDS.espacoB)

    const ativoRes = await app.request('/api/espacos/ativo', { headers: { Cookie: cookieDonoB } }, env)
    expect(ativoRes.status).toBe(200)
    const ativo = (await ativoRes.json()) as { espaco: { camposExtrasPessoa: unknown[] } }
    expect(ativo.espaco.camposExtrasPessoa).toEqual([])

    const fichaRes = await app.request(`/api/pessoas/${DEMO_IDS.filhoB1}/ficha`, {
      headers: { Cookie: cookieDonoB },
    }, env)
    expect(fichaRes.status).toBe(200)
    const ficha = (await fichaRes.json()) as FichaDto
    expect(ficha.camposExtras).toEqual({ definicoes: [], valores: {} })

    const recusa = await atualizarCamposExtras(executar, donoB, DEMO_IDS.filhoB1, {
      registro_federacao: 'SP-99999',
    })
    expect(recusa).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: MENSAGEM_CHAVE_DESCONHECIDA,
    })
  })

  it('cadastro rápido: dono salva camposExtras; erro em camposExtras desfaz todos os registros; equipe recebe 403', async () => {
    const resOk = await cadastrarCliente(executar, donoA, {
      nome: 'Aluno Novo Extra',
      dataNascimento: '2018-06-10',
      grupoId: DEMO_IDS.grupoA,
      camposExtras: { registro_federacao: 'RJ-55555' },
      responsavel: { pessoaId: DEMO_IDS.maeA },
    })
    expect(resOk.ok).toBe(true)
    if (resOk.ok) {
      const pessoa = await obter(executar, donoA, resOk.dados.pessoa.id)
      expect(pessoa.ok && pessoa.dados.camposExtras).toEqual({ registro_federacao: 'RJ-55555' })
    }

    const totalAntes = (await banco.pglite.query<{ total: number }>('select count(*)::int as total from public.pessoas')).rows[0]!.total
    const resErro = await cadastrarCliente(executar, donoA, {
      nome: 'Aluno Rollback Extra',
      dataNascimento: '2018-06-10',
      grupoId: DEMO_IDS.grupoA,
      camposExtras: { registro_federacao: 'Z'.repeat(35) },
      responsavel: { nome: 'Resp Rollback', telefone: '21977770099', tipo: 'pai' },
    })
    expect(resErro).toMatchObject({ ok: false, status: 400, message: 'Use até 30 caracteres' })
    const totalDepois = (await banco.pglite.query<{ total: number }>('select count(*)::int as total from public.pessoas')).rows[0]!.total
    expect(totalDepois).toBe(totalAntes)

    const resEquipe = await cadastrarCliente(executar, equipeA, {
      nome: 'Aluno Equipe Extra',
      dataNascimento: '2018-06-10',
      grupoId: DEMO_IDS.grupoA,
      camposExtras: { registro_federacao: 'RJ-11111' },
      responsavel: { pessoaId: DEMO_IDS.maeA },
    })
    expect(resEquipe).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' })
  })

  it('autorização e isolamento com quatro usuários: equipe recebe 403 na gravação mas lê na ficha; outro espaço dá 404', async () => {
    const { app, env, entrar } = criarAppTeste()
    const cookieEquipeA = await entrar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    // Equipe lê o campo preenchido do aluno alocado na ficha.
    const fichaEquipeRes = await app.request(`/api/pessoas/${DEMO_IDS.filhoA1}/ficha`, {
      headers: { Cookie: cookieEquipeA },
    }, env)
    expect(fichaEquipeRes.status).toBe(200)
    const fichaEquipe = (await fichaEquipeRes.json()) as FichaDto
    expect(fichaEquipe.camposExtras?.valores).toEqual({ registro_federacao: 'RJ-10002' })

    // Equipe recebe 403 na rota dedicada de gravação de campos extras.
    const patchEquipeRes = await app.request(
      `/api/pessoas/${DEMO_IDS.filhoA1}/campos-extras`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipeA },
        body: JSON.stringify({ camposExtras: { registro_federacao: 'RJ-99999' } }),
      },
      env,
    )
    expect(patchEquipeRes.status).toBe(403)

    // Equipe também não pode contornar via PATCH /api/pessoas/:id nem POST /api/pessoas.
    const patchPessoaEquipe = await app.request(
      `/api/pessoas/${DEMO_IDS.filhoA1}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookieEquipeA },
        body: JSON.stringify({ camposExtras: { registro_federacao: 'RJ-99999' } }),
      },
      env,
    )
    expect(patchPessoaEquipe.status).toBe(403)

    // Dono do espaço B recebe 404 ao tentar alterar pessoa do espaço A.
    const resDonoB = await atualizarCamposExtras(executar, donoB, DEMO_IDS.filhoA1, {
      registro_federacao: 'INVASAO',
    })
    expect(resDonoB).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' })

    // Membro dos dois espaços com espaço B ativo recebe 404 em pessoa do espaço A.
    const resAmbosB = await atualizarCamposExtras(executar, membroAmbosAtivoB, DEMO_IDS.filhoA1, {
      registro_federacao: 'TROCA-ESPACO',
    })
    expect(resAmbosB).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' })

    // Mesmo usuário com espaço A ativo (papel rahz) consegue alterar.
    // Confere vínculo em membros antes (sem alterar banco).
    const vinculo = await banco.db
      .select()
      .from(membros)
      .where(eq(membros.usuarioId, membroAmbosAtivoA.usuarioId))
    expect(vinculo.length).toBeGreaterThanOrEqual(2)
    const resAmbosA = await atualizarCamposExtras(executar, membroAmbosAtivoA, DEMO_IDS.filhoA2, {
      registro_federacao: 'RJ-RAHZ-1',
    })
    expect(resAmbosA).toEqual({ ok: true, dados: { camposExtras: { registro_federacao: 'RJ-RAHZ-1' } } })
  })

  it('CHECK no banco recusa valores não-objeto em pessoas.campos_extras', async () => {
    for (const invalido of ['[]', '"texto"', '123', 'null']) {
      let codigo = ''
      try {
        await banco.db.execute(sql`
          update public.pessoas
          set campos_extras = ${invalido}::jsonb
          where espaco_id = ${DEMO_IDS.espacoA}::uuid and id = ${DEMO_IDS.filhoA2}::uuid
        `)
      } catch (erro) {
        codigo = extrairCodigoErroBanco(erro)
      }
      expect(codigo, `valor ${invalido}`).toBe('23514')
    }
    const [linha] = await banco.db.select({ camposExtras: pessoas.camposExtras }).from(pessoas).where(eq(pessoas.id, DEMO_IDS.filhoA2))
    expect(linha?.camposExtras).toEqual({})
  })
})

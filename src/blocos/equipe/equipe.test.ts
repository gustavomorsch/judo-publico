import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import type { ContratoEquipeDto, RespostaListarEquipeDto } from '../../lib/equipe.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { eventos, gerarId, membros } from '../nucleo/index.ts'
import { abrirVinculo, criar as criarPessoa, encerrarVinculo, pessoas, vinculos } from '../pessoas/index.ts'
import { contratosEquipe, listarEquipe, TIPOS_EVENTO_EQUIPE } from './index.ts'

const SEGREDO_TESTE = 'x'.repeat(40)
const AGORA_FIXO = new Date('2026-11-28T15:00:00.000Z')

function extrairCookieSessao(headers: Headers): string {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  const lista = typeof getSetCookie === 'function' ? getSetCookie.call(headers) : []
  const par = lista
    .map((c) => c.split(';')[0]?.trim() ?? '')
    .find((c) => c.startsWith('better-auth.session_token=') && c !== 'better-auth.session_token=')
  if (!par) throw new Error('Cookie de sessão não encontrado.')
  return par
}

function criarAppEquipeTeste(banco: BancoTeste) {
  const codigos: Array<{ email: string; codigo: string }> = []
  const tarefas: Array<Promise<unknown>> = []

  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
    agora: () => AGORA_FIXO,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const email = corpo.to?.[0] ?? ''
      const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1] ?? ''
      if (email && codigo) codigos.push({ email, codigo })
      return new Response(JSON.stringify({ id: 'email-teste' }), { status: 200 })
    },
  })

  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: 're_' + 'x'.repeat(20),
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
  }

  async function pedirCodigo(email: string): Promise<string | null> {
    const antes = codigos.length
    const res = await app.fetch(
      new Request('http://localhost/api/auth/pedir-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
        body: JSON.stringify({ email }),
      }),
      env,
    )
    expect(res.status).toBe(200)
    await Promise.all(tarefas.splice(0))
    if (codigos.length === antes) return null
    return codigos.at(-1)?.codigo ?? null
  }

  async function autenticar(email: string, espacoId?: string): Promise<string> {
    const codigo = await pedirCodigo(email)
    if (!codigo) throw new Error(`Código não gerado para ${email}`)
    const verificar = await app.fetch(
      new Request('http://localhost/api/auth/verificar-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
        body: JSON.stringify({ email, codigo }),
      }),
      env,
    )
    expect(verificar.status).toBe(200)
    const cookie = extrairCookieSessao(verificar.headers)
    return espacoId ? `${cookie}; espaco_ativo=${espacoId}` : cookie
  }

  return { app, env, pedirCodigo, autenticar }
}

describe('bloco equipe: contratos, acesso de equipe e encerramento (EQP.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA1, CA3 (sem outro espaço e com outro espaço), CA4 e 1 única consulta SQL na listagem', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar, pedirCodigo } = criarAppEquipeTeste(banco)

    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipeSeed = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    // CA4: equipe recebe 403 em GET, POST e POST /:id/encerrar.
    const getEquipeNegado = await app.fetch(
      new Request('http://localhost/api/equipe', { headers: { Cookie: cookieEquipeSeed } }),
      env,
    )
    expect(getEquipeNegado.status).toBe(403)

    const postEquipeNegado = await app.fetch(
      new Request('http://localhost/api/equipe', {
        method: 'POST',
        headers: { Cookie: cookieEquipeSeed, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: 'Bloqueado',
          email: 'bloqueado@demo.example',
          funcao: 'auxiliar',
          forma: 'voluntario',
        }),
      }),
      env,
    )
    expect(postEquipeNegado.status).toBe(403)

    const encerrarEquipeNegado = await app.fetch(
      new Request(`http://localhost/api/equipe/${DEMO_IDS.contratoEquipeA}/encerrar`, {
        method: 'POST',
        headers: { Cookie: cookieEquipeSeed, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      env,
    )
    expect(encerrarEquipeNegado.status).toBe(403)
    // EQP.2: a equipe consulta sua escala, mas só dono/rahz definem ou encerram alocações.
    expect((await app.fetch(new Request('http://localhost/api/equipe/alocacoes', {headers:{Cookie:cookieEquipeSeed}}),env)).status).toBe(200)
    for (const [metodo, caminho] of [['POST','/api/equipe/alocacoes'],['PATCH','/api/equipe/alocacoes/019a0000-0000-7000-8000-000000001801']] as const) {
      expect((await app.fetch(new Request(`http://localhost${caminho}`,{method:metodo,headers:{Cookie:cookieEquipeSeed,'Content-Type':'application/json'},body:'{}'}),env)).status).toBe(403)
    }
    expect((await app.fetch(new Request('http://localhost/api/equipe/alocacoes'),env)).status).toBe(401)


    // CA1: dono cadastra novo professor "Rodolfo Novo" com e-mail.
    const emailRodolfoNovo = 'rodolfo.novo@demo.example'
    const resCriar = await app.fetch(
      new Request('http://localhost/api/equipe', {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: 'Rodolfo Novo',
          email: '  RODOLFO.NOVO@demo.example ',
          telefone: '(21) 98888-1234',
          funcao: 'principal',
          forma: 'mei',
          inicioEm: '2026-11-28',
        }),
      }),
      env,
    )
    expect(resCriar.status).toBe(201)
    expect(resCriar.headers.get('cache-control')).toBe('no-store')
    const { contrato: rodolfoContrato } = (await resCriar.json()) as { contrato: ContratoEquipeDto }
    expect(rodolfoContrato).toMatchObject({
      nome: 'Rodolfo Novo',
      email: emailRodolfoNovo,
      telefone: '+5521988881234',
      funcao: 'principal',
      forma: 'mei',
      inicioEm: '2026-11-28',
      fimEm: null,
      ativo: true,
      papelMembro: 'equipe',
    })

    // Evento equipe.contrato_criado gravado na mesma transação só com IDs e códigos (zero nome/e-mail/telefone).
    const [evCriado] = await banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, TIPOS_EVENTO_EQUIPE.contratoCriado),
          eq(eventos.alvoId, rodolfoContrato.id),
        ),
      )
    expect(evCriado).toBeDefined()
    expect(evCriado?.pessoaId).toBe(rodolfoContrato.pessoaId)
    expect(JSON.stringify(evCriado?.dados)).not.toContain('Rodolfo')
    expect(JSON.stringify(evCriado?.dados)).not.toContain(emailRodolfoNovo)
    expect(JSON.stringify(evCriado?.dados)).not.toContain('98888')
    expect(evCriado?.dados).toMatchObject({
      contratoId: rodolfoContrato.id,
      usuarioId: rodolfoContrato.usuarioId,
      usuarioCriado: true,
      membroReativado: false,
      pessoaCriada: true,
      papelMembro: 'equipe',
      funcao: 'principal',
      forma: 'mei',
      inicioEm: '2026-11-28',
    })

    // Rodolfo Novo entra pelo código no e-mail e vê o Hoje com o papel de equipe.
    const cookieRodolfo = await autenticar(emailRodolfoNovo)
    const resHojeRodolfo = await app.fetch(
      new Request('http://localhost/api/hoje', { headers: { Cookie: cookieRodolfo } }),
      env,
    )
    expect(resHojeRodolfo.status).toBe(200)

    const resAtivoRodolfo = await app.fetch(
      new Request('http://localhost/api/espacos/ativo', { headers: { Cookie: cookieRodolfo } }),
      env,
    )
    expect(resAtivoRodolfo.status).toBe(200)
    const corpoAtivo = (await resAtivoRodolfo.json()) as {
      espaco: { id: string; papel: string }
      membros: Array<{ nome: string; papel: string }>
    }
    expect(corpoAtivo.espaco).toMatchObject({ id: DEMO_IDS.espacoA, papel: 'equipe' })
    expect(corpoAtivo.membros.some((m) => m.nome === 'Rodolfo Novo')).toBe(true)

    // GET /api/equipe executa exatamente 1 consulta SQL no serviço.
    let consultasLista = 0
    const contextoDonoA: ContextoSessao = {
      espacoId: DEMO_IDS.espacoA,
      usuarioId: DEMO_IDS.donoA,
      papel: 'dono',
    }
    const lista = await listarEquipe(
      (ctx, fn) =>
        comTransacaoLeituraNoBanco(banco!.db, ctx, (tx) => {
          const txEspiao = new Proxy(tx as unknown as TransacaoNodePg, {
            get(alvo, prop, receptor) {
              if (prop === 'execute') {
                return (...args: unknown[]) => {
                  consultasLista += 1
                  return (alvo.execute as (...a: unknown[]) => unknown)(...args)
                }
              }
              return Reflect.get(alvo, prop, receptor)
            },
          })
          return fn(txEspiao)
        }),
      contextoDonoA,
      { agora: () => AGORA_FIXO },
    )
    expect(consultasLista).toBe(1)
    expect(lista.contratos.map((c) => c.nome)).toEqual(['Rodolfo', 'Rodolfo Novo'])

    // CA3 (Cenário A - Rodolfo só pertence ao espaço A): dono encerra o contrato; pedido seguinte falha com 401.
    const resEncerrar = await app.fetch(
      new Request(`http://localhost/api/equipe/${rodolfoContrato.id}/encerrar`, {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fimEm: '2026-11-28' }),
      }),
      env,
    )
    expect(resEncerrar.status).toBe(200)
    const { contrato: contratoEncerrado } = (await resEncerrar.json()) as {
      contrato: ContratoEquipeDto
    }
    expect(contratoEncerrado.ativo).toBe(false)
    expect(contratoEncerrado.fimEm).toBe('2026-11-28')
    expect(contratoEncerrado.acessoEncerradoEm).toBeTruthy()

    // A linha de membro continua existindo com encerrado_em (nunca apagada) e o evento de encerramento não leva PII.
    const [membroRodolfo] = await banco.db
      .select()
      .from(membros)
      .where(
        and(eq(membros.espacoId, DEMO_IDS.espacoA), eq(membros.usuarioId, rodolfoContrato.usuarioId)),
      )
    expect(membroRodolfo?.encerradoEm).toBeInstanceOf(Date)

    const [evEncerrado] = await banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.tipo, TIPOS_EVENTO_EQUIPE.contratoEncerrado),
          eq(eventos.alvoId, rodolfoContrato.id),
        ),
      )
    expect(evEncerrado?.dados).toEqual({
      contratoId: rodolfoContrato.id,
      usuarioId: rodolfoContrato.usuarioId,
      fimEm: '2026-11-28',
      acessoEncerrado: true,
    })

    // Sessão aberta do Rodolfo Novo é recusada no pedido seguinte (401) e pedir-codigo não gera mais código.
    const resDepoisEncerrar = await app.fetch(
      new Request('http://localhost/api/hoje', {
        headers: { Cookie: `${cookieRodolfo}; espaco_ativo=${DEMO_IDS.espacoA}` },
      }),
      env,
    )
    expect(resDepoisEncerrar.status).toBe(401)
    expect(await pedirCodigo(emailRodolfoNovo)).toBeNull()

    // Membro encerrado some da lista /membros (GET /api/espacos/ativo) e não bloqueia app_instalado.
    const resAtivoDono = await app.fetch(
      new Request('http://localhost/api/espacos/ativo', { headers: { Cookie: cookieDonoA } }),
      env,
    )
    const corpoAtivoDono = (await resAtivoDono.json()) as {
      membros: Array<{ nome: string; papel: string }>
    }
    expect(corpoAtivoDono.membros.some((m) => m.nome === 'Rodolfo Novo')).toBe(false)

    // CA3 (Cenário B - membro em dois espaços A e B): encerra em A -> 403 em A e continua 200 em B.
    const cookieDonoB = await autenticar(DEMO_EMAILS.donoB, DEMO_IDS.espacoB)
    const resCriarMultiA = await app.fetch(
      new Request('http://localhost/api/equipe', {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: 'Professora Multi',
          email: 'multi@demo.example',
          funcao: 'instrutor',
          forma: 'autonomo',
        }),
      }),
      env,
    )
    expect(resCriarMultiA.status).toBe(201)
    const { contrato: contratoMultiA } = (await resCriarMultiA.json()) as {
      contrato: ContratoEquipeDto
    }

    const resCriarMultiB = await app.fetch(
      new Request('http://localhost/api/equipe', {
        method: 'POST',
        headers: { Cookie: cookieDonoB, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: 'Professora Multi',
          email: 'multi@demo.example',
          funcao: 'auxiliar',
          forma: 'voluntario',
        }),
      }),
      env,
    )
    expect(resCriarMultiB.status).toBe(201)
    const { contrato: contratoMultiB } = (await resCriarMultiB.json()) as {
      contrato: ContratoEquipeDto
    }
    // Mesmo auth."user" reaproveitado nos dois espaços.
    expect(contratoMultiB.usuarioId).toBe(contratoMultiA.usuarioId)

    const cookieMulti = await autenticar('multi@demo.example')
    expect(
      (
        await app.fetch(
          new Request('http://localhost/api/hoje', {
            headers: { Cookie: `${cookieMulti}; espaco_ativo=${DEMO_IDS.espacoA}` },
          }),
          env,
        )
      ).status,
    ).toBe(200)

    // Encerra apenas no espaço A.
    expect(
      (
        await app.fetch(
          new Request(`http://localhost/api/equipe/${contratoMultiA.id}/encerrar`, {
            method: 'POST',
            headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          }),
          env,
        )
      ).status,
    ).toBe(200)

    // Pedido seguinte em A devolve 403 e limpa cookie espaco_ativo; em B continua 200.
    const resMultiEmA = await app.fetch(
      new Request('http://localhost/api/hoje', {
        headers: { Cookie: `${cookieMulti}; espaco_ativo=${DEMO_IDS.espacoA}` },
      }),
      env,
    )
    expect(resMultiEmA.status).toBe(403)
    expect(resMultiEmA.headers.get('set-cookie')).toContain('espaco_ativo=; Max-Age=0')

    const resMultiEmB = await app.fetch(
      new Request('http://localhost/api/hoje', {
        headers: { Cookie: `${cookieMulti}; espaco_ativo=${DEMO_IDS.espacoB}` },
      }),
      env,
    )
    expect(resMultiEmB.status).toBe(200)
  })

  it('CA2: busca da PES.5 acha ex-aluno já cadastrado, preserva ficha de aluno e cria contrato de equipe', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = criarAppEquipeTeste(banco)
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const contextoDonoA: ContextoSessao = {
      espacoId: DEMO_IDS.espacoA,
      usuarioId: DEMO_IDS.donoA,
      papel: 'dono',
    }
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco!.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    // Cria um ex-aluno sem e-mail com vínculo encerrado no histórico.
    const exAluno = await criarPessoa(executar, contextoDonoA, {
      nome: 'Thiago Ex-Aluno',
      telefone: '+5521977770001',
    })
    if (!exAluno.ok) throw new Error(exAluno.message)
    const vinculoAntigo = await abrirVinculo(
      executar,
      contextoDonoA,
      exAluno.dados.id,
      { grupoId: DEMO_IDS.grupoA, inicioEm: '2026-02-10' },
      { agora: () => AGORA_FIXO },
    )
    if (!vinculoAntigo.ok) throw new Error(vinculoAntigo.message)
    const encerramentoVinculo = await encerrarVinculo(
      executar,
      contextoDonoA,
      exAluno.dados.id,
      vinculoAntigo.dados.vinculo.id,
      { fimEm: '2026-06-20', motivoSaida: 'horario' },
      { agora: () => new Date('2026-06-20T15:00:00.000Z') },
    )
    if (!encerramentoVinculo.ok) throw new Error(encerramentoVinculo.message)

    // Busca da PES.5 encontra o ex-aluno.
    const resBusca = await app.fetch(
      new Request('http://localhost/api/pessoas/lista?busca=thiago&situacao=todos', {
        headers: { Cookie: cookieDonoA },
      }),
      env,
    )
    expect(resBusca.status).toBe(200)
    const corpoBusca = (await resBusca.json()) as {
      itens: Array<{ id: string; nome: string; ativo: boolean }>
    }
    expect(corpoBusca.itens).toEqual([
      expect.objectContaining({ id: exAluno.dados.id, nome: 'Thiago Ex-Aluno', ativo: false }),
    ])

    // Dono cadastra o ex-aluno como instrutor reaproveitando pessoaId.
    const resCadastro = await app.fetch(
      new Request('http://localhost/api/equipe', {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pessoaId: exAluno.dados.id,
          nome: 'Thiago Ex-Aluno',
          email: 'thiago.prof@demo.example',
          funcao: 'instrutor',
          forma: 'clt',
          inicioEm: '2026-11-28',
        }),
      }),
      env,
    )
    expect(resCadastro.status).toBe(201)
    const { contrato } = (await resCadastro.json()) as { contrato: ContratoEquipeDto }
    expect(contrato.pessoaId).toBe(exAluno.dados.id)

    // Ficha de aluno (mesmo pessoaId e histórico de vínculos) permanece intacta junto ao contrato.
    const vinculosExAluno = await banco.db
      .select()
      .from(vinculos)
      .where(and(eq(vinculos.espacoId, DEMO_IDS.espacoA), eq(vinculos.pessoaId, exAluno.dados.id)))
    expect(vinculosExAluno).toHaveLength(1)
    expect(vinculosExAluno[0]?.fimEm).toBe('2026-06-20')

    const pessoasComMesmoNome = await banco.db
      .select()
      .from(pessoas)
      .where(and(eq(pessoas.espacoId, DEMO_IDS.espacoA), eq(pessoas.nome, 'Thiago Ex-Aluno')))
    expect(pessoasComMesmoNome).toHaveLength(1)
    expect(pessoasComMesmoNome[0]?.email).toBe('thiago.prof@demo.example')

    // Thiago consegue entrar por código no e-mail com papel equipe.
    const cookieThiago = await autenticar('thiago.prof@demo.example', DEMO_IDS.espacoA)
    const resAtivo = await app.fetch(
      new Request('http://localhost/api/espacos/ativo', { headers: { Cookie: cookieThiago } }),
      env,
    )
    expect(resAtivo.status).toBe(200)
    expect((await resAtivo.json()) as { espaco: { papel: string } }).toMatchObject({
      espaco: { papel: 'equipe' },
    })
  })

  it('dono como professor cria contrato sem alterar papel, conclui passo e encerrar nunca encerra o membro dono; recontratação reativa membro e preserva histórico', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = criarAppEquipeTeste(banco)
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    // 1) Dono se cadastra como professor principal com o próprio e-mail.
    const resDonoProf = await app.fetch(
      new Request('http://localhost/api/equipe', {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: 'Mestre Exemplo',
          email: DEMO_EMAILS.donoA,
          funcao: 'principal',
          forma: 'autonomo',
          inicioEm: '2026-11-28',
        }),
      }),
      env,
    )
    expect(resDonoProf.status).toBe(201)
    const { contrato: contratoDono } = (await resDonoProf.json()) as {
      contrato: ContratoEquipeDto
    }
    expect(contratoDono.usuarioId).toBe(DEMO_IDS.donoA)
    expect(contratoDono.papelMembro).toBe('dono')

    // Tentar criar segundo contrato aberto para o mesmo dono devolve 409 com rollback.
    const pessoasAntes = await banco.db
      .select({ id: pessoas.id })
      .from(pessoas)
      .where(eq(pessoas.espacoId, DEMO_IDS.espacoA))
    const resDonoDuplicado = await app.fetch(
      new Request('http://localhost/api/equipe', {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: 'Mestre Duplicado',
          email: DEMO_EMAILS.donoA,
          funcao: 'instrutor',
          forma: 'mei',
        }),
      }),
      env,
    )
    expect(resDonoDuplicado.status).toBe(409)
    const pessoasDepois = await banco.db
      .select({ id: pessoas.id })
      .from(pessoas)
      .where(eq(pessoas.espacoId, DEMO_IDS.espacoA))
    expect(pessoasDepois).toHaveLength(pessoasAntes.length)

    // Encerrar contrato do dono grava fim_em mas NUNCA encerra o membro dono.
    const resEncerrarDono = await app.fetch(
      new Request(`http://localhost/api/equipe/${contratoDono.id}/encerrar`, {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fimEm: '2026-11-28' }),
      }),
      env,
    )
    expect(resEncerrarDono.status).toBe(200)
    const { contrato: donoEncerrado } = (await resEncerrarDono.json()) as {
      contrato: ContratoEquipeDto
    }
    expect(donoEncerrado.fimEm).toBe('2026-11-28')
    expect(donoEncerrado.acessoEncerradoEm).toBeNull()

    const [membroDono] = await banco.db
      .select()
      .from(membros)
      .where(and(eq(membros.espacoId, DEMO_IDS.espacoA), eq(membros.usuarioId, DEMO_IDS.donoA)))
    expect(membroDono?.papel).toBe('dono')
    expect(membroDono?.encerradoEm).toBeNull()

    // Dono continua acessando normalmente /api/hoje e /api/equipe.
    expect(
      (await app.fetch(new Request('http://localhost/api/hoje', { headers: { Cookie: cookieDonoA } }), env))
        .status,
    ).toBe(200)
    expect(
      (await app.fetch(new Request('http://localhost/api/equipe', { headers: { Cookie: cookieDonoA } }), env))
        .status,
    ).toBe(200)

    // 2) Recontratação de equipe encerrado: encerra Rodolfo do seed e recontrata gerando 2o contrato e reativando membro.
    expect(
      (
        await app.fetch(
          new Request(`http://localhost/api/equipe/${DEMO_IDS.contratoEquipeA}/encerrar`, {
            method: 'POST',
            headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
            body: JSON.stringify({ fimEm: '2026-11-20' }),
          }),
          env,
        )
      ).status,
    ).toBe(200)

    const resRecontratar = await app.fetch(
      new Request('http://localhost/api/equipe', {
        method: 'POST',
        headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pessoaId: DEMO_IDS.pessoaEquipeA,
          nome: 'Rodolfo',
          email: DEMO_EMAILS.equipeA,
          funcao: 'principal',
          forma: 'mei',
          inicioEm: '2026-11-28',
        }),
      }),
      env,
    )
    expect(resRecontratar.status).toBe(201)
    const { contrato: novoContratoRodolfo } = (await resRecontratar.json()) as {
      contrato: ContratoEquipeDto
    }
    expect(novoContratoRodolfo.id).not.toBe(DEMO_IDS.contratoEquipeA)
    expect(novoContratoRodolfo.usuarioId).toBe(DEMO_IDS.equipeA)

    const [membroRodolfoReativado] = await banco.db
      .select()
      .from(membros)
      .where(and(eq(membros.espacoId, DEMO_IDS.espacoA), eq(membros.usuarioId, DEMO_IDS.equipeA)))
    expect(membroRodolfoReativado?.encerradoEm).toBeNull()

    // Histórico de contratos preserva os dois (1 encerrado + 1 ativo).
    const resLista = await app.fetch(
      new Request('http://localhost/api/equipe', { headers: { Cookie: cookieDonoA } }),
      env,
    )
    const corpoLista = (await resLista.json()) as RespostaListarEquipeDto
    const contratosRodolfo = corpoLista.contratos.filter((c) => c.pessoaId === DEMO_IDS.pessoaEquipeA)
    expect(contratosRodolfo).toHaveLength(2)
    expect(contratosRodolfo.filter((c) => c.ativo)).toHaveLength(1)
    expect(contratosRodolfo.filter((c) => !c.ativo)).toHaveLength(1)
  })

  it('recusa 409 para operador Rahz, membro rahz e equipe já ativo (com rollback); preserva login de operador de suporte (NUC.9); valida CHECKs no banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar, pedirCodigo } = criarAppEquipeTeste(banco)
    const cookieDonoA = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const pessoasAntes = await banco.db
      .select({ id: pessoas.id })
      .from(pessoas)
      .where(eq(pessoas.espacoId, DEMO_IDS.espacoA))

    // Recusa operador da Rahz permanente (membroAmbos), operador de suporte (operadorSuporte) e equipe já ativo (equipeA).
    for (const emailRecusado of [
      DEMO_EMAILS.membroAmbos,
      DEMO_EMAILS.operadorSuporte,
      DEMO_EMAILS.equipeA,
    ]) {
      const res = await app.fetch(
        new Request('http://localhost/api/equipe', {
          method: 'POST',
          headers: { Cookie: cookieDonoA, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nome: 'Tentativa Recusada',
            email: emailRecusado,
            funcao: 'auxiliar',
            forma: 'voluntario',
          }),
        }),
        env,
      )
      expect(res.status).toBe(409)
    }

    // Rollback garantido: nenhuma pessoa órfã foi gravada pelas 3 tentativas recusadas.
    const pessoasDepois = await banco.db
      .select({ id: pessoas.id })
      .from(pessoas)
      .where(eq(pessoas.espacoId, DEMO_IDS.espacoA))
    expect(pessoasDepois).toHaveLength(pessoasAntes.length)

    // Ajuste #6: operador da Rahz com acesso de suporte (NUC.9) continua conseguindo pedir código e entrar.
    const codigoSuporte = await pedirCodigo(DEMO_EMAILS.operadorSuporte)
    expect(codigoSuporte).toMatch(/^\d{6}$/)

    // CHECKs no banco recusam funcao/forma fora do domínio ou fim_em < inicio_em.
    let erroFuncao: unknown
    try {
      await banco.db.execute(sql`
        insert into public.contratos_equipe (id, espaco_id, pessoa_id, usuario_id, funcao, forma, inicio_em)
        values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.pessoaA1}::uuid, ${DEMO_IDS.donoA}::uuid, 'invalida', 'clt', '2026-11-28')
      `)
    } catch (erro) {
      erroFuncao = erro
    }
    expect(extrairCodigoErroBanco(erroFuncao)).toBe('23514')

    let erroPeriodo: unknown
    try {
      await banco.db.execute(sql`
        insert into public.contratos_equipe (id, espaco_id, pessoa_id, usuario_id, funcao, forma, inicio_em, fim_em)
        values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.pessoaA1}::uuid, ${DEMO_IDS.donoA}::uuid, 'principal', 'clt', '2026-11-28', '2026-11-27')
      `)
    } catch (erro) {
      erroPeriodo = erro
    }
    expect(extrairCodigoErroBanco(erroPeriodo)).toBe('23514')

    // Escrita direta em contratos_equipe com forma inválida também falha com 23514.
    let erroForma: unknown
    try {
      await banco.db.insert(contratosEquipe).values({
        id: gerarId(),
        espacoId: DEMO_IDS.espacoA,
        pessoaId: DEMO_IDS.pessoaA1,
        usuarioId: DEMO_IDS.donoA,
        funcao: 'auxiliar',
        forma: 'invalida' as unknown as 'clt',
        inicioEm: '2026-11-28',
        fimEm: '2026-11-28',
      })
    } catch (erro) {
      erroForma = erro
    }
    expect(extrairCodigoErroBanco(erroForma)).toBe('23514')
  })
})

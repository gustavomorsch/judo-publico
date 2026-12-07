import { vincularPessoasAlocadas } from '../../../tests/banco/alocacoes-teste.ts'
import { and, eq, sql } from 'drizzle-orm'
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
import { espacos, eventos } from '../nucleo/index.ts'
import { pessoas, relacoes } from './esquema.ts'
import { TIPOS_EVENTO_RELACAO } from './eventos.ts'
import { MENSAGEM_CONTATO_OBRIGATORIO, MENSAGEM_TELEFONE_DEPENDENTE } from './regras.ts'
import { atualizarRelacao, criarRelacao, familia } from './relacoes.ts'
import { atualizar, criar } from './servico.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }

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

async function prepararAppHttp(banco: BancoTeste, ambiente: 'teste' | 'producao' = 'teste') {
  const codigos = new Map<string, string>()
  const pendentes: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: ambiente,
    BETTER_AUTH_SECRET: 'teste-relacoes-familia-'.padEnd(40, '0'),
    RESEND_API_KEY: 're_teste_relacoes',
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
      if (corpo.to?.[0] && match?.[1]) {
        codigos.set(corpo.to[0], match[1])
      }
      return new Response(JSON.stringify({ id: 'email_relacoes' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      pendentes.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId: string): Promise<string> {
    const resPedir = await app.fetch(
      new Request('http://localhost/api/auth/pedir-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.42' },
        body: JSON.stringify({ email }),
      }),
      env,
    )
    expect(resPedir.status).toBe(200)
    await Promise.all(pendentes.splice(0))

    const codigo = codigos.get(email)
    expect(codigo).toBeDefined()

    const resVerificar = await app.fetch(
      new Request('http://localhost/api/auth/verificar-codigo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.42' },
        body: JSON.stringify({ email, codigo }),
      }),
      env,
    )
    expect(resVerificar.status).toBe(200)
    const cookieSessao = resVerificar.headers
      .getSetCookie()
      .map((c) => c.split(';', 1)[0])
      .join('; ')

    const resEspaco = await app.fetch(
      new Request('http://localhost/api/espacos/ativo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieSessao },
        body: JSON.stringify({ espacoId }),
      }),
      env,
    )
    expect(resEspaco.status).toBe(200)
    const cookieAtivo = resEspaco.headers
      .getSetCookie()
      .map((c) => c.split(';', 1)[0])
      .join('; ')

    return [cookieSessao, cookieAtivo].filter(Boolean).join('; ')
  }

  return { app, env, autenticar }
}

describe('responsáveis e família (PES.2)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('CA2, CA4, CHECKs, anti-ciclo direto, ON DELETE RESTRICT e gatilho de espaco_id no banco', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // CA2: o banco recusa um segundo contato principal (23505) e um segundo financeiro (23505) para a mesma criança.
    await esperarErroPg(
      () =>
        banco!.db.insert(relacoes).values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.filhoA1,
          relacionadaId: DEMO_IDS.pessoaA1,
          tipo: 'pai',
          contatoPrincipal: true,
          financeiro: false,
          podeBuscar: true,
        }),
      '23505',
    )
    await esperarErroPg(
      () =>
        banco!.db.insert(relacoes).values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.filhoA1,
          relacionadaId: DEMO_IDS.pessoaA1,
          tipo: 'pai',
          contatoPrincipal: false,
          financeiro: true,
          podeBuscar: true,
        }),
      '23505',
    )

    // CA4: o banco recusa relação entre pessoas de espaços diferentes pelas FKs compostas (23503).
    await esperarErroPg(
      () =>
        banco!.db.insert(relacoes).values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.filhoA1,
          relacionadaId: DEMO_IDS.pessoaB1,
          tipo: 'outro',
        }),
      '23503',
    )
    await esperarErroPg(
      () =>
        banco!.db.insert(relacoes).values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.filhoB1,
          relacionadaId: DEMO_IDS.maeA,
          tipo: 'mae',
        }),
      '23503',
    )

    // CHECK pessoa_id <> relacionada_id (23514) e tipo fora do domínio (23514).
    await esperarErroPg(
      () =>
        banco!.db.insert(relacoes).values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.maeA,
          relacionadaId: DEMO_IDS.maeA,
          tipo: 'outro',
        }),
      '23514',
    )
    await esperarErroPg(
      () =>
        banco!.db.execute(sql`
          insert into public.relacoes (id, espaco_id, pessoa_id, relacionada_id, tipo)
          values (gen_random_uuid(), ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.pessoaA2}::uuid, ${DEMO_IDS.pessoaA1}::uuid, 'tio')
        `),
      '23514',
    )

    // Anti-ciclo direto: maeA é responsável de filhoA1, logo filhoA1 não pode ser responsável de maeA.
    await esperarErroPg(
      () =>
        banco!.db.insert(relacoes).values({
          espacoId: DEMO_IDS.espacoA,
          pessoaId: DEMO_IDS.maeA,
          relacionadaId: DEMO_IDS.filhoA1,
          tipo: 'outro',
        }),
      '23505',
    )
    const cicloServico = await criarRelacao(executar, DONO_A, DEMO_IDS.maeA, {
      relacionadaId: DEMO_IDS.filhoA1,
      tipo: 'outro',
    })
    expect(cicloServico).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
    })

    // ON DELETE RESTRICT impede excluir pessoa com relação vinculada (23001).
    await esperarErroPg(
      () => banco!.db.delete(pessoas).where(eq(pessoas.id, DEMO_IDS.maeA)),
      '23001',
    )

    // Gatilho impedir_troca_de_espaco bloqueia trocar espaco_id (42501).
    await esperarErroPg(
      () =>
        banco!.db
          .update(relacoes)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(relacoes.id, DEMO_IDS.relacaoA1)),
      '42501',
    )
  })

  it('recusa no criar (400 antes de tocar o banco) mais de um contatoPrincipal ou mais de um financeiro na mesma entrada', async () => {
    let tocouBanco = 0
    const executorFalso = async <T>() => {
      tocouBanco += 1
      throw new Error('Não deveria tocar o banco') as T
    }

    const doisContatosPrincipais = await criar(executorFalso, DONO_A, {
      nome: 'Criança Dois Principais',
      responsaveis: [
        { pessoaId: DEMO_IDS.maeA, tipo: 'mae', contatoPrincipal: true },
        { pessoaId: DEMO_IDS.pessoaA1, tipo: 'pai', contatoPrincipal: true },
      ],
    })
    expect(doisContatosPrincipais.ok).toBe(false)
    if (!doisContatosPrincipais.ok) {
      expect(doisContatosPrincipais.status).toBe(400)
      expect(doisContatosPrincipais.code).toBe('VALIDATION_FAILED')
    }

    const doisFinanceiros = await criar(executorFalso, DONO_A, {
      nome: 'Criança Dois Financeiros',
      responsaveis: [
        { pessoaId: DEMO_IDS.maeA, tipo: 'mae', financeiro: true },
        { pessoaId: DEMO_IDS.pessoaA1, tipo: 'pai', financeiro: true },
      ],
    })
    expect(doisFinanceiros.ok).toBe(false)
    if (!doisFinanceiros.ok) {
      expect(doisFinanceiros.status).toBe(400)
      expect(doisFinanceiros.code).toBe('VALIDATION_FAILED')
    }

    expect(tocouBanco).toBe(0)
  })

  it('CA1, CA3 e pais separados: mãe com dois filhos vira 1 pessoa com 2 relações e familia devolve marcações e irmão sem duplicar em 1 SQL', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // Seed já traz Clara Exemplo (maeA) com dois filhos (filhoA1 e filhoA2).
    const relacoesMaeSeed = await banco.db
      .select()
      .from(relacoes)
      .where(and(eq(relacoes.espacoId, DEMO_IDS.espacoA), eq(relacoes.relacionadaId, DEMO_IDS.maeA)))
    expect(relacoesMaeSeed).toHaveLength(2)

    // Cria família de pais separados: mãe financeira + contatoPrincipal, pai podeBuscar, compartilhando dois filhos.
    const mae = await criar(executar, DONO_A, {
      nome: 'Ana Separada',
      telefone: '(21) 98888-1001',
    })
    const pai = await criar(executar, DONO_A, {
      nome: 'Bruno Separado',
      telefone: '(21) 98888-1002',
    })
    expect(mae.ok && pai.ok).toBe(true)
    if (!mae.ok || !pai.ok) return

    const filho1 = await criar(executar, DONO_A, {
      nome: 'Caio Separado',
      dataNascimento: '2018-06-10',
      responsaveis: [
        {
          pessoaId: mae.dados.id,
          tipo: 'mae',
          financeiro: true,
          contatoPrincipal: true,
          podeBuscar: false,
        },
        {
          pessoaId: pai.dados.id,
          tipo: 'pai',
          financeiro: false,
          contatoPrincipal: false,
          podeBuscar: true,
        },
      ],
    })
    const filho2 = await criar(executar, DONO_A, {
      nome: 'Livia Separada',
      dataNascimento: '2020-03-15',
      responsaveis: [
        {
          pessoaId: mae.dados.id,
          tipo: 'mae',
          financeiro: true,
          contatoPrincipal: true,
          podeBuscar: false,
        },
        {
          pessoaId: pai.dados.id,
          tipo: 'pai',
          financeiro: false,
          contatoPrincipal: false,
          podeBuscar: true,
        },
      ],
    })
    expect(filho1.ok && filho2.ok).toBe(true)
    if (!filho1.ok || !filho2.ok) return

    await vincularPessoasAlocadas(banco, [filho1.dados.id, filho2.dados.id])
    // Conta instruções SQL executadas por familia(): precisa ser exatamente 1.
    let consultasFamilia = 0
    const executorInstrumentado = <T>(
      contexto: ContextoSessao,
      fn: (tx: TransacaoNodePg) => Promise<T>,
    ) =>
      comTransacaoNoBanco(banco!.db, contexto, (tx) => {
        const txOriginal = tx as unknown as TransacaoNodePg
        const txContada = new Proxy(txOriginal, {
          get(alvo, prop, receptor) {
            if (prop === 'execute') {
              return (...args: Parameters<TransacaoNodePg['execute']>) => {
                consultasFamilia += 1
                return alvo.execute(...args)
              }
            }
            return Reflect.get(alvo, prop, receptor)
          },
        })
        return fn(txContada)
      })

    const resFamilia = await familia(executorInstrumentado, EQUIPE_A, filho1.dados.id)
    expect(consultasFamilia).toBe(1)
    expect(resFamilia.ok).toBe(true)
    if (!resFamilia.ok) return

    // CA3: mãe como financeira (e contatoPrincipal) e pai como podeBuscar.
    expect(resFamilia.dados.responsaveis).toEqual([
      expect.objectContaining({
        pessoaId: mae.dados.id,
        nome: 'Ana Separada',
        tipo: 'mae',
        financeiro: true,
        contatoPrincipal: true,
        podeBuscar: false,
      }),
      expect.objectContaining({
        pessoaId: pai.dados.id,
        nome: 'Bruno Separado',
        tipo: 'pai',
        financeiro: false,
        contatoPrincipal: false,
        podeBuscar: true,
      }),
    ])

    // CA1 + pais separados: filho2 aparece exatamente 1 vez (sem duplicar mesmo compartilhando mãe e pai).
    expect(resFamilia.dados.irmaos).toEqual([
      {
        pessoaId: filho2.dados.id,
        nome: 'Livia Separada',
        dataNascimento: '2020-03-15',
      },
    ])
  })

  it('CA5: POST recusa 409 em contato principal duplicado e PATCH troca atomicamente gravando evento só com IDs', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await vincularPessoasAlocadas(banco, [DEMO_IDS.pessoaA1])
    const executar = criarExecutor(banco)

    // POST tentando criar segundo contato principal para filhoA1 -> 409 CONFLICT.
    const conflitoPost = await criarRelacao(executar, EQUIPE_A, DEMO_IDS.filhoA1, {
      relacionadaId: DEMO_IDS.pessoaA1,
      tipo: 'pai',
      contatoPrincipal: true,
    })
    expect(conflitoPost).toMatchObject({
      ok: false,
      status: 409,
      code: 'CONFLICT',
    })

    // Cria relação do pai sem contatoPrincipal / financeiro.
    const relacaoPai = await criarRelacao(executar, EQUIPE_A, DEMO_IDS.filhoA1, {
      relacionadaId: DEMO_IDS.pessoaA1,
      tipo: 'pai',
      contatoPrincipal: false,
      financeiro: false,
      podeBuscar: true,
    })
    expect(relacaoPai.ok).toBe(true)
    if (!relacaoPai.ok) return

    // PATCH troca contatoPrincipal e financeiro da mãe (relacaoA1) para o pai (relacaoPai) atomicamente.
    const trocada = await atualizarRelacao(
      executar,
      EQUIPE_A,
      DEMO_IDS.filhoA1,
      relacaoPai.dados.id,
      { contatoPrincipal: true, financeiro: true },
    )
    expect(trocada.ok).toBe(true)
    if (!trocada.ok) return
    expect(trocada.dados.contatoPrincipal).toBe(true)
    expect(trocada.dados.financeiro).toBe(true)

    // Mãe foi desmarcada na mesma transação.
    const [relacaoMaeAtual] = await banco.db
      .select()
      .from(relacoes)
      .where(eq(relacoes.id, DEMO_IDS.relacaoA1))
    expect(relacaoMaeAtual?.contatoPrincipal).toBe(false)
    expect(relacaoMaeAtual?.financeiro).toBe(false)

    // Evento pessoas.relacao_alterada tem pessoaId da criança, alvoTipo 'relacao', antes/depois só com IDs.
    const evs = await banco.db
      .select()
      .from(eventos)
      .where(
        and(
          eq(eventos.espacoId, DEMO_IDS.espacoA),
          eq(eventos.pessoaId, DEMO_IDS.filhoA1),
          eq(eventos.tipo, TIPOS_EVENTO_RELACAO.alterada),
        ),
      )
    expect(evs).toHaveLength(1)
    expect(evs[0]).toMatchObject({
      pessoaId: DEMO_IDS.filhoA1,
      alvoTipo: 'relacao',
      alvoId: relacaoPai.dados.id,
      dados: {
        relacionadaId: DEMO_IDS.pessoaA1,
        mudancas: {
          contatoPrincipal: {
            antes: DEMO_IDS.maeA,
            depois: DEMO_IDS.pessoaA1,
            relacaoAnteriorId: DEMO_IDS.relacaoA1,
            relacaoNovaId: relacaoPai.dados.id,
          },
          financeiro: {
            antes: DEMO_IDS.maeA,
            depois: DEMO_IDS.pessoaA1,
            relacaoAnteriorId: DEMO_IDS.relacaoA1,
            relacaoNovaId: relacaoPai.dados.id,
          },
        },
      },
    })

    // Garante ausência de nome ou telefone no payload do evento.
    const textoDados = JSON.stringify(evs[0]!.dados)
    expect(textoDados).not.toContain('Clara')
    expect(textoDados).not.toContain('Lucas')
    expect(textoDados).not.toContain('99999')
  })

  it('regra de contato nos dois lados: aceita remover telefone da criança com responsável e recusa remover telefone do único responsável', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    // Cria mãe com e-mail e telefone e filho com telefone próprio vinculado a ela.
    const mae = await criar(executar, DONO_A, {
      nome: 'Beatriz Mãe',
      telefone: '(21) 97777-0001',
      email: 'beatriz@demo.example',
    })
    const pai = await criar(executar, DONO_A, {
      nome: 'Carlos Pai',
      telefone: '(21) 97777-0002',
    })
    expect(mae.ok && pai.ok).toBe(true)
    if (!mae.ok || !pai.ok) return

    const filho = await criar(executar, DONO_A, {
      nome: 'Heitor Filho',
      telefone: '(21) 97777-0099',
      responsaveis: [{ pessoaId: mae.dados.id, tipo: 'mae', contatoPrincipal: true }],
    })
    expect(filho.ok).toBe(true)
    if (!filho.ok) return

    // Lado 1 (criança): remover o telefone próprio do filho passa a ser ACEITO porque a mãe tem telefone gravado.
    const tirouTelFilho = await atualizar(executar, DONO_A, filho.dados.id, { telefone: null })
    expect(tirouTelFilho.ok).toBe(true)
    if (tirouTelFilho.ok) expect(tirouTelFilho.dados.telefone).toBeNull()

    // Pessoa sem responsável (pessoaA2) continua impedida de ficar sem contato próprio.
    const tirouTelSemResp = await atualizar(executar, DONO_A, DEMO_IDS.pessoaA2, { telefone: null })
    expect(tirouTelSemResp).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: MENSAGEM_CONTATO_OBRIGATORIO,
    })

    // Lado 2 (responsável): remover o telefone da mãe (mesmo ela tendo e-mail próprio) é RECUSADO
    // porque o filho ficaria sem nenhum caminho de contato.
    const tirouTelMaeUnica = await atualizar(executar, DONO_A, mae.dados.id, { telefone: null })
    expect(tirouTelMaeUnica).toMatchObject({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: MENSAGEM_TELEFONE_DEPENDENTE,
    })

    // Ao vincular o pai (que tem telefone) ao filho, remover o telefone da mãe passa a ser ACEITO.
    const ligouPai = await criarRelacao(executar, DONO_A, filho.dados.id, {
      relacionadaId: pai.dados.id,
      tipo: 'pai',
      podeBuscar: true,
    })
    expect(ligouPai.ok).toBe(true)

    const tirouTelMaeComPai = await atualizar(executar, DONO_A, mae.dados.id, { telefone: null })
    expect(tirouTelMaeComPai.ok).toBe(true)
    if (tirouTelMaeComPai.ok) expect(tirouTelMaeComPai.dados.telefone).toBeNull()
  })

  it('rotas HTTP reais e /api/demo/familia (201/200 em teste, 404 em produção e com bloco desligado)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    await vincularPessoasAlocadas(banco, [DEMO_IDS.pessoaA1, DEMO_IDS.pessoaA2])
    const { app, env, autenticar } = await prepararAppHttp(banco, 'teste')

    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    // Cria mãe e duas crianças pela API para exercitar POST /api/demo/familia e GET /api/demo/familia/:id.
    const resMae = await app.fetch(
      new Request('http://localhost/api/pessoas', {
        method: 'POST',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Fernanda Demo', telefone: '(21) 96666-0001' }),
      }),
      env,
    )
    expect(resMae.status).toBe(201)
    const { pessoa: mae } = (await resMae.json()) as { pessoa: { id: string } }

    const resC1 = await app.fetch(
      new Request('http://localhost/api/pessoas', {
        method: 'POST',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Igor Demo', telefone: '(21) 96666-0002' }),
      }),
      env,
    )
    const resC2 = await app.fetch(
      new Request('http://localhost/api/pessoas', {
        method: 'POST',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Julia Demo', telefone: '(21) 96666-0003' }),
      }),
      env,
    )
    expect(resC1.status).toBe(201)
    expect(resC2.status).toBe(201)
    const { pessoa: c1 } = (await resC1.json()) as { pessoa: { id: string } }
    const { pessoa: c2 } = (await resC2.json()) as { pessoa: { id: string } }

    await vincularPessoasAlocadas(banco, [mae.id, c1.id, c2.id])
    // Rota demo vincula mãe às duas crianças e retorna família com irmão.
    const resDemoPost = await app.fetch(
      new Request('http://localhost/api/demo/familia', {
        method: 'POST',
        headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          responsavelId: mae.id,
          pessoasIds: [c1.id, c2.id],
          tipo: 'mae',
          financeiro: true,
          contatoPrincipal: true,
          podeBuscar: true,
        }),
      }),
      env,
    )
    expect(resDemoPost.status).toBe(201)
    const corpoDemoPost = (await resDemoPost.json()) as {
      relacoes: unknown[]
      familia: { responsaveis: Array<{ pessoaId: string }>; irmaos: Array<{ pessoaId: string }> }
    }
    expect(corpoDemoPost.relacoes).toHaveLength(2)
    expect(corpoDemoPost.familia.responsaveis.map((r) => r.pessoaId)).toEqual([mae.id])
    expect(corpoDemoPost.familia.irmaos.map((i) => i.pessoaId)).toEqual([c2.id])

    // GET /api/demo/familia/:id e GET /api/pessoas/:id/familia retornam a mesma família.
    const resDemoGet = await app.fetch(
      new Request(`http://localhost/api/demo/familia/${c2.id}`, {
        headers: { Cookie: cookieEquipe },
      }),
      env,
    )
    expect(resDemoGet.status).toBe(200)
    const corpoDemoGet = (await resDemoGet.json()) as {
      familia: { irmaos: Array<{ pessoaId: string }> }
    }
    expect(corpoDemoGet.familia.irmaos.map((i) => i.pessoaId)).toEqual([c1.id])

    const resRealGet = await app.fetch(
      new Request(`http://localhost/api/pessoas/${c1.id}/familia`, {
        headers: { Cookie: cookieEquipe },
      }),
      env,
    )
    expect(resRealGet.status).toBe(200)

    // Em produção, /api/demo/familia e /api/demo/familia/:id devolvem 404 antes do handler.
    const { app: appProd, env: envProd } = await prepararAppHttp(banco, 'producao')
    const resProdPost = await appProd.fetch(
      new Request('http://localhost/api/demo/familia', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      envProd,
    )
    const resProdGet = await appProd.fetch(
      new Request(`http://localhost/api/demo/familia/${c1.id}`),
      envProd,
    )
    expect(resProdPost.status).toBe(404)
    expect(resProdGet.status).toBe(404)

    // Com bloco pessoas desligado, rotas de família devolvem 404.
    await banco.db
      .update(espacos)
      .set({ blocosLigados: ['nucleo'] })
      .where(eq(espacos.id, DEMO_IDS.espacoA))
    const resBlocoDesligado = await app.fetch(
      new Request(`http://localhost/api/pessoas/${c1.id}/familia`, {
        headers: { Cookie: cookieEquipe },
      }),
      env,
    )
    expect(resBlocoDesligado.status).toBe(404)
  })
})

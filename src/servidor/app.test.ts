import { vincularPessoasAlocadas } from '../../tests/banco/alocacoes-teste.ts'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { BLOCOS } from '../pacotes/tipos.ts'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../tests/banco/segundo-fator-teste.ts'
import { executarRodadaAgendadorNoBanco } from './agendador.ts'
import app, { criarApp } from './app'
import { comBancoAuthNoBanco, type TransacaoAuth } from './autenticacao.ts'
import type { Bindings } from './bindings.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type TransacaoNodePg,
} from './transacao.ts'

const SEGREDO_TESTE = 'segredo-de-teste-com-mais-de-32-caracteres-fun5-12345'

function extrairSetCookies(headers: Headers): string[] {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  if (typeof getSetCookie === 'function') {
    return getSetCookie.call(headers)
  }
  const unico = headers.get('set-cookie')
  return unico ? [unico] : []
}

function extrairParesCookie(headers: Headers): string {
  return extrairSetCookies(headers)
    .map((linha) => linha.split(';')[0]?.trim())
    .filter(Boolean)
    .join('; ')
}

async function criarAmbienteApiComBanco(opcoes?: {
  agora?: () => Date
  executarTransacao?: (
    env: Bindings | undefined,
    contexto: { usuarioId: string; espacoId: string; papel: 'dono' | 'equipe' | 'rahz' },
    fn: (tx: TransacaoNodePg) => Promise<unknown>,
  ) => Promise<unknown>
}) {
  const banco = await prepararBanco()
  await semearEspacosDemo(banco.db)

  const codigos = new Map<string, string>()
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: 're_teste_fun5',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const appTeste = criarApp({
    agora: opcoes?.agora,
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao:
      (opcoes?.executarTransacao as typeof comTransacaoNoBanco extends never ? never : <T>(
        env: Bindings | undefined,
        contexto: { usuarioId: string; espacoId: string; papel: 'dono' | 'equipe' | 'rahz' },
        fn: (tx: TransacaoNodePg) => Promise<T>,
      ) => Promise<T>) ??
      ((_env, contexto, fn) =>
        comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))),
    executarAgendador: (_env, op) => executarRodadaAgendadorNoBanco(banco.db, op),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigos.set(corpo.to[0], match[1])
      }
      return new Response(JSON.stringify({ id: 'msg_teste' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(
    email: string,
    opcoesAuth?: { env?: Bindings; origem?: string; ip?: string },
  ): Promise<string> {
    const envAtual = opcoesAuth?.env ?? env
    const origem = opcoesAuth?.origem ?? 'http://localhost'
    const cabecalhos: Record<string, string> = { 'Content-Type': 'application/json' }
    if (opcoesAuth?.ip) {
      cabecalhos['CF-Connecting-IP'] = opcoesAuth.ip
    }

    const pedir = await appTeste.request(
      `${origem}/api/auth/pedir-codigo`,
      {
        method: 'POST',
        headers: cabecalhos,
        body: JSON.stringify({ email }),
      },
      envAtual,
    )
    expect(pedir.status).toBe(200)
    await Promise.all(tarefas.splice(0))

    const codigo = codigos.get(email)
    expect(codigo).toMatch(/^\d{6}$/)

    const verificar = await appTeste.request(
      `${origem}/api/auth/verificar-codigo`,
      {
        method: 'POST',
        headers: cabecalhos,
        body: JSON.stringify({ email, codigo }),
      },
      envAtual,
    )
    expect(verificar.status).toBe(200)
    return concluirSegundoFatorSeNecessarioHttp({
      app: appTeste,
      env: envAtual,
      banco,
      email,
      respostaVerificarCodigo: verificar,
      origem,
      ip: opcoesAuth?.ip,
    })
  }

  return { banco, env, appTeste, autenticar }
}

describe('NUC.3: blocos e demonstração com sessão e banco reais', () => {
  it('desliga presença, nega GET e lote com 404 sem handler, e religa preservando o mesmo registro', async () => {
    const ctx = await criarAmbienteApiComBanco()
    try {
      const cookie = `${await ctx.autenticar(DEMO_EMAILS.membroAmbos)}; espaco_ativo=${DEMO_IDS.espacoA}`
      const headers = { Cookie: cookie, 'Content-Type': 'application/json' }
      const id = '019a0000-0000-7000-8000-000000009999'
      const lote = { espacoId: DEMO_IDS.espacoA, itens: [{ id, criadoEm: '2026-11-26T14:00:00Z', dados: {
        itemCodigo: 'demo-01', marcado: true, marcadoEm: '2026-11-26T14:00:00Z',
      } }] }
      const gravar = () => ctx.appTeste.request('/api/fila/demo-marcacao', { method: 'POST', headers, body: JSON.stringify(lote) }, ctx.env)
      expect((await gravar()).status).toBe(200)
      const ler = () => ctx.appTeste.request('/api/fila/demo-marcacao', { headers }, ctx.env)
      const antes = await (await ler()).json()
      expect(antes).toMatchObject({ marcacoes: [expect.objectContaining({ id, itemCodigo: 'demo-01' })] })
      const alterar = (ligado: boolean) => ctx.appTeste.request('/api/nucleo/blocos/presenca', { method: 'PATCH', headers, body: JSON.stringify({ ligado }) }, ctx.env)
      const desligar = await alterar(false)
      expect(desligar.status).toBe(200)
      expect(await desligar.json()).toMatchObject({ blocosLigados: expect.not.arrayContaining(['presenca']) })
      expect((await ler()).status).toBe(404)
      expect((await gravar()).status).toBe(404)
      expect((await alterar(true)).status).toBe(200)
      expect(await (await ler()).json()).toEqual(antes)
    } finally { await ctx.banco.fechar() }
  })

  it('dono e equipe recebem 403 para ligar ou desligar e sem sessão recebe 401', async () => {
    const ctx = await criarAmbienteApiComBanco()
    try {
      for (const email of [DEMO_EMAILS.donoA, DEMO_EMAILS.equipeA]) {
        const cookie = `${await ctx.autenticar(email)}; espaco_ativo=${DEMO_IDS.espacoA}`
        for (const ligado of [true, false]) {
          const resposta = await ctx.appTeste.request('/api/nucleo/blocos/presenca', {
            method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ ligado }),
          }, ctx.env)
          expect(resposta.status).toBe(403)
        }
      }
      expect((await ctx.appTeste.request('/api/nucleo/blocos/presenca', { method: 'PATCH' }, ctx.env)).status).toBe(401)
    } finally { await ctx.banco.fechar() }
  })

  it('valida bloco e estado sem aceitar núcleo desligado, outro espaço ou corpo inválido', async () => {
    const ctx = await criarAmbienteApiComBanco()
    try {
      const cookie = `${await ctx.autenticar(DEMO_EMAILS.membroAmbos)}; espaco_ativo=${DEMO_IDS.espacoA}`
      for (const [bloco, corpo] of [
        ['constructor', { ligado: true }], ['financeiro', { ligado: true }], ['nucleo', { ligado: false }],
        ['presenca', { ligado: 'sim' }], ['presenca', { ligado: false, espacoId: DEMO_IDS.espacoB }],
      ]) {
        expect((await ctx.appTeste.request(`/api/nucleo/blocos/${bloco}`, { method: 'PATCH',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
        }, ctx.env)).status).toBe(400)
      }
    } finally { await ctx.banco.fechar() }
  })

  it('produção e ambiente ausente ocultam demonstração com 404 inclusive antes de sessão e não oferecem menu', async () => {
    const ctx = await criarAmbienteApiComBanco()
    try {
      for (const AMBIENTE of ['producao', undefined] as const) {
        const env = { ...ctx.env, AMBIENTE }
        const cookie = `${await ctx.autenticar(DEMO_EMAILS.membroAmbos, { env, origem: 'https://app.example', ip: '192.0.2.30' })}; espaco_ativo=${DEMO_IDS.espacoA}`
        for (const method of ['GET', 'POST']) {
          for (const Cookie of ['', cookie]) {
            expect((await ctx.appTeste.request('https://app.example/api/fila/demo-marcacao', { method, headers: { Cookie } }, env)).status).toBe(404)
          }
        }
        const resposta = await ctx.appTeste.request('https://app.example/api/espacos/ativo', { headers: { Cookie: cookie } }, env)
        expect(resposta.status).toBe(200)
        expect(await resposta.json()).toMatchObject({ demoBlocos: false, espaco: { blocosLigados: expect.arrayContaining(['presenca']) } })
      }
    } finally { await ctx.banco.fechar() }
  })
})

describe('matriz de autorização com sessão e vínculos reais (NUC.2)', () => {
  it('percorre todas as rotas protegidas com os três papéis e sem sessão', async () => {
    const ctx = await criarAmbienteApiComBanco()
    await vincularPessoasAlocadas(ctx.banco, [DEMO_IDS.pessoaA1])
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const cenarios = [
        { caminho: '/api/espacos/ativo', metodo: 'GET', minimo: 'equipe', sucesso: 200 },
        { caminho: '/api/pessoas', metodo: 'GET', minimo: 'equipe', sucesso: 200 },
        {
          caminho: '/api/pessoas',
          metodo: 'POST',
          minimo: 'equipe',
          sucesso: 201,
          dados: { nome: 'Pessoa fictícia', telefone: '(21) 98888-9000', papel: 'rahz' },
        },
        { caminho: `/api/pessoas/${DEMO_IDS.pessoaA1}`, metodo: 'GET', minimo: 'equipe', sucesso: 200 },
        { caminho: `/api/pessoas/${DEMO_IDS.pessoaA1}`, metodo: 'PATCH', minimo: 'equipe', sucesso: 200, dados: { nome: 'Pessoa de teste' } },
        { caminho: '/api/organizacoes', metodo: 'GET', minimo: 'dono', sucesso: 200 },
        { caminho: '/api/organizacoes', metodo: 'POST', minimo: 'dono', sucesso: 201, dados: { nome: 'Parceiro Matriz', tipo: 'parceira' } },
        { caminho: `/api/organizacoes/${DEMO_IDS.organizacaoColegioX}`, metodo: 'GET', minimo: 'dono', sucesso: 200 },
        { caminho: `/api/organizacoes/${DEMO_IDS.organizacaoColegioX}`, metodo: 'PATCH', minimo: 'dono', sucesso: 200, dados: { observacao: 'Atualizado na matriz' } },
        {
          caminho: `/api/organizacoes/${DEMO_IDS.organizacaoColegioX}/contatos`,
          metodo: 'POST',
          minimo: 'dono',
          sucesso: 201,
          dados: { nome: 'Contato Matriz', telefone: '(21) 98888-9100' },
        },
        { caminho: '/api/fila/demo-marcacao', metodo: 'GET', minimo: 'rahz', sucesso: 200 },
        { caminho: '/api/fila/demo-marcacao', metodo: 'POST', minimo: 'rahz', sucesso: 200, dados: {
          espacoId: DEMO_IDS.espacoA, itens: [{ id: crypto.randomUUID(), criadoEm: '2026-11-20T12:00:00.000Z',
            dados: { itemCodigo: 'demo-01', marcadoEm: '2026-11-20T12:00:00.000Z' } }],
        } },
        { caminho: '/api/admin/agendador/disparar', metodo: 'POST', minimo: 'rahz', sucesso: 200, dados: {} },
        { caminho: '/api/admin/operacao/erro-teste', metodo: 'POST', minimo: 'rahz', sucesso: 500 },
        { caminho: '/api/admin/operacao/erro-agendador-teste', metodo: 'POST', minimo: 'rahz', sucesso: 200 },
        { caminho: '/api/teste/papeis', metodo: 'GET', minimo: 'equipe', sucesso: 200 },
        { caminho: '/api/teste/papeis/dono', metodo: 'GET', minimo: 'dono', sucesso: 200 },
        { caminho: '/api/nucleo/dicionario/cliente', metodo: 'PATCH', minimo: 'dono', sucesso: 200, dados: { restaurar: true } },
        { caminho: '/api/grupos', metodo: 'GET', minimo: 'equipe', sucesso: 200 },
        { caminho: '/api/grupos', metodo: 'POST', minimo: 'dono', sucesso: 201, dados: {
          localId: DEMO_IDS.localA, nome: 'Grupo Matriz', diasSemana: [1, 3], horaInicio: '18:00', duracaoMin: 60,
        } },
        { caminho: `/api/grupos/${DEMO_IDS.grupoA}`, metodo: 'PATCH', minimo: 'dono', sucesso: 200, dados: { capacidade: 25 } },
        { caminho: '/api/ofertas', metodo: 'GET', minimo: 'dono', sucesso: 200 },
        { caminho: `/api/ofertas/${DEMO_IDS.ofertaMensalSedeA}`, metodo: 'GET', minimo: 'dono', sucesso: 200 },
        { caminho: '/api/ofertas', metodo: 'POST', minimo: 'dono', sucesso: 201, dados: {
          nome: 'Plano Matriz', tipo: 'recorrente', periodicidade: 'mensal', valorCentavos: 18000,
        } },
        { caminho: `/api/ofertas/${DEMO_IDS.ofertaMensalSedeA}`, metodo: 'PATCH', minimo: 'dono', sucesso: 200, dados: { nome: 'Mensal Sede' } },
        { caminho: '/api/descontos', metodo: 'GET', minimo: 'dono', sucesso: 200 },
        { caminho: '/api/descontos', metodo: 'POST', minimo: 'dono', sucesso: 201, dados: {
          nome: 'Bolsa Matriz', tipo: 'percentual', valor: 5000, motivo: 'bolsa',
        } },
        { caminho: `/api/descontos/${DEMO_IDS.descontoIrmaoA}`, metodo: 'PATCH', minimo: 'dono', sucesso: 200, dados: { ativo: true } },
      ]
      const permitidos: Record<string, string[]> = { equipe: ['equipe'], dono: ['equipe', 'dono'], rahz: ['equipe', 'dono', 'rahz'] }
      for (const [papel, email] of [['equipe', DEMO_EMAILS.equipeA], ['dono', DEMO_EMAILS.donoA], ['rahz', DEMO_EMAILS.membroAmbos]]) {
        const cookie = `${await ctx.autenticar(email!)}; espaco_ativo=${DEMO_IDS.espacoA}`
        for (const rota of cenarios) {
          const opcoes = { method: rota.metodo, headers: { Cookie: cookie, 'Content-Type': 'application/json' },
            body: rota.dados ? JSON.stringify(rota.dados) : undefined }
          const resposta = await ctx.appTeste.request(`http://localhost${rota.caminho}`, opcoes, ctx.env)
          expect(resposta.status, `${papel}: ${rota.metodo} ${rota.caminho}`).toBe(permitidos[papel!]!.includes(rota.minimo) ? rota.sucesso : 403)
          const semSessao = await ctx.appTeste.request(rota.caminho, { ...opcoes, headers: { 'Content-Type': 'application/json' } }, ctx.env)
          expect(semSessao.status).toBe(401)
        }
      }
    } finally {
      erroConsole.mockRestore()
      await ctx.banco.fechar()
    }
  })

  it('usa o novo vínculo ao selecionar espaço e ignora papel forjado no payload', async () => {
    const ctx = await criarAmbienteApiComBanco()
    try {
      await ctx.banco.pglite.query(`update public.membros set papel = case when espaco_id = $1::uuid then 'dono' else 'equipe' end where usuario_id = $2::uuid`, [DEMO_IDS.espacoA, DEMO_IDS.membroAmbos])
      const cookie = await ctx.autenticar(DEMO_EMAILS.membroAmbos)
      for (const [espacoId, papel, status] of [[DEMO_IDS.espacoA, 'dono', 200], [DEMO_IDS.espacoB, 'equipe', 403]] as const) {
        const selecao = await ctx.appTeste.request('/api/espacos/ativo', { method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ espacoId, papel: 'rahz' }) }, ctx.env)
        expect((await selecao.json()).espaco.papel).toBe(papel)
        const ativo = `${cookie}; espaco_ativo=${espacoId}`
        expect((await ctx.appTeste.request('/api/teste/papeis/dono', { headers: { Cookie: ativo } }, ctx.env)).status).toBe(status)
        for (const AMBIENTE of ['producao', 'desenvolvimento', undefined]) {
          expect((await ctx.appTeste.request('/api/teste/papeis/dono', { headers: { Cookie: ativo } }, { ...ctx.env, AMBIENTE })).status).toBe(404)
        }
      }
      await ctx.banco.pglite.query('delete from public.membros where usuario_id = $1::uuid and espaco_id = $2::uuid', [DEMO_IDS.membroAmbos, DEMO_IDS.espacoA])
      expect((await ctx.appTeste.request('/api/teste/papeis/dono', { headers: { Cookie: `${cookie}; espaco_ativo=${DEMO_IDS.espacoA}` } }, ctx.env)).status).toBe(403)
      await ctx.banco.pglite.query('delete from public.membros where usuario_id = $1::uuid', [DEMO_IDS.membroAmbos])
      // Ainda operador da Rahz sem vínculos em membros: mantém sessão, mas recebe 403 em rota de espaço.
      expect((await ctx.appTeste.request('/api/teste/papeis/dono', { headers: { Cookie: `${cookie}; espaco_ativo=${DEMO_IDS.espacoB}` } }, ctx.env)).status).toBe(403)
      await ctx.banco.pglite.query('delete from privado.operadores_rahz where usuario_id = $1::uuid', [DEMO_IDS.membroAmbos])
      expect((await ctx.appTeste.request('/api/teste/papeis/dono', { headers: { Cookie: `${cookie}; espaco_ativo=${DEMO_IDS.espacoB}` } }, ctx.env)).status).toBe(401)
    } finally { await ctx.banco.fechar() }
  })
})

describe('API pública de saúde', () => {
  it('responde sem sessão com ok e o commit da versão sem chamar o banco', async () => {
    const consultarHoraBanco = vi.fn()
    const appTeste = criarApp({ consultarHoraBanco })
    const resposta = await appTeste.request('/api/saude', {}, {
      LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    })
    expect(resposta.status).toBe(200)
    expect(await resposta.json()).toEqual({
      ok: true,
      versao: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    })
    expect(resposta.headers.get('cache-control')).toBe('no-store')
    expect(consultarHoraBanco).not.toHaveBeenCalled()
  })

  it('devolve 200 com banco ok e a hora ISO em /api/saude/banco', async () => {
    const consultarHoraBanco = vi.fn().mockResolvedValue('2026-11-20T18:00:00.000Z')
    const appTeste = criarApp({ consultarHoraBanco })
    const resposta = await appTeste.request('/api/saude/banco', {}, {
      AMBIENTE: 'teste',
      LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    })

    expect(resposta.status).toBe(200)
    expect(resposta.headers.get('cache-control')).toBe('no-store')
    expect(await resposta.json()).toEqual({
      banco: 'ok',
      hora: '2026-11-20T18:00:00.000Z',
    })
    expect(consultarHoraBanco).toHaveBeenCalledTimes(1)
  })

  it('devolve 503 sem detalhe técnico e registra só rota e código quando o banco falha', async () => {
    const erroSensivel = Object.assign(
      new Error('password authentication failed for user segredo em host-privado.neon.tech'),
      { code: '28P01' },
    )
    const appTeste = criarApp({
      consultarHoraBanco: vi.fn().mockRejectedValue(erroSensivel),
    })
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const resposta = await appTeste.request('/api/saude/banco', {}, {
        AMBIENTE: 'teste',
        LIMITE_SAUDE: { limit: async () => ({ success: true }) },
      })

      expect(resposta.status).toBe(503)
      expect(resposta.headers.get('cache-control')).toBe('no-store')
      expect(await resposta.json()).toEqual({
        error: { code: 'BANCO_INDISPONIVEL', message: 'Banco indisponível no momento.' },
      })
      expect(erroConsole).toHaveBeenCalledTimes(1)
      const linhaLog = String(erroConsole.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(linhaLog)).toEqual({ rota: '/api/saude/banco', codigo: '28P01' })
      expect(linhaLog).not.toContain('host-privado')
      expect(linhaLog).not.toContain('segredo')
    } finally {
      erroConsole.mockRestore()
    }
  })

  it('devolve 503 em /api/saude/banco quando não há conexão configurada', async () => {
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const resposta = await app.request('/api/saude/banco', {}, {
        AMBIENTE: 'desenvolvimento',
        LIMITE_SAUDE: { limit: async () => ({ success: true }) },
      })
      expect(resposta.status).toBe(503)
      expect(await resposta.json()).toEqual({
        error: { code: 'BANCO_INDISPONIVEL', message: 'Banco indisponível no momento.' },
      })
      expect(JSON.parse(String(erroConsole.mock.calls[0]?.[0] ?? ''))).toEqual({
        rota: '/api/saude/banco',
        codigo: 'CONEXAO_AUSENTE',
      })
    } finally {
      erroConsole.mockRestore()
    }
  })

  it('esconde /api/saude/banco (404) em produção, sem AMBIENTE e em qualquer outro valor, sem tocar o banco', async () => {
    for (const ambiente of ['producao', undefined, '', 'qualquer-outro']) {
      const consultarHoraBanco = vi.fn()
      const appTeste = criarApp({ consultarHoraBanco })
      const resposta = await appTeste.request('/api/saude/banco', {}, {
        AMBIENTE: ambiente,
        LIMITE_SAUDE: { limit: async () => ({ success: true }) },
      })
      expect(resposta.status).toBe(404)
      expect(resposta.headers.get('cache-control')).toBe('no-store')
      expect(await resposta.json()).toEqual({
        error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' },
      })
      expect(consultarHoraBanco).not.toHaveBeenCalled()
    }
  })

  it('herda a limitação de chamadas em /api/saude/banco antes de consultar o banco', async () => {
    const consultarHoraBanco = vi.fn()
    const appTeste = criarApp({ consultarHoraBanco })
    const resposta = await appTeste.request('/api/saude/banco', {}, {
      LIMITE_SAUDE: { limit: async () => ({ success: false }) },
    })

    expect(resposta.status).toBe(429)
    expect(resposta.headers.get('retry-after')).toBe('60')
    expect(resposta.headers.get('cache-control')).toBe('no-store')
    expect(consultarHoraBanco).not.toHaveBeenCalled()
  })

  it('não trata uma API inexistente como página da SPA e exige sessão (401)', async () => {
    const resposta = await app.request('/api/inexistente')
    expect(resposta.status).toBe(401)
    expect(resposta.headers.get('cache-control')).toBe('no-store')
    expect(await resposta.json()).toEqual({
      error: { code: 'UNAUTHENTICATED', message: 'Sessão necessária para continuar.' },
    })
  })
})

describe('Espaço ativo e contexto do servidor (FUN.5)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('membro de 1 espaço recebe o espaço escolhido automaticamente, cookie espaco_ativo e só membros sem e-mail', async () => {
    const ctx = await criarAmbienteApiComBanco()
    banco = ctx.banco
    const cookieSessao = await ctx.autenticar(DEMO_EMAILS.donoA)

    const resposta = await ctx.appTeste.request(
      'http://localhost/api/espacos/ativo',
      { headers: { Cookie: cookieSessao } },
      ctx.env,
    )

    expect(resposta.status).toBe(200)
    expect(resposta.headers.get('cache-control')).toBe('no-store')
    const setCookies = extrairSetCookies(resposta.headers)
    expect(setCookies.some((c) => c.startsWith(`espaco_ativo=${DEMO_IDS.espacoA};`) && c.includes('HttpOnly') && c.includes('SameSite=Lax'))).toBe(true)

    const corpo = (await resposta.json()) as {
      espaco: { id: string; nome: string; papel: string }
      membros: Array<Record<string, unknown>>
    }
    expect(corpo.espaco).toEqual({
      id: DEMO_IDS.espacoA,
      nome: 'Judô Exemplo',
      papel: 'dono',
      pacoteId: 'artes-marciais',
      pacoteVersao: '1.0.0',
      blocosLigados: BLOCOS,
      dicionario: {},
      camposExtrasPessoa: [
        { chave: 'registro_federacao', rotulo: 'Registro na federação', tipo: 'texto', maximo: 30 },
      ],
    })
    expect(corpo.membros).toEqual([
      { nome: 'Mestre Exemplo', papel: 'dono' },
      { nome: 'Operador Rahz', papel: 'rahz' },
      { nome: 'Rodolfo', papel: 'equipe' },
    ])
    for (const membro of corpo.membros) {
      expect(membro).not.toHaveProperty('email')
    }
  })

  it('membro de 2 espaços lista só os seus em /api/espacos, escolhe B e vê só dados de B via RLS', async () => {
    const ctx = await criarAmbienteApiComBanco()
    banco = ctx.banco
    const cookieSessao = await ctx.autenticar(DEMO_EMAILS.membroAmbos)

    // Sem cookie de espaço ativo, GET /api/espacos/ativo devolve 409 ESPACO_NAO_SELECIONADO.
    const semEspaco = await ctx.appTeste.request(
      'http://localhost/api/espacos/ativo',
      { headers: { Cookie: cookieSessao } },
      ctx.env,
    )
    expect(semEspaco.status).toBe(409)
    expect(await semEspaco.json()).toEqual({
      error: { code: 'ESPACO_NAO_SELECIONADO', message: 'Selecione um espaço para continuar.' },
    })

    // GET /api/espacos lista os dois espaços do usuário.
    const lista = await ctx.appTeste.request(
      'http://localhost/api/espacos',
      { headers: { Cookie: cookieSessao } },
      ctx.env,
    )
    expect(lista.status).toBe(200)
    expect(await lista.json()).toEqual({
      espacos: [
        { id: DEMO_IDS.espacoA, nome: 'Judô Exemplo', papel: 'rahz' },
        { id: DEMO_IDS.espacoB, nome: 'Judô Filial Demo', papel: 'rahz' },
      ],
    })

    // Seleciona A, depois troca para B via POST /api/espacos/ativo.
    const escolheA = await ctx.appTeste.request(
      'http://localhost/api/espacos/ativo',
      {
        method: 'POST',
        headers: { Cookie: cookieSessao, 'Content-Type': 'application/json' },
        body: JSON.stringify({ espacoId: DEMO_IDS.espacoA }),
      },
      ctx.env,
    )
    expect(escolheA.status).toBe(200)

    const escolheB = await ctx.appTeste.request(
      'http://localhost/api/espacos/ativo',
      {
        method: 'POST',
        headers: { Cookie: cookieSessao, 'Content-Type': 'application/json' },
        body: JSON.stringify({ espacoId: DEMO_IDS.espacoB }),
      },
      ctx.env,
    )
    expect(escolheB.status).toBe(200)
    const cookieB = extrairParesCookie(escolheB.headers)
    expect(cookieB).toBe(`espaco_ativo=${DEMO_IDS.espacoB}`)

    // Com cookie B, GET /api/espacos/ativo devolve só espaço B e membros de B.
    const ativoB = await ctx.appTeste.request(
      'http://localhost/api/espacos/ativo',
      { headers: { Cookie: `${cookieSessao}; ${cookieB}` } },
      ctx.env,
    )
    expect(ativoB.status).toBe(200)
    expect(await ativoB.json()).toEqual({
      espaco: {
        id: DEMO_IDS.espacoB,
        nome: 'Judô Filial Demo',
        papel: 'rahz',
        pacoteId: 'artes-marciais',
        pacoteVersao: '1.0.0',
        blocosLigados: BLOCOS,
        dicionario: {},
        camposExtrasPessoa: [
          { chave: 'registro_federacao', rotulo: 'Registro na federação', tipo: 'texto', maximo: 30 },
        ],
      },
      demoBlocos: true,
      membros: [
        { nome: 'Mestre Filial', papel: 'dono' },
        { nome: 'Operador Rahz', papel: 'rahz' },
      ],
    })
  })

  it('recusa com 403 e apaga cookie quando espaco_ativo é alheio ou malformado', async () => {
    const ctx = await criarAmbienteApiComBanco()
    banco = ctx.banco
    const cookieSessao = await ctx.autenticar(DEMO_EMAILS.donoA)

    for (const valorCookie of [DEMO_IDS.espacoB, 'lixo-nao-uuid']) {
      const resposta = await ctx.appTeste.request(
        'http://localhost/api/espacos/ativo',
        { headers: { Cookie: `${cookieSessao}; espaco_ativo=${valorCookie}` } },
        ctx.env,
      )
      expect(resposta.status).toBe(403)
      expect(await resposta.json()).toEqual({
        error: { code: 'FORBIDDEN', message: 'Acesso negado ao espaço selecionado.' },
      })
      const cookies = extrairSetCookies(resposta.headers)
      expect(cookies.some((c) => c.startsWith('espaco_ativo=; Max-Age=0;'))).toBe(true)
    }

    // POST /api/espacos/ativo para espaço alheio também devolve 403 e limpa o cookie.
    const postAlheio = await ctx.appTeste.request(
      'http://localhost/api/espacos/ativo',
      {
        method: 'POST',
        headers: { Cookie: cookieSessao, 'Content-Type': 'application/json' },
        body: JSON.stringify({ espacoId: DEMO_IDS.espacoB }),
      },
      ctx.env,
    )
    expect(postAlheio.status).toBe(403)
    expect(extrairSetCookies(postAlheio.headers).some((c) => c.startsWith('espaco_ativo=; Max-Age=0;'))).toBe(true)
  })

  it('exige espaço ativo por padrão em qualquer rota autenticada fora da lista explícita', async () => {
    const ctx = await criarAmbienteApiComBanco()
    banco = ctx.banco
    const handler = vi.fn((c) => c.json({ contexto: c.get('contexto') }))
    ctx.appTeste.get('/api/recurso-qualquer', handler)

    const cookieSessao = await ctx.autenticar(DEMO_EMAILS.membroAmbos)

    // Sem espaço ativo -> 409 e handler não executa.
    const semEspaco = await ctx.appTeste.request(
      'http://localhost/api/recurso-qualquer',
      { headers: { Cookie: cookieSessao } },
      ctx.env,
    )
    expect(semEspaco.status).toBe(409)
    expect(handler).not.toHaveBeenCalled()

    // Com cookie malformado -> 403 e handler não executa.
    const malformado = await ctx.appTeste.request(
      'http://localhost/api/recurso-qualquer',
      { headers: { Cookie: `${cookieSessao}; espaco_ativo=invalido` } },
      ctx.env,
    )
    expect(malformado.status).toBe(403)
    expect(handler).not.toHaveBeenCalled()

    // NUC.2: contexto válido não autoriza rota sem classificação explícita.
    const valido = await ctx.appTeste.request(
      'http://localhost/api/recurso-qualquer',
      { headers: { Cookie: `${cookieSessao}; espaco_ativo=${DEMO_IDS.espacoB}` } },
      ctx.env,
    )
    expect(valido.status).toBe(403)
    expect(handler).not.toHaveBeenCalled()
    expect(await valido.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'Rota sem autorização declarada.' } })
  })

  it('POST /api/auth/sair também apaga o cookie espaco_ativo', async () => {
    const ctx = await criarAmbienteApiComBanco()
    banco = ctx.banco
    const cookieSessao = await ctx.autenticar(DEMO_EMAILS.donoA)

    const sair = await ctx.appTeste.request(
      'http://localhost/api/auth/sair',
      {
        method: 'POST',
        headers: { Cookie: `${cookieSessao}; espaco_ativo=${DEMO_IDS.espacoA}` },
      },
      ctx.env,
    )
    expect(sair.status).toBe(200)
    expect(extrairSetCookies(sair.headers).some((c) => c.startsWith('espaco_ativo=; Max-Age=0;'))).toBe(true)
  })
})

describe('API de pessoas (FUN.6)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('cria, consulta por ID, busca por telefone normalizado, atualiza e ignora espacoId vindo no corpo', async () => {
    const ctx = await criarAmbienteApiComBanco()
    banco = ctx.banco
    const cookieSessao = await ctx.autenticar(DEMO_EMAILS.donoA)
    const cookieA = `${cookieSessao}; espaco_ativo=${DEMO_IDS.espacoA}`

    // Cria pessoa tentando passar espacoId de B no corpo: servidor ignora e grava no espaço ativo A.
    const criarResp = await ctx.appTeste.request(
      'http://localhost/api/pessoas',
      {
        method: 'POST',
        headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          espacoId: DEMO_IDS.espacoB,
          nome: 'Patrícia Mendonça',
          email: '  Patricia.Mendonca@Exemplo.Invalid ',
          telefone: '(21) 96666-7777',
          organizacaoId: DEMO_IDS.organizacaoA,
        }),
      },
      ctx.env,
    )
    expect(criarResp.status).toBe(201)
    const criada = (await criarResp.json()) as {
      pessoa: { id: string; espacoId: string; email: string | null; telefone: string | null; organizacaoId: string | null }
    }
    expect(criada.pessoa.espacoId).toBe(DEMO_IDS.espacoA)
    expect(criada.pessoa.email).toBe('patricia.mendonca@exemplo.invalid')
    expect(criada.pessoa.telefone).toBe('+5521966667777')
    expect(criada.pessoa.organizacaoId).toBe(DEMO_IDS.organizacaoA)

    // GET /api/pessoas?telefone=... encontra duas pessoas que compartilham telefone no seed de A.
    const buscaCompartilhada = await ctx.appTeste.request(
      'http://localhost/api/pessoas?telefone=' + encodeURIComponent('(21) 99999-0001'),
      { headers: { Cookie: cookieA } },
      ctx.env,
    )
    expect(buscaCompartilhada.status).toBe(200)
    const resultadoBusca = (await buscaCompartilhada.json()) as { pessoas: Array<{ id: string }> }
    expect(resultadoBusca.pessoas).toHaveLength(2)
    expect(resultadoBusca.pessoas.map((p) => p.id).sort()).toEqual([DEMO_IDS.pessoaA1, DEMO_IDS.pessoaA2].sort())

    // GET /api/pessoas/:id para pessoa do espaço B devolve 404.
    const pessoaOutroEspaco = await ctx.appTeste.request(
      `http://localhost/api/pessoas/${DEMO_IDS.pessoaB1}`,
      { headers: { Cookie: cookieA } },
      ctx.env,
    )
    expect(pessoaOutroEspaco.status).toBe(404)

    // PATCH /api/pessoas/:id atualiza origem no espaço ativo.
    const patchResp = await ctx.appTeste.request(
      `http://localhost/api/pessoas/${criada.pessoa.id}`,
      {
        method: 'PATCH',
        headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ origem: 'whatsapp' }),
      },
      ctx.env,
    )
    expect(patchResp.status).toBe(200)
    const atualizada = (await patchResp.json()) as { pessoa: { origem: string | null } }
    expect(atualizada.pessoa.origem).toBe('whatsapp')
  })

  it('recusa telefone ou e-mail inválido com 400 e organização de outro espaço com 404', async () => {
    const ctx = await criarAmbienteApiComBanco()
    banco = ctx.banco
    const cookieSessao = await ctx.autenticar(DEMO_EMAILS.donoA)
    const cookieA = `${cookieSessao}; espaco_ativo=${DEMO_IDS.espacoA}`

    const telInvalido = await ctx.appTeste.request(
      'http://localhost/api/pessoas',
      {
        method: 'POST',
        headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Teste', telefone: '123' }),
      },
      ctx.env,
    )
    expect(telInvalido.status).toBe(400)

    const emailInvalido = await ctx.appTeste.request(
      'http://localhost/api/pessoas',
      {
        method: 'POST',
        headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Teste', email: 'sem-arroba' }),
      },
      ctx.env,
    )
    expect(emailInvalido.status).toBe(400)

    const orgOutroEspaco = await ctx.appTeste.request(
      'http://localhost/api/pessoas',
      {
        method: 'POST',
        headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Teste', telefone: '(21) 98888-9001', organizacaoId: DEMO_IDS.organizacaoB }),
      },
      ctx.env,
    )
    expect(orgOutroEspaco.status).toBe(404)

    // PES.1 via HTTP: criança sem telefone com responsável (201), sem responsável (400 com mensagem exata),
    // edição removendo contato (400) e edição de veioDe/dataNascimento em criança sem contato (200).
    const semContatoHttp = await ctx.appTeste.request(
      'http://localhost/api/pessoas',
      {
        method: 'POST',
        headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: 'Criança Sem Responsável' }),
      },
      ctx.env,
    )
    expect(semContatoHttp.status).toBe(400)
    expect(await semContatoHttp.json()).toMatchObject({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Informe um telefone ou um responsável com telefone',
      },
    })

    const criancaHttp = await ctx.appTeste.request(
      'http://localhost/api/pessoas',
      {
        method: 'POST',
        headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: 'Bia Exemplo',
          dataNascimento: '2018-11-20',
          veioDe: 'Academia Norte',
          responsaveis: [{ pessoaId: DEMO_IDS.pessoaA1, tipo: 'pai', contatoPrincipal: true }],
        }),
      },
      ctx.env,
    )
    expect(criancaHttp.status).toBe(201)
    const corpoCrianca = (await criancaHttp.json()) as {
      pessoa: { id: string; telefone: string | null; email: string | null; dataNascimento: string | null; veioDe: string | null }
    }
    expect(corpoCrianca.pessoa).toMatchObject({
      telefone: null,
      email: null,
      dataNascimento: '2018-11-20',
      veioDe: 'Academia Norte',
    })

    const patchOutrosCampos = await ctx.appTeste.request(
      `http://localhost/api/pessoas/${corpoCrianca.pessoa.id}`,
      {
        method: 'PATCH',
        headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ veioDe: '' }),
      },
      ctx.env,
    )
    expect(patchOutrosCampos.status).toBe(200)
    expect(await patchOutrosCampos.json()).toMatchObject({
      pessoa: { veioDe: null },
    })

    const patchRemoveContato = await ctx.appTeste.request(
      `http://localhost/api/pessoas/${DEMO_IDS.pessoaA2}`,
      {
        method: 'PATCH',
        headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
        body: JSON.stringify({ telefone: null }),
      },
      ctx.env,
    )
    expect(patchRemoveContato.status).toBe(400)
    expect(await patchRemoveContato.json()).toMatchObject({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Informe um telefone ou um responsável com telefone',
      },
    })
  })

  it('nunca registra nome, e-mail ou telefone no log de erro de /api/pessoas', async () => {
    const ctx = await criarAmbienteApiComBanco({
      executarTransacao: async () => {
        throw Object.assign(new Error('Falha simulada com dado sensível'), { code: '57P01' })
      },
    })
    banco = ctx.banco
    const cookieSessao = await ctx.autenticar(DEMO_EMAILS.donoA)
    const cookieA = `${cookieSessao}; espaco_ativo=${DEMO_IDS.espacoA}`

    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const resposta = await ctx.appTeste.request(
        'http://localhost/api/pessoas',
        {
          method: 'POST',
          headers: { Cookie: cookieA, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nome: 'Nome Pessoal Sigiloso',
            email: 'sigiloso@exemplo.invalid',
            telefone: '(21) 98765-4321',
            dataNascimento: '2018-11-20',
            veioDe: 'Academia Concorrente Sigilosa',
          }),
        },
        ctx.env,
      )
      expect(resposta.status).toBe(500)
      expect(erroConsole).toHaveBeenCalledTimes(1)
      const linhaLog = String(erroConsole.mock.calls[0]?.[0] ?? '')
      expect(JSON.parse(linhaLog)).toEqual({
        rota: '/api/pessoas',
        codigo: '57P01',
        espacoId: DEMO_IDS.espacoA,
        usuarioId: DEMO_IDS.donoA,
      })
      expect(linhaLog).not.toContain('Nome Pessoal Sigiloso')
      expect(linhaLog).not.toContain('sigiloso@exemplo.invalid')
      expect(linhaLog).not.toContain('98765')
      expect(linhaLog).not.toContain('2018-11-20')
      expect(linhaLog).not.toContain('Academia Concorrente Sigilosa')
    } finally {
      erroConsole.mockRestore()
    }
  })
})

describe('Disparo manual do agendador (FUN.8)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('exige sessão (401), responde 404 fora de desenvolvimento/teste, exige papel rahz (403) e dispara com idempotência para rahz', async () => {
    const horaSimulada = new Date('2026-11-20T13:00:00.000Z') // 10:00 em America/Sao_Paulo
    const ctx = await criarAmbienteApiComBanco({ agora: () => horaSimulada })
    banco = ctx.banco

    // Sem sessão -> 401.
    const semSessao = await ctx.appTeste.request(
      'http://localhost/api/admin/agendador/disparar',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
      ctx.env,
    )
    expect(semSessao.status).toBe(401)

    // Papel dono e papel equipe -> 403 FORBIDDEN.
    const cookieDono = `${await ctx.autenticar(DEMO_EMAILS.donoA)}; espaco_ativo=${DEMO_IDS.espacoA}`
    const respDono = await ctx.appTeste.request(
      'http://localhost/api/admin/agendador/disparar',
      { method: 'POST', headers: { Cookie: cookieDono, 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
      ctx.env,
    )
    expect(respDono.status).toBe(403)

    const cookieEquipe = `${await ctx.autenticar(DEMO_EMAILS.equipeA)}; espaco_ativo=${DEMO_IDS.espacoA}`
    const respEquipe = await ctx.appTeste.request(
      'http://localhost/api/admin/agendador/disparar',
      { method: 'POST', headers: { Cookie: cookieEquipe, 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
      ctx.env,
    )
    expect(respEquipe.status).toBe(403)

    // Papel rahz com AMBIENTE diferente de desenvolvimento/teste ou ausente -> 404 NOT_FOUND mesmo autenticado.
    const cookieRahz = `${await ctx.autenticar(DEMO_EMAILS.membroAmbos)}; espaco_ativo=${DEMO_IDS.espacoA}`
    const cookieRahzProd = `${await ctx.autenticar(DEMO_EMAILS.membroAmbos, {
      env: { ...ctx.env, AMBIENTE: 'producao' },
      origem: 'https://app.example',
      ip: '198.51.100.10',
    })}; espaco_ativo=${DEMO_IDS.espacoA}`

    for (const ambienteProibido of ['producao', 'staging', '', undefined]) {
      const envRestrito: Bindings = { ...ctx.env, AMBIENTE: ambienteProibido }
      const resp404 = await ctx.appTeste.request(
        'https://app.example/api/admin/agendador/disparar',
        { method: 'POST', headers: { Cookie: cookieRahzProd, 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
        envRestrito,
      )
      expect(resp404.status).toBe(404)
    }

    // Papel rahz em desenvolvimento -> 200 e cria 4 tarefas horárias (nucleo.batimento + dinheiro.sincronizar_assinaturas_vinculos nos espaços A e B).
    const respDev = await ctx.appTeste.request(
      'http://localhost/api/admin/agendador/disparar',
      {
        method: 'POST',
        headers: { Cookie: cookieRahz, 'Content-Type': 'application/json' },
        body: JSON.stringify({ gatilho: 'hora' }),
      },
      { ...ctx.env, AMBIENTE: 'desenvolvimento' },
    )
    expect(respDev.status).toBe(200)
    expect(await respDev.json()).toEqual({
      resultado: {
        gatilho: 'hora',
        espacosAvaliados: 2,
        espacosComErro: 0,
        tarefasCriadas: 4,
        tarefasProcessadas: 4,
        feitas: 4,
        falharam: 0,
        desistiram: 0,
        avisosLimpos: 0,
      },
    })

    // Segundo disparo na mesma hora em teste -> 200 sem criar novas tarefas (idempotência).
    const respTesteRepetido = await ctx.appTeste.request(
      'http://localhost/api/admin/agendador/disparar',
      {
        method: 'POST',
        headers: { Cookie: cookieRahz, 'Content-Type': 'application/json' },
        body: JSON.stringify({ gatilho: 'hora' }),
      },
      { ...ctx.env, AMBIENTE: 'teste' },
    )
    expect(respTesteRepetido.status).toBe(200)
    expect(await respTesteRepetido.json()).toEqual({
      resultado: {
        gatilho: 'hora',
        espacosAvaliados: 2,
        espacosComErro: 0,
        tarefasCriadas: 0,
        tarefasProcessadas: 0,
        feitas: 0,
        falharam: 0,
        desistiram: 0,
        avisosLimpos: 0,
      },
    })
  })
})

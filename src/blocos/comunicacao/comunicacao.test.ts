import { eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import type { ModeloMensagemDto } from '../../lib/comunicacao.ts'
import type { LinkAceiteGeradoDto } from '../../lib/documentos.ts'
import { MODELOS_MENSAGEM_ARTES_MARCIAIS } from '../../pacotes/artes-marciais/mensagens.ts'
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
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { gerarLinkAceite } from '../documentos/index.ts'
import { eventos, gerarId } from '../nucleo/index.ts'
import {
  listarModelosMensagem,
  modelosMensagem,
  obterTextoModeloNoBanco,
  restaurarModeloMensagem,
  salvarModeloMensagem,
  TIPO_EVENTO_MODELO_ATUALIZADO,
  TIPO_EVENTO_MODELO_RESTAURADO,
} from './index.ts'

const SEGREDO_TESTE = 'x'.repeat(40)
const obterAgoraSeguro = () => new Date(Date.now() - 60_000)

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }

function criarExecutor(banco: BancoTeste) {
  return <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function criarExecutorLeitura(banco: BancoTeste) {
  return <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoLeituraNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

async function prepararAppHttp(banco: BancoTeste) {
  const codigosEnviados: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: 're_teste',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
  }

  const app = criarApp({
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    agora: obterAgoraSeguro,
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const match = corpo.text?.match(/\b(\d{6})\b/)
      if (corpo.to?.[0] && match?.[1]) {
        codigosEnviados.push({ email: corpo.to[0], codigo: match[1] })
      }
      return new Response(JSON.stringify({ id: 'email_com1' }), { status: 200 })
    },
    agendarSegundoPlano: (promessa) => {
      tarefas.push(promessa)
    },
  })

  async function autenticar(email: string, espacoId: string): Promise<string> {
    await app.request(
      'http://localhost/api/auth/pedir-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.51' },
        body: JSON.stringify({ email }),
      },
      env,
    )
    await Promise.all(tarefas.splice(0))
    const enviado = codigosEnviados.at(-1)
    if (!enviado || enviado.email !== email) throw new Error(`Código não enviado para ${email}`)

    const verificacao = await app.request(
      'http://localhost/api/auth/verificar-codigo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.51' },
        body: JSON.stringify({ email, codigo: enviado.codigo }),
      },
      env,
    )
    const getSetCookie = (verificacao.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
    const cookies = typeof getSetCookie === 'function' ? getSetCookie.call(verificacao.headers) : []
    const cookieSessao = cookies.map((c) => c.split(';')[0]).join('; ')

    const sel = await app.request(
      'http://localhost/api/espacos/ativo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookieSessao },
        body: JSON.stringify({ espacoId }),
      },
      env,
    )
    const cookiesEspaco = typeof getSetCookie === 'function' ? getSetCookie.call(sel.headers) : []
    return [cookieSessao, ...cookiesEspaco.map((c) => c.split(';')[0])].filter(Boolean).join('; ')
  }

  return { app, env, autenticar }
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

describe('modelos de mensagem (COM.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    await banco?.fechar()
    banco = undefined
  })

  it('CA1, CA2, CA3 e CA4: lista modelos do pacote, edita com prévia, recusa {{cpf}}, guarda só alterados e restaura padrão', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: obterAgoraSeguro() })
    const executar = criarExecutor(banco)
    const executarLeitura = criarExecutorLeitura(banco)

    // CA1: lista todos os modelos do pacote, cada um com texto e prévia preenchida.
    const listaInicial = await listarModelosMensagem(executarLeitura, DONO_A)
    expect(listaInicial.ok).toBe(true)
    if (!listaInicial.ok) return
    expect(listaInicial.dados.map((m) => m.chave)).toEqual(
      MODELOS_MENSAGEM_ARTES_MARCIAIS.map((m) => m.chave),
    )

    const lembreteAntes = listaInicial.dados.find((m) => m.chave === 'lembrete_antes')!
    expect(lembreteAntes.personalizado).toBe(false)
    expect(lembreteAntes.atualizadoEm).toBeNull()
    expect(lembreteAntes.previa).toContain('Carla')
    expect(lembreteAntes.previa).toContain('Ana')
    expect(lembreteAntes.previa).toContain('R$ 150,00')
    expect(lembreteAntes.previa).toContain('10/12')

    // O seed personalizou lembrete_depois e manteve os demais só no pacote (1 linha no banco em A).
    const linhasAntes = await banco.db
      .select()
      .from(modelosMensagem)
      .where(eq(modelosMensagem.espacoId, DEMO_IDS.espacoA))
    expect(linhasAntes.map((l) => l.chave)).toEqual(['lembrete_depois'])

    // CA2: editar lembrete_antes produz a prévia exata e grava somente a linha alterada.
    const editado = await salvarModeloMensagem(executar, DONO_A, 'lembrete_antes', {
      texto: 'Oi, {{responsavel}}! A mensalidade de {{aluno}} vence dia {{vencimento}}.',
    })
    expect(editado.ok).toBe(true)
    if (!editado.ok) return
    expect(editado.dados.personalizado).toBe(true)
    expect(editado.dados.previa).toBe('Oi, Carla! A mensalidade de Ana vence dia 10/12.')
    expect(editado.dados.atualizadoEm).toBeTruthy()

    // Evento gravado na mesma transação leva só a chave, nunca o texto do dono.
    const eventosAtualizados = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.tipo, TIPO_EVENTO_MODELO_ATUALIZADO))
    expect(eventosAtualizados).toHaveLength(1)
    expect(eventosAtualizados[0]?.dados).toEqual({ chave: 'lembrete_antes' })
    expect(JSON.stringify(eventosAtualizados[0]?.dados)).not.toContain('mensalidade')

    // CA3: recusa variável desconhecida {{cpf}} com a mensagem exata.
    const erroCpf = await salvarModeloMensagem(executar, DONO_A, 'lembrete_antes', {
      texto: 'Oi, {{responsavel}}! Informe o {{cpf}}.',
    })
    expect(erroCpf).toEqual({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Variável desconhecida: cpf',
      details: { texto: ['Variável desconhecida: cpf'] },
    })

    // Recusa variável permitida em outro modelo mas fora da lista deste modelo.
    const erroNaoPermitida = await salvarModeloMensagem(executar, DONO_A, 'consentimento', {
      texto: 'Oi, {{responsavel}}! Valor {{valor}}.',
    })
    expect(erroNaoPermitida.ok).toBe(false)
    if (!erroNaoPermitida.ok) {
      expect(erroNaoPermitida.status).toBe(400)
      expect(erroNaoPermitida.message).toBe('Variável não permitida neste modelo: valor')
    }

    // Recusa salvar consentimento sem a variável obrigatória {{link}}.
    const erroSemLink = await salvarModeloMensagem(executar, DONO_A, 'consentimento', {
      texto: 'Olá, {{responsavel}}! Precisamos do seu aceite.',
    })
    expect(erroSemLink).toEqual({
      ok: false,
      status: 400,
      code: 'VALIDATION_FAILED',
      message: 'Este modelo precisa da variável {{link}}.',
      details: { texto: ['Este modelo precisa da variável {{link}}.'] },
    })

    // Recusa chave malformada ({{ aluno }} e {{ sem fechar).
    const erroEspaco = await salvarModeloMensagem(executar, DONO_A, 'lembrete_antes', {
      texto: 'Oi, {{ aluno }}!',
    })
    expect(erroEspaco.ok).toBe(false)
    if (!erroEspaco.ok) expect(erroEspaco.status).toBe(400)

    const erroAberta = await salvarModeloMensagem(executar, DONO_A, 'lembrete_antes', {
      texto: 'Oi, {{responsavel',
    })
    expect(erroAberta.ok).toBe(false)
    if (!erroAberta.ok) expect(erroAberta.status).toBe(400)

    // Chave de modelo inexistente devolve 404.
    const erroChave = await salvarModeloMensagem(executar, DONO_A, 'modelo_inexistente', {
      texto: 'Oi!',
    })
    expect(erroChave.ok).toBe(false)
    if (!erroChave.ok) expect(erroChave.status).toBe(404)

    // CA4: restaurar padrão apaga a linha do banco e devolve o texto do pacote.
    const restaurado = await restaurarModeloMensagem(executar, DONO_A, 'lembrete_antes')
    expect(restaurado.ok).toBe(true)
    if (!restaurado.ok) return
    expect(restaurado.dados.personalizado).toBe(false)
    expect(restaurado.dados.texto).toBe(lembreteAntes.textoPadrao)
    expect(restaurado.dados.atualizadoEm).toBeNull()

    const linhasDepois = await banco.db
      .select()
      .from(modelosMensagem)
      .where(eq(modelosMensagem.espacoId, DEMO_IDS.espacoA))
    expect(linhasDepois.map((l) => l.chave)).toEqual(['lembrete_depois'])

    const eventosRestaurados = await banco.db
      .select()
      .from(eventos)
      .where(eq(eventos.tipo, TIPO_EVENTO_MODELO_RESTAURADO))
    expect(eventosRestaurados).toHaveLength(1)
    expect(eventosRestaurados[0]?.dados).toEqual({ chave: 'lembrete_antes' })

    // Salvar exatamente o texto padrão do pacote também remove a personalização do banco.
    const padraoDepois = MODELOS_MENSAGEM_ARTES_MARCIAIS.find((m) => m.chave === 'lembrete_depois')!
    const voltaPadrao = await salvarModeloMensagem(executar, DONO_A, 'lembrete_depois', {
      texto: padraoDepois.texto,
    })
    expect(voltaPadrao.ok).toBe(true)
    if (!voltaPadrao.ok) return
    expect(voltaPadrao.dados.personalizado).toBe(false)

    const linhasFinal = await banco.db
      .select()
      .from(modelosMensagem)
      .where(eq(modelosMensagem.espacoId, DEMO_IDS.espacoA))
    expect(linhasFinal).toHaveLength(0)
  })

  it('integra o modelo consentimento com o envio de link da DOC.3 sem alterar versões de termos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: obterAgoraSeguro() })
    const executar = criarExecutor(banco)

    const versoesAntes = await banco.db.execute(sql`select id, versao, texto from public.termo_versoes order by id`)

    // Edita o modelo consentimento no espaço A.
    const salvo = await salvarModeloMensagem(executar, DONO_A, 'consentimento', {
      texto: 'Oi, {{responsavel}}! Confirme o termo de {{aluno}} na {{escola}} por aqui: {{link}}',
    })
    expect(salvo.ok).toBe(true)

    // DOC.3 passa a montar a mensagem do link usando o texto salvo no bloco comunicacao.
    const linkPersonalizado = await gerarLinkAceite(
      executar,
      DONO_A,
      { criancaId: DEMO_IDS.anaA, escopo: 'pessoa' },
      { origem: 'https://escola.example', agora: obterAgoraSeguro() },
    )
    expect(linkPersonalizado.ok).toBe(true)
    if (!linkPersonalizado.ok) return
    expect(linkPersonalizado.dados.mensagem).toBe(
      `Oi, Carla! Confirme o termo de Ana na Judô Exemplo por aqui: https://escola.example${linkPersonalizado.dados.url}`,
    )

    // Com escopo família (Ana e Bento), preenche os dois primeiros nomes.
    const linkFamilia = await gerarLinkAceite(
      executar,
      DONO_A,
      { criancaId: DEMO_IDS.anaA, responsavelId: DEMO_IDS.carlaA, escopo: 'familia' },
      { origem: 'https://escola.example', agora: obterAgoraSeguro() },
    )
    expect(linkFamilia.ok).toBe(true)
    if (!linkFamilia.ok) return
    expect(linkFamilia.dados.mensagem).toBe(
      `Oi, Carla! Confirme o termo de Ana e Bento na Judô Exemplo por aqui: https://escola.example${linkFamilia.dados.url}`,
    )

    // Restaurar padrão faz o DOC.3 voltar ao texto do pacote.
    await restaurarModeloMensagem(executar, DONO_A, 'consentimento')
    const linkRestaurado = await gerarLinkAceite(
      executar,
      DONO_A,
      { criancaId: DEMO_IDS.anaA, escopo: 'pessoa' },
      { origem: 'https://escola.example', agora: obterAgoraSeguro() },
    )
    expect(linkRestaurado.ok).toBe(true)
    if (!linkRestaurado.ok) return
    expect(linkRestaurado.dados.mensagem).toBe(
      `Olá, Carla! Para a matrícula de Ana, precisamos do seu aceite: https://escola.example${linkRestaurado.dados.url}`,
    )

    // Nenhuma versão de termo da DOC.1 foi alterada.
    const versoesDepois = await banco.db.execute(sql`select id, versao, texto from public.termo_versoes order by id`)
    expect(versoesDepois.rows).toEqual(versoesAntes.rows)

    // Helper obterTextoModeloNoBanco devolve o texto do pacote quando não há personalização.
    const textoHelper = await executar(DONO_A, (tx) =>
      obterTextoModeloNoBanco(tx, DEMO_IDS.espacoA, 'lembrete_antes', 'artes-marciais'),
    )
    expect(textoHelper).toBe(
      MODELOS_MENSAGEM_ARTES_MARCIAIS.find((m) => m.chave === 'lembrete_antes')?.texto,
    )
  })

  it('CA5 e HTTP: equipe recebe 403 em todas as rotas, dono lê/edita/restaura com Cache-Control no-store e DOC.3 reflete via HTTP', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: obterAgoraSeguro() })
    const { app, env, autenticar } = await prepararAppHttp(banco)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    const pedir = (cookie: string, caminho: string, init: RequestInit = {}) =>
      app.request(
        `http://localhost${caminho}`,
        {
          ...init,
          headers: {
            'Content-Type': 'application/json',
            ...(cookie ? { Cookie: cookie } : {}),
            ...(init.headers ?? {}),
          },
        },
        env,
      )

    // Sem sessão -> 401.
    expect((await pedir('', '/api/comunicacao/modelos')).status).toBe(401)

    // CA5: equipe recebe 403 em GET, PUT e DELETE.
    expect((await pedir(cookieEquipe, '/api/comunicacao/modelos')).status).toBe(403)
    expect(
      (
        await pedir(cookieEquipe, '/api/comunicacao/modelos/lembrete_antes', {
          method: 'PUT',
          body: JSON.stringify({ texto: 'Teste' }),
        })
      ).status,
    ).toBe(403)
    expect(
      (await pedir(cookieEquipe, '/api/comunicacao/modelos/lembrete_antes', { method: 'DELETE' })).status,
    ).toBe(403)

    // Dono lista modelos.
    const resLista = await pedir(cookieDono, '/api/comunicacao/modelos')
    expect(resLista.status).toBe(200)
    expect(resLista.headers.get('cache-control')).toBe('no-store')
    const { modelos } = (await resLista.json()) as { modelos: ModeloMensagemDto[] }
    expect(modelos).toHaveLength(MODELOS_MENSAGEM_ARTES_MARCIAIS.length)

    // Dono tenta salvar com {{cpf}} -> 400 com mensagem exata.
    const resCpf = await pedir(cookieDono, '/api/comunicacao/modelos/lembrete_antes', {
      method: 'PUT',
      body: JSON.stringify({ texto: 'Oi {{responsavel}}, CPF {{cpf}}' }),
    })
    expect(resCpf.status).toBe(400)
    expect(await resCpf.json()).toMatchObject({
      error: { code: 'VALIDATION_FAILED', message: 'Variável desconhecida: cpf' },
    })

    // Dono tenta salvar consentimento sem {{link}} -> 400 com mensagem em details.texto.
    const resSemLink = await pedir(cookieDono, '/api/comunicacao/modelos/consentimento', {
      method: 'PUT',
      body: JSON.stringify({ texto: 'Olá, {{responsavel}}! Precisamos do seu aceite.' }),
    })
    expect(resSemLink.status).toBe(400)
    expect(await resSemLink.json()).toEqual({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Este modelo precisa da variável {{link}}.',
        details: { texto: ['Este modelo precisa da variável {{link}}.'] },
      },
    })

    // Dono salva consentimento e confere pela rota do DOC.3.
    const resEditar = await pedir(cookieDono, '/api/comunicacao/modelos/consentimento', {
      method: 'PUT',
      body: JSON.stringify({
        texto: 'Oi {{responsavel}}, autorize {{aluno}} na {{escola}}: {{link}}',
      }),
    })
    expect(resEditar.status).toBe(200)

    const resLink = await pedir(cookieDono, '/api/documentos/links-aceite', {
      method: 'POST',
      body: JSON.stringify({ criancaId: DEMO_IDS.anaA, escopo: 'pessoa' }),
    })
    expect(resLink.status).toBe(201)
    const { link } = (await resLink.json()) as { link: LinkAceiteGeradoDto }
    expect(link.mensagem).toBe(
      `Oi Carla, autorize Ana na Judô Exemplo: http://localhost${link.url}`,
    )

    // Dono restaura padrão via DELETE.
    const resRestaurar = await pedir(cookieDono, '/api/comunicacao/modelos/consentimento', {
      method: 'DELETE',
    })
    expect(resRestaurar.status).toBe(200)
    const { modelo } = (await resRestaurar.json()) as { modelo: ModeloMensagemDto }
    expect(modelo.personalizado).toBe(false)
  })

  it('RLS: bloqueia leitura/escrita/exclusão de equipe, isola espaços em DELETE e impede troca de espaco_id', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: obterAgoraSeguro() })

    // Equipe vê 0 linhas no banco e não insere, atualiza nem apaga.
    const visiveisEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx.select().from(modelosMensagem),
    )
    expect(visiveisEquipe).toEqual([])

    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, EQUIPE_A, (tx) =>
          tx.insert(modelosMensagem).values({
            id: gerarId(),
            espacoId: DEMO_IDS.espacoA,
            chave: 'lembrete_antes',
            titulo: 'Teste',
            texto: 'Teste',
            categoriaMeta: 'utilidade',
          }),
        ),
      '42501',
    )

    const deletadosEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) =>
      tx
        .delete(modelosMensagem)
        .where(eq(modelosMensagem.id, DEMO_IDS.modeloLembreteDepoisA))
        .returning({ id: modelosMensagem.id }),
    )
    expect(deletadosEquipe).toEqual([])

    // Dono B não consegue apagar linha de A.
    const deletadosCruzados = await comTransacaoNoBanco(banco.db, DONO_B, (tx) =>
      tx
        .delete(modelosMensagem)
        .where(eq(modelosMensagem.id, DEMO_IDS.modeloLembreteDepoisA))
        .returning({ id: modelosMensagem.id }),
    )
    expect(deletadosCruzados).toEqual([])

    // Linha de A segue intacta.
    const restanteA = await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      tx.select({ id: modelosMensagem.id }).from(modelosMensagem),
    )
    expect(restanteA).toEqual([{ id: DEMO_IDS.modeloLembreteDepoisA }])

    // Gatilho impede troca de espaco_id mesmo como dono da tabela.
    await esperarErroPg(
      () =>
        banco!.db
          .update(modelosMensagem)
          .set({ espacoId: DEMO_IDS.espacoB })
          .where(eq(modelosMensagem.id, DEMO_IDS.modeloLembreteDepoisA)),
      '42501',
    )

    // app_usuario não pode TRUNCATE nem DISABLE RLS.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.execute(sql`truncate table public.modelos_mensagem`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.execute(sql`alter table public.modelos_mensagem disable row level security`),
        ),
      '42501',
    )
  })
})

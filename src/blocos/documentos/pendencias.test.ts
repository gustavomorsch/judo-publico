import { createHash } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { uuidv7 } from 'uuidv7'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { formatarDiaLocalIso } from '../../lib/automacoes.ts'
import {
  formatarDataHoraDocumentos,
  montarMensagemLinkAceite,
  type LinkAceiteGeradoDto,
  type RespostaPendentesDocumentosDto,
} from '../../lib/documentos.ts'
import { gerarLinkWhatsApp } from '../../lib/organizacoes.ts'
import { GANCHOS_CRIACAO_ESPACO } from '../../ganchos/index.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { criarGrupo, criarLocal } from '../agenda/index.ts'
import {
  criarEspacoComoOperador,
  criarTradutorDoEspaco,
  gerarId,
  linksAcesso,
  membros,
} from '../nucleo/index.ts'
import { abrirVinculo, criar as criarPessoa, pessoas, relacoes } from '../pessoas/index.ts'
import { PASSOS_IMPLANTACAO_DOCUMENTOS } from './config.ts'
import { ENCAIXES_DOCUMENTOS } from './encaixes.ts'
import {
  gerarLinkAceite,
  listarFamiliasPendentes,
  publicarVersao,
  type ExecutorTransacaoDocumentos,
} from './servico.ts'

const SEGREDO_TESTE = 'segredo-teste-doc3-pendencias-aceite-com-32-chars'
// O prazo do link é conferido pelo relógio do banco: o cenário parte do dia real.
const AGORA_FIXO = new Date()
const HOJE = formatarDiaLocalIso(AGORA_FIXO, 'America/Sao_Paulo')

const DONO_A: ContextoSessao = { espacoId: DEMO_IDS.espacoA, usuarioId: DEMO_IDS.donoA, papel: 'dono' }
const DONO_B: ContextoSessao = { espacoId: DEMO_IDS.espacoB, usuarioId: DEMO_IDS.donoB, papel: 'dono' }

function criarExecutor(banco: BancoTeste): ExecutorTransacaoDocumentos {
  return <T,>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

function criarLimiteFalso() {
  return { async limit() { return { success: true } } }
}

function combinarCookies(atual: string, setCookies: string[]): string {
  const mapa = new Map<string, string>()
  for (const bloco of [atual, ...setCookies]) {
    for (const parte of bloco.split(';')) {
      const limpo = parte.trim()
      if (!limpo) continue
      const idx = limpo.indexOf('=')
      const chave = idx > 0 ? limpo.slice(0, idx) : ''
      if (idx > 0 && !['path', 'httponly', 'samesite', 'secure', 'max-age', 'expires'].includes(chave.toLowerCase())) {
        mapa.set(chave, limpo.slice(idx + 1))
      }
    }
  }
  return [...mapa.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

async function prepararAppHttp(banco: BancoTeste) {
  const codigos: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: 're_teste_doc3',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_LINK_PUBLICO: criarLimiteFalso(),
  }
  const app = criarApp({
    agora: () => AGORA_FIXO,
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoUsuario: (_env, usuarioId, fn) =>
      comTransacaoUsuarioNoBanco(banco.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoPublicaSemLink: (_env, fn) =>
      comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarBancoAuth: (_env, fn) => comBancoAuthNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoAuth)),
    fetchEmail: async (_url, init) => {
      const corpo = JSON.parse(String(init?.body ?? '{}')) as { to?: string[]; text?: string }
      const codigo = corpo.text?.match(/\b(\d{6})\b/)?.[1]
      if (corpo.to?.[0] && codigo) codigos.push({ email: corpo.to[0], codigo })
      return new Response(JSON.stringify({ id: 'msg_doc3' }), { status: 200 })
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
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.40' },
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
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '198.51.100.40' },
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
    const getSetCookie = (selecionar.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
    const setCookies = typeof getSetCookie === 'function' ? getSetCookie.call(selecionar.headers) : []
    cookie = combinarCookies(cookie, setCookies)
    return cookie
  }

  return { app, env, autenticar }
}

describe('helpers de mensagem e WhatsApp (DOC.3)', () => {
  it('gerarLinkWhatsApp acrescenta ?text= codificado e devolve null sem telefone', () => {
    expect(gerarLinkWhatsApp(null, 'Olá')).toBeNull()
    expect(gerarLinkWhatsApp('', 'Olá')).toBeNull()
    expect(gerarLinkWhatsApp('+55 (21) 99999-0020')).toBe('https://wa.me/5521999990020')
    expect(gerarLinkWhatsApp('+5521999990020', 'Olá, Carla! https://a.b/l/tk')).toBe(
      `https://wa.me/5521999990020?text=${encodeURIComponent('Olá, Carla! https://a.b/l/tk')}`,
    )
  })

  it('montarMensagemLinkAceite usa só primeiros nomes e respeita dicionário do espaço', () => {
    const tPadrao = criarTradutorDoEspaco({ pacoteId: 'artes-marciais', dicionario: {} })
    expect(
      montarMensagemLinkAceite({
        t: tPadrao,
        responsavelNome: 'Carla Souza Silva',
        criancasNomes: ['Ana Souza'],
        link: 'https://app.example/l/token123',
      }),
    ).toBe('Olá, Carla! Para a matrícula de Ana, precisamos do seu aceite: https://app.example/l/token123')

    expect(
      montarMensagemLinkAceite({
        t: tPadrao,
        responsavelNome: 'Carla Souza Silva',
        criancasNomes: ['Ana Souza', 'Bento Souza'],
        link: 'https://app.example/l/token123',
      }),
    ).toBe('Olá, Carla! Para as matrículas de Ana e Bento, precisamos do seu aceite: https://app.example/l/token123')

    const tCustom = criarTradutorDoEspaco({
      pacoteId: 'artes-marciais',
      dicionario: { vinculo: { singular: 'inscrição', plural: 'inscrições', genero: 'f' } },
    })
    expect(
      montarMensagemLinkAceite({
        t: tCustom,
        responsavelNome: 'Carla Souza',
        criancasNomes: ['Ana', 'Bento', 'Clara'],
        link: 'https://app.example/l/t',
      }),
    ).toBe('Olá, Carla! Para as inscrições de Ana, Bento e Clara, precisamos do seu aceite: https://app.example/l/t')
  })

  it('formatarDataHoraDocumentos formata no fuso do espaço (DD/MM/AAAA HH:MM)', () => {
    expect(formatarDataHoraDocumentos('2026-11-14T17:30:00.000Z', 'America/Sao_Paulo')).toBe('14/11/2026 14:30')
  })
})

describe('pendências de aceite, envio de link, cartão no Hoje e checklist (DOC.3)', () => {
  let banco: BancoTeste | undefined
  afterEach(async () => {
    await banco?.fechar()
    banco = undefined
  })

  it('CA3: lista de pendentes agrupa uma linha por família, respeita contato principal e trata família com dois responsáveis e criança sem responsável', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_FIXO })
    const executar = criarExecutor(banco)

    // Seed demo: Carla (Ana e Bento pendentes) e Clara (Davi pendente; Gabriel aceito).
    const demo = await listarFamiliasPendentes(executar, DONO_A, { agora: AGORA_FIXO })
    expect(demo.ok).toBe(true)
    if (!demo.ok) return
    expect(demo.dados.totalFamilias).toBe(2)
    expect(demo.dados.totalPessoas).toBe(3)
    expect(demo.dados.familias.map((f) => ({ resp: f.responsavel?.nome, criancas: f.criancas.map((c) => c.nome) }))).toEqual([
      { resp: 'Carla Souza', criancas: ['Ana Souza', 'Bento Souza'] },
      { resp: 'Clara Exemplo', criancas: ['Davi Exemplo'] },
    ])

    // Segundo responsável (pai, não contato principal) para Ana não duplica a linha de Carla.
    const paiSecundario = await criarPessoa(executar, DONO_A, { nome: 'Marcos Souza', telefone: '+5521999990099' })
    if (!paiSecundario.ok) throw new Error(paiSecundario.message)
    await banco.db.insert(relacoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: DEMO_IDS.anaA,
      relacionadaId: paiSecundario.dados.id,
      tipo: 'pai',
      financeiro: false,
      contatoPrincipal: false,
      podeBuscar: true,
    })

    // Criança ativa sem responsável aparece no fim sem desaparecer.
    const semResp = await criarPessoa(executar, DONO_A, { nome: 'Tiago Sem Responsável', telefone: '+5521999990088' })
    if (!semResp.ok) throw new Error(semResp.message)
    await abrirVinculo(executar, DONO_A, semResp.dados.id, { grupoId: DEMO_IDS.grupoA, inicioEm: '2026-11-01' }, { agora: () => AGORA_FIXO })

    // Criança inativa sem consentimento não entra na lista.
    const inativa = await criarPessoa(executar, DONO_A, {
      nome: 'Helena Inativa',
      responsaveis: [{ pessoaId: paiSecundario.dados.id, tipo: 'pai', contatoPrincipal: true }],
    })
    if (!inativa.ok) throw new Error(inativa.message)
    await banco.db.execute(sql`
      insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em, fim_em, motivo_saida)
      values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${inativa.dados.id}::uuid, ${DEMO_IDS.grupoA}::uuid, ${DEMO_IDS.localColegioX}::uuid, '2026-01-01', '2026-10-01', 'outro')
    `)

    const atualizada = await listarFamiliasPendentes(executar, DONO_A, { agora: AGORA_FIXO })
    expect(atualizada.ok).toBe(true)
    if (!atualizada.ok) return
    expect(atualizada.dados.totalFamilias).toBe(3)
    expect(atualizada.dados.totalPessoas).toBe(4)
    expect(atualizada.dados.familias.map((f) => ({ resp: f.responsavel?.nome ?? null, criancas: f.criancas.map((c) => c.nome) }))).toEqual([
      { resp: 'Carla Souza', criancas: ['Ana Souza', 'Bento Souza'] },
      { resp: 'Clara Exemplo', criancas: ['Davi Exemplo'] },
      { resp: null, criancas: ['Tiago Sem Responsável'] },
    ])
  })

  it('CA2 e segurança: gera link de aceite (30 dias, hash no banco), abre no /api/publico/link para os dois filhos, trata sem telefone, mantém link anterior válido e barra forjamento e equipe (403)', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_FIXO })
    const { app, env, autenticar } = await prepararAppHttp(banco)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)

    const pedir = (cookie: string, caminho: string, init: RequestInit = {}) =>
      app.request(
        `http://localhost${caminho}`,
        { ...init, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(init.headers ?? {}) } },
        env,
      )

    // Equipe recebe 403 em pendentes e ao gerar link; sem sessão recebe 401.
    expect((await pedir(cookieEquipe, '/api/documentos/pendentes')).status).toBe(403)
    expect(
      (await pedir(cookieEquipe, '/api/documentos/links-aceite', { method: 'POST', body: JSON.stringify({ criancaId: DEMO_IDS.anaA }) })).status,
    ).toBe(403)
    expect((await pedir('', '/api/documentos/pendentes')).status).toBe(401)

    // Dono lista pendentes.
    const resPendentes = await pedir(cookieDono, '/api/documentos/pendentes')
    expect(resPendentes.status).toBe(200)
    expect(resPendentes.headers.get('cache-control')).toBe('no-store')
    const pendentes = (await resPendentes.json()) as RespostaPendentesDocumentosDto
    expect(pendentes.totalFamilias).toBe(2)

    // Ficha da Ana (escopo: 'pessoa'): gera link para Carla com mensagem de Ana e WhatsApp codificado.
    const resLink1 = await pedir(cookieDono, '/api/documentos/links-aceite', {
      method: 'POST',
      body: JSON.stringify({ criancaId: DEMO_IDS.anaA, escopo: 'pessoa' }),
    })
    expect(resLink1.status).toBe(201)
    expect(resLink1.headers.get('cache-control')).toBe('no-store')
    const { link: link1 } = (await resLink1.json()) as { link: LinkAceiteGeradoDto }
    const token1 = link1.url.replace('/l/', '')
    expect(link1.responsavel).toMatchObject({ id: DEMO_IDS.carlaA, nome: 'Carla Souza', primeiroNome: 'Carla' })
    expect(link1.mensagem).toBe(
      `Olá, Carla! Para a matrícula de Ana, precisamos do seu aceite: http://localhost/l/${token1}`,
    )
    expect(link1.linkWhatsApp).toBe(
      `https://wa.me/5521999990020?text=${encodeURIComponent(link1.mensagem)}`,
    )

    // Banco guarda só o SHA-256 do token e finalidade = 'aceite'.
    const [linhaLink1] = await banco.db.select().from(linksAcesso).where(eq(linksAcesso.id, link1.id))
    expect(linhaLink1?.finalidade).toBe('aceite')
    expect(linhaLink1?.pessoaId).toBe(DEMO_IDS.carlaA)
    expect(linhaLink1?.tokenHash).toBe(createHash('sha256').update(token1).digest('hex'))

    // Lista de pendentes (escopo: 'familia'): gera 1 link só citando Ana e Bento; link anterior continua válido.
    const resLink2 = await pedir(cookieDono, '/api/documentos/links-aceite', {
      method: 'POST',
      body: JSON.stringify({ criancaId: DEMO_IDS.anaA, responsavelId: DEMO_IDS.carlaA, escopo: 'familia' }),
    })
    expect(resLink2.status).toBe(201)
    const { link: link2 } = (await resLink2.json()) as { link: LinkAceiteGeradoDto }
    const token2 = link2.url.replace('/l/', '')
    expect(token2).not.toBe(token1)
    expect(link2.mensagem).toBe(
      `Olá, Carla! Para as matrículas de Ana e Bento, precisamos do seu aceite: http://localhost/l/${token2}`,
    )

    // Ambos os links resolvem no /api/publico/link e mostram Ana e Bento juntos (DOC.2).
    for (const tk of [token1, token2]) {
      const pub = await app.request(
        'http://localhost/api/publico/link',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.41' },
          body: JSON.stringify({ token: tk }),
        },
        env,
      )
      expect(pub.status).toBe(200)
      const corpoPub = (await pub.json()) as { aceite?: { criancas: Array<{ primeiroNome: string }> } }
      expect(corpoPub.aceite?.criancas.map((c) => c.primeiroNome)).toEqual(['Ana', 'Bento'])
    }

    // Forjar responsavelId que não é responsável de Ana -> 404 (nunca gera link).
    const resForjado = await pedir(cookieDono, '/api/documentos/links-aceite', {
      method: 'POST',
      body: JSON.stringify({ criancaId: DEMO_IDS.anaA, responsavelId: DEMO_IDS.maeA }),
    })
    expect(resForjado.status).toBe(404)

    // Criança de outro espaço -> 404.
    const resOutroEspaco = await pedir(cookieDono, '/api/documentos/links-aceite', {
      method: 'POST',
      body: JSON.stringify({ criancaId: DEMO_IDS.filhoB1 }),
    })
    expect(resOutroEspaco.status).toBe(404)

    // Responsável sem telefone: gera link para copiar, sem linkWhatsApp.
    await banco.db.update(pessoas).set({ telefone: null }).where(eq(pessoas.id, DEMO_IDS.carlaA))
    const resSemTel = await pedir(cookieDono, '/api/documentos/links-aceite', {
      method: 'POST',
      body: JSON.stringify({ criancaId: DEMO_IDS.anaA }),
    })
    expect(resSemTel.status).toBe(201)
    const { link: linkSemTel } = (await resSemTel.json()) as { link: LinkAceiteGeradoDto }
    expect(linkSemTel.linkWhatsApp).toBeNull()
    expect(linkSemTel.url).toMatch(/^\/l\/[A-Za-z0-9_-]{43}$/)

    // Bloco documentos desligado devolve 404.
    await banco.db.execute(
      sql`update public.espacos set blocos_ligados = array_remove(blocos_ligados, 'documentos') where id = ${DEMO_IDS.espacoA}::uuid`,
    )
    expect((await pedir(cookieDono, '/api/documentos/pendentes')).status).toBe(404)
    expect(
      (await pedir(cookieDono, '/api/documentos/links-aceite', { method: 'POST', body: JSON.stringify({ criancaId: DEMO_IDS.anaA }) })).status,
    ).toBe(404)
  })

  it('CA4: passo "Enviar consentimentos" não conclui em escola vazia, conclui quando todos os ativos aceitam e reabre com versão 2; cartão no Hoje some ao zerar', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_FIXO })
    const passo = PASSOS_IMPLANTACAO_DOCUMENTOS[0]!
    const encaixe = ENCAIXES_DOCUMENTOS[0]!

    // Cria espaço novo vazio (0 alunos ativos): passo NÃO conclui e cartão do Hoje não aparece.
    const novo = await criarEspacoComoOperador(
      (usuarioId, fn) => comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg)),
      DEMO_IDS.membroAmbos,
      {
        nome: 'Judô Vazio DOC3',
        pacoteId: 'artes-marciais',
        corPrincipal: '#1D4ED8',
        donoEmail: 'dono-vazio-doc3@demo.example',
        donoNome: 'Dono Vazio',
        fuso: 'America/Sao_Paulo',
      },
      { ganchos: GANCHOS_CRIACAO_ESPACO },
    )
    if (!novo.ok) throw new Error(novo.message)
    const espacoId = novo.dados.espaco.id
    const [membroDono] = await banco.db
      .select({ usuarioId: membros.usuarioId })
      .from(membros)
      .where(sql`${membros.espacoId} = ${espacoId}::uuid and ${membros.papel} = 'dono'`)
      .limit(1)
    const ctxNovo: ContextoSessao = { espacoId, usuarioId: membroDono!.usuarioId, papel: 'dono' }
    const executar = criarExecutor(banco)

    const concluidoVazio = await executar(ctxNovo, (tx) =>
      passo.concluido({ tx, espacoId, dataHoje: HOJE }),
    )
    expect(concluidoVazio).toBe(false)

    // Cadastra local, turma, responsável e criança ativa (ainda sem aceite).
    const local = await criarLocal(executar, ctxNovo, { nome: 'Sede', tipo: 'sede' })
    if (!local.ok) throw new Error(local.message)
    const grupo = await criarGrupo(
      executar,
      ctxNovo,
      { nome: 'Infantil', localId: local.dados.id, diasSemana: [2, 4], horaInicio: '17:00', duracaoMin: 60, inicioEm: '2026-11-01' },
      { agora: AGORA_FIXO },
    )
    if (!grupo.ok) throw new Error(grupo.message)
    const resp = await criarPessoa(executar, ctxNovo, { nome: 'Carla Nova', telefone: '+5521999991111' })
    if (!resp.ok) throw new Error(resp.message)
    const crianca = await criarPessoa(executar, ctxNovo, {
      nome: 'Ana Nova',
      responsaveis: [{ pessoaId: resp.dados.id, tipo: 'mae', contatoPrincipal: true }],
    })
    if (!crianca.ok) throw new Error(crianca.message)
    await abrirVinculo(executar, ctxNovo, crianca.dados.id, { grupoId: grupo.dados.id, inicioEm: '2026-12-01' }, { agora: () => AGORA_FIXO })

    const concluidoPendente = await executar(ctxNovo, (tx) =>
      passo.concluido({ tx, espacoId, dataHoje: HOJE }),
    )
    expect(concluidoPendente).toBe(false)

    const t = criarTradutorDoEspaco({ pacoteId: 'artes-marciais', dicionario: {} })
    const cartoesAntes = await comTransacaoLeituraNoBanco(banco.db, ctxNovo, (tx) =>
      encaixe.carregar(
        {
          espacoId,
          usuarioId: ctxNovo.usuarioId,
          papel: 'dono',
          fuso: 'America/Sao_Paulo',
          dataHoje: HOJE,
          blocosLigados: ['nucleo', 'documentos'],
          t,
          tx: tx as unknown as TransacaoNodePg,
        },
        { agora: AGORA_FIXO },
      ),
    )
    expect(cartoesAntes).toEqual([
      expect.objectContaining({
        id: 'documentos.aceites_pendentes',
        titulo: 'Consentimentos pendentes',
        conteudo: { tipo: 'indicador', valor: '1', descricao: 'família aguardando aceite' },
        acao: { rotulo: 'Ver pendentes', destino: '/termos/pendentes' },
      }),
    ])

    // Registra aceite da versão 1 -> passo concluído e cartão some do Hoje.
    const termoRes = await banco.db.execute<{ termo_id: string; versao_id: string }>(sql`
      select t.id::text as termo_id, tv.id::text as versao_id
      from public.termos t
      inner join public.termo_versoes tv on tv.espaco_id = t.espaco_id and tv.termo_id = t.id
      where t.espaco_id = ${espacoId}::uuid and t.obrigatorio
      limit 1
    `)
    const { termo_id: termoId, versao_id: versaoId } = termoRes.rows[0]!
    await banco.db.execute(sql`
      insert into public.aceites (id, espaco_id, termo_versao_id, aceito_por, em_nome_de, canal)
      values (${uuidv7()}::uuid, ${espacoId}::uuid, ${versaoId}::uuid, ${resp.dados.id}::uuid, ${crianca.dados.id}::uuid, 'link')
    `)

    const concluidoAceito = await executar(ctxNovo, (tx) =>
      passo.concluido({ tx, espacoId, dataHoje: HOJE }),
    )
    expect(concluidoAceito).toBe(true)

    const cartoesDepois = await comTransacaoLeituraNoBanco(banco.db, ctxNovo, (tx) =>
      encaixe.carregar(
        {
          espacoId,
          usuarioId: ctxNovo.usuarioId,
          papel: 'dono',
          fuso: 'America/Sao_Paulo',
          dataHoje: HOJE,
          blocosLigados: ['nucleo', 'documentos'],
          t,
          tx: tx as unknown as TransacaoNodePg,
        },
        { agora: AGORA_FIXO },
      ),
    )
    expect(cartoesDepois).toEqual([])

    // Publicar versão 2 faz o passo voltar a ficar pendente.
    const v2 = await publicarVersao(executar, ctxNovo, termoId, { texto: 'Versão 2 do termo de consentimento.' })
    expect(v2.ok).toBe(true)
    const concluidoV2 = await executar(ctxNovo, (tx) =>
      passo.concluido({ tx, espacoId, dataHoje: HOJE }),
    )
    expect(concluidoV2).toBe(false)

    // Serviço gerarLinkAceite no espaço B não encontra criança de A.
    const cruzado = await gerarLinkAceite(executar, DONO_B, { criancaId: DEMO_IDS.anaA }, { origem: 'https://escola.example', agora: AGORA_FIXO })
    expect(cruzado.ok).toBe(false)
    if (!cruzado.ok) expect(cruzado.status).toBe(404)
  })

  it('gerarLinkAceite com escopo familia e responsável secundário sempre inclui criancaId sem duplicar e em ordem por nome', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: AGORA_FIXO })
    const executar = criarExecutor(banco)

    // Marcos é responsável secundário de Ana (contato principal é Carla) e contato principal de Zeca (ativo pendente).
    const marcos = await criarPessoa(executar, DONO_A, { nome: 'Marcos Souza', telefone: '+5521999990077' })
    if (!marcos.ok) throw new Error(marcos.message)
    await banco.db.insert(relacoes).values({
      id: gerarId(),
      espacoId: DEMO_IDS.espacoA,
      pessoaId: DEMO_IDS.anaA,
      relacionadaId: marcos.dados.id,
      tipo: 'pai',
      financeiro: false,
      contatoPrincipal: false,
      podeBuscar: true,
    })
    const zeca = await criarPessoa(executar, DONO_A, {
      nome: 'Zeca Souza',
      responsaveis: [{ pessoaId: marcos.dados.id, tipo: 'pai', contatoPrincipal: true }],
    })
    if (!zeca.ok) throw new Error(zeca.message)
    await abrirVinculo(executar, DONO_A, zeca.dados.id, { grupoId: DEMO_IDS.grupoA, inicioEm: '2026-11-01' }, { agora: () => AGORA_FIXO })

    const resultado = await gerarLinkAceite(
      executar,
      DONO_A,
      { criancaId: DEMO_IDS.anaA, responsavelId: marcos.dados.id, escopo: 'familia' },
      { origem: 'https://escola.example', agora: AGORA_FIXO },
    )
    expect(resultado.ok).toBe(true)
    if (!resultado.ok) return
    expect(resultado.dados.criancas).toEqual([
      { id: DEMO_IDS.anaA, primeiroNome: 'Ana' },
      { id: zeca.dados.id, primeiroNome: 'Zeca' },
    ])
    expect(resultado.dados.mensagem).toContain('Olá, Marcos! Para as matrículas de Ana e Zeca, precisamos do seu aceite:')

    // Quando o responsável já é contato principal da criança pedida, não duplica.
    const principal = await gerarLinkAceite(
      executar,
      DONO_A,
      { criancaId: zeca.dados.id, responsavelId: marcos.dados.id, escopo: 'familia' },
      { origem: 'https://escola.example', agora: AGORA_FIXO },
    )
    expect(principal.ok).toBe(true)
    if (!principal.ok) return
    expect(principal.dados.criancas).toEqual([{ id: zeca.dados.id, primeiroNome: 'Zeca' }])
  })
})

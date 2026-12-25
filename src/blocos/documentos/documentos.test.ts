import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { concluirSegundoFatorSeNecessarioHttp } from '../../../tests/banco/segundo-fator-teste.ts'
import { GANCHOS_CRIACAO_ESPACO } from '../../ganchos/index.ts'
import { PACOTE_ARTES_MARCIAIS } from '../../pacotes/artes-marciais/index.ts'
import { criarApp } from '../../servidor/app.ts'
import { comBancoAuthNoBanco, type TransacaoAuth } from '../../servidor/autenticacao.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { aceites } from '../../servidor/esquema.ts'
import {
  comTransacaoNoBanco,
  comTransacaoUsuarioNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { criarEspacoComoOperador, eventos, gerarId } from '../nucleo/index.ts'
import { lerConfiguracaoDocumentosPacote } from './config.ts'
import { termos, termoVersoes } from './esquema.ts'
import { listarTermos, publicarVersao, situacaoAceites, TIPO_EVENTO_VERSAO_PUBLICADA } from './servico.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const EQUIPE_A: ContextoSessao = { usuarioId: DEMO_IDS.equipeA, espacoId: DEMO_IDS.espacoA, papel: 'equipe' }
const DONO_B: ContextoSessao = { usuarioId: DEMO_IDS.donoB, espacoId: DEMO_IDS.espacoB, papel: 'dono' }

const SEGREDO_TESTE = 'segredo-teste-documentos-termos-com-mais-de-32-caracteres'
const TITULO = 'Consentimento para os dados da criança'

function criarExecutor(banco: BancoTeste) {
  return <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
    comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
}

// Simula o aceite do DOC.2 com o dono da tabela (app_usuario não insere aceites, por decisão de 28/11).
async function inserirAceiteDireto(
  banco: BancoTeste,
  dados: { espacoId?: string; termoVersaoId: string; aceitoPor: string; emNomeDe: string; aceitoEm?: string },
) {
  return banco.db.execute<{ id: string; aceito_em: Date }>(sql`
    insert into public.aceites (id, espaco_id, termo_versao_id, aceito_por, em_nome_de, aceito_em, canal)
    values (
      ${gerarId()}::uuid,
      ${dados.espacoId ?? DEMO_IDS.espacoA}::uuid,
      ${dados.termoVersaoId}::uuid,
      ${dados.aceitoPor}::uuid,
      ${dados.emNomeDe}::uuid,
      ${dados.aceitoEm ?? '2000-01-01T00:00:00Z'}::timestamptz,
      'link'
    )
    returning id::text as id, aceito_em
  `)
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

async function prepararAppHttp(banco: BancoTeste) {
  const codigos: Array<{ email: string; codigo: string }> = []
  const tarefas: Promise<unknown>[] = []
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: SEGREDO_TESTE,
    RESEND_API_KEY: 're_teste_documentos',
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
      return new Response(JSON.stringify({ id: 'msg_documentos' }), { status: 200 })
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
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.42' },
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
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.42' },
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

describe('bloco documentos: termos com versão e aceites (DOC.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('o pacote de artes marciais traz o consentimento obrigatório para os dados da criança', () => {
    const configuracao = lerConfiguracaoDocumentosPacote(PACOTE_ARTES_MARCIAIS)
    expect(configuracao?.termos).toHaveLength(4)
    expect(configuracao?.termos[0]).toMatchObject({ tipo: 'consentimento_dados', titulo: TITULO, obrigatorio: true })
    expect(configuracao?.termos[0]?.texto).toMatch(/Lei 13\.709\/2018/)
    expect(() => lerConfiguracaoDocumentosPacote({ configuracao: { documentos: { termos: [{ tipo: 'x' }] } } })).toThrow()
    expect(lerConfiguracaoDocumentosPacote({ configuracao: {} })).toBeNull()
  })

  it('CA1: um espaço novo nasce com o termo de consentimento, versão 1, vindo do pacote', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executarComoUsuario = <T>(usuarioId: string, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoUsuarioNoBanco(banco!.db, usuarioId, (tx) => fn(tx as unknown as TransacaoNodePg))

    const criado = await criarEspacoComoOperador(
      executarComoUsuario,
      DEMO_IDS.membroAmbos,
      { nome: 'Escola Nova de Judô', pacoteId: PACOTE_ARTES_MARCIAIS.id, donoEmail: 'dono-termos@demo.example' },
      { ganchos: GANCHOS_CRIACAO_ESPACO },
    )
    expect(criado.ok).toBe(true)
    if (!criado.ok) return
    const espacoId = criado.dados.espaco.id

    const donoNovo = await banco.db.execute<{ usuario_id: string }>(
      sql`select usuario_id::text as usuario_id from public.membros where espaco_id = ${espacoId}::uuid and papel = 'dono'`,
    )
    const contexto: ContextoSessao = { usuarioId: donoNovo.rows[0]!.usuario_id, espacoId, papel: 'dono' }
    const lista = await listarTermos(criarExecutor(banco), contexto)
    expect(lista.ok).toBe(true)
    if (!lista.ok) return
    expect(lista.dados).toHaveLength(4)
    expect(lista.dados.map((t) => [t.tipo, t.obrigatorio, t.exigeConfirmacao])).toEqual([
      ['consentimento_dados', true, false], ['mensagens', false, false], ['uso_imagem', false, false], ['viagem', false, true],
    ])
    const texto = lerConfiguracaoDocumentosPacote(PACOTE_ARTES_MARCIAIS)!.termos[0]!.texto
    expect(lista.dados[0]).toMatchObject({
      tipo: 'consentimento_dados',
      titulo: TITULO,
      obrigatorio: true,
      versaoAtual: { versao: 1, texto },
    })
  })

  it('CA2: o aceite grava versão, responsável, criança e a hora do banco, e o app não altera, apaga nem insere aceites', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // Mesmo enviando outra hora, o banco grava a dele.
    const antes = Date.now()
    const inserido = await inserirAceiteDireto(banco, {
      termoVersaoId: DEMO_IDS.termoVersaoA1,
      aceitoPor: DEMO_IDS.maeA,
      emNomeDe: DEMO_IDS.filhoA2,
    })
    const aceitoEm = new Date(inserido.rows[0]!.aceito_em).getTime()
    expect(aceitoEm).toBeGreaterThanOrEqual(antes - 60_000)
    const [gravado] = await banco.db.select().from(aceites).where(eq(aceites.id, inserido.rows[0]!.id))
    expect(gravado).toMatchObject({
      termoVersaoId: DEMO_IDS.termoVersaoA1,
      aceitoPor: DEMO_IDS.maeA,
      emNomeDe: DEMO_IDS.filhoA2,
      canal: 'link',
    })

    // app_usuario, mesmo forjando o papel de dono, não altera, não apaga e não insere.
    for (const contexto of [DONO_A, { ...EQUIPE_A, papel: 'dono' as const }]) {
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`update public.aceites set aceito_em = now() where id = ${DEMO_IDS.aceiteA1}::uuid`),
          ),
        '42501',
      )
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.execute(sql`delete from public.aceites where id = ${DEMO_IDS.aceiteA1}::uuid`),
          ),
        '42501',
      )
      await esperarErroPg(
        () =>
          comTransacaoNoBanco(banco!.db, contexto, (tx) =>
            tx.insert(aceites).values({
              espacoId: DEMO_IDS.espacoA,
              termoVersaoId: DEMO_IDS.termoVersaoA1,
              aceitoPor: DEMO_IDS.maeA,
              emNomeDe: DEMO_IDS.filhoA2,
              canal: 'link',
            }),
          ),
        '42501',
      )
    }

    // Versões e termos também não se alteram nem se apagam.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.execute(sql`update public.termo_versoes set texto = 'outro' where id = ${DEMO_IDS.termoVersaoA1}::uuid`),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.execute(sql`delete from public.termos where id = ${DEMO_IDS.termoA}::uuid`),
        ),
      '42501',
    )

    // Equipe lê os aceites do espaço ativo, só do espaço ativo.
    const leituraEquipe = await comTransacaoNoBanco(banco.db, EQUIPE_A, (tx) => tx.select({ id: aceites.id }).from(aceites))
    expect(leituraEquipe.map((a) => a.id).sort()).toEqual([DEMO_IDS.aceiteA1, inserido.rows[0]!.id].sort())
    const leituraB = await comTransacaoNoBanco(banco.db, DONO_B, (tx) => tx.select({ id: aceites.id }).from(aceites))
    expect(leituraB.map((a) => a.id)).toEqual([DEMO_IDS.aceiteB1])
  })

  it('CA3: depois da versão 2, quem só aceitou a 1 fica pendente; publicar exige texto diferente e não põe o texto no evento', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = criarExecutor(banco)

    const gabrielAntes = await situacaoAceites(executar, EQUIPE_A, DEMO_IDS.filhoA1)
    expect(gabrielAntes.ok && gabrielAntes.dados).toEqual([
      expect.objectContaining({ termoId: DEMO_IDS.termoA, titulo: TITULO, versaoAtual: 1, versaoAceita: 1, pendente: false }),
    ])
    const davi = await situacaoAceites(executar, EQUIPE_A, DEMO_IDS.filhoA2)
    expect(davi.ok && davi.dados).toEqual([
      expect.objectContaining({ versaoAtual: 1, versaoAceita: null, aceitoEm: null, pendente: true }),
    ])

    const lista = await listarTermos(executar, DONO_A)
    if (!lista.ok) throw new Error('lista')
    const textoAtual = lista.dados[0]!.versaoAtual.texto

    const igual = await publicarVersao(executar, DONO_A, DEMO_IDS.termoA, { texto: `  ${textoAtual}\r\n` })
    expect(igual.ok).toBe(false)
    if (!igual.ok) expect(igual.status).toBe(409)
    const vazio = await publicarVersao(executar, DONO_A, DEMO_IDS.termoA, { texto: '   ' })
    expect(vazio.ok).toBe(false)
    if (!vazio.ok) expect(vazio.status).toBe(400)
    const deOutroEspaco = await publicarVersao(executar, DONO_A, DEMO_IDS.termoB, { texto: 'Novo texto.' })
    expect(deOutroEspaco.ok).toBe(false)
    if (!deOutroEspaco.ok) expect(deOutroEspaco.status).toBe(404)

    const novoTexto = `${textoAtual}\n\nAs fotos de treino não fazem parte deste consentimento.`
    const v2 = await publicarVersao(executar, DONO_A, DEMO_IDS.termoA, { texto: novoTexto })
    expect(v2.ok).toBe(true)
    if (!v2.ok) return
    expect(v2.dados.versao).toBe(2)
    expect(v2.dados.texto).toBe(novoTexto)

    const gabrielDepois = await situacaoAceites(executar, EQUIPE_A, DEMO_IDS.filhoA1)
    expect(gabrielDepois.ok && gabrielDepois.dados).toEqual([
      expect.objectContaining({ versaoAtual: 2, versaoAceita: 1, pendente: true }),
    ])
    const listaDepois = await listarTermos(executar, EQUIPE_A)
    expect(listaDepois.ok && listaDepois.dados[0]?.versaoAtual.versao).toBe(2)

    // Aceitar a versão 2 tira a pendência.
    await inserirAceiteDireto(banco, { termoVersaoId: v2.dados.id, aceitoPor: DEMO_IDS.maeA, emNomeDe: DEMO_IDS.filhoA1 })
    const gabrielEmDia = await situacaoAceites(executar, EQUIPE_A, DEMO_IDS.filhoA1)
    expect(gabrielEmDia.ok && gabrielEmDia.dados).toEqual([
      expect.objectContaining({ versaoAtual: 2, versaoAceita: 2, pendente: false }),
    ])

    const [evento] = await banco.db
      .select({ dados: eventos.dados })
      .from(eventos)
      .where(and(eq(eventos.tipo, TIPO_EVENTO_VERSAO_PUBLICADA), eq(eventos.alvoId, v2.dados.id)))
    expect(evento?.dados).toEqual({ termoId: DEMO_IDS.termoA, versao: 2 })
    expect(JSON.stringify(evento?.dados)).not.toContain('fotos')

    // Equipe não publica (RLS), e outro espaço não vê a pessoa.
    const pelaEquipe = await publicarVersao(executar, { ...EQUIPE_A, papel: 'dono' }, DEMO_IDS.termoA, { texto: 'Texto da equipe.' })
      .then(() => 'gravou')
      .catch((erro: unknown) => extrairCodigoErroBanco(erro))
    expect(pelaEquipe).toBe('42501')
    const pessoaDeA = await situacaoAceites(executar, DONO_B, DEMO_IDS.filhoA1)
    expect(pessoaDeA.ok).toBe(false)
    if (!pessoaDeA.ok) expect(pessoaDeA.status).toBe(404)
    const idInvalido = await situacaoAceites(executar, DONO_A, 'x')
    expect(idInvalido.ok).toBe(false)
  })

  it('CA4: o banco recusa o aceite de quem não é responsável pela criança e o de uma versão de outro espaço', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)

    // pessoaA1 não tem relação com Gabriel.
    await esperarErroPg(
      () => inserirAceiteDireto(banco!, { termoVersaoId: DEMO_IDS.termoVersaoA1, aceitoPor: DEMO_IDS.pessoaA1, emNomeDe: DEMO_IDS.filhoA1 }),
      '23503',
    )
    // A relação é dirigida: a criança não aceita "em nome" da mãe.
    await esperarErroPg(
      () => inserirAceiteDireto(banco!, { termoVersaoId: DEMO_IDS.termoVersaoA1, aceitoPor: DEMO_IDS.filhoA1, emNomeDe: DEMO_IDS.maeA }),
      '23503',
    )
    // Versão do espaço B num aceite do espaço A.
    await esperarErroPg(
      () => inserirAceiteDireto(banco!, { termoVersaoId: DEMO_IDS.termoVersaoB1, aceitoPor: DEMO_IDS.maeA, emNomeDe: DEMO_IDS.filhoA2 }),
      '23503',
    )
    // O mesmo aceite duas vezes é recusado.
    await esperarErroPg(
      () => inserirAceiteDireto(banco!, { termoVersaoId: DEMO_IDS.termoVersaoA1, aceitoPor: DEMO_IDS.maeA, emNomeDe: DEMO_IDS.filhoA1 }),
      '23505',
    )
    const total = await banco.db.select({ id: aceites.id }).from(aceites).where(eq(aceites.espacoId, DEMO_IDS.espacoA))
    expect(total).toHaveLength(1)

    // Um termo por tipo (exceto "outro") e versões sem número repetido.
    await esperarErroPg(
      () =>
        banco!.db.insert(termos).values({ espacoId: DEMO_IDS.espacoA, tipo: 'consentimento_dados', titulo: 'Outro', obrigatorio: true }),
      '23505',
    )
    await esperarErroPg(
      () =>
        banco!.db
          .insert(termoVersoes)
          .values({ espacoId: DEMO_IDS.espacoA, termoId: DEMO_IDS.termoA, versao: 1, texto: 'Repetida.' }),
      '23505',
    )
  })

  it('rotas: equipe lista os termos e consulta a situação, mas recebe 403 ao publicar; dono publica; aceite não tem rota de alteração', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { app, env, autenticar } = await prepararAppHttp(banco)
    const cookieEquipe = await autenticar(DEMO_EMAILS.equipeA, DEMO_IDS.espacoA)
    const cookieDono = await autenticar(DEMO_EMAILS.donoA, DEMO_IDS.espacoA)

    const pedir = (cookie: string, caminho: string, init: RequestInit = {}) =>
      app.request(
        `http://localhost${caminho}`,
        { ...init, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(init.headers ?? {}) } },
        env,
      )

    const listaEquipe = await pedir(cookieEquipe, '/api/documentos/termos')
    expect(listaEquipe.status).toBe(200)
    expect(listaEquipe.headers.get('Cache-Control')).toBe('no-store')
    const corpoLista = (await listaEquipe.json()) as { termos: Array<{ id: string; versaoAtual: { versao: number } }> }
    expect(corpoLista.termos).toHaveLength(4)
    expect(corpoLista.termos.filter((t) => t.id === DEMO_IDS.termoA).map((t) => [t.id, t.versaoAtual.versao])).toEqual([[DEMO_IDS.termoA, 1]])

    const situacao = await pedir(cookieEquipe, `/api/documentos/pessoas/${DEMO_IDS.filhoA2}/situacao`)
    expect(situacao.status).toBe(200)
    expect(((await situacao.json()) as { termos: Array<{ pendente: boolean }> }).termos).toEqual([
      expect.objectContaining({ pendente: true }),
    ])
    expect((await pedir(cookieEquipe, `/api/documentos/pessoas/${gerarId()}/situacao`)).status).toBe(404)

    const corpoV2 = JSON.stringify({ texto: 'Versão 2 do consentimento.' })
    expect((await pedir(cookieEquipe, `/api/documentos/termos/${DEMO_IDS.termoA}/versoes`, { method: 'POST', body: corpoV2 })).status).toBe(403)
    const publicada = await pedir(cookieDono, `/api/documentos/termos/${DEMO_IDS.termoA}/versoes`, { method: 'POST', body: corpoV2 })
    expect(publicada.status).toBe(201)
    expect(((await publicada.json()) as { versao: { versao: number } }).versao.versao).toBe(2)
    expect((await pedir(cookieDono, `/api/documentos/termos/${DEMO_IDS.termoA}/versoes`, { method: 'POST', body: '{' })).status).toBe(400)
    expect(
      (await pedir(cookieDono, `/api/documentos/termos/${DEMO_IDS.termoA}/versoes`, { method: 'POST', body: JSON.stringify({ texto: 'x', extra: 1 }) }))
        .status,
    ).toBe(400)

    for (const metodo of ['PATCH', 'PUT', 'DELETE']) {
      expect((await pedir(cookieDono, `/api/documentos/aceites/${DEMO_IDS.aceiteA1}`, { method: metodo, body: '{}' })).status).toBe(404)
    }
    expect((await pedir('', '/api/documentos/termos')).status).toBe(401)
  })
})

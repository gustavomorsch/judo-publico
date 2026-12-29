import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import type { ConteudoAceiteLinkDto } from '../../lib/documentos.ts'
import { criarApp } from '../../servidor/app.ts'
import { extrairCodigoErroBanco } from '../../servidor/banco.ts'
import type { Bindings } from '../../servidor/bindings.ts'
import { aceites } from '../../servidor/esquema.ts'
import {
  comTransacaoNoBanco,
  comTransacaoPublicaNoBanco,
  comTransacaoPublicaSemLinkNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../servidor/transacao.ts'
import { gerarId, gerarLink } from '../nucleo/index.ts'
import { publicarVersao } from './servico.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }
const PUBLICO_CLARA = { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.maeA, finalidade: 'aceite' as const }
const PUBLICO_SEM_DEPENDENTES = { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.pessoaA1, finalidade: 'aceite' as const }
const DIA_MS = 24 * 60 * 60 * 1000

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

function prepararApp(banco: BancoTeste) {
  const env: Bindings = {
    AMBIENTE: 'teste',
    BETTER_AUTH_SECRET: 'segredo-teste-aceite-link-com-mais-de-32-caracteres-1',
    RESEND_API_KEY: 're_teste_aceite_link',
    EMAIL_REMETENTE: 'Acesso <acesso@envio.mtd.management>',
    LIMITE_SAUDE: { limit: async () => ({ success: true }) },
    LIMITE_LINK_PUBLICO: { limit: async () => ({ success: true }) },
  }
  const app = criarApp({
    executarTransacao: (_env, contexto, fn) =>
      comTransacaoNoBanco(banco.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg)),
    executarTransacaoPublicaSemLink: (_env, fn) =>
      comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)),
  })
  const postar = (caminho: string, corpo: unknown) =>
    app.request(
      `http://localhost${caminho}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.90' }, body: JSON.stringify(corpo) },
      env,
    )
  return {
    abrir: async (token: string) => postar('/api/publico/link', { token }),
    aceitar: async (token: string, criancaId: string, termoVersaoId: string) =>
      postar('/api/publico/aceite', { token, criancaId, termoVersaoId }),
  }
}

async function gerarLinkAceite(banco: BancoTeste, pessoaId = DEMO_IDS.maeA): Promise<{ id: string; token: string; expiraEm: Date }> {
  const link = await gerarLink(criarExecutor(banco), DONO_A, { pessoaId, finalidade: 'aceite' })
  if (!link.ok) throw new Error(`link: ${link.message}`)
  return link.dados
}

// DOC.2 continua provando o consentimento obrigatório; os opcionais do DOC.4 têm testes próprios.
function obrigatorias(conteudo: ConteudoAceiteLinkDto) {
  return conteudo.criancas.map((c) => ({ ...c, pendentes: c.pendentes.filter((t) => t.obrigatorio) }))
    .filter((c) => c.pendentes.length > 0)
}

describe('aceite pelo link (DOC.2)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('o link de aceite vale 30 dias e recusa prazo maior', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const antes = Date.now()
    const link = await gerarLinkAceite(banco)
    const prazo = new Date(link.expiraEm).getTime() - antes
    expect(prazo).toBeGreaterThan(30 * DIA_MS - 60_000)
    expect(prazo).toBeLessThanOrEqual(30 * DIA_MS)

    const longo = await gerarLink(criarExecutor(banco), DONO_A, { pessoaId: DEMO_IDS.maeA, finalidade: 'aceite', prazoDias: 31 })
    expect(longo.ok).toBe(false)
    if (!longo.ok) expect(longo.status).toBe(400)
  })

  it('CA1 a CA3: mostra a escola, o primeiro nome e o termo pendente; "Li e aceito" grava pelo link; sem pendências fica vazio', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { abrir, aceitar } = prepararApp(banco)
    const { token } = await gerarLinkAceite(banco)

    // Gabriel já tem o aceite da versão 1 no seed; só o Davi está pendente.
    const resposta = await abrir(token)
    expect(resposta.status).toBe(200)
    const corpo = (await resposta.json()) as { valido: boolean; finalidade: string; aceite: ConteudoAceiteLinkDto }
    expect(corpo.finalidade).toBe('aceite')
    expect(corpo.aceite.escola).toBe('Judô Exemplo')
    expect(obrigatorias(corpo.aceite)).toEqual([
      {
        id: DEMO_IDS.filhoA2,
        primeiroNome: 'Davi',
        pendentes: [
          expect.objectContaining({
            termoVersaoId: DEMO_IDS.termoVersaoA1,
            titulo: 'Consentimento para os dados da criança',
            versao: 1,
          }),
        ],
      },
    ])
    expect(corpo.aceite.criancas[0]?.pendentes[0]?.texto).toMatch(/Lei 13\.709\/2018/)
    // Só o primeiro nome sai do banco.
    expect(JSON.stringify(corpo)).not.toMatch(/Davi Exemplo|Gabriel Exemplo|Clara Exemplo/)

    const antes = Date.now()
    const aceite = await aceitar(token, DEMO_IDS.filhoA2, DEMO_IDS.termoVersaoA1)
    expect(aceite.status).toBe(200)
    const { aceitoEm } = (await aceite.json()) as { aceitoEm: string }
    expect(new Date(aceitoEm).getTime()).toBeGreaterThanOrEqual(antes - 60_000)

    const [gravado] = await banco.db
      .select()
      .from(aceites)
      .where(and(eq(aceites.emNomeDe, DEMO_IDS.filhoA2), eq(aceites.termoVersaoId, DEMO_IDS.termoVersaoA1)))
    expect(gravado).toMatchObject({ aceitoPor: DEMO_IDS.maeA, canal: 'link', espacoId: DEMO_IDS.espacoA })

    // Tocar de novo devolve o mesmo registro, sem duplicar.
    const repetido = await aceitar(token, DEMO_IDS.filhoA2, DEMO_IDS.termoVersaoA1)
    expect(((await repetido.json()) as { aceitoEm: string }).aceitoEm).toBe(aceitoEm)
    const total = await banco.db.select({ id: aceites.id }).from(aceites).where(eq(aceites.emNomeDe, DEMO_IDS.filhoA2))
    expect(total).toHaveLength(1)

    // CA3: nada mais pendente.
    const depois = (await (await abrir(token)).json()) as { aceite: ConteudoAceiteLinkDto }
    expect(obrigatorias(depois.aceite)).toEqual([])

    // A versão 2 deixa as duas crianças pendentes; a versão 1 não serve mais.
    const v2 = await publicarVersao(criarExecutor(banco), DONO_A, DEMO_IDS.termoA, { texto: 'Versão 2 do consentimento.' })
    if (!v2.ok) throw new Error('v2')
    const comV2 = (await (await abrir(token)).json()) as { aceite: ConteudoAceiteLinkDto }
    expect(obrigatorias(comV2.aceite).map((c) => [c.primeiroNome, c.pendentes.map((p) => p.versao)])).toEqual([
      ['Davi', [2]],
      ['Gabriel', [2]],
    ])
    expect((await aceitar(token, DEMO_IDS.filhoA1, DEMO_IDS.termoVersaoA1)).status).toBe(409)
    expect((await aceitar(token, DEMO_IDS.filhoA1, v2.dados.id)).status).toBe(200)

    // Criança que não é da Clara, de outro espaço ou id malformado: 409, sem gravar.
    expect((await aceitar(token, DEMO_IDS.pessoaA1, v2.dados.id)).status).toBe(409)
    expect((await aceitar(token, DEMO_IDS.filhoB1, v2.dados.id)).status).toBe(409)
    expect((await aceitar(token, 'nao-e-id', v2.dados.id)).status).toBe(409)
    const daPessoaA1 = await banco.db.select({ id: aceites.id }).from(aceites).where(eq(aceites.emNomeDe, DEMO_IDS.pessoaA1))
    expect(daPessoaA1).toEqual([])
  })

  it('CA4: no banco, app_publico só vê as crianças do responsável do link e só aceita em nome delas', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const publico = <T>(contexto: { espacoId: string; pessoaId: string }, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoPublicaNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))

    const criancas = await publico(PUBLICO_CLARA, (tx) =>
      tx.execute<{ id: string; primeiro_nome: string }>(sql`select id::text as id, primeiro_nome from privado.criancas_do_link()`),
    )
    expect(criancas.rows).toEqual([
      { id: DEMO_IDS.filhoA2, primeiro_nome: 'Davi' },
      { id: DEMO_IDS.filhoA1, primeiro_nome: 'Gabriel' },
    ])
    const semDependentes = await publico(PUBLICO_SEM_DEPENDENTES, (tx) => tx.execute(sql`select * from privado.criancas_do_link()`))
    expect(semDependentes.rows).toEqual([])

    // Sem acesso direto a pessoas nem a relacoes.
    await esperarErroPg(() => publico(PUBLICO_CLARA, (tx) => tx.execute(sql`select nome from public.pessoas`)), '42501')
    await esperarErroPg(() => publico(PUBLICO_CLARA, (tx) => tx.execute(sql`select * from public.relacoes`)), '42501')

    // Termos e versões só do espaço do link.
    const versoes = await publico(PUBLICO_CLARA, (tx) => tx.execute<{ id: string }>(sql`select id::text as id from public.termo_versoes`))
    expect(versoes.rows).toHaveLength(4)
    expect(versoes.rows.map((r) => r.id)).toContain(DEMO_IDS.termoVersaoA1)
    expect(versoes.rows.map((r) => r.id)).not.toContain(DEMO_IDS.termoVersaoB1)
    // Aceites: só os das crianças do responsável (o da Sofia, no espaço B, não aparece).
    const vistos = await publico(PUBLICO_CLARA, (tx) => tx.execute<{ id: string }>(sql`select id::text as id from public.aceites`))
    expect(vistos.rows.map((r) => r.id)).toEqual([DEMO_IDS.aceiteA1])
    const vistosSemDependentes = await publico(PUBLICO_SEM_DEPENDENTES, (tx) => tx.execute(sql`select id from public.aceites`))
    expect(vistosSemDependentes.rows).toEqual([])

    const inserir = (contexto: { espacoId: string; pessoaId: string }, dados: { aceitoPor: string; emNomeDe: string; espacoId?: string; versao?: string }) =>
      publico(contexto, (tx) =>
        tx.execute(sql`
          insert into public.aceites (id, espaco_id, termo_versao_id, aceito_por, em_nome_de, canal)
          values (${gerarId()}::uuid, ${dados.espacoId ?? DEMO_IDS.espacoA}::uuid, ${dados.versao ?? DEMO_IDS.termoVersaoA1}::uuid,
            ${dados.aceitoPor}::uuid, ${dados.emNomeDe}::uuid, 'link')
        `),
      )
    // Em nome de quem não é dependente, como outro responsável, ou em outro espaço: 42501.
    await esperarErroPg(() => inserir(PUBLICO_CLARA, { aceitoPor: DEMO_IDS.maeA, emNomeDe: DEMO_IDS.pessoaA1 }), '42501')
    await esperarErroPg(() => inserir(PUBLICO_CLARA, { aceitoPor: DEMO_IDS.pessoaA1, emNomeDe: DEMO_IDS.filhoA2 }), '42501')
    await esperarErroPg(
      () => inserir(PUBLICO_CLARA, { aceitoPor: DEMO_IDS.maeA, emNomeDe: DEMO_IDS.filhoB1, espacoId: DEMO_IDS.espacoB, versao: DEMO_IDS.termoVersaoB1 }),
      '42501',
    )
    // Em nome do Davi, pelo link da Clara: grava, com a hora do banco.
    await inserir(PUBLICO_CLARA, { aceitoPor: DEMO_IDS.maeA, emNomeDe: DEMO_IDS.filhoA2 })
    // Nunca altera nem apaga.
    await esperarErroPg(() => publico(PUBLICO_CLARA, (tx) => tx.execute(sql`update public.aceites set canal = 'link'`)), '42501')
    await esperarErroPg(() => publico(PUBLICO_CLARA, (tx) => tx.execute(sql`delete from public.aceites`)), '42501')
    // Sem link resolvido (contexto vazio), nada aparece.
    const semLink = await comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => tx.execute(sql`select id from public.termos`))
    expect(semLink.rows).toEqual([])
  })

  it('revisão do Codex: o banco só aceita a versão vigente, para qualquer papel, e publicar e aceitar pegam a mesma trava do termo', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const publico = <T>(fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoPublicaNoBanco(banco!.db, PUBLICO_CLARA, (tx) => fn(tx as unknown as TransacaoNodePg))
    const inserirAceiteV1Davi = (tx: TransacaoNodePg) =>
      tx.execute(sql`
        insert into public.aceites (id, espaco_id, termo_versao_id, aceito_por, em_nome_de, canal)
        values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.termoVersaoA1}::uuid,
          ${DEMO_IDS.maeA}::uuid, ${DEMO_IDS.filhoA2}::uuid, 'link')
      `)
    const travasDoTermo = (tx: TransacaoNodePg) =>
      tx.execute<{ total: number }>(sql`
        select count(*)::int as total
        from pg_catalog.pg_locks
        where locktype = 'advisory' and classid = 4201 and pid = pg_catalog.pg_backend_pid()
      `)

    // O aceite pega a trava do termo (e grava, porque a versão 1 ainda é a vigente).
    const travaNoAceite = await publico(async (tx) => {
      await tx.execute(sql`savepoint prova`)
      await inserirAceiteV1Davi(tx)
      const travas = await travasDoTermo(tx)
      await tx.execute(sql`rollback to savepoint prova`)
      return travas.rows[0]?.total
    })
    expect(travaNoAceite).toBe(1)

    // A publicação de versão pega a mesma trava.
    let travaNaPublicacao: number | undefined
    await banco.db.transaction(async (tx) => {
      await tx.execute(sql`savepoint prova`)
      await tx.execute(sql`
        insert into public.termo_versoes (id, espaco_id, termo_id, versao, texto)
        values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.termoA}::uuid, 99, 'Prova da trava.')
      `)
      travaNaPublicacao = (await travasDoTermo(tx as unknown as TransacaoNodePg)).rows[0]?.total
      await tx.execute(sql`rollback to savepoint prova`)
    })
    expect(travaNaPublicacao).toBe(1)

    // Depois da versão 2, o aceite da 1 é recusado pelo banco: pelo app_publico e até pelo dono da tabela.
    const v2 = await publicarVersao(criarExecutor(banco), DONO_A, DEMO_IDS.termoA, { texto: 'Versão 2 do consentimento.' })
    if (!v2.ok) throw new Error('v2')
    await esperarErroPg(() => publico((tx) => inserirAceiteV1Davi(tx)), '23514')
    await esperarErroPg(() => inserirAceiteV1Davi(banco!.db as unknown as TransacaoNodePg), '23514')
    const daVersao1 = await banco.db.select({ id: aceites.id }).from(aceites).where(eq(aceites.emNomeDe, DEMO_IDS.filhoA2))
    expect(daVersao1).toEqual([])

    // O link de aceite com mais de 30 dias é recusado pelo banco, não só pelo serviço.
    await esperarErroPg(
      () =>
        comTransacaoNoBanco(banco!.db, DONO_A, (tx) =>
          tx.execute(sql`
            insert into public.links_acesso (id, espaco_id, pessoa_id, finalidade, token_hash, expira_em)
            values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.maeA}::uuid, 'aceite', ${'c'.repeat(64)},
              now() + interval '31 days')
          `),
        ),
      '23514',
    )
    await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      tx.execute(sql`
        insert into public.links_acesso (id, espaco_id, pessoa_id, finalidade, token_hash, expira_em)
        values (${gerarId()}::uuid, ${DEMO_IDS.espacoA}::uuid, ${DEMO_IDS.maeA}::uuid, 'documento', ${'d'.repeat(64)},
          now() + interval '31 days')
      `),
    )
  })

  it('CA5: link vencido, revogado, de outra finalidade ou com o bloco desligado mostra "Link inválido ou expirado"', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const { abrir, aceitar } = prepararApp(banco)
    const { id, token } = await gerarLinkAceite(banco)

    // Depois de 30 dias.
    await banco.db.execute(sql`alter table public.links_acesso disable trigger links_acesso_proteger_campos`)
    await banco.db.execute(sql`
      update public.links_acesso
      set criado_em = now() - interval '31 days', expira_em = now() - interval '1 day'
      where id = ${id}::uuid
    `)
    await banco.db.execute(sql`alter table public.links_acesso enable trigger links_acesso_proteger_campos`)
    const vencido = await abrir(token)
    expect(vencido.status).toBe(404)
    expect(await vencido.json()).toEqual({ error: { code: 'LINK_INVALIDO', message: 'Link inválido ou expirado.' } })
    expect((await aceitar(token, DEMO_IDS.filhoA2, DEMO_IDS.termoVersaoA1)).status).toBe(404)

    // Link de outra finalidade não aceita termos.
    const teste = await gerarLink(criarExecutor(banco), DONO_A, { pessoaId: DEMO_IDS.maeA, finalidade: 'teste' })
    if (!teste.ok) throw new Error('teste')
    expect((await aceitar(teste.dados.token, DEMO_IDS.filhoA2, DEMO_IDS.termoVersaoA1)).status).toBe(404)

    // Bloco documentos desligado no espaço.
    const novo = await gerarLinkAceite(banco)
    await banco.db.execute(sql`update public.espacos set blocos_ligados = array_remove(blocos_ligados, 'documentos') where id = ${DEMO_IDS.espacoA}::uuid`)
    expect((await abrir(novo.token)).status).toBe(404)
    expect((await aceitar(novo.token, DEMO_IDS.filhoA2, DEMO_IDS.termoVersaoA1)).status).toBe(404)

    const gravados = await banco.db.select({ id: aceites.id }).from(aceites).where(eq(aceites.emNomeDe, DEMO_IDS.filhoA2))
    expect(gravados).toEqual([])
  })
})

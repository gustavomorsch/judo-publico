import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { consultarPaginaResponsavelDoLink, atualizarPreferenciaDoLink } from '../../src/blocos/comunicacao/index.ts'
import { gerarLink, resolverLinkNaTransacaoPublica, calcularHashTokenLink } from '../../src/blocos/nucleo/index.ts'
import type { ConteudoPaginaResponsavelDto } from '../../src/lib/pagina-responsavel.ts'
import type { FinalidadeLink } from '../../src/lib/links.ts'
import { criarApp } from '../../src/servidor/app.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import { comTransacaoNoBanco, comTransacaoPublicaNoBanco, comTransacaoPublicaSemLinkNoBanco, type TransacaoNodePg } from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'

const AGORA = new Date('2026-12-29T12:00:00Z')
let banco: BancoTeste
beforeEach(async () => { banco = await prepararBanco(); await semearEspacosDemo(banco.db, { agora: AGORA }) })
afterEach(async () => { await banco?.fechar() })
const contexto = { espacoId: DEMO_IDS.espacoA, pessoaId: DEMO_IDS.carlaA, finalidade: 'pagina_responsavel' as const }
function publico<T>(fn: (tx: TransacaoNodePg) => Promise<T>, finalidade: FinalidadeLink = 'pagina_responsavel') {
  return comTransacaoPublicaNoBanco(banco.db, { ...contexto, finalidade }, (tx) => fn(tx as unknown as TransacaoNodePg))
}
async function erro42501(fn: () => Promise<unknown>) {
  let erro: unknown
  try { await fn() } catch (e) { erro = e }
  expect(extrairCodigoErroBanco(erro)).toBe('42501')
}

it('CA5: app_publico com link da Carla só lê os dependentes atuais, sem colega de turma ou criança de outra escola', async () => {
  // Colega do mesmo grupo de Bento. Nem nome nem ID pode aparecer.
  await banco.db.execute(sql`insert into public.vinculos (id, espaco_id, pessoa_id, grupo_id, local_id, inicio_em)
    values (gen_random_uuid(), ${contexto.espacoId}::uuid, ${DEMO_IDS.filhoA1}::uuid,
    '019a0000-0000-7000-8000-000000950001', ${DEMO_IDS.localA}::uuid, '2026-01-01')`)
  const pagina = await publico((tx) => consultarPaginaResponsavelDoLink(tx, AGORA))
  expect(pagina!.criancas.map((c) => c.id)).toEqual([DEMO_IDS.anaA, DEMO_IDS.bentoA])
  for (const id of [DEMO_IDS.filhoA1, DEMO_IDS.filhoB1, DEMO_IDS.pessoaB1]) expect(JSON.stringify(pagina)).not.toContain(id)
  for (const tabela of ['pessoas','relacoes','vinculos','grupos','compromissos','presencas','niveis','progressoes','preferencias_envio']) {
    await erro42501(() => publico((tx) => tx.execute(sql`select * from public.${sql.identifier(tabela)}`)))
  }
  const semLink = await comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => consultarPaginaResponsavelDoLink(tx as unknown as TransacaoNodePg, AGORA))
  expect(semLink).toBeNull()
})

it('finalidade trocada nos dois sentidos, tanto em SQL como nas rotas públicas', async () => {
  for (const finalidade of ['aceite','pesquisa_saida','avaliacao','teste'] as const) {
    expect(await publico((tx) => consultarPaginaResponsavelDoLink(tx, AGORA), finalidade)).toBeNull()
    expect(await publico((tx) => atualizarPreferenciaDoLink(tx, 'aniversario', false), finalidade)).toBeNull()
  }
  expect((await publico((tx) => tx.execute(sql`select * from privado.criancas_do_link()`))).rows).toEqual([])
  for (const tabela of ['termos','termo_versoes','aceites','respostas_saida','avaliacoes']) {
    expect((await publico((tx) => tx.execute(sql`select * from public.${sql.identifier(tabela)}`))).rows).toEqual([])
  }
  await erro42501(() => publico((tx) => tx.execute(sql`insert into public.aceites (id, espaco_id, termo_versao_id, aceito_por, em_nome_de, canal)
    values (gen_random_uuid(), ${contexto.espacoId}::uuid, ${DEMO_IDS.termoVersaoA1}::uuid, ${DEMO_IDS.carlaA}::uuid, ${DEMO_IDS.anaA}::uuid, 'link')`)))
  const executar = <T,>(ctx: typeof CENARIO_DEMO.donoA, fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
  const gerado = await gerarLink(executar, CENARIO_DEMO.donoA, { pessoaId: DEMO_IDS.carlaA, finalidade: 'pagina_responsavel' })
  if (!gerado.ok) throw new Error('Link não gerado')
  const app = criarApp({ executarTransacaoPublicaSemLink: (_env, fn) => comTransacaoPublicaSemLinkNoBanco(banco.db, (tx) => fn(tx as unknown as TransacaoNodePg)) })
  for (const rota of ['/api/publico/aceite','/api/publico/pesquisa-saida','/api/publico/avaliacao']) {
    const res = await app.request(rota, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: gerado.dados.token }) }, { AMBIENTE: 'teste', LIMITE_LINK_PUBLICO: { limit: async () => ({ success: true }) } })
    expect(res.status).toBe(404)
  }
})

it('preferência altera só o titular do contexto; banco não oferece parâmetro para outra pessoa e membros não executam as funções', async () => {
  await publico((tx) => atualizarPreferenciaDoLink(tx, 'aniversario', false))
  const salva = await banco.db.execute(sql`select pessoa_id, tipo, recebe, canal from public.preferencias_envio where tipo = 'aniversario'`)
  expect(salva.rows).toEqual([{ pessoa_id: DEMO_IDS.carlaA, tipo: 'aniversario', recebe: false, canal: 'link' }])
  for (const ctx of [CENARIO_DEMO.donoA, CENARIO_DEMO.equipeA, CENARIO_DEMO.donoB, CENARIO_DEMO.membroAmbosAtivoB]) {
    await erro42501(() => comTransacaoNoBanco(banco.db, ctx, (tx) => tx.execute(sql`select privado.pagina_responsavel(${AGORA.toISOString()}::timestamptz)`)))
    await erro42501(() => comTransacaoNoBanco(banco.db, ctx, (tx) => tx.execute(sql`select privado.preferencia_pagina_responsavel('aniversario', false)`)))
  }
  const definicoes = await banco.db.execute<{ nome: string; caminho: string[]; definer: boolean }>(sql`
    select proname as nome, proconfig as caminho, prosecdef as definer from pg_catalog.pg_proc
    where proname in ('pagina_responsavel','preferencia_pagina_responsavel')`)
  expect(definicoes.rows).toHaveLength(2)
  expect(definicoes.rows.every((f) => f.definer && f.caminho.includes('search_path=""'))).toBe(true)
})

it('a resolução real do hash instala o contexto sem aceitar ID de responsável ou espaço da aplicação', async () => {
  const executar = <T,>(ctx: typeof CENARIO_DEMO.donoA, fn: (tx: TransacaoNodePg) => Promise<T>) => comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))
  const gerado = await gerarLink(executar, CENARIO_DEMO.donoA, { pessoaId: DEMO_IDS.carlaA, finalidade: 'pagina_responsavel' })
  if (!gerado.ok) throw new Error('Não gerou')
  const hash = await calcularHashTokenLink(gerado.dados.token)
  const pagina = await comTransacaoPublicaSemLinkNoBanco(banco.db, async (btx) => {
    const tx = btx as unknown as TransacaoNodePg
    expect(await resolverLinkNaTransacaoPublica(tx, hash)).toMatchObject(contexto)
    return consultarPaginaResponsavelDoLink(tx, AGORA)
  })
  expect(pagina!.criancas.map((c) => c.id)).toEqual([DEMO_IDS.anaA, DEMO_IDS.bentoA])
})


it('recorta primeiro nome com separadores Unicode e de controle, sem expor sobrenome nem sob app_publico', async () => {
  for (const separador of ['\t', '\n', '\r', '\u00a0', '\u202f', '\u2003', '\u200b', '\u2060']) {
    await banco.db.execute(sql`update public.pessoas set nome = ${`Ana${separador}Souza`} where id = ${DEMO_IDS.anaA}::uuid`)
    const res = await publico((tx) => tx.execute<{ conteudo: ConteudoPaginaResponsavelDto }>(sql`select privado.pagina_responsavel(${AGORA.toISOString()}::timestamptz) as conteudo`))
    const pagina = res.rows[0]!.conteudo
    expect(pagina.criancas.find((c) => c.id === DEMO_IDS.anaA)!.primeiroNome).toBe('Ana')
    expect(JSON.stringify(pagina)).not.toContain('Souza')
  }
})

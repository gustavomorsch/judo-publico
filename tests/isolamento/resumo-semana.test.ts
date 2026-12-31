import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEMO_EMAILS, DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { mensagens } from '../../src/blocos/comunicacao/index.ts'
import { metas, obterResumoSemana } from '../../src/blocos/gestao/index.ts'
import { gerarId } from '../../src/blocos/nucleo/index.ts'
import { INDICADORES_PRODUCAO } from '../../src/indicadores/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import {
  comTransacaoLeituraNoBanco,
  comTransacaoSistemaNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'

const SEGUNDA = new Date('2026-11-16T10:00:00.000Z')
const FUNCOES = ['privado.donos_resumo_semana_sistema()', 'privado.email_dono_resumo_semana_sistema(uuid)']

describe('isolamento do resumo da semana (GES.6)', () => {
  let banco: BancoTeste

  beforeAll(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db, { agora: SEGUNDA })
    await banco.db.update(metas).set({ criadoEm: new Date('2026-11-01T12:00:00Z'), inicio: '2026-11-01' })
    // Três lembretes em A e um em B, para o vazamento aparecer na contagem.
    const enviar = (espacoId: string, pessoaId: string) => ({
      id: gerarId(),
      espacoId,
      pessoaId,
      telefone: '+5521999990020',
      modeloChave: 'lembrete_antes',
      textoFinal: 'Mensagem de teste.',
      origemBloco: 'dinheiro',
      chaveIdempotencia: gerarId(),
      situacao: 'enviada' as const,
      enviadaEm: new Date('2026-11-11T15:00:00Z'),
    })
    await banco.db.update(mensagens).set({ origemBloco: 'demo' })
    await banco.db.insert(mensagens).values([
      ...[1, 2, 3].map(() => enviar(DEMO_IDS.espacoA, DEMO_IDS.pessoaA1)),
      enviar(DEMO_IDS.espacoB, DEMO_IDS.pessoaB1),
    ])
  }, 60_000)
  afterAll(() => banco?.fechar())

  const abrir = (contexto: ContextoSessao) =>
    obterResumoSemana(
      (sessao, fn) => comTransacaoLeituraNoBanco(banco.db, sessao, (tx) => fn(tx as unknown as TransacaoNodePg)),
      contexto,
      '2026-S46',
      { indicadores: INDICADORES_PRODUCAO, agora: () => SEGUNDA },
    )

  it('dono e membro dos dois espaços veem só o espaço ativo; equipe recebe 403', async () => {
    const { donoA, donoB, equipeA, membroAmbosAtivoA, membroAmbosAtivoB } = CENARIO_DEMO
    const resumo = async (contexto: ContextoSessao) => {
      const resultado = await abrir(contexto)
      if (!resultado.ok) throw new Error(resultado.message)
      return resultado.dados
    }
    const a = await resumo(donoA)
    const b = await resumo(donoB)
    expect(a.sistema).toEqual({ estado: 'ok', itens: [{ tipo: 'lembretes', total: 3 }] })
    expect(b.sistema).toEqual({ estado: 'ok', itens: [{ tipo: 'lembretes', total: 1 }] })
    const metasDe = (r: typeof a) => (r.metas.estado === 'ok' ? r.metas.itens.map((m) => m.metaId) : null)
    expect(metasDe(a)).toEqual(expect.arrayContaining([DEMO_IDS.metaAbaixoA, DEMO_IDS.metaNoRitmoA]))
    expect(metasDe(b)).toEqual([DEMO_IDS.metaB])
    expect(await resumo(membroAmbosAtivoA)).toEqual(a)
    expect(await resumo(membroAmbosAtivoB)).toEqual(b)

    expect(await abrir(equipeA)).toMatchObject({ ok: false, status: 403 })
    expect(await abrir({ ...donoB, espacoId: DEMO_IDS.espacoA })).toMatchObject({ ok: false, status: 404 })
  })

  it('as funções da 0172 são SECURITY DEFINER, com search_path vazio e EXECUTE só para app_sistema', async () => {
    for (const assinatura of FUNCOES) {
      const { rows } = await banco.db.execute<{ papel: string; exec: boolean }>(sql`
        select p.papel, pg_catalog.has_function_privilege(p.papel, ${assinatura}, 'EXECUTE') as exec
        from (values ('app_auth'), ('app_publico'), ('app_sistema'), ('app_usuario')) as p(papel)
        order by p.papel
      `)
      expect(rows.filter((r) => r.exec).map((r) => r.papel), assinatura).toEqual(['app_sistema'])
    }
    const { rows } = await banco.db.execute<{ prosecdef: boolean; proconfig: string[] }>(sql`
      select prosecdef, proconfig from pg_catalog.pg_proc
      where oid = any (array[${FUNCOES[0]}::regprocedure::oid, ${FUNCOES[1]}::regprocedure::oid])
    `)
    expect(rows).toEqual([1, 2].map(() => ({ prosecdef: true, proconfig: ['search_path=""'] })))
  })

  it('app_sistema só alcança os donos do espaço ativo e continua sem ler a tabela de contas', async () => {
    const noEspaco = <T,>(espacoId: string, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoSistemaNoBanco(banco.db, espacoId, (tx) => fn(tx as unknown as TransacaoNodePg))
    const donos = (espacoId: string) =>
      noEspaco(espacoId, async (tx) =>
        (await tx.execute<{ usuario_id: string }>(sql`select usuario_id from privado.donos_resumo_semana_sistema()`)).rows
          .map((r) => r.usuario_id))
    const email = (espacoId: string, usuarioId: string) =>
      noEspaco(espacoId, async (tx) =>
        (await tx.execute<{ email: string | null }>(
          sql`select privado.email_dono_resumo_semana_sistema(${usuarioId}::uuid) as email`,
        )).rows[0]!.email)

    expect(await donos(DEMO_IDS.espacoA)).toEqual([DEMO_IDS.donoA])
    expect(await donos(DEMO_IDS.espacoB)).toEqual([DEMO_IDS.donoB])
    expect(await email(DEMO_IDS.espacoA, DEMO_IDS.donoA)).toBe(DEMO_EMAILS.donoA)
    // Dono de outro espaço, equipe e Rahz não têm o endereço lido por aqui.
    for (const usuarioId of [DEMO_IDS.donoB, DEMO_IDS.equipeA, DEMO_IDS.membroAmbos, gerarId()]) {
      expect(await email(DEMO_IDS.espacoA, usuarioId), usuarioId).toBeNull()
    }

    const contas = await noEspaco(DEMO_IDS.espacoA, (tx) => tx.execute(sql`select email from auth.users`)).catch((e: unknown) => e)
    expect(extrairCodigoErroBanco(contas)).toBe('42501')
    const metaDoSistema = await noEspaco(DEMO_IDS.espacoA, (tx) =>
      tx.select().from(metas).where(eq(metas.espacoId, DEMO_IDS.espacoA))).catch((e: unknown) => e)
    expect(extrairCodigoErroBanco(metaDoSistema)).toBe('42501')
  })
})

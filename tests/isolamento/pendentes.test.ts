import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../scripts/seed-demo.ts'
import { contatosRecebidos, TIPOS_EVENTO_ATENDIMENTO } from '../../src/blocos/atendimento/index.ts'
import { eventos, registrarEvento } from '../../src/blocos/nucleo/index.ts'
import { extrairCodigoErroBanco } from '../../src/servidor/banco.ts'
import {
  comTransacaoNoBanco,
  type ContextoSessao,
  type TransacaoNodePg,
} from '../../src/servidor/transacao.ts'
import { prepararBanco, type BancoTeste } from '../banco/preparar.ts'
import { CENARIO_DEMO } from './motor.ts'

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

describe('ATD.4: isolamento, permissões de coluna e gatilho de resolução em contatos_recebidos', () => {
  let banco: BancoTeste

  beforeEach(async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
  })

  afterEach(async () => {
    await banco.fechar()
  })

  it('quatro usuários: dono atualiza só resolvido_por/resolvido_em/resolvido_ate no próprio espaço; banco fixa autor e recusa outro valor; Rahz e equipe não atualizam', async () => {
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    const [alvoDesconhecido] = await banco.db
      .select({ ultimaMensagemEm: contatosRecebidos.ultimaMensagemEm })
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoDesconhecidoA))
    const [alvoResponsavel] = await banco.db
      .select({ ultimaMensagemEm: contatosRecebidos.ultimaMensagemEm })
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoResponsavelA))

    const momento = new Date('2026-12-28T15:00:00.000Z')

    // 1) Privilégio de UPDATE existe apenas em resolvido_por, resolvido_em e resolvido_ate (nunca na tabela inteira nem em outras colunas).
    const privilegios = await banco.db.execute<{
      tabela_upd: boolean
      col_resolvido_por: boolean
      col_resolvido_em: boolean
      col_resolvido_ate: boolean
      col_primeira_resposta: boolean
      col_pendente_desde: boolean
      col_situacao: boolean
      col_telefone: boolean
      col_espaco_id: boolean
    }>(sql`
      select
        pg_catalog.has_table_privilege('app_usuario', 'public.contatos_recebidos', 'UPDATE') as tabela_upd,
        pg_catalog.has_column_privilege('app_usuario', 'public.contatos_recebidos', 'resolvido_por', 'UPDATE') as col_resolvido_por,
        pg_catalog.has_column_privilege('app_usuario', 'public.contatos_recebidos', 'resolvido_em', 'UPDATE') as col_resolvido_em,
        pg_catalog.has_column_privilege('app_usuario', 'public.contatos_recebidos', 'resolvido_ate', 'UPDATE') as col_resolvido_ate,
        pg_catalog.has_column_privilege('app_usuario', 'public.contatos_recebidos', 'primeira_resposta_humana_em', 'UPDATE') as col_primeira_resposta,
        pg_catalog.has_column_privilege('app_usuario', 'public.contatos_recebidos', 'pendente_desde', 'UPDATE') as col_pendente_desde,
        pg_catalog.has_column_privilege('app_usuario', 'public.contatos_recebidos', 'situacao', 'UPDATE') as col_situacao,
        pg_catalog.has_column_privilege('app_usuario', 'public.contatos_recebidos', 'telefone', 'UPDATE') as col_telefone,
        pg_catalog.has_column_privilege('app_usuario', 'public.contatos_recebidos', 'espaco_id', 'UPDATE') as col_espaco_id
    `)
    expect(privilegios.rows[0]).toEqual({
      tabela_upd: false,
      col_resolvido_por: true,
      col_resolvido_em: true,
      col_resolvido_ate: true,
      col_primeira_resposta: false,
      col_pendente_desde: false,
      col_situacao: false,
      col_telefone: false,
      col_espaco_id: false,
    })

    // 2) Dono A atualiza sem informar resolvido_por: banco define pela sessão (donoA).
    const atualizadoDono = await executar(CENARIO_DEMO.donoA, (tx) =>
      tx
        .update(contatosRecebidos)
        .set({ resolvidoEm: momento, resolvidoAte: alvoDesconhecido!.ultimaMensagemEm })
        .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoDesconhecidoA))
        .returning({
          id: contatosRecebidos.id,
          resolvidoPor: contatosRecebidos.resolvidoPor,
          resolvidoEm: contatosRecebidos.resolvidoEm,
          resolvidoAte: contatosRecebidos.resolvidoAte,
        }),
    )
    expect(atualizadoDono).toHaveLength(1)
    expect(atualizadoDono[0]!.resolvidoPor).toBe(DEMO_IDS.donoA)
    expect(atualizadoDono[0]!.resolvidoAte?.toISOString()).toBe(alvoDesconhecido!.ultimaMensagemEm.toISOString())

    // 3) Dono A tentando gravar outro usuário em resolvido_por recebe 42501.
    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.donoA, (tx) =>
          tx
            .update(contatosRecebidos)
            .set({
              resolvidoPor: DEMO_IDS.equipeA,
              resolvidoEm: momento,
              resolvidoAte: alvoResponsavel!.ultimaMensagemEm,
            })
            .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoResponsavelA)),
        ),
      '42501',
    )

    // 4) Dono A tentando gravar resolvido_ate no futuro (> ultima_mensagem_em) recebe 23514.
    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.donoA, (tx) =>
          tx
            .update(contatosRecebidos)
            .set({ resolvidoEm: momento, resolvidoAte: new Date('2099-01-01T00:00:00.000Z') })
            .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoResponsavelA)),
        ),
      '23514',
    )

    // 5) Dono A tentando alterar situacao, primeira_resposta_humana_em ou pendente_desde recebe 42501.
    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.donoA, (tx) =>
          tx
            .update(contatosRecebidos)
            .set({ situacao: 'respondido' })
            .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoResponsavelA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.donoA, (tx) =>
          tx
            .update(contatosRecebidos)
            .set({ primeiraRespostaHumanaEm: momento })
            .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoResponsavelA)),
        ),
      '42501',
    )
    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.donoA, (tx) =>
          tx
            .update(contatosRecebidos)
            .set({ pendenteDesde: momento })
            .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoResponsavelA)),
        ),
      '42501',
    )

    // 6) Dono A tentando limpar resolvido_em/resolvido_por/resolvido_ate recebe 23514.
    await esperarErroPg(
      () =>
        executar(CENARIO_DEMO.donoA, (tx) =>
          tx
            .update(contatosRecebidos)
            .set({ resolvidoPor: null, resolvidoEm: null, resolvidoAte: null })
            .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoDesconhecidoA)),
        ),
      '23514',
    )

    // 7) CHECK no banco impede preencher resolvido_por e resolvido_em sem resolvido_ate (e vice-versa).
    await esperarErroPg(
      () =>
        banco.db
          .update(contatosRecebidos)
          .set({ resolvidoPor: DEMO_IDS.donoA, resolvidoEm: momento, resolvidoAte: null })
          .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoResponsavelA)),
      '23514',
    )

    // 8) Rahz (membroAmbosAtivoA) lê A mas UPDATE atinge 0 linhas (RLS exige papel='dono').
    const updRahz = await executar(CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
      tx
        .update(contatosRecebidos)
        .set({ resolvidoEm: momento, resolvidoAte: alvoResponsavel!.ultimaMensagemEm })
        .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoResponsavelA))
        .returning({ id: contatosRecebidos.id }),
    )
    expect(updRahz).toEqual([])

    // 9) Equipe A lê 0 linhas e UPDATE atinge 0 linhas.
    const selEquipe = await executar(CENARIO_DEMO.equipeA, (tx) => tx.select().from(contatosRecebidos))
    expect(selEquipe).toEqual([])
    const updEquipe = await executar(CENARIO_DEMO.equipeA, (tx) =>
      tx
        .update(contatosRecebidos)
        .set({ resolvidoEm: momento, resolvidoAte: alvoResponsavel!.ultimaMensagemEm })
        .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoResponsavelA))
        .returning({ id: contatosRecebidos.id }),
    )
    expect(updEquipe).toEqual([])

    // 10) Dono B e membro de ambos com B ativo não alcançam contatos de A.
    for (const ctxB of [CENARIO_DEMO.donoB, CENARIO_DEMO.membroAmbosAtivoB]) {
      const updCruzado = await executar(ctxB, (tx) =>
        tx
          .update(contatosRecebidos)
          .set({ resolvidoEm: momento, resolvidoAte: alvoResponsavel!.ultimaMensagemEm })
          .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoResponsavelA))
          .returning({ id: contatosRecebidos.id }),
      )
      expect(updCruzado).toEqual([])
    }

    // Linha de A que ninguém além de donoA autorizou continua intocada.
    const [intocada] = await banco.db
      .select({
        resolvidoPor: contatosRecebidos.resolvidoPor,
        resolvidoEm: contatosRecebidos.resolvidoEm,
        resolvidoAte: contatosRecebidos.resolvidoAte,
      })
      .from(contatosRecebidos)
      .where(eq(contatosRecebidos.id, DEMO_IDS.contatoRecebidoResponsavelA))
    expect(intocada).toEqual({ resolvidoPor: null, resolvidoEm: null, resolvidoAte: null })
  })

  it('evento atendimento.contato_resolvido é visível para dono e Rahz do espaço, invisível para equipe e outro espaço', async () => {
    const executar = <T,>(ctx: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco.db, ctx, (tx) => fn(tx as unknown as TransacaoNodePg))

    await executar(CENARIO_DEMO.donoA, (tx) =>
      registrarEvento(
        tx,
        { espacoId: DEMO_IDS.espacoA },
        {
          tipo: TIPOS_EVENTO_ATENDIMENTO.contatoResolvido,
          pessoaId: DEMO_IDS.carlaA,
          alvoTipo: 'contato_recebido',
          alvoId: DEMO_IDS.contatoRecebidoResponsavelA,
          dados: { canal: 'whatsapp', resolvidoPor: DEMO_IDS.donoA },
        },
      ),
    )

    const visiveisDonoA = await executar(CENARIO_DEMO.donoA, (tx) =>
      tx.select().from(eventos).where(eq(eventos.tipo, TIPOS_EVENTO_ATENDIMENTO.contatoResolvido)),
    )
    expect(visiveisDonoA).toHaveLength(1)

    const visiveisRahzA = await executar(CENARIO_DEMO.membroAmbosAtivoA, (tx) =>
      tx.select().from(eventos).where(eq(eventos.tipo, TIPOS_EVENTO_ATENDIMENTO.contatoResolvido)),
    )
    expect(visiveisRahzA).toHaveLength(1)

    const visiveisEquipeA = await executar(CENARIO_DEMO.equipeA, (tx) =>
      tx.select().from(eventos).where(eq(eventos.tipo, TIPOS_EVENTO_ATENDIMENTO.contatoResolvido)),
    )
    expect(visiveisEquipeA).toEqual([])

    const visiveisDonoB = await executar(CENARIO_DEMO.donoB, (tx) =>
      tx.select().from(eventos).where(eq(eventos.tipo, TIPOS_EVENTO_ATENDIMENTO.contatoResolvido)),
    )
    expect(visiveisDonoB).toEqual([])
  })
})

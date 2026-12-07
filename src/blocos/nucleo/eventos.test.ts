import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { DEMO_IDS, semearEspacosDemo } from '../../../scripts/seed-demo.ts'
import { prepararBanco, type BancoTeste } from '../../../tests/banco/preparar.ts'
import { comTransacaoNoBanco, type ContextoSessao, type TransacaoNodePg } from '../../servidor/transacao.ts'
import * as nucleo from './index.ts'

const DONO_A: ContextoSessao = { usuarioId: DEMO_IDS.donoA, espacoId: DEMO_IDS.espacoA, papel: 'dono' }

const ENTRADA = {
  tipo: 'pessoa.atualizada', pessoaId: DEMO_IDS.pessoaA1,
  alvoTipo: 'pessoa', alvoId: DEMO_IDS.pessoaA1,
}

describe('registro e consulta de eventos (NUC.1)', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    await banco?.fechar()
    banco = undefined
  })

  it('recusa cada chave pessoal na raiz, em objetos e em listas, sem persistir evento', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const antes = await banco.db.execute(sql`select id from public.eventos`)

    for (const chave of ['nome', 'telefone', 'email', 'texto']) {
      for (const dados of [{ [chave]: 'dado sintético' }, { alteracao: { [chave]: 'dado sintético' } }, { itens: [{ [chave]: 'dado sintético' }] }]) {
        await expect(comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
          nucleo.registrarEvento(tx as unknown as TransacaoNodePg, DONO_A, { ...ENTRADA, dados }),
        )).rejects.toThrow('Dados do evento inválidos.')
      }
    }

    expect((await banco.db.execute(sql`select id from public.eventos`)).rows).toEqual(antes.rows)
  })

  it('aceita IDs e nomes de campos, mas recusa autor, momento, dados não JSON e payloads excessivos sem expor valores no erro', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const ciclo: Record<string, unknown> = {}
    ciclo.filho = ciclo
    for (const entrada of [
      { ...ENTRADA, atorId: DEMO_IDS.equipeA },
      { ...ENTRADA, ocorridoEm: '2000-01-01T00:00:00Z' },
      { ...ENTRADA, dados: { contato: { 'E-mail': 'email@teste.local' } } },
      { ...ENTRADA, dados: ciclo },
      { ...ENTRADA, dados: { instante: new Date('2000-01-01T00:00:00Z') } },
      { ...ENTRADA, dados: { camposAlterados: Array.from({ length: 2000 }, () => 'organizacaoId') } },
    ]) {
      await expect(comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
        nucleo.registrarEvento(tx as unknown as TransacaoNodePg, DONO_A, entrada),
      )).rejects.toThrow(/^Dados do evento inválidos\.$/)
    }
    const dados = { referencias: [{ pessoaId: DEMO_IDS.pessoaA1 }], camposAlterados: ['nome', 'email'] }
    const registrado = await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      nucleo.registrarEvento(tx as unknown as TransacaoNodePg, DONO_A, { ...ENTRADA, dados }))
    expect(registrado).toMatchObject({ ...ENTRADA, dados, atorId: DONO_A.usuarioId, espacoId: DONO_A.espacoId })
    expect((await banco.db.execute(sql`select id from public.eventos`)).rows).toHaveLength(3)
  })

  it('linha do tempo vazia não mistura pessoas ou espaços, e recusa cursor ou ID inválidos', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))
    expect(await nucleo.linhaDoTempo(DEMO_IDS.pessoaA2, executar, DONO_A)).toEqual({ eventos: [], proximoCursor: null })
    expect(await nucleo.linhaDoTempo(DEMO_IDS.pessoaA1, executar,
      { usuarioId: DEMO_IDS.membroAmbos, espacoId: DEMO_IDS.espacoB, papel: 'rahz' },
    )).toEqual({ eventos: [], proximoCursor: null })
    const unica = await nucleo.linhaDoTempo(DEMO_IDS.pessoaA1, executar, DONO_A)
    expect(unica.eventos.map((evento) => evento.id)).toEqual([DEMO_IDS.eventoA])
    expect(unica.proximoCursor).toBeNull()
    await expect(nucleo.linhaDoTempo('invalido', executar, DONO_A)).rejects.toThrow('Consulta de eventos inválida.')
    await expect(nucleo.linhaDoTempo(DEMO_IDS.pessoaA1, executar, DONO_A,
      { id: DEMO_IDS.eventoA, ocorridoEm: 'invalido' },
    )).rejects.toThrow('Consulta de eventos inválida.')
  })

  it('pagina 51 eventos em 50 + 1, por momento e id decrescentes, preservando microssegundos no cursor', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const ids = Array.from({ length: 51 }, (_, i) => `019b0000-0000-7000-8000-${String(i + 1).padStart(12, '0')}`)
    await banco.db.insert(nucleo.eventos).values(ids.map((id) => ({
      id, espacoId: DONO_A.espacoId, tipo: 'pessoa.atualizada', pessoaId: DEMO_IDS.pessoaA2,
      alvoTipo: 'pessoa', alvoId: DEMO_IDS.pessoaA2, dados: { camposAlterados: ['nome'] },
    })))
    // Só o dono do banco descartável ajusta a fixture, sem desligar o gatilho de inserção.
    await banco.db.execute(sql`update public.eventos set ocorrido_em =
      case when id = ${ids[0]}::uuid then '2026-11-20T12:00:00.123457Z'::timestamptz
      else '2026-11-20T12:00:00.123456Z'::timestamptz end
      where pessoa_id = ${DEMO_IDS.pessoaA2}::uuid`)
    const executar = <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))

    const primeira = await nucleo.linhaDoTempo(DEMO_IDS.pessoaA2, executar, DONO_A)
    expect(primeira.eventos).toHaveLength(50)
    expect(primeira.proximoCursor?.ocorridoEm).toBe('2026-11-20T12:00:00.123456Z')
    const segunda = await nucleo.linhaDoTempo(DEMO_IDS.pessoaA2, executar, DONO_A, primeira.proximoCursor!)
    expect(segunda.eventos).toHaveLength(1)
    expect(segunda.proximoCursor).toBeNull()
    const recebidos = [...primeira.eventos, ...segunda.eventos].map((evento) => evento.id)
    expect(recebidos).toEqual([ids[0], ...ids.slice(1).reverse()])
    expect(new Set(recebidos).size).toBe(51)
    const ultimo = segunda.eventos[0]!
    expect((await nucleo.linhaDoTempo(DEMO_IDS.pessoaA2, executar, DONO_A,
      { id: ultimo.id, ocorridoEm: ultimo.ocorridoEm },
    )).eventos).toEqual([])
    expect((await nucleo.linhaDoTempo(DEMO_IDS.pessoaB1, executar, DONO_A)).eventos).toEqual([])
  })

  it('AGD.2: aceita pessoaId nulo quando alvoId existe, mantém linhaDoTempo isolada e exige pessoa_id ou alvo_id', async () => {
    banco = await prepararBanco()
    await semearEspacosDemo(banco.db)
    const executar = <T>(contexto: ContextoSessao, fn: (tx: TransacaoNodePg) => Promise<T>) =>
      comTransacaoNoBanco(banco!.db, contexto, (tx) => fn(tx as unknown as TransacaoNodePg))

    const eventoGrupo = await comTransacaoNoBanco(banco.db, DONO_A, (tx) =>
      nucleo.registrarEvento(tx as unknown as TransacaoNodePg, DONO_A, {
        tipo: 'agenda.grupo_criado',
        alvoTipo: 'grupo',
        alvoId: DEMO_IDS.grupoA,
        dados: { localId: DEMO_IDS.localColegioX },
      }),
    )
    expect(eventoGrupo.pessoaId).toBeNull()
    expect(eventoGrupo.alvoTipo).toBe('grupo')
    expect(eventoGrupo.alvoId).toBe(DEMO_IDS.grupoA)

    // Eventos sem pessoa_id não aparecem na linha do tempo de nenhuma pessoa.
    const linhaA1 = await nucleo.linhaDoTempo(DEMO_IDS.pessoaA1, executar, DONO_A)
    expect(linhaA1.eventos.map((e) => e.id)).toEqual([DEMO_IDS.eventoA])

    // CHECK eventos_pessoa_ou_alvo_obrigatorio está presente no catálogo.
    const check = await banco.pglite.query<{ conname: string }>(
      `select conname from pg_catalog.pg_constraint where conname = 'eventos_pessoa_ou_alvo_obrigatorio'`,
    )
    expect(check.rows).toEqual([{ conname: 'eventos_pessoa_ou_alvo_obrigatorio' }])
  })
})

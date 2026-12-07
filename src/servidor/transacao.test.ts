import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { espacos, gerarId, membros } from '../blocos/nucleo'
import { prepararBanco, type BancoTeste } from '../../tests/banco/preparar'
import {
  comTransacao,
  comTransacaoNoBanco,
  comTransacaoUsuario,
  comTransacaoUsuarioNoBanco,
  ErroContextoTransacao,
  type ContextoSessao,
} from './transacao'

describe('comTransacao e contexto de sessão no banco', () => {
  let banco: BancoTeste | undefined

  afterEach(async () => {
    if (banco) {
      await banco.fechar()
      banco = undefined
    }
  })

  it('define papel app_usuario e variáveis locais só durante a transação', async () => {
    banco = await prepararBanco()
    const espacoId = gerarId()
    const usuarioId = gerarId()
    await banco.db.insert(espacos).values({ id: espacoId, nome: 'Escola A' })
    await banco.db.insert(membros).values({
      espacoId,
      usuarioId,
      nome: 'Dono A',
      papel: 'dono',
    })

    const dentro = await comTransacaoNoBanco(
      banco.db,
      { usuarioId, espacoId, papel: 'dono' },
      async (tx) => {
        const res = await tx.execute<{ papel: string; usuario: string; espaco: string }>(
          sql`select current_user as papel, current_setting('app.usuario_id', true) as usuario, current_setting('app.espaco_id', true) as espaco`,
        )
        return res.rows[0]
      },
    )

    expect(dentro).toEqual({
      papel: 'app_usuario',
      usuario: usuarioId,
      espaco: espacoId,
    })

    const fora = await banco.db.execute<{ papel: string; usuario: string | null; espaco: string | null }>(
      sql`select current_user as papel, nullif(current_setting('app.usuario_id', true), '') as usuario, nullif(current_setting('app.espaco_id', true), '') as espaco`,
    )
    expect(fora.rows[0]?.papel).not.toBe('app_usuario')
    expect(fora.rows[0]?.usuario).toBeNull()
    expect(fora.rows[0]?.espaco).toBeNull()
  })

  it('comTransacaoUsuario define só app_usuario e app.usuario_id sem expor tabelas de espaço', async () => {
    banco = await prepararBanco()
    const espacoId = gerarId()
    const usuarioId = gerarId()
    await banco.db.insert(espacos).values({ id: espacoId, nome: 'Escola A' })
    await banco.db.insert(membros).values({
      espacoId,
      usuarioId,
      nome: 'Dono A',
      papel: 'dono',
    })

    const resultado = await comTransacaoUsuarioNoBanco(banco.db, usuarioId, async (tx) => {
      const sessao = await tx.execute<{ papel: string; usuario: string; espaco: string | null }>(
        sql`select current_user as papel, current_setting('app.usuario_id', true) as usuario, nullif(current_setting('app.espaco_id', true), '') as espaco`,
      )
      const leituraDireta = await tx.select().from(espacos)
      return { sessao: sessao.rows[0], leituraDireta }
    })

    expect(resultado.sessao).toEqual({
      papel: 'app_usuario',
      usuario: usuarioId,
      espaco: null,
    })
    expect(resultado.leituraDireta).toEqual([])
  })

  it('rejeita contexto com UUID ou papel inválido antes de tocar no banco', async () => {
    banco = await prepararBanco()
    const invalidoUsuario: ContextoSessao = {
      usuarioId: 'nao-e-uuid',
      espacoId: gerarId(),
      papel: 'dono',
    }
    const invalidoEspaco: ContextoSessao = {
      usuarioId: gerarId(),
      espacoId: '',
      papel: 'equipe',
    }

    await expect(
      comTransacaoNoBanco(banco.db, invalidoUsuario, async () => 'ok'),
    ).rejects.toBeInstanceOf(ErroContextoTransacao)

    await expect(
      comTransacaoNoBanco(banco.db, invalidoEspaco, async () => 'ok'),
    ).rejects.toBeInstanceOf(ErroContextoTransacao)

    await expect(
      comTransacao({}, invalidoUsuario, async () => 'ok'),
    ).rejects.toBeInstanceOf(ErroContextoTransacao)

    await expect(
      comTransacaoUsuarioNoBanco(banco.db, 'nao-e-uuid', async () => 'ok'),
    ).rejects.toBeInstanceOf(ErroContextoTransacao)

    await expect(
      comTransacaoUsuario({}, 'nao-e-uuid', async () => 'ok'),
    ).rejects.toBeInstanceOf(ErroContextoTransacao)
  })

  it('falha com CONEXAO_AUSENTE quando comTransacao ou comTransacaoUsuario é chamado sem ambiente configurado', async () => {
    await expect(
      comTransacao({}, { usuarioId: gerarId(), espacoId: gerarId(), papel: 'dono' }, async () => 'ok'),
    ).rejects.toMatchObject({ code: 'CONEXAO_AUSENTE' })

    await expect(
      comTransacaoUsuario({}, gerarId(), async () => 'ok'),
    ).rejects.toMatchObject({ code: 'CONEXAO_AUSENTE' })
  })
})

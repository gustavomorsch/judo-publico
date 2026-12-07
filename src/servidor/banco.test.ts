import { describe, expect, it, vi } from 'vitest'
import {
  consultarHoraBanco,
  ErroConexaoBanco,
  extrairCodigoErroBanco,
  resolverStringConexao,
  type ClienteBanco,
} from './banco'

function criarClienteFake(opcoes: {
  resposta?: unknown
  erroConnect?: Error
  erroQuery?: Error
} = {}) {
  const connect = vi.fn(async () => {
    if (opcoes.erroConnect) throw opcoes.erroConnect
  })
  const end = vi.fn(async () => undefined)
  const query = vi.fn(async () => opcoes.erroQuery
    ? Promise.reject(opcoes.erroQuery)
    : (opcoes.resposta ?? { rows: [{ hora: new Date('2026-11-20T18:00:00.000Z') }] }))

  const cliente = { connect, end, query } as unknown as ClienteBanco
  return { cliente, connect, end, query }
}

describe('conexão com o banco (pg + Drizzle)', () => {
  it('prefere HYPERDRIVE.connectionString sobre DATABASE_URL quando os dois existem', () => {
    const selecionada = resolverStringConexao({
      HYPERDRIVE: { connectionString: 'postgres://local/hyperdrive' },
      DATABASE_URL: 'postgres://local/desenvolvimento',
    })
    expect(selecionada).toBe('postgres://local/hyperdrive')
  })

  it('usa DATABASE_URL quando HYPERDRIVE não está presente', () => {
    expect(resolverStringConexao({ DATABASE_URL: 'postgres://local/desenvolvimento' })).toBe('postgres://local/desenvolvimento')
    expect(resolverStringConexao({})).toBeUndefined()
    expect(resolverStringConexao(undefined)).toBeUndefined()
  })

  it('extrai só o código de erro do driver, sem vazar mensagem ou host', () => {
    const erroPg = Object.assign(new Error('getaddrinfo ENOTFOUND host-privado.neon.tech'), { code: 'ENOTFOUND' })
    expect(extrairCodigoErroBanco(erroPg)).toBe('ENOTFOUND')
    expect(extrairCodigoErroBanco(new Error('sem código'))).toBe('DESCONHECIDO')
    expect(extrairCodigoErroBanco({ code: 'codigo com espaco e host' })).toBe('DESCONHECIDO')
  })

  it('falha com CONEXAO_AUSENTE quando nenhuma string de conexão está configurada', async () => {
    await expect(consultarHoraBanco({})).rejects.toMatchObject({
      name: 'ErroConexaoBanco',
      code: 'CONEXAO_AUSENTE',
    })
  })

  it('conecta, devolve a hora em ISO 8601 e fecha o cliente ao terminar', async () => {
    const { cliente, connect, end, query } = criarClienteFake({
      resposta: { rows: [{ hora: new Date('2026-11-20T18:15:30.000Z') }] },
    })
    const fabrica = vi.fn(() => cliente)

    const hora = await consultarHoraBanco(
      { HYPERDRIVE: { connectionString: 'postgres://local/hyperdrive' } },
      fabrica,
    )

    expect(fabrica).toHaveBeenCalledWith('postgres://local/hyperdrive')
    expect(connect).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledTimes(1)
    expect(end).toHaveBeenCalledTimes(1)
    expect(hora).toBe('2026-11-20T18:15:30.000Z')
  })

  it('fecha o cliente mesmo quando a consulta falha e preserva o código na causa do Drizzle', async () => {
    const erroQuery = Object.assign(new Error('falha interna'), { code: '57P01' })
    const { cliente, end } = criarClienteFake({ erroQuery })

    let capturado: unknown
    try {
      await consultarHoraBanco({ DATABASE_URL: 'postgres://local/desenvolvimento' }, () => cliente)
    } catch (erro) {
      capturado = erro
    }

    expect(capturado).toBeInstanceOf(Error)
    expect(extrairCodigoErroBanco(capturado)).toBe('57P01')
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('recusa resposta de hora inválida do banco', async () => {
    const { cliente, end } = criarClienteFake({ resposta: { rows: [{ hora: 'invalida' }] } })

    await expect(
      consultarHoraBanco({ DATABASE_URL: 'postgres://local/desenvolvimento' }, () => cliente),
    ).rejects.toBeInstanceOf(ErroConexaoBanco)
    expect(end).toHaveBeenCalledTimes(1)
  })
})

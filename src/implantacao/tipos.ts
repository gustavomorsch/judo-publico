import { sql, type SQL } from 'drizzle-orm'
import type { FuncaoTradutorTermos } from '../lib/dicionario.ts'
import type { BlocoId } from '../pacotes/tipos.ts'
import type { TransacaoNodePg } from '../servidor/transacao.ts'

export interface ContextoPassoSql {
  espacoId: string
  hojeLocalSql: SQL
}

export interface ContextoPassoImplantacao {
  tx: TransacaoNodePg
  espacoId: string
  dataHoje: string
}

export interface PassoImplantacao {
  id: string
  bloco: BlocoId
  ordem: number
  texto: (t: FuncaoTradutorTermos) => string
  motivo: (t: FuncaoTradutorTermos) => string
  link: string | null
  linkDemo?: boolean
  orientacao?: (t: FuncaoTradutorTermos) => string
  condicaoSql: (ctx: ContextoPassoSql) => SQL
  concluido: (contexto: ContextoPassoImplantacao) => Promise<boolean>
}

export function criarAvaliadorPasso(
  condicaoSql: (ctx: ContextoPassoSql) => SQL,
): (contexto: ContextoPassoImplantacao) => Promise<boolean> {
  return async (contexto) => {
    const condicao = condicaoSql({
      espacoId: contexto.espacoId,
      hojeLocalSql: sql`${contexto.dataHoje}::date`,
    })
    const resultado = await contexto.tx.execute<{ concluido: boolean }>(
      sql`select (${condicao}) as concluido`,
    )
    return Boolean(resultado.rows[0]?.concluido)
  }
}

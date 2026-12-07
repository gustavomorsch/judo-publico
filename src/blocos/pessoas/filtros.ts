import type { SQL } from 'drizzle-orm'
import type { BlocoId, TermoChave } from '../../pacotes/tipos.ts'

export interface ContextoFiltroSqlPessoas {
  espacoId: string
  aliasPessoa: string
  hojeLocalSql: SQL
  valor: string
}

export interface ContextoProjecaoSqlPessoas {
  aliasPessoa: string
}

// Contrato extensível para que outros blocos ofereçam filtros e projeções na lista de pessoas sem N+1 nem ciclos (PES.5).
export interface FiltroListaPessoas {
  id: string
  parametroUrl: string
  bloco: BlocoId
  termoRotulo?: TermoChave
  rotuloFixo?: string
  validarValor: (bruto: string) => string | null
  condicaoSql: (ctx: ContextoFiltroSqlPessoas) => SQL
  projecaoSql?: (ctx: ContextoProjecaoSqlPessoas) => SQL
}

import { sql } from 'drizzle-orm'

// Correção é auditoria: tanto ela quanto a progressão desfeita ficam fora do nível vigente.
// O registro anterior mantém sua data de concessão e o tempo já decorrido nele.
export function progressaoVigenteSql(alias: 'p' | 'pr' | 'progressoes') {
  const ref = sql.identifier(alias)
  return sql`
    ${ref}.origem <> 'correcao'
    and not exists (
      select 1 from public.progressoes correcao
      where correcao.espaco_id = ${ref}.espaco_id
        and correcao.pessoa_id = ${ref}.pessoa_id
        and correcao.corrige_id = ${ref}.id
        and correcao.origem = 'correcao'
    )
  `
}

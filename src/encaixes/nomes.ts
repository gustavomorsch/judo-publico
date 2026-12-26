import { sql } from 'drizzle-orm'
import type { TransacaoNodePg } from '../servidor/transacao.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function idsDosDados(eventos: ReadonlyArray<{ dados: Record<string, unknown> }>, campos: readonly string[]): string[] {
  const ids = new Set<string>()
  for (const evento of eventos) {
    for (const campo of campos) {
      const valor = evento.dados[campo]
      if (typeof valor === 'string' && PADRAO_UUID.test(valor)) ids.add(valor.toLowerCase())
    }
  }
  return [...ids]
}

// Nomes de uma tabela do espaço pelos ids, numa consulta (sob RLS da sessão). Só para as tabelas listadas.
export async function nomesPorId(
  tx: TransacaoNodePg,
  tabela: 'pessoas' | 'grupos' | 'locais' | 'niveis' | 'eventos_espaco',
  espacoId: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const lista = `{${ids.join(',')}}`
  const res = await tx.execute<{ id: string; nome: string }>(sql`
    select id::text as id, nome
    from ${sql.identifier('public')}.${sql.identifier(tabela)}
    where espaco_id = ${espacoId}::uuid
      and id = any(${lista}::uuid[])
  `)
  return new Map(res.rows.map((linha) => [linha.id, linha.nome]))
}

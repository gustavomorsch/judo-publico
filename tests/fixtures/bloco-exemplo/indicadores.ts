import { sql } from 'drizzle-orm'
import type { Indicador } from '../../../src/indicadores/tipos.ts'

// Bloco de exemplo usado no teste do CA5 (GES.1): entra no catálogo sem alterar nenhum arquivo de src/blocos/gestao.
export const INDICADORES_EXEMPLO: readonly Indicador[] = [
  {
    id: 'exemplo.total_locais',
    bloco: 'agenda',
    nome: (t) => `${t('local', { plural: true, maiuscula: true })} cadastrados`,
    unidade: 'numero',
    sentidoBom: 'subir',
    papelMinimo: 'equipe',
    async calcular(contexto) {
      const res = await contexto.tx.execute<{ total: number }>(sql`
        select count(*)::int as total
        from public.locais l
        where l.espaco_id = ${contexto.espacoId}::uuid
      `)
      return Number(res.rows[0]?.total ?? 0)
    },
  },
]

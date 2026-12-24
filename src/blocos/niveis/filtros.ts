import { sql } from 'drizzle-orm'
import type { FiltroListaPessoas } from '../pessoas/index.ts'
import { progressaoVigenteSql } from './progressao-vigente.ts'

const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Filtro de nível atual (progressão mais recente, mesma ordenação de nivelAtual no NIV.1) para a lista de pessoas (PES.5).
export const filtroNivelListaPessoas: FiltroListaPessoas = {
  id: 'nivel',
  parametroUrl: 'nivel',
  bloco: 'niveis',
  termoRotulo: 'nivel',
  validarValor(bruto: string): string | null {
    const limpo = bruto.trim().toLowerCase()
    return PADRAO_UUID.test(limpo) ? limpo : null
  },
  valorDisponivelSql({ espacoId, valor }) {
    return sql`exists (
      select 1 from public.niveis n
      where n.espaco_id = ${espacoId}::uuid and n.id = ${valor}::uuid and n.ativo
    )`
  },
  condicaoSql({ aliasPessoa, valor }) {
    const refEspaco = sql.raw(`${aliasPessoa}.espaco_id`)
    const refPessoa = sql.raw(`${aliasPessoa}.id`)
    return sql`
      (
        select pr.nivel_id
        from public.progressoes pr
        where pr.espaco_id = ${refEspaco}
          and pr.pessoa_id = ${refPessoa}
          and ${progressaoVigenteSql('pr')}
        order by pr.concedida_em desc, pr.criado_em desc, pr.id desc
        limit 1
      ) = ${valor}::uuid
    `
  },
  projecaoSql({ aliasPessoa }) {
    const refEspaco = sql.raw(`${aliasPessoa}.espaco_id`)
    const refPessoa = sql.raw(`${aliasPessoa}.id`)
    return sql`
      (
        select jsonb_build_object(
          'id', n.id::text,
          'nome', n.nome,
          'cor', n.cor
        )
        from public.progressoes pr
        inner join public.niveis n
          on n.espaco_id = pr.espaco_id
         and n.id = pr.nivel_id
        where pr.espaco_id = ${refEspaco}
          and pr.pessoa_id = ${refPessoa}
          and ${progressaoVigenteSql('pr')}
        order by pr.concedida_em desc, pr.criado_em desc, pr.id desc
        limit 1
      )
    `
  },
}

export const FILTROS_LISTA_PESSOAS_NIVEIS: readonly FiltroListaPessoas[] = [
  filtroNivelListaPessoas,
]

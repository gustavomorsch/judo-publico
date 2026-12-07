import { sql } from 'drizzle-orm'
import type { Encaixe } from '../../encaixes/tipos.ts'

// Cartão no Hoje do dono com a contagem de famílias com termos obrigatórios pendentes (DOC.3).
// Consulta agregada única na mesma transação do pedido; equipe não executa (papelMinimo: 'dono').
export const ENCAIXES_DOCUMENTOS: readonly Encaixe[] = [
  {
    id: 'documentos.aceites_pendentes',
    tela: 'hoje',
    bloco: 'documentos',
    prioridade: 15,
    papelMinimo: 'dono',
    async carregar(ctx) {
      const res = await ctx.tx.execute<{ total_familias: number; total_pessoas: number }>(sql`
        with ativos_pendentes as (
          select distinct v.pessoa_id
          from public.vinculos v
          inner join public.termos t
            on t.espaco_id = v.espaco_id
           and t.obrigatorio
          inner join lateral (
            select tv.id
            from public.termo_versoes tv
            where tv.espaco_id = t.espaco_id
              and tv.termo_id = t.id
            order by tv.versao desc
            limit 1
          ) tv on true
          where v.espaco_id = ${ctx.espacoId}::uuid
            and v.inicio_em <= ${ctx.dataHoje}::date
            and (v.fim_em is null or v.fim_em > ${ctx.dataHoje}::date)
            and not exists (
              select 1
              from public.aceites a
              where a.espaco_id = v.espaco_id
                and a.termo_versao_id = tv.id
                and a.em_nome_de = v.pessoa_id
            )
        ),
        por_familia as (
          select
            ap.pessoa_id,
            (
              select r.relacionada_id
              from public.relacoes r
              inner join public.pessoas resp
                on resp.espaco_id = r.espaco_id
               and resp.id = r.relacionada_id
              where r.espaco_id = ${ctx.espacoId}::uuid
                and r.pessoa_id = ap.pessoa_id
              order by r.contato_principal desc, (resp.telefone is not null) desc, r.criado_em asc, r.id asc
              limit 1
            ) as responsavel_id
          from ativos_pendentes ap
        )
        select
          count(distinct coalesce('r:' || responsavel_id::text, 'p:' || pessoa_id::text))::int as total_familias,
          count(*)::int as total_pessoas
        from por_familia
      `)

      const totalFamilias = Number(res.rows[0]?.total_familias ?? 0)
      const totalPessoas = Number(res.rows[0]?.total_pessoas ?? 0)
      if (totalFamilias === 0) return []

      const baseFamilia =
        totalFamilias === 1 ? 'família aguardando aceite' : 'famílias aguardando aceite'
      const detalhePessoas =
        totalPessoas > totalFamilias
          ? ` (${totalPessoas.toLocaleString('pt-BR')} ${ctx.t('cliente', { plural: totalPessoas !== 1 })})`
          : ''

      return [
        {
          id: 'documentos.aceites_pendentes',
          encaixeId: 'documentos.aceites_pendentes',
          bloco: 'documentos',
          prioridade: 15,
          titulo: 'Consentimentos pendentes',
          conteudo: {
            tipo: 'indicador',
            valor: totalFamilias.toLocaleString('pt-BR'),
            descricao: `${baseFamilia}${detalhePessoas}`,
          },
          acao: {
            rotulo: 'Ver pendentes',
            destino: '/termos/pendentes',
          },
        },
      ]
    },
  },
]

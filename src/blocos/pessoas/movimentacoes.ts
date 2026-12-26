import { sql } from 'drizzle-orm'
import type { MotivoSaidaVinculo } from '../../pacotes/tipos.ts'
import type { TransacaoNodePg } from '../../servidor/transacao.ts'

export interface MovimentacaoBanco {
  pessoaId: string
  dia: string
  // Grupos em que a pessoa entrou, ou de que saiu, naquele dia.
  gruposIds: string[]
}

export interface EntradaBanco extends MovimentacaoBanco {
  // Já tinha passado pela escola antes e voltou.
  retorno: boolean
}

export interface SaidaBanco extends MovimentacaoBanco {
  motivo: MotivoSaidaVinculo
}

// Entradas e saídas do espaço no intervalo, com as duas pontas incluídas (GES.3).
// Vínculos que se sobrepõem ou se emendam formam uma permanência só: trocar de grupo, ou sair de um grupo e
// continuar em outro, não é entrada nem saída. Assim, os ativos na véspera do início, mais as entradas,
// menos as saídas, dão sempre os ativos no fim, com a mesma regra de contarPessoasAtivasNoBanco.
export async function listarMovimentacoesNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  { inicio, fim }: { inicio: string; fim: string },
): Promise<{ entradas: EntradaBanco[]; saidas: SaidaBanco[] }> {
  const { rows } = await tx.execute<{
    pessoa_id: string
    ordem: number
    inicio_em: string
    fim_em: string | null
    entrou: boolean
    saiu: boolean
    grupos_inicio: string[]
    grupos_fim: string[]
    motivo: MotivoSaidaVinculo | null
  }>(sql`
    with periodos as (
      -- Vínculo aberto e encerrado no mesmo dia nunca esteve ativo.
      select v.id, v.pessoa_id, v.grupo_id, v.inicio_em, v.motivo_saida,
        coalesce(v.fim_em, 'infinity'::date) as fim_em
      from public.vinculos v
      inner join public.pessoas p on p.espaco_id = v.espaco_id and p.id = v.pessoa_id
      where v.espaco_id = ${espacoId}::uuid
        and (v.fim_em is null or v.fim_em > v.inicio_em)
    ),
    marcados as (
      select *, max(fim_em) over (
        partition by pessoa_id order by inicio_em, fim_em, id
        rows between unbounded preceding and 1 preceding
      ) as fim_anterior
      from periodos
    ),
    numerados as (
      select *, count(*) filter (where fim_anterior is null or inicio_em > fim_anterior) over (
        partition by pessoa_id order by inicio_em, fim_em, id
      ) as ordem
      from marcados
    ),
    limites as (
      select *,
        min(inicio_em) over (partition by pessoa_id, ordem) as inicio_permanencia,
        max(fim_em) over (partition by pessoa_id, ordem) as fim_permanencia
      from numerados
    )
    select
      pessoa_id::text,
      ordem::int,
      to_char(inicio_permanencia, 'YYYY-MM-DD') as inicio_em,
      case when isfinite(fim_permanencia) then to_char(fim_permanencia, 'YYYY-MM-DD') end as fim_em,
      inicio_permanencia between ${inicio}::date and ${fim}::date as entrou,
      fim_permanencia between ${inicio}::date and ${fim}::date as saiu,
      coalesce(json_agg(grupo_id::text) filter (where inicio_em = inicio_permanencia), '[]') as grupos_inicio,
      coalesce(json_agg(grupo_id::text) filter (where fim_em = fim_permanencia), '[]') as grupos_fim,
      -- Se dois vínculos acabam no mesmo dia, o motivo da saída prevalece sobre o de troca.
      (array_agg(motivo_saida order by motivo_saida = 'troca_de_grupo', id desc)
        filter (where fim_em = fim_permanencia))[1] as motivo
    from limites
    where inicio_permanencia between ${inicio}::date and ${fim}::date
       or fim_permanencia between ${inicio}::date and ${fim}::date
    group by pessoa_id, ordem, inicio_permanencia, fim_permanencia
    order by pessoa_id, ordem
  `)

  const maisRecentePrimeiro = (a: MovimentacaoBanco, b: MovimentacaoBanco) => b.dia.localeCompare(a.dia)
  return {
    entradas: rows
      .filter((linha) => linha.entrou)
      .map((linha) => ({
        pessoaId: linha.pessoa_id,
        dia: linha.inicio_em,
        gruposIds: linha.grupos_inicio,
        retorno: Number(linha.ordem) > 1,
      }))
      .sort(maisRecentePrimeiro),
    saidas: rows
      .filter((linha) => linha.saiu)
      .map((linha) => ({
        pessoaId: linha.pessoa_id,
        dia: linha.fim_em!,
        gruposIds: linha.grupos_fim,
        motivo: linha.motivo!,
      }))
      .sort(maisRecentePrimeiro),
  }
}

// Grupos em que cada pessoa tem vínculo ativo no dia. Só devolve as pessoas pedidas.
export async function listarGruposAtivosDasPessoasNoBanco(
  tx: TransacaoNodePg,
  espacoId: string,
  dia: string,
  pessoasIds: readonly string[],
): Promise<Map<string, string[]>> {
  if (pessoasIds.length === 0) return new Map()
  const { rows } = await tx.execute<{ pessoa_id: string; grupos: string[] }>(sql`
    select v.pessoa_id::text, json_agg(distinct v.grupo_id::text) as grupos
    from public.vinculos v
    where v.espaco_id = ${espacoId}::uuid
      and v.pessoa_id in (select x::uuid from jsonb_array_elements_text(${JSON.stringify(pessoasIds)}::jsonb) as x)
      and v.inicio_em <= ${dia}::date
      and (v.fim_em is null or v.fim_em > ${dia}::date)
    group by v.pessoa_id
  `)
  return new Map(rows.map((linha) => [linha.pessoa_id, linha.grupos]))
}

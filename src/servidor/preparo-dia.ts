import { sql, type SQL } from 'drizzle-orm'
import type { PreparoDia, ListaDia } from '../lib/preparo-dia.ts'
import { obterPadraoPresencaPacote } from '../lib/presencas.ts'
import type { ContextoSessao } from './transacao.ts'
import { obterPacote } from '../pacotes/index.ts'
import type { ExecutorTransacaoPresenca } from '../blocos/presenca/index.ts'

// Projeção transversal no servidor: a rota do bloco não lê tabelas de outros blocos.
export function alertaPessoaSql(espacoId: SQL, pessoaId: SQL, grupoId: SQL): SQL {
  return sql`privado.pode_acessar_grupo(${grupoId}, true) and exists (
    select 1 from public.observacoes o where o.espaco_id = ${espacoId} and o.pessoa_id = ${pessoaId} and o.saude
  )`
}

// Uma consulta sob RLS. O navegador nunca recebe texto de observação.
export async function prepararDia(executar: ExecutorTransacaoPresenca, contexto: ContextoSessao, agora = new Date()): Promise<PreparoDia> {
  return executar(contexto, async tx => {
    const resultado = await tx.execute<{ dia: string; fuso: string; pacote: string; listas: Omit<ListaDia, 'padraoSituacao'>[] }>(sql`
      with espaco as (
        select e.id, e.fuso, e.pacote_id, e.blocos_ligados,
          (${agora.toISOString()}::timestamptz at time zone e.fuso)::date as dia
        from public.espacos e where e.id = ${contexto.espacoId}::uuid
      ), compromissos_dia as (
        select c.*, g.nome as grupo_nome, l.nome as local_nome
        from public.compromissos c join espaco e on e.id = c.espaco_id and e.dia = c.dia
        join public.locais l on l.espaco_id = c.espaco_id and l.id = c.local_id
        left join public.grupos g on g.espaco_id = c.espaco_id and g.id = c.grupo_id
      )
      select to_char(e.dia, 'YYYY-MM-DD') as dia, e.fuso, e.pacote_id as pacote,
        coalesce((select jsonb_agg(jsonb_build_object(
          'compromisso', jsonb_build_object('id', c.id, 'grupoId', c.grupo_id, 'grupoNome', c.grupo_nome,
            'localId', c.local_id, 'localNome', c.local_nome, 'dia', to_char(c.dia, 'YYYY-MM-DD'),
            'horaInicio', to_char(c.hora_inicio, 'HH24:MI'), 'duracaoMin', c.duracao_min,
            'situacao', c.situacao, 'tipo', c.tipo, 'motivoCancelamento', null),
          'pessoas', coalesce((select jsonb_agg(jsonb_build_object(
            'pessoaId', p.id, 'nome', p.nome,
            'nivel', case when 'niveis' = any(e.blocos_ligados) then (
              select jsonb_build_object('id', n.id, 'nome', n.nome, 'cor', n.cor)
              from public.progressoes pg join public.niveis n on n.espaco_id = pg.espaco_id and n.id = pg.nivel_id
              where pg.espaco_id = p.espaco_id and pg.pessoa_id = p.id
                and pg.origem <> 'correcao' and not exists (
                  select 1 from public.progressoes co
                  where co.espaco_id = pg.espaco_id and co.corrige_id = pg.id and co.origem = 'correcao'
                )
              order by pg.concedida_em desc, pg.criado_em desc, pg.id desc limit 1
            ) else null end,
            'temAlerta', ${alertaPessoaSql(sql`p.espaco_id`, sql`p.id`, sql`c.grupo_id`)}
          ) order by lower(p.nome), p.id) from public.pessoas p
          where p.espaco_id = c.espaco_id and exists (
            select 1 from public.vinculos v where v.espaco_id = p.espaco_id and v.pessoa_id = p.id
              and (c.grupo_id is null or v.grupo_id = c.grupo_id)
              and v.inicio_em <= c.dia and (v.fim_em is null or v.fim_em > c.dia)
          )), '[]'::jsonb),
          'registros', coalesce((select jsonb_agg(jsonb_build_object('pessoaId', pa.pessoa_id,
            'situacao', pa.situacao, 'marcadoEm', to_char(pa.marcado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
            from public.presenca_atual pa where pa.espaco_id = c.espaco_id and pa.compromisso_id = c.id
              and pa.pessoa_id is not null), '[]'::jsonb),
          'visitantes', coalesce((select jsonb_agg(jsonb_build_object('id', pa.id,
            'nome', pa.nome_visitante, 'situacao', pa.situacao,
            'marcadoEm', to_char(pa.marcado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
            order by pa.marcado_em, pa.id)
            from public.presenca_atual pa where pa.espaco_id = c.espaco_id and pa.compromisso_id = c.id
              and pa.nome_visitante is not null
              and not exists (
                select 1 from privado.experimentais_dos_compromissos(array[c.id]) ex
                where ex.oportunidade_id = pa.oportunidade_id
              )
              and (
                pa.pessoa_id is null
                or not exists (
                  select 1 from public.vinculos v
                  where v.espaco_id = c.espaco_id
                    and v.pessoa_id = pa.pessoa_id
                    and (c.grupo_id is null or v.grupo_id = c.grupo_id)
                    and v.inicio_em <= c.dia
                    and (v.fim_em is null or v.fim_em > c.dia)
                )
              )), '[]'::jsonb),
          'experimentais', coalesce((
            select jsonb_agg(jsonb_build_object(
              'oportunidadeId', ex.oportunidade_id::text,
              'nome', ex.nome,
              'veio', ex.situacao = 'experimental',
              'marcadoEm', to_char(ex.marcado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            ) order by lower(ex.nome), ex.oportunidade_id)
            from privado.experimentais_dos_compromissos(array[c.id]) ex
          ), '[]'::jsonb)
        ) order by c.hora_inicio, c.id) from compromissos_dia c), '[]'::jsonb) as listas
      from espaco e
    `)
    const linha = resultado.rows[0]!
    return { usuarioId: contexto.usuarioId, espacoId: contexto.espacoId, dia: linha.dia, fuso: linha.fuso, listas: linha.listas.map(lista => ({
      ...lista, padraoSituacao: obterPadraoPresencaPacote(obterPacote(linha.pacote)),
      pessoas: lista.pessoas.sort((a,b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }) || a.pessoaId.localeCompare(b.pessoaId)),
    })) }
  })
}

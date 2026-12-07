import { sql } from 'drizzle-orm'
import { criarAvaliadorPasso, type PassoImplantacao } from '../../implantacao/tipos.ts'

const condicaoClientesComResponsaveis: PassoImplantacao['condicaoSql'] = ({
  espacoId,
  hojeLocalSql,
}) => sql`
  exists (
    select 1
    from public.vinculos v
    inner join public.relacoes r
      on r.espaco_id = v.espaco_id
     and r.pessoa_id = v.pessoa_id
    inner join public.pessoas resp
      on resp.espaco_id = r.espaco_id
     and resp.id = r.relacionada_id
    where v.espaco_id = ${espacoId}::uuid
      and v.inicio_em <= ${hojeLocalSql}
      and (v.fim_em is null or v.fim_em > ${hojeLocalSql})
      and resp.telefone is not null
  )
`

export const PASSOS_IMPLANTACAO_PESSOAS: readonly PassoImplantacao[] = [
  {
    id: 'pessoas.clientes_com_responsaveis',
    bloco: 'pessoas',
    ordem: 30,
    texto: (t) =>
      `Cadastrar ${t('cliente', { plural: true })} com ${t('contato_relacionado', { plural: true })}`,
    motivo: (t) =>
      `Sem ${t('cliente', { plural: true })} com ${t('contato_relacionado', { plural: true })} e telefone, não dá para enviar avisos para a família`,
    link: '/clientes/novo',
    condicaoSql: condicaoClientesComResponsaveis,
    concluido: criarAvaliadorPasso(condicaoClientesComResponsaveis),
  },
]

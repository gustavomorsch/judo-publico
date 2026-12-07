import { sql } from 'drizzle-orm'
import { criarAvaliadorPasso, type PassoImplantacao } from '../../implantacao/tipos.ts'
import { flexaoGenero } from '../../lib/implantacao.ts'

const condicaoLocais: PassoImplantacao['condicaoSql'] = ({ espacoId }) => sql`
  exists (
    select 1
    from public.locais l
    where l.espaco_id = ${espacoId}::uuid
      and l.ativo = true
  )
`

const condicaoGrupos: PassoImplantacao['condicaoSql'] = ({ espacoId, hojeLocalSql }) => sql`
  exists (
    select 1
    from public.grupos g
    where g.espaco_id = ${espacoId}::uuid
      and (g.fim_em is null or g.fim_em > ${hojeLocalSql})
  )
`

export const PASSOS_IMPLANTACAO_AGENDA: readonly PassoImplantacao[] = [
  {
    id: 'agenda.locais',
    bloco: 'agenda',
    ordem: 10,
    texto: (t) => `Cadastrar ${t('local', { plural: true })}`,
    motivo: (t) =>
      `Sem ${t('local', { plural: true })}, não dá para organizar onde acontecem ${t('compromisso', { plural: true, artigo: true })}`,
    link: '/locais',
    condicaoSql: condicaoLocais,
    concluido: criarAvaliadorPasso(condicaoLocais),
  },
  {
    id: 'agenda.grupos',
    bloco: 'agenda',
    ordem: 20,
    texto: (t) => `Cadastrar ${t('grupo', { plural: true })}`,
    motivo: (t) =>
      `Sem ${t('grupo', { plural: true })} ${flexaoGenero(t, 'grupo', 'cadastrados', 'cadastradas')}, não dá para fazer ${t('presenca', { artigo: true })}`,
    link: '/grupos',
    condicaoSql: condicaoGrupos,
    concluido: criarAvaliadorPasso(condicaoGrupos),
  },
]

import { sql } from 'drizzle-orm'
import { criarAvaliadorPasso, type PassoImplantacao } from '../../implantacao/tipos.ts'
import { flexaoGenero } from '../../lib/implantacao.ts'

const condicaoPrimeiroRegistroPresenca: PassoImplantacao['condicaoSql'] = ({ espacoId }) => sql`
  exists (
    select 1
    from public.presencas p
    where p.espaco_id = ${espacoId}::uuid
  )
`

export const PASSOS_IMPLANTACAO_PRESENCA: readonly PassoImplantacao[] = [
  {
    id: 'presenca.primeiro_registro',
    bloco: 'presenca',
    ordem: 50,
    texto: (t) =>
      `Fazer ${flexaoGenero(t, 'presenca', 'o primeiro', 'a primeira')} ${t('presenca')}`,
    motivo: (t) =>
      `Sem registrar ${t('presenca', { artigo: true })}, não dá para acompanhar quem está vindo e quem parou de aparecer`,
    link: '/demo/agenda',
    linkDemo: true,
    condicaoSql: condicaoPrimeiroRegistroPresenca,
    concluido: criarAvaliadorPasso(condicaoPrimeiroRegistroPresenca),
  },
]

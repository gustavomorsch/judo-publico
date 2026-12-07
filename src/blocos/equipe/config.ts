import { sql } from 'drizzle-orm'
import { criarAvaliadorPasso, type PassoImplantacao } from '../../implantacao/tipos.ts'
import { FORMAS_CONTRATO_EQUIPE, FUNCOES_CONTRATO_EQUIPE } from '../../lib/equipe.ts'
import type { Pacote } from '../../pacotes/tipos.ts'
import { esquemaConfiguracaoEquipePacote, type ConfiguracaoEquipePacote } from './validacao.ts'

export function lerConfiguracaoEquipePacote(
  pacote: Pick<Pacote, 'configuracao'> | undefined,
): ConfiguracaoEquipePacote {
  const bruto = pacote?.configuracao?.equipe
  if (bruto === undefined) {
    return {
      funcoes: FUNCOES_CONTRATO_EQUIPE,
      formas: FORMAS_CONTRATO_EQUIPE,
    }
  }
  const validado = esquemaConfiguracaoEquipePacote.safeParse(bruto)
  if (!validado.success) {
    throw new Error('Configuração de equipe do pacote inválida.')
  }
  return validado.data
}

const condicaoPessoasEquipe: PassoImplantacao['condicaoSql'] = ({ espacoId }) => sql`
  exists (
    select 1
    from public.contratos_equipe ce
    where ce.espaco_id = ${espacoId}::uuid
      and ce.fim_em is null
  )
`

export const PASSOS_IMPLANTACAO_EQUIPE: readonly PassoImplantacao[] = [
  {
    id: 'equipe.pessoas_equipe',
    bloco: 'equipe',
    ordem: 25,
    texto: (t) => `Cadastrar ${t('pessoa_equipe', { plural: true })}`,
    motivo: (t) =>
      `Sem ${t('pessoa_equipe', { plural: true })}, só você consegue abrir ${t('presenca', { artigo: true })} e acompanhar ${t('grupo', { plural: true, artigo: true })}`,
    link: '/equipe',
    condicaoSql: condicaoPessoasEquipe,
    concluido: criarAvaliadorPasso(condicaoPessoasEquipe),
  },
]

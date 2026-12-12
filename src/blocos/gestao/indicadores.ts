import type { Indicador } from '../../indicadores/tipos.ts'
import { obterReferenciasEmAtrasoNoBanco } from '../dinheiro/index.ts'
import { contarPessoasAtivasExcluindoNoBanco } from '../pessoas/index.ts'

export const INDICADORES_GESTAO: readonly Indicador[] = [
  {
    id: 'gestao.clientes_ativos_em_dia',
    bloco: 'gestao',
    blocosNecessarios: ['pessoas', 'dinheiro'],
    nome: (t) => `${t('cliente', { plural: true, maiuscula: true })} ativos com pagamento em dia`,
    unidade: 'numero',
    sentidoBom: 'subir',
    papelMinimo: 'dono',
    async calcular(contexto, periodo) {
      const atrasos = await obterReferenciasEmAtrasoNoBanco(
        contexto.tx,
        contexto.espacoId,
        periodo.dataReferencia,
      )
      return contarPessoasAtivasExcluindoNoBanco(
        contexto.tx,
        contexto.espacoId,
        periodo.dataReferencia,
        {
          pessoasIds: atrasos.pagadoresIds,
          vinculosIds: atrasos.vinculosIds,
        },
      )
    },
  },
]

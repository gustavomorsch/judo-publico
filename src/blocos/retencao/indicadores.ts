import type { Indicador } from '../../indicadores/tipos.ts'
import { consultarRiscosAltosNoBanco, obterUltimoCalculoRiscosNoBanco } from './servico.ts'

export const INDICADORES_RETENCAO: readonly Indicador[] = [
  {
    id: 'retencao.em_risco',
    bloco: 'presenca',
    nome: (t) => `${t('cliente', { plural: true, maiuscula: true })} em risco`,
    unidade: 'numero',
    sentidoBom: 'descer',
    papelMinimo: 'dono',
    async calcular(contexto, periodo) {
      // riscos guarda só o retrato de hoje: não há valor para outro mês, nem antes do primeiro cálculo.
      if (periodo.mes !== contexto.dataHoje.slice(0, 7)) return null
      if (!(await obterUltimoCalculoRiscosNoBanco(contexto.tx, contexto.espacoId, contexto.agora))) return null
      return (await consultarRiscosAltosNoBanco(contexto.tx, contexto))?.total ?? null
    },
  },
]

// Registro central de indicadores por bloco (GES.1), fora de src/blocos/ para evitar ciclos.
import { INDICADORES_ATENDIMENTO } from '../blocos/atendimento/index.ts'
import { INDICADORES_DINHEIRO } from '../blocos/dinheiro/index.ts'
import { INDICADORES_GESTAO } from '../blocos/gestao/index.ts'
import { INDICADORES_NIVEIS } from '../blocos/niveis/index.ts'
import { INDICADORES_PESSOAS } from '../blocos/pessoas/index.ts'
import { INDICADORES_PRESENCA } from '../blocos/presenca/index.ts'
import { INDICADORES_RETENCAO } from '../blocos/retencao/index.ts'
import type { Indicador } from './tipos.ts'

export {
  indicadorElegivel,
  type BlocoIndicador,
  type ContextoIndicador,
  type Indicador,
} from './tipos.ts'

export function montarCatalogoIndicadores(
  grupos: ReadonlyArray<readonly Indicador[]>,
): readonly Indicador[] {
  const catalogo: Indicador[] = []
  const idsVistos = new Set<string>()
  for (const lista of grupos) {
    for (const indicador of lista) {
      if (idsVistos.has(indicador.id)) {
        throw new Error(`Indicador duplicado no catálogo: ${indicador.id}`)
      }
      idsVistos.add(indicador.id)
      catalogo.push(indicador)
    }
  }
  return Object.freeze(catalogo)
}

export const INDICADORES_PRODUCAO: readonly Indicador[] = montarCatalogoIndicadores([
  INDICADORES_GESTAO,
  INDICADORES_PESSOAS,
  INDICADORES_PRESENCA,
  INDICADORES_DINHEIRO,
  INDICADORES_RETENCAO,
  INDICADORES_NIVEIS,
  INDICADORES_ATENDIMENTO,
])

// Registro central de ganchos aoCriarEspaco por bloco (NUC.5), fora de src/blocos/ para evitar ciclos.
import { aoCriarEspacoDinheiro } from '../blocos/dinheiro/index.ts'
import { aoCriarEspacoDocumentos } from '../blocos/documentos/index.ts'
import { aoCriarEspacoNiveis } from '../blocos/niveis/index.ts'
import { aoCriarEspacoNucleo } from '../blocos/nucleo/index.ts'
import type { MapaGanchosCriacaoEspaco } from './tipos.ts'

export type { GanchoAoCriarEspaco, MapaGanchosCriacaoEspaco } from './tipos.ts'

export const GANCHOS_CRIACAO_ESPACO: MapaGanchosCriacaoEspaco = {
  nucleo: aoCriarEspacoNucleo,
  niveis: aoCriarEspacoNiveis,
  documentos: aoCriarEspacoDocumentos,
  dinheiro: aoCriarEspacoDinheiro,
}

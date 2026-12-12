import { papelAtendeMinimo, type PapelMembro } from '../blocos/nucleo/index.ts'
import type { FuncaoTradutorTermos } from '../lib/dicionario.ts'
import type {
  PeriodoIndicador,
  SentidoBomIndicador,
  UnidadeIndicador,
} from '../lib/indicadores.ts'
import type { BlocoId } from '../pacotes/tipos.ts'
import type { TransacaoNodePg } from '../servidor/transacao.ts'

export type BlocoIndicador = BlocoId | 'gestao' | (string & {})

export interface ContextoIndicador {
  espacoId: string
  usuarioId: string
  papel: PapelMembro
  fuso: string
  dataHoje: string
  agora: Date
  blocosLigados: readonly BlocoId[]
  t: FuncaoTradutorTermos
  tx: TransacaoNodePg
}

export interface Indicador {
  readonly id: string
  readonly bloco: BlocoIndicador
  readonly blocosNecessarios?: readonly BlocoId[]
  readonly nome: (t: FuncaoTradutorTermos) => string
  readonly unidade: UnidadeIndicador
  readonly sentidoBom: SentidoBomIndicador
  readonly papelMinimo: PapelMembro
  calcular(contexto: ContextoIndicador, periodo: PeriodoIndicador): Promise<number | null>
}

export function indicadorElegivel(
  indicador: Pick<Indicador, 'bloco' | 'blocosNecessarios' | 'papelMinimo'>,
  papel: PapelMembro,
  blocosLigados: readonly string[],
): boolean {
  if (!papelAtendeMinimo(papel, indicador.papelMinimo)) {
    return false
  }
  const obrigatorios = indicador.blocosNecessarios ?? [indicador.bloco]
  return obrigatorios.every((bloco) => blocosLigados.includes(bloco))
}

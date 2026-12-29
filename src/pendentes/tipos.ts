// Contrato das fontes de pendentes por bloco (ATD.4), no padrão de src/encaixes e src/indicadores.
import type { PapelMembro } from '../blocos/nucleo/index.ts'
import type { FuncaoTradutorTermos } from '../lib/dicionario.ts'
import type { BlocoId } from '../pacotes/tipos.ts'
import type { TransacaoNodePg } from '../servidor/transacao.ts'

export interface ContextoPendentes {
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

export interface ItemPendenteBruto {
  id: string
  titulo: string
  tipo: string
  esperandoDesde: Date
  vistoAte: Date
  linkConversa: string | null
}

export type ResultadoResolverPendente =
  | { ok: true; jaResolvido: boolean; temMaisRecente?: boolean }
  | {
      ok: false
      status: 400 | 403 | 404 | 409
      code: 'VALIDATION_FAILED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
      message: string
    }

export interface FontePendentes {
  readonly id: string
  readonly bloco: BlocoId
  readonly papelMinimo: PapelMembro
  listar(contexto: ContextoPendentes, parametros: { limite: number }): Promise<ItemPendenteBruto[]>
  contar(contexto: ContextoPendentes): Promise<number>
  resolver(
    contexto: ContextoPendentes,
    entrada: { itemId: string; vistoAte: Date },
  ): Promise<ResultadoResolverPendente>
}

import type { BlocoId, Pacote } from '../pacotes/tipos.ts'
import type { TransacaoNodePg } from '../servidor/transacao.ts'

export type GanchoAoCriarEspaco = (tx: TransacaoNodePg, pacote: Pacote) => Promise<void>
export type MapaGanchosCriacaoEspaco = Partial<Record<BlocoId, GanchoAoCriarEspaco>>

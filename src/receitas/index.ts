// Registro central das receitas prontas (AUT.2), fora de src/blocos/ para evitar ciclos: a ação de uma receita
// chama a porta de qualquer bloco. As receitas do pacote entram aqui a partir da AUT.3.
import type { DefinicaoReceita } from '../blocos/automacoes/index.ts'
import { receitaCuidado } from './cuidado.ts'
import { receitaTeste } from './teste.ts'

export const RECEITAS_PRODUCAO: readonly DefinicaoReceita[] = [receitaCuidado]

// A receita de teste só é conhecida em desenvolvimento e teste. Ambiente ausente ou outro valor conta como produção.
export function receitasDoAmbiente(ambiente: string | undefined): readonly DefinicaoReceita[] {
  return ambiente === 'desenvolvimento' || ambiente === 'teste'
    ? [...RECEITAS_PRODUCAO, receitaTeste]
    : RECEITAS_PRODUCAO
}

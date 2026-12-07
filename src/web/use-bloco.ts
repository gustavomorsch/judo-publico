import { useCallback } from 'react'
import { blocoLigado } from '@/lib/blocos'
import type { BlocoId } from '@/pacotes/tipos'
import type { EspacoUsuario } from './espacos-api'

// Guarda de apresentação. A API revalida o contexto e a configuração do espaço.
export function useBloco(espaco: Pick<EspacoUsuario, 'blocosLigados'> | null | undefined) {
  const ligado = useCallback((bloco: BlocoId) => espaco ? blocoLigado(espaco, bloco) : false, [espaco])
  return { ligado }
}

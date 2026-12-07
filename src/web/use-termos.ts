import { useMemo } from 'react'
import {
  criarTradutor,
  obterDicionarioPacote,
  resolverDicionario,
  sanitizarTrocasDicionario,
  type DicionarioPacote,
  type FuncaoTradutorTermos,
  type TermoChave,
  type TrocasDicionarioEspaco,
} from '@/lib/dicionario'
import type { EspacoUsuario } from './espacos-api'

export interface ResultadoUseTermos {
  t: FuncaoTradutorTermos
  dicionario: DicionarioPacote
  dicionarioPacote: DicionarioPacote
  trocas: TrocasDicionarioEspaco
  personalizado: (chave: TermoChave) => boolean
}

export function useTermos(
  espaco: Pick<EspacoUsuario, 'pacoteId' | 'dicionario'> | null | undefined,
): ResultadoUseTermos {
  const pacoteId = espaco?.pacoteId
  const trocasBrutas = espaco?.dicionario

  return useMemo(() => {
    const dicionarioPacote = obterDicionarioPacote(pacoteId)
    const trocas = sanitizarTrocasDicionario(trocasBrutas)
    const dicionario = resolverDicionario(pacoteId, trocas)
    const t = criarTradutor(dicionario)
    return {
      t,
      dicionario,
      dicionarioPacote,
      trocas,
      personalizado: (chave: TermoChave) => Boolean(trocas[chave]),
    }
  }, [pacoteId, trocasBrutas])
}

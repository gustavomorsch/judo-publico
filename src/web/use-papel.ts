import { useCallback } from 'react'
import type { PapelMembro } from '@/blocos/nucleo'
import { papelAtendeMinimo } from '@/lib/papeis'
import type { EspacoUsuario } from './espacos-api'

// O espaço vem da resposta validada pelo servidor (ou do contexto offline já existente).
// Esta guarda de apresentação não substitui a autorização da API.
export function usePapel(espaco: Pick<EspacoUsuario, 'papel'> | null | undefined) {
  const papel = espaco?.papel ?? null
  const pode = useCallback((papelMinimo: PapelMembro) => papelAtendeMinimo(papel, papelMinimo), [papel])
  return { papel, pode }
}

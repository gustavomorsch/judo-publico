import { BLOCOS, type BlocoId } from '../pacotes/tipos.ts'

// Guarda compartilhada e pura. Não importa esquema, conexão ou servidor.
export function blocoLigado(espaco: { blocosLigados?: readonly BlocoId[] } | null | undefined, bloco: BlocoId): boolean {
  return BLOCOS.includes(bloco) && espaco?.blocosLigados?.includes(bloco) === true
}

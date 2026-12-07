import type { PapelMembro } from '../blocos/nucleo/index.ts'

const PERMISSOES: Record<PapelMembro, readonly PapelMembro[]> = {
  equipe: ['equipe'],
  dono: ['equipe', 'dono'],
  rahz: ['equipe', 'dono', 'rahz'],
}

export function papelAtendeMinimo(papel: unknown, minimo: unknown): boolean {
  if (typeof papel !== 'string' || !Object.hasOwn(PERMISSOES, papel)) return false
  return PERMISSOES[papel as PapelMembro].some((permitido) => permitido === minimo)
}

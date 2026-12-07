import { parsePhoneNumberFromString } from 'libphonenumber-js/min'

export function normalizarTelefoneE164(entrada: string): string | null {
  const limpo = entrada.trim()
  if (!limpo) return null

  const direto = parsePhoneNumberFromString(limpo, 'BR')
  if (direto?.isValid()) {
    return direto.number
  }

  // Aceita número com DDI 55 sem o sinal "+" (ex.: "5521999990000" ou "55 (21) 99999-0000").
  if (!limpo.startsWith('+')) {
    const digitos = limpo.replace(/\D/g, '')
    if (digitos.startsWith('55') && (digitos.length === 12 || digitos.length === 13)) {
      const comDdi = parsePhoneNumberFromString(`+${digitos}`, 'BR')
      if (comDdi?.isValid()) {
        return comDdi.number
      }
    }
  }

  return null
}

import { parsePhoneNumberFromString } from 'libphonenumber-js/min'

// O WhatsApp entrega celular brasileiro com ou sem o nono dígito. Serve só para comparar: os dois lados passam por
// aqui. Telefone fixo começa em 2 a 5 e não ganha dígito. A mesma regra existe no banco em privado.telefone_whatsapp.
export function telefoneWhatsappCanonico(telefone: string): string {
  const digitos = telefone.replace(/\D/g, '')
  return `+${digitos.replace(/^55(\d{2})([6-9]\d{7})$/, (_tudo, ddd: string, numero: string) => `55${ddd}9${numero}`)}`
}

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

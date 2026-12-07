import type { GeneroTermo } from '../pacotes/tipos.ts'
import { flexaoPorGenero } from './implantacao.ts'

// Número do WhatsApp da Rahz (só dígitos, país + DDD). Enquanto null, abre https://wa.me/?text=...
export const NUMERO_WHATSAPP_RAHZ: string | null = null

export const ROTULO_TELA_GENERICO = 'Início'
export const ROTULO_BOTAO_FALAR_RAHZ = 'Falar com a Rahz'

export interface DadosMensagemSuporteRahz {
  nomeTela: string
  nomeEspaco?: string | null
  generoEspaco?: GeneroTermo
}

export function gerarMensagemSuporteRahz({
  nomeTela,
  nomeEspaco,
  generoEspaco = 'f',
}: DadosMensagemSuporteRahz): string {
  const telaLimpa = nomeTela.trim() || ROTULO_TELA_GENERICO
  const espacoLimpo = typeof nomeEspaco === 'string' ? nomeEspaco.trim() : ''
  if (!espacoLimpo) {
    return `Olá, estou na tela ${telaLimpa}.`
  }
  const preposicao = flexaoPorGenero(generoEspaco, 'do', 'da')
  return `Olá, estou na tela ${telaLimpa} ${preposicao} ${espacoLimpo}.`
}

export function gerarLinkSuporteRahz(
  dados: DadosMensagemSuporteRahz,
  numero: string | null = NUMERO_WHATSAPP_RAHZ,
): string {
  const mensagem = gerarMensagemSuporteRahz(dados)
  const digitos = typeof numero === 'string' ? numero.replace(/\D/g, '') : ''
  const base = digitos ? `https://wa.me/${digitos}` : 'https://wa.me/'
  return `${base}?text=${encodeURIComponent(mensagem)}`
}

// Tipos, constantes e validações puras da tela de avaliação (REP.1), compartilhados entre servidor e telas.

import type { TrocasDicionarioEspaco } from '../pacotes/tipos.ts'

export const LIMITE_COMENTARIO_AVALIACAO = 1_000
export const NOTA_MINIMA_AVALIACAO = 1
export const NOTA_MAXIMA_AVALIACAO = 5

export const MOTIVOS_PEDIDO_AVALIACAO = [
  'manual',
  'troca_nivel',
  'tempo_vinculo',
  'evento',
  'outro',
] as const

export type MotivoPedidoAvaliacao = (typeof MOTIVOS_PEDIDO_AVALIACAO)[number]

export const CANAIS_PEDIDO_AVALIACAO = ['whatsapp', 'email', 'link', 'outro'] as const
export type CanalPedidoAvaliacao = (typeof CANAIS_PEDIDO_AVALIACAO)[number]

export const MENSAGEM_AVALIACAO_JA_REGISTRADA = 'Obrigado, sua avaliação já foi registrada'
export const MENSAGEM_PAGINA_AVALIACAO_NAO_ENCONTRADA = 'Página de avaliação não encontrada.'

export const TAMANHO_MINIMO_APELIDO = 3
export const TAMANHO_MAXIMO_APELIDO = 60
export const PADRAO_APELIDO_ESPACO = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const TAMANHO_MAXIMO_URL_GOOGLE = 500
export const RITMO_SEMANAL_CAMPANHA_AVALIACOES = 15

export interface AvaliacoesPorSemanaDto {
  semanaInicio: string
  semanaFim: string
  total: number
}

export interface ResumoCampanhaAvaliacoesDto {
  fuso: string
  escolaNome: string
  apelido: string | null
  caminhoLinkGeral: string | null
  urlAvaliacaoGoogle: string | null
  ritmoSemanalSugerido: number
  totalAvaliacoesLinkGeral: number
  avaliacoesPorSemana: AvaliacoesPorSemanaDto[]
  filaAssistida: {
    preparadas: number
    enviadas: number
  }
}

export function montarTextoGruposCampanhaAvaliacao(entrada: {
  escolaNome: string
  urlLinkGeral: string
  termoEspacoComArtigo: string
}): string {
  const escola = entrada.escolaNome.trim()
  const link = entrada.urlLinkGeral.trim()
  const espaco = entrada.termoEspacoComArtigo.trim()
  return [
    `Olá, pessoal! Como foi a experiência de vocês com ${escola}?`,
    '',
    `Se puderem responder a uma avaliação bem rápida, ajuda muito outras famílias a conhecerem ${espaco}:`,
    link,
    '',
    'Muito obrigado!',
  ].join('\n')
}

export function formatarIntervaloSemanaCampanha(semanaInicio: string, semanaFim: string): string {
  const inicio = semanaInicio.split('-')
  const fim = semanaFim.split('-')
  if (inicio.length !== 3 || fim.length !== 3) {
    return `${semanaInicio} a ${semanaFim}`
  }
  const [anoIni, mesIni, diaIni] = inicio
  const [anoFim, mesFim, diaFim] = fim
  if (anoIni === anoFim) {
    return `${diaIni}/${mesIni} a ${diaFim}/${mesFim}/${anoFim}`
  }
  return `${diaIni}/${mesIni}/${anoIni} a ${diaFim}/${mesFim}/${anoFim}`
}

// Lista fechada de domínios do Google aceitos para o perfil/avaliação (apenas https, sem credenciais nem porta).
export const DOMINIOS_AVALIACAO_GOOGLE_PERMITIDOS = new Set([
  'g.page',
  'maps.app.goo.gl',
  'google.com',
  'www.google.com',
  'search.google.com',
  'maps.google.com',
  'business.google.com',
  'google.com.br',
  'www.google.com.br',
  'maps.google.com.br',
])

const PADRAO_COR_HEX = /^#[0-9A-Fa-f]{6}$/

export interface MarcaPublicaAvaliacaoDto {
  corPrincipal: string | null
  logo: string | null
}

export interface ConteudoAvaliacaoPublicaDto {
  escola: string
  marca: MarcaPublicaAvaliacaoDto
  pacoteId: string
  dicionario: TrocasDicionarioEspaco
  jaRespondida: boolean
  // Endereço do perfil do Google disponível na tela "já registrada" do link pessoal (sem registrar novo clique).
  urlGoogle?: string | null
}

export interface RespostaEnvioAvaliacaoDto {
  ok: true
  respondidoEm: string
  urlGoogle: string | null
  cliqueToken: string | null
}

export interface ConfiguracaoReputacaoDto {
  apelido: string | null
  urlAvaliacaoGoogle: string | null
  caminhoLinkGeral: string | null
}

export interface AvaliacaoListadaDto {
  id: string
  pedidoId: string | null
  pessoaId: string | null
  origem: 'pessoal' | 'geral'
  nota: number
  comentario: string | null
  clicouGoogle: boolean
  clicouGoogleEm: string | null
  respondidoEm: string
}

export interface RespostaListaAvaliacoesDto {
  fuso: string
  avaliacoes: AvaliacaoListadaDto[]
}

export interface RespostaCriarPedidoAvaliacaoDto {
  pedido: {
    id: string
    pessoaId: string
    motivo: MotivoPedidoAvaliacao
    canal: CanalPedidoAvaliacao
    linkId: string
    enviadoEm: string
  }
  link: {
    id: string
    url: string
    expiraEm: string
  }
}

export function normalizarApelidoEspaco(bruto: string): string {
  return bruto.trim().toLowerCase()
}

export function ehApelidoEspacoValido(valor: string): boolean {
  if (valor.length < TAMANHO_MINIMO_APELIDO || valor.length > TAMANHO_MAXIMO_APELIDO) {
    return false
  }
  return PADRAO_APELIDO_ESPACO.test(valor)
}

function contemCaractereControleOuEspaco(texto: string): boolean {
  for (let i = 0; i < texto.length; i += 1) {
    const codigo = texto.charCodeAt(i)
    if (codigo <= 0x20 || codigo === 0x7f) return true
  }
  return /\s/.test(texto)
}

export function validarUrlAvaliacaoGoogle(bruta: string): string | null {
  const limpa = bruta.trim()
  if (!limpa || limpa.length > TAMANHO_MAXIMO_URL_GOOGLE) return null
  if (contemCaractereControleOuEspaco(limpa)) return null
  let parsed: URL
  try {
    parsed = new URL(limpa)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password || parsed.port) return null
  const host = parsed.hostname.toLowerCase()
  if (!DOMINIOS_AVALIACAO_GOOGLE_PERMITIDOS.has(host)) return null
  const primeiroSegmentoBruto = parsed.pathname.toLowerCase().replace(/^\/+/, '').split('/', 1)[0] ?? ''
  if (primeiroSegmentoBruto === 'url' || primeiroSegmentoBruto === 'amp') return null
  try {
    const primeiroSegmentoDecodificado = decodeURIComponent(primeiroSegmentoBruto).toLowerCase()
    if (
      primeiroSegmentoDecodificado === 'url' ||
      primeiroSegmentoDecodificado === 'amp' ||
      primeiroSegmentoDecodificado.startsWith('url/') ||
      primeiroSegmentoDecodificado.startsWith('amp/')
    ) {
      return null
    }
  } catch {
    return null
  }
  return parsed.toString()
}

export function sanitizarCorMarcaPublica(valor: string | null | undefined): string | null {
  if (!valor) return null
  const limpa = valor.trim()
  return PADRAO_COR_HEX.test(limpa) ? limpa.toUpperCase() : null
}

export function sanitizarLogoMarcaPublica(valor: string | null | undefined): string | null {
  if (!valor) return null
  const limpa = valor.trim()
  if (!limpa || limpa.length > 500 || contemCaractereControleOuEspaco(limpa)) return null
  try {
    const parsed = new URL(limpa)
    if (parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
    return parsed.toString()
  } catch {
    return null
  }
}

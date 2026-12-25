// Tipos e helpers compartilhados dos termos e aceites (DOC.1, DOC.2 e DOC.3), usados pelo servidor e pela tela.

import type { FuncaoTradutorTermos } from './dicionario.ts'

export const TIPOS_TERMO = ['consentimento_dados', 'uso_imagem', 'mensagens', 'viagem', 'outro'] as const
export type TipoTermo = (typeof TIPOS_TERMO)[number]

// Só o próprio responsável aceita, pelo link (DOC.2). Decisão de 28/11: sem registro presencial pela equipe.
export const CANAIS_ACEITE = ['link'] as const
export type CanalAceite = (typeof CANAIS_ACEITE)[number]

export const LIMITE_TEXTO_TERMO = 20_000

export const ROTULO_CURTO_TIPO_TERMO: Readonly<Record<TipoTermo, string>> = {
  consentimento_dados: 'Consentimento',
  uso_imagem: 'Uso de imagem',
  mensagens: 'Mensagens',
  viagem: 'Viagem',
  outro: 'Termo',
}

export interface ModeloMensagemLinkAceite {
  readonly um: string
  readonly varios: string
}

export const MODELO_MENSAGEM_LINK_ACEITE_PADRAO: ModeloMensagemLinkAceite = {
  um: 'Olá, {responsavel}! Para {vinculo} de {crianca}, precisamos do seu aceite: {link}',
  varios: 'Olá, {responsavel}! Para {vinculos} de {criancas}, precisamos do seu aceite: {link}',
}

export const MODELO_MENSAGEM_LINK_ACEITE_OPCIONAL: ModeloMensagemLinkAceite = {
  um: 'Olá, {responsavel}! Sobre os termos opcionais da sua família ({crianca}), você decide se deseja aceitar. Consulte o link: {link}',
  varios: 'Olá, {responsavel}! Sobre os termos opcionais da sua família ({criancas}), você decide se deseja aceitar. Consulte o link: {link}',
}

export interface VersaoTermoDto {
  id: string
  versao: number
  texto: string
  publicadaEm: string
}

// Item de GET /api/documentos/termos: o termo com a versão vigente (a de número mais alto).
export interface TermoDto {
  id: string
  tipo: TipoTermo
  titulo: string
  obrigatorio: boolean
  exigeConfirmacao?: boolean
  versaoAtual: VersaoTermoDto
}

// Situação de um termo obrigatório para uma pessoa: pendente quando ninguém aceitou a versão vigente por ela.
export interface SituacaoTermoDto {
  termoId: string
  tipo: TipoTermo
  titulo: string
  versaoAtual: number
  versaoAceita: number | null
  aceitoEm: string | null
  pendente: boolean
}

export interface SituacaoAceitesRespostaDto {
  termos: SituacaoTermoDto[]
  fuso?: string
}

// Página pública do link de aceite (DOC.2). Só o primeiro nome de cada criança sai do banco.
export interface TermoPendenteLinkDto {
  obrigatorio?: boolean
  exigeConfirmacao?: boolean
  termoVersaoId: string
  titulo: string
  versao: number
  texto: string
}

export interface CriancaAceiteLinkDto {
  id: string
  primeiroNome: string
  pendentes: TermoPendenteLinkDto[]
}

export interface ConteudoAceiteLinkDto {
  escola: string
  criancas: CriancaAceiteLinkDto[]
  pessoal?: { referenciaCriancaId: string; pendentes: TermoPendenteLinkDto[] }
}

export interface RespostaAceiteLinkDto {
  aceitoEm: string
}

// Lista de pendências por família e envio de link (DOC.3).
export interface CriancaPendenteDto {
  id: string
  nome: string
  primeiroNome: string
  termosPendentes: number
}

export interface ResponsavelPendenteDto {
  id: string
  nome: string
  primeiroNome: string
  telefone: string | null
}

export interface FamiliaPendenteDto {
  id: string
  responsavel: ResponsavelPendenteDto | null
  criancas: CriancaPendenteDto[]
}

export interface RespostaPendentesDocumentosDto {
  fuso: string
  totalFamilias: number
  totalPessoas: number
  familias: FamiliaPendenteDto[]
}

export interface LinkAceiteGeradoDto {
  id: string
  url: string
  expiraEm: string
  responsavel: ResponsavelPendenteDto
  criancas: ReadonlyArray<{ id: string; primeiroNome: string }>
  mensagem: string
  linkWhatsApp: string | null
}

export const MENSAGEM_SEM_PENDENCIAS = 'Tudo certo: nenhum termo pendente'

export function extrairPrimeiroNome(nome: string): string {
  const limpo = nome.trim()
  if (!limpo) return ''
  return limpo.split(/\s+/)[0] ?? limpo
}

export function formatarListaPrimeirosNomes(nomes: readonly string[]): string {
  const primeiros = nomes.map(extrairPrimeiroNome).filter(Boolean)
  if (primeiros.length === 0) return ''
  if (primeiros.length === 1) return primeiros[0]!
  if (primeiros.length === 2) return `${primeiros[0]} e ${primeiros[1]}`
  return `${primeiros.slice(0, -1).join(', ')} e ${primeiros.at(-1)}`
}

export function montarMensagemLinkAceite(parametros: {
  modelo?: ModeloMensagemLinkAceite | null
  t: FuncaoTradutorTermos
  responsavelNome: string
  criancasNomes: readonly string[]
  link: string
}): string {
  const modelo = parametros.modelo ?? MODELO_MENSAGEM_LINK_ACEITE_PADRAO
  const primeirosCriancas = parametros.criancasNomes.map(extrairPrimeiroNome).filter(Boolean)
  const varios = primeirosCriancas.length > 1
  const textoBase = varios ? modelo.varios : modelo.um
  const responsavel = extrairPrimeiroNome(parametros.responsavelNome)
  const criancasTexto = formatarListaPrimeirosNomes(primeirosCriancas)
  const criancaTexto = primeirosCriancas[0] ?? ''

  return textoBase
    .replaceAll('{responsavel}', responsavel)
    .replaceAll('{vinculo}', parametros.t('vinculo', { artigo: true }))
    .replaceAll('{vinculos}', parametros.t('vinculo', { artigo: true, plural: true }))
    .replaceAll('{crianca}', criancaTexto)
    .replaceAll('{criancas}', criancasTexto)
    .replaceAll('{link}', parametros.link)
}

export function formatarDataHoraDocumentos(iso: string, fuso = 'America/Sao_Paulo'): string {
  const data = new Date(iso)
  if (Number.isNaN(data.getTime())) return iso
  try {
    const dia = data.toLocaleDateString('pt-BR', { timeZone: fuso })
    const hora = data.toLocaleTimeString('pt-BR', { timeZone: fuso, hour: '2-digit', minute: '2-digit' })
    return `${dia} ${hora}`
  } catch {
    const dia = data.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
    const hora = data.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
    return `${dia} ${hora}`
  }
}

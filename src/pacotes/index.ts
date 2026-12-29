import type { DefinicaoModeloMensagemPacote } from '../lib/comunicacao.ts'
import { PACOTE_ARTES_MARCIAIS } from './artes-marciais/index.ts'
import {
  MOTIVOS_DESCONTO,
  MOTIVOS_SAIDA_VINCULO,
  TIPOS_ORGANIZACAO,
  TIPOS_RELACAO,
  type CampoExtraDefinicao,
  type CartaoIndicadorPacote,
  type ConfiguracaoRetencaoPacote,
  type MotivoDesconto,
  type MotivoSaidaVinculo,
  type Pacote,
  type RegraContatoPessoa,
  type TipoEventoPacote,
  type TipoOrganizacao,
  type TipoRelacao,
} from './tipos.ts'

export { PACOTE_ARTES_MARCIAIS }
export * from './tipos.ts'

export const PACOTES_POR_ID: Readonly<Record<string, Pacote>> = {
  [PACOTE_ARTES_MARCIAIS.id]: PACOTE_ARTES_MARCIAIS,
}

export function obterPacote(pacoteId?: string): Pacote | undefined {
  if (!pacoteId) return undefined
  return PACOTES_POR_ID[pacoteId]
}

export function obterRegraContatoPacote(
  pacote?: Pick<Pacote, 'configuracao'>,
): RegraContatoPessoa {
  return pacote?.configuracao.pessoas?.contato ?? 'proprio'
}

export function obterTiposOrganizacaoPacote(
  pacote?: Pick<Pacote, 'configuracao'>,
): readonly TipoOrganizacao[] {
  const tipos = pacote?.configuracao.pessoas?.tiposOrganizacao
  return tipos && tipos.length > 0 ? tipos : TIPOS_ORGANIZACAO
}

export function obterTiposRelacaoPacote(
  pacote?: Pick<Pacote, 'configuracao'>,
): readonly TipoRelacao[] {
  const tipos = pacote?.configuracao.pessoas?.tiposRelacao
  return tipos && tipos.length > 0 ? tipos : TIPOS_RELACAO
}

export function obterMotivosSaidaPacote(
  pacote?: Pick<Pacote, 'configuracao'>,
): readonly MotivoSaidaVinculo[] {
  const motivos = pacote?.configuracao.pessoas?.motivosSaida
  return motivos && motivos.length > 0 ? motivos : MOTIVOS_SAIDA_VINCULO
}

export function obterMotivosDescontoPacote(
  pacote?: Pick<Pacote, 'configuracao'>,
): readonly MotivoDesconto[] {
  const motivos = pacote?.configuracao.dinheiro?.motivosDesconto
  return motivos && motivos.length > 0 ? motivos : MOTIVOS_DESCONTO
}

export function obterCamposExtrasPessoaPacote(
  pacote?: Pick<Pacote, 'camposExtras'>,
): readonly CampoExtraDefinicao[] {
  const campos = pacote?.camposExtras?.pessoa
  return campos && campos.length > 0 ? campos : []
}

export function obterCamposExtrasInscricaoPacote(
  pacote?: Pick<Pacote, 'camposExtras'>,
): readonly CampoExtraDefinicao[] {
  return pacote?.camposExtras?.inscricao ?? []
}

export function obterTiposEventoPacote(
  pacote?: Pick<Pacote, 'configuracao'>,
): readonly TipoEventoPacote[] {
  return pacote?.configuracao.eventos?.tipos ?? []
}

export function obterModelosMensagemPacote(
  pacote?: Pick<Pacote, 'configuracao'>,
): readonly DefinicaoModeloMensagemPacote[] {
  const modelos = pacote?.configuracao.comunicacao?.modelos
  return modelos && modelos.length > 0 ? modelos : []
}

// Sem configuração no pacote, o cálculo de afastamento não roda e o alerta não aparece (RET.2).
export function obterConfiguracaoRetencaoPacote(
  pacote?: Pick<Pacote, 'configuracao'>,
): ConfiguracaoRetencaoPacote | undefined {
  return pacote?.configuracao.retencao
}

export function obterCartoesIndicadorPacote(
  pacote?: Pick<Pacote, 'cartoesIndicador'>,
): readonly CartaoIndicadorPacote[] {
  const cartoes = pacote?.cartoesIndicador
  return cartoes && cartoes.length > 0 ? cartoes : []
}

import {
  calcularDiferencaDiasIso,
  ehDataIsoValida,
  formatarDataIsoBr,
  obterDiaIsoNoFuso,
  type FormaRecebimento,
} from './dinheiro.ts'

export const ESCOPOS_LISTA_CONTAS_PAGAR = ['proximos_30_dias', 'pagas', 'todas'] as const
export type EscopoListaContasPagar = (typeof ESCOPOS_LISTA_CONTAS_PAGAR)[number]

export const ROTULOS_ESCOPO_CONTAS_PAGAR: Readonly<Record<EscopoListaContasPagar, string>> = {
  proximos_30_dias: 'Próximos 30 dias',
  pagas: 'Pagas',
  todas: 'Todas',
}

export const TIPOS_FAVORECIDO_CONTA = ['organizacao', 'pessoa', 'texto'] as const
export type TipoFavorecidoConta = (typeof TIPOS_FAVORECIDO_CONTA)[number]

export const ROTULOS_TIPO_FAVORECIDO_CONTA: Readonly<Record<TipoFavorecidoConta, string>> = {
  organizacao: 'Organização',
  pessoa: 'Pessoa',
  texto: 'Texto livre',
}

export const JANELA_DIAS_CONTAS_PAGAR = 30
export const LIMITE_DESCRICAO_CONTA_PAGAR = 300
export const LIMITE_FAVORECIDO_TEXTO_CONTA_PAGAR = 160
export const LIMITE_MAX_VALOR_CONTA_PAGAR_CENTAVOS = 100_000_000

export type SituacaoContaPagar = 'aberta' | 'paga' | 'cancelada'

export interface PagamentoContaPagarDto {
  id: string
  pagoEm: string
  valorCentavos: number
  forma: FormaRecebimento
}

export interface ContaPagarDto {
  id: string
  espacoId: string
  favorecidoPessoaId: string | null
  favorecidoOrganizacaoId: string | null
  favorecidoTexto: string | null
  favorecidoNome: string
  categoriaId: string
  categoriaTipo: string
  categoriaNome: string
  descricao: string | null
  valorCentavos: number
  vencimento: string
  recorrente: boolean
  recorrenciaOrigemId: string | null
  competencia: string
  situacao: SituacaoContaPagar
  criadoEm: string
  atualizadoEm: string
  pagamento: PagamentoContaPagarDto | null
}

export interface ListaContasPagarDto {
  contas: ContaPagarDto[]
  proximaPagina: number | null
  hoje: string
  ate: string
  fuso: string
}

export function obterRotuloContaPagar(conta: {
  descricao?: string | null
  favorecidoNome?: string | null
  categoriaNome?: string | null
}): string {
  const descricao = conta.descricao?.trim()
  if (descricao) return descricao
  const favorecido = conta.favorecidoNome?.trim()
  if (favorecido) return favorecido
  const categoria = conta.categoriaNome?.trim()
  if (categoria) return categoria
  return 'Conta a pagar'
}

export function formatarTituloContaAmanha(rotulo: string): string {
  return `Conta a pagar amanhã: ${rotulo.trim() || 'Conta a pagar'}`
}

export function contaEstaVencida(
  conta: Pick<ContaPagarDto, 'situacao' | 'vencimento'>,
  hojeIso: string,
): boolean {
  if (conta.situacao !== 'aberta') return false
  if (!ehDataIsoValida(conta.vencimento) || !ehDataIsoValida(hojeIso)) return false
  return conta.vencimento < hojeIso
}

export interface ClassificacaoVencimentoConta {
  vencida: boolean
  diasAtraso: number
  venceHoje: boolean
  venceAmanha: boolean
  rotuloPrazo: string
}

export function classificarVencimentoConta(
  conta: Pick<ContaPagarDto, 'situacao' | 'vencimento'>,
  hojeIso: string,
): ClassificacaoVencimentoConta {
  if (conta.situacao === 'paga') {
    return {
      vencida: false,
      diasAtraso: 0,
      venceHoje: false,
      venceAmanha: false,
      rotuloPrazo: 'Paga',
    }
  }
  if (conta.situacao === 'cancelada') {
    return {
      vencida: false,
      diasAtraso: 0,
      venceHoje: false,
      venceAmanha: false,
      rotuloPrazo: 'Cancelada',
    }
  }
  if (!ehDataIsoValida(conta.vencimento) || !ehDataIsoValida(hojeIso)) {
    return {
      vencida: false,
      diasAtraso: 0,
      venceHoje: false,
      venceAmanha: false,
      rotuloPrazo: 'Em aberto',
    }
  }

  const diff = calcularDiferencaDiasIso(hojeIso, conta.vencimento)
  if (diff < 0) {
    const diasAtraso = Math.abs(diff)
    return {
      vencida: true,
      diasAtraso,
      venceHoje: false,
      venceAmanha: false,
      rotuloPrazo: diasAtraso === 1 ? 'Vencida há 1 dia' : `Vencida há ${diasAtraso.toLocaleString('pt-BR')} dias`,
    }
  }
  if (diff === 0) {
    return {
      vencida: false,
      diasAtraso: 0,
      venceHoje: true,
      venceAmanha: false,
      rotuloPrazo: 'Vence hoje',
    }
  }
  if (diff === 1) {
    return {
      vencida: false,
      diasAtraso: 0,
      venceHoje: false,
      venceAmanha: true,
      rotuloPrazo: 'Vence amanhã',
    }
  }
  return {
    vencida: false,
    diasAtraso: 0,
    venceHoje: false,
    venceAmanha: false,
    rotuloPrazo: `Vence em ${diff.toLocaleString('pt-BR')} dias`,
  }
}

export function montarPagoEmIso(dataIso: string): string | null {
  if (!ehDataIsoValida(dataIso)) return null
  return `${dataIso}T12:00:00-03:00`
}

export function formatarDataPagamentoNoFuso(
  pagoEmIso: string,
  fuso = 'America/Sao_Paulo',
): string {
  try {
    return formatarDataIsoBr(obterDiaIsoNoFuso(pagoEmIso, fuso))
  } catch {
    return pagoEmIso
  }
}

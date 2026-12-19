export const ESTADOS_COBRANCA_PROVEDOR = [
  'criada',
  'confirmada',
  'recebida',
  'cancelada',
  'vencida',
  'estornada',
] as const
export type EstadoCobrancaProvedor = (typeof ESTADOS_COBRANCA_PROVEDOR)[number]

export const FORMAS_PAGAMENTO_PROVEDOR = ['pix', 'boleto', 'cartao', 'outro'] as const
export type FormaPagamentoProvedor = (typeof FORMAS_PAGAMENTO_PROVEDOR)[number]

export interface EntradaCriarClienteProvedor {
  espacoId: string
  pessoaId: string
  nome: string
  email?: string | null
  telefone?: string | null
  documento?: string | null
  chaveIdempotencia: string
}

export interface ResultadoClienteProvedor {
  idExterno: string
}

export interface EntradaCriarCobrancaProvedor {
  espacoId: string
  cobrancaId: string
  clienteIdExterno: string
  valorCentavos: number
  vencimento: string
  descricao: string
  // Na INT.2, toda criação de cobrança no provedor roda numa tarefa com chaveIdempotencia = cobrancaId (FUN.8).
  chaveIdempotencia: string
}

export interface ResultadoCobrancaProvedor {
  idExterno: string
  linkPagamento: string
  pixCopiaECola: string
  enderecoBoleto: string
  estado: EstadoCobrancaProvedor
}

export interface EntradaCancelarCobrancaProvedor {
  espacoId: string
  idExterno: string
  chaveIdempotencia: string
}

export interface ResultadoCancelamentoProvedor {
  idExterno: string
  cancelada: boolean
}

export interface EntradaConsultarCobrancaProvedor {
  espacoId: string
  idExterno: string
}

export interface ResultadoConsultaCobrancaProvedor {
  idExterno: string
  estado: EstadoCobrancaProvedor
  valorCentavos: number
  valorRecebidoCentavos: number | null
  taxaCentavos: number | null
  pagoEm: Date | null
  linkPagamento: string | null
  pixCopiaECola: string | null
  enderecoBoleto: string | null
}

export interface EntradaConferirAvisoProvedor {
  segredo: string
  corpoBruto: Uint8Array
  headers: Headers
}

export interface AvisoPagamentoTraduzido {
  // Identificador único do evento no provedor (chave de deduplicação em privado.avisos_recebidos).
  idEventoExterno: string
  // Identificador externo da cobrança no provedor.
  idExterno: string
  // Identificador externo do pagamento no provedor (chave de idempotência em recebimentos; padrão: idExterno).
  idPagamentoExterno?: string
  espacoId: string
  estado: EstadoCobrancaProvedor
  valorRecebidoCentavos: number | null
  taxaCentavos: number
  data: Date
  forma?: FormaPagamentoProvedor
}

export interface ProvedorPagamento {
  readonly nome: string
  criarCliente(entrada: EntradaCriarClienteProvedor): Promise<ResultadoClienteProvedor>
  criarCobranca(entrada: EntradaCriarCobrancaProvedor): Promise<ResultadoCobrancaProvedor>
  cancelarCobranca(entrada: EntradaCancelarCobrancaProvedor): Promise<ResultadoCancelamentoProvedor>
  consultar(entrada: EntradaConsultarCobrancaProvedor): Promise<ResultadoConsultaCobrancaProvedor | null>
  conferirAviso(entrada: EntradaConferirAvisoProvedor): Promise<boolean>
  traduzirAviso(corpo: Record<string, unknown>): AvisoPagamentoTraduzido | null
}

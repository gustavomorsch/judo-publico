import { z } from 'zod'
import { PROVEDOR_PAGAMENTO_FALSO_ID } from '../esquema.ts'
import {
  ESTADOS_COBRANCA_PROVEDOR,
  FORMAS_PAGAMENTO_PROVEDOR,
  type AvisoPagamentoTraduzido,
  type EntradaCancelarCobrancaProvedor,
  type EntradaConferirAvisoProvedor,
  type EntradaConsultarCobrancaProvedor,
  type EntradaCriarClienteProvedor,
  type EntradaCriarCobrancaProvedor,
  type EstadoCobrancaProvedor,
  type FormaPagamentoProvedor,
  type ProvedorPagamento,
  type ResultadoCancelamentoProvedor,
  type ResultadoClienteProvedor,
  type ResultadoCobrancaProvedor,
  type ResultadoConsultaCobrancaProvedor,
} from './porta.ts'

export const CABECALHO_ASSINATURA_PAGAMENTO_FALSO = 'X-Webhook-Assinatura'
const DOMINIO_PAGAMENTO_FALSO = 'https://pagamento-falso.teste.invalid'
const PADRAO_ASSINATURA_HEX = /^(?:sha256=)?([0-9a-f]{64})$/i
const PADRAO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PADRAO_DATA_ISO = /^\d{4}-\d{2}-\d{2}$/

const codificador = new TextEncoder()

export const esquemaAvisoPagamentoFalso = z.object({
  idEvento: z.string().trim().min(1).max(200),
  idExterno: z.string().trim().min(1).max(120),
  idPagamentoExterno: z.string().trim().min(1).max(200).optional(),
  espacoId: z.string().trim().regex(PADRAO_UUID),
  estado: z.enum(ESTADOS_COBRANCA_PROVEDOR),
  valorRecebidoCentavos: z.number().int().min(0).max(1_000_000_000).nullable(),
  taxaCentavos: z.number().int().min(0).max(100_000_000),
  data: z.iso.datetime({ offset: true }),
  forma: z.enum(FORMAS_PAGAMENTO_PROVEDOR).optional(),
}).strict()

export type AvisoPagamentoFalsoBruto = z.infer<typeof esquemaAvisoPagamentoFalso>

function bytesParaHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function hexParaBytes(hex: string): Uint8Array {
  const saida = new Uint8Array(hex.length / 2)
  for (let i = 0; i < saida.length; i += 1) {
    saida[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return saida
}

function copiarBytesParaBuffer(bytes: Uint8Array): ArrayBuffer {
  const copia = new Uint8Array(bytes.byteLength)
  copia.set(bytes)
  return copia.buffer
}

async function importarChaveHmac(
  segredo: string,
  usos: ReadonlyArray<'sign' | 'verify'>,
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    copiarBytesParaBuffer(codificador.encode(segredo)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [...usos],
  )
}

async function assinarHmacSha256(segredo: string, corpoBruto: Uint8Array): Promise<string> {
  const chave = await importarChaveHmac(segredo, ['sign'])
  const assinatura = await crypto.subtle.sign('HMAC', chave, copiarBytesParaBuffer(corpoBruto))
  return `sha256=${bytesParaHex(new Uint8Array(assinatura))}`
}

async function verificarHmacSha256(
  segredo: string,
  corpoBruto: Uint8Array,
  cabecalhoAssinatura: string | null | undefined,
): Promise<boolean> {
  if (!segredo || !cabecalhoAssinatura) return false
  const captura = PADRAO_ASSINATURA_HEX.exec(cabecalhoAssinatura.trim())
  if (!captura?.[1]) return false
  const assinaturaBytes = hexParaBytes(captura[1])
  const chave = await importarChaveHmac(segredo, ['verify'])
  return crypto.subtle.verify(
    'HMAC',
    chave,
    copiarBytesParaBuffer(assinaturaBytes),
    copiarBytesParaBuffer(corpoBruto),
  )
}

async function gerarIdentificadorDeterministico(prefixo: string, semente: string): Promise<string> {
  const digesto = await crypto.subtle.digest('SHA-256', copiarBytesParaBuffer(codificador.encode(semente)))
  const hexCurto = bytesParaHex(new Uint8Array(digesto)).slice(0, 24)
  return `${prefixo}_${hexCurto}`
}

function formatarCampoEmv(id: string, valor: string): string {
  return `${id}${String(valor.length).padStart(2, '0')}${valor}`
}

function calcularCrc16Ccitt(texto: string): string {
  let crc = 0xffff
  for (let i = 0; i < texto.length; i += 1) {
    crc ^= texto.charCodeAt(i) << 8
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff
      } else {
        crc = (crc << 1) & 0xffff
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0')
}

function montarPixCopiaEColaFalso(idExterno: string, valorCentavos: number): string {
  const valorTexto = (valorCentavos / 100).toFixed(2)
  const conta = formatarCampoEmv('00', 'br.gov.bcb.pix') + formatarCampoEmv('01', `teste-${idExterno}`)
  const semCrc =
    formatarCampoEmv('00', '01') +
    formatarCampoEmv('26', conta) +
    formatarCampoEmv('52', '0000') +
    formatarCampoEmv('53', '986') +
    formatarCampoEmv('54', valorTexto) +
    formatarCampoEmv('58', 'BR') +
    formatarCampoEmv('59', 'PROVEDOR FALSO TESTE') +
    formatarCampoEmv('60', 'SAO PAULO') +
    formatarCampoEmv('62', formatarCampoEmv('05', idExterno.slice(0, 25))) +
    '6304'
  return `${semCrc}${calcularCrc16Ccitt(semCrc)}`
}

export function montarAvisoPagamentoFalso(opcoes: {
  idEvento: string
  idExterno: string
  idPagamentoExterno?: string
  espacoId: string
  estado?: EstadoCobrancaProvedor
  valorRecebidoCentavos: number | null
  taxaCentavos?: number
  data?: Date
  forma?: FormaPagamentoProvedor
}): AvisoPagamentoFalsoBruto {
  const aviso: AvisoPagamentoFalsoBruto = {
    idEvento: opcoes.idEvento.trim(),
    idExterno: opcoes.idExterno.trim(),
    espacoId: opcoes.espacoId.trim(),
    estado: opcoes.estado ?? 'recebida',
    valorRecebidoCentavos: opcoes.valorRecebidoCentavos,
    taxaCentavos: opcoes.taxaCentavos ?? 0,
    data: (opcoes.data ?? new Date()).toISOString(),
    forma: opcoes.forma ?? 'pix',
  }
  if (opcoes.idPagamentoExterno !== undefined) {
    aviso.idPagamentoExterno = opcoes.idPagamentoExterno.trim()
  }
  return aviso
}

export async function assinarAvisoPagamentoFalso(
  segredo: string,
  aviso: AvisoPagamentoFalsoBruto,
): Promise<{ corpoTexto: string; corpoBruto: Uint8Array; assinatura: string }> {
  const corpoTexto = JSON.stringify(aviso)
  const corpoBruto = codificador.encode(corpoTexto)
  const assinatura = await assinarHmacSha256(segredo, corpoBruto)
  return { corpoTexto, corpoBruto, assinatura }
}

interface RegistroCobrancaFalsa {
  espacoId: string
  idExterno: string
  estado: EstadoCobrancaProvedor
  valorCentavos: number
  valorRecebidoCentavos: number | null
  taxaCentavos: number | null
  pagoEm: Date | null
  linkPagamento: string
  pixCopiaECola: string
  enderecoBoleto: string
}

export class ProvedorPagamentoFalso implements ProvedorPagamento {
  readonly nome = PROVEDOR_PAGAMENTO_FALSO_ID
  private readonly cobrancas = new Map<string, RegistroCobrancaFalsa>()
  private readonly clientes = new Map<string, string>()

  async criarCliente(entrada: EntradaCriarClienteProvedor): Promise<ResultadoClienteProvedor> {
    if (!PADRAO_UUID.test(entrada.espacoId) || !PADRAO_UUID.test(entrada.pessoaId)) {
      throw new Error('Identificadores inválidos para criar cliente no provedor.')
    }
    const chave = `${entrada.espacoId}:${entrada.chaveIdempotencia.trim()}`
    const existente = this.clientes.get(chave)
    if (existente) {
      return { idExterno: existente }
    }
    const idExterno = await gerarIdentificadorDeterministico('falso_cli', chave)
    this.clientes.set(chave, idExterno)
    return { idExterno }
  }

  async criarCobranca(entrada: EntradaCriarCobrancaProvedor): Promise<ResultadoCobrancaProvedor> {
    if (!PADRAO_UUID.test(entrada.espacoId) || !PADRAO_UUID.test(entrada.cobrancaId)) {
      throw new Error('Identificadores inválidos para criar cobrança no provedor.')
    }
    if (!Number.isInteger(entrada.valorCentavos) || entrada.valorCentavos <= 0) {
      throw new Error('Valor da cobrança inválido.')
    }
    if (!PADRAO_DATA_ISO.test(entrada.vencimento)) {
      throw new Error('Vencimento da cobrança inválido.')
    }

    const chave = `${entrada.espacoId}:${entrada.chaveIdempotencia.trim()}`
    const idExterno = await gerarIdentificadorDeterministico('falso_cob', chave)
    const existente = this.cobrancas.get(idExterno)
    if (existente) {
      return {
        idExterno: existente.idExterno,
        linkPagamento: existente.linkPagamento,
        pixCopiaECola: existente.pixCopiaECola,
        enderecoBoleto: existente.enderecoBoleto,
        estado: existente.estado,
      }
    }

    const linkPagamento = `${DOMINIO_PAGAMENTO_FALSO}/cobrancas/${idExterno}`
    const pixCopiaECola = montarPixCopiaEColaFalso(idExterno, entrada.valorCentavos)
    const enderecoBoleto = `${DOMINIO_PAGAMENTO_FALSO}/boletos/${idExterno}.pdf`

    const registro: RegistroCobrancaFalsa = {
      espacoId: entrada.espacoId,
      idExterno,
      estado: 'criada',
      valorCentavos: entrada.valorCentavos,
      valorRecebidoCentavos: null,
      taxaCentavos: null,
      pagoEm: null,
      linkPagamento,
      pixCopiaECola,
      enderecoBoleto,
    }
    this.cobrancas.set(idExterno, registro)

    return {
      idExterno: registro.idExterno,
      linkPagamento: registro.linkPagamento,
      pixCopiaECola: registro.pixCopiaECola,
      enderecoBoleto: registro.enderecoBoleto,
      estado: registro.estado,
    }
  }

  async cancelarCobranca(
    entrada: EntradaCancelarCobrancaProvedor,
  ): Promise<ResultadoCancelamentoProvedor> {
    const registro = this.cobrancas.get(entrada.idExterno)
    if (!registro || registro.espacoId !== entrada.espacoId) {
      return { idExterno: entrada.idExterno, cancelada: false }
    }
    if (registro.estado === 'recebida') {
      return { idExterno: entrada.idExterno, cancelada: false }
    }
    registro.estado = 'cancelada'
    return { idExterno: entrada.idExterno, cancelada: true }
  }

  async consultar(
    entrada: EntradaConsultarCobrancaProvedor,
  ): Promise<ResultadoConsultaCobrancaProvedor | null> {
    const registro = this.cobrancas.get(entrada.idExterno)
    if (!registro || registro.espacoId !== entrada.espacoId) {
      return null
    }
    return {
      idExterno: registro.idExterno,
      estado: registro.estado,
      valorCentavos: registro.valorCentavos,
      valorRecebidoCentavos: registro.valorRecebidoCentavos,
      taxaCentavos: registro.taxaCentavos,
      pagoEm: registro.pagoEm,
      linkPagamento: registro.linkPagamento,
      pixCopiaECola: registro.pixCopiaECola,
      enderecoBoleto: registro.enderecoBoleto,
    }
  }

  async conferirAviso(entrada: EntradaConferirAvisoProvedor): Promise<boolean> {
    return verificarHmacSha256(
      entrada.segredo,
      entrada.corpoBruto,
      entrada.headers.get(CABECALHO_ASSINATURA_PAGAMENTO_FALSO),
    )
  }

  traduzirAviso(corpo: Record<string, unknown>): AvisoPagamentoTraduzido | null {
    const validado = esquemaAvisoPagamentoFalso.safeParse(corpo)
    if (!validado.success) {
      return null
    }
    const data = new Date(validado.data.data)
    if (Number.isNaN(data.getTime())) {
      return null
    }
    return {
      idEventoExterno: validado.data.idEvento,
      idExterno: validado.data.idExterno,
      ...(validado.data.idPagamentoExterno !== undefined
        ? { idPagamentoExterno: validado.data.idPagamentoExterno }
        : {}),
      espacoId: validado.data.espacoId,
      estado: validado.data.estado,
      valorRecebidoCentavos: validado.data.valorRecebidoCentavos,
      taxaCentavos: validado.data.taxaCentavos,
      data,
      forma: validado.data.forma,
    }
  }
}

export function criarProvedorPagamentoFalso(): ProvedorPagamentoFalso {
  return new ProvedorPagamentoFalso()
}

export const PROVEDOR_PAGAMENTO_FALSO = criarProvedorPagamentoFalso()

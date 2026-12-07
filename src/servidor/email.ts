import type { Bindings } from './bindings.ts'

export const URL_RESEND_EMAILS = 'https://api.resend.com/emails'
export const DOMINIO_REMETENTE_PERMITIDO = 'envio.mtd.management'

export type AmbienteEmail = Pick<Bindings, 'RESEND_API_KEY' | 'EMAIL_REMETENTE'>
export type FetchEmail = (input: string, init?: RequestInit) => Promise<Response>

export class ErroEnvioEmail extends Error {
  readonly code: string
  readonly status?: number

  constructor(code: string, message: string, status?: number) {
    super(message)
    this.name = 'ErroEnvioEmail'
    this.code = code
    this.status = status
  }
}

export function validarRemetente(remetenteBruto?: string): string {
  const remetente = remetenteBruto?.trim()
  if (!remetente) {
    throw new ErroEnvioEmail('EMAIL_REMETENTE_AUSENTE', 'Remetente de e-mail não configurado.')
  }

  const matchComNome = remetente.match(/^[^<>@\r\n]+<([^<>\s@\r\n]+@[^<>\s@\r\n]+)>$/)
  const endereco = matchComNome ? matchComNome[1] : remetente
  if (/[\r\n]/.test(remetente) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(endereco)) {
    throw new ErroEnvioEmail('EMAIL_REMETENTE_INVALIDO', 'Remetente de e-mail inválido.')
  }

  const dominio = endereco.split('@')[1]?.toLowerCase()
  if (dominio !== DOMINIO_REMETENTE_PERMITIDO) {
    throw new ErroEnvioEmail('EMAIL_REMETENTE_INVALIDO', 'Domínio do remetente não permitido.')
  }

  return remetente
}

export async function enviarCodigoEmail(opcoes: {
  env?: AmbienteEmail
  email: string
  codigo: string
  fetchImpl?: FetchEmail
}): Promise<void> {
  const remetente = validarRemetente(opcoes.env?.EMAIL_REMETENTE)
  const chave = opcoes.env?.RESEND_API_KEY?.trim()
  if (!chave) {
    throw new ErroEnvioEmail('RESEND_CHAVE_AUSENTE', 'Chave do provedor de e-mail não configurada.')
  }

  const fetchImpl = opcoes.fetchImpl ?? ((url: string, init?: RequestInit) => fetch(url, init))
  const resposta = await fetchImpl(URL_RESEND_EMAILS, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${chave}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: remetente,
      to: [opcoes.email],
      subject: 'Seu código de acesso',
      text: [
        'Use este código para entrar na Rahz Escola:',
        '',
        opcoes.codigo,
        '',
        'O código vale por 10 minutos e aceita até 5 tentativas.',
        'Se você não pediu este acesso, pode ignorar esta mensagem.',
      ].join('\n'),
      html: `<p>Use este código para entrar na Rahz Escola:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px;">${opcoes.codigo}</p><p>O código vale por 10 minutos e aceita até 5 tentativas.</p><p>Se você não pediu este acesso, pode ignorar esta mensagem.</p>`,
    }),
  })

  if (!resposta.ok) {
    throw new ErroEnvioEmail('RESEND_ERRO', 'Não foi possível enviar o e-mail de acesso.', resposta.status)
  }
}

export function validarDestinatarioOperacao(destinatarioBruto?: string): string {
  const destinatario = destinatarioBruto?.trim()
  if (!destinatario) {
    throw new ErroEnvioEmail('EMAIL_ALERTAS_AUSENTE', 'Destinatário de alertas de operação não configurado.')
  }
  if (/[\r\n]/.test(destinatario) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(destinatario)) {
    throw new ErroEnvioEmail('EMAIL_ALERTAS_INVALIDO', 'Destinatário de alertas de operação inválido.')
  }
  return destinatario
}

export async function enviarAlertaConsumoEmail(opcoes: {
  env?: AmbienteEmail & Pick<Bindings, 'EMAIL_ALERTAS_OPERACAO'>
  destinatario?: string
  chaveIdempotencia: string
  diaUtc: string
  percentual: number
  valorMedido: number
  limiteReferencia: number
  simulacao?: boolean
  fetchImpl?: FetchEmail
}): Promise<void> {
  const remetente = validarRemetente(opcoes.env?.EMAIL_REMETENTE)
  const destinatario = validarDestinatarioOperacao(
    opcoes.destinatario ?? opcoes.env?.EMAIL_ALERTAS_OPERACAO,
  )
  const chave = opcoes.env?.RESEND_API_KEY?.trim()
  if (!chave) {
    throw new ErroEnvioEmail('RESEND_CHAVE_AUSENTE', 'Chave do provedor de e-mail não configurada.')
  }

  const prefixoAssunto = opcoes.simulacao ? '[SIMULAÇÃO DE TESTE] ' : ''
  const assunto = `${prefixoAssunto}Cloudflare Workers em ${opcoes.percentual}% da cota diária (${opcoes.diaUtc} UTC)`
  const avisoSimulacao = opcoes.simulacao
    ? 'AVISO: este e-mail foi gerado por uma simulação controlada em ambiente de teste.\n\n'
    : ''
  const corpoTexto = [
    `${avisoSimulacao}O consumo diário acumulado dos Workers da conta atingiu ${opcoes.percentual}% da cota de referência.`,
    '',
    `Dia UTC: ${opcoes.diaUtc}`,
    `Requisições medidas (GraphQL Analytics, conta inteira): ${opcoes.valorMedido}`,
    `Cota diária de referência: ${opcoes.limiteReferencia}`,
    '',
    'Observações importantes:',
    '- A medição soma requisições de todos os Workers da conta desde 00:00 UTC (inclui HTTP e Cron Triggers; exclui arquivos estáticos servidos sem invocar Worker).',
    '- A API GraphQL usa amostragem adaptativa sob alto tráfego e a conferência roda de hora em hora na janela de 7h às 22h de Brasília.',
  ].join('\n')

  const fetchImpl = opcoes.fetchImpl ?? ((url: string, init?: RequestInit) => fetch(url, init))
  const resposta = await fetchImpl(URL_RESEND_EMAILS, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${chave}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': opcoes.chaveIdempotencia,
    },
    body: JSON.stringify({
      from: remetente,
      to: [destinatario],
      subject: assunto,
      text: corpoTexto,
    }),
    signal: AbortSignal.timeout(8_000),
  })

  if (!resposta.ok) {
    throw new ErroEnvioEmail('RESEND_ERRO', 'Não foi possível enviar o alerta de operação.', resposta.status)
  }
}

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

export interface ItemEmailFalhaRotina {
  id: string
  espacoId: string
  espacoNome: string
  rotinaNome: string
  tipo: string
  ultimoErro: string
  tentativas: number
  momentoFormatado: string
}

function formatarDiaIsoParaBr(diaIso: string): string {
  const match = diaIso.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return diaIso
  return `${match[3]}/${match[2]}/${match[1]}`
}

export function montarConteudoEmailFalhasRotinas(opcoes: {
  diaReferencia: string
  itens: ReadonlyArray<ItemEmailFalhaRotina>
  simulacao?: boolean
}): { assunto: string; texto: string } {
  const diaBr = formatarDiaIsoParaBr(opcoes.diaReferencia)
  const total = opcoes.itens.length
  const prefixoAssunto = opcoes.simulacao ? '[SIMULAÇÃO DE TESTE] ' : ''
  const incluiEnvio = opcoes.itens.some((item) => item.tipo === 'automacoes.envio')
  const assunto = incluiEnvio ? `${prefixoAssunto}Falhas de automações e rotinas em ${diaBr}: ${total}` : `${prefixoAssunto}Tarefas em desistiu em ${diaBr}: ${total}`
  const avisoSimulacao = opcoes.simulacao
    ? 'AVISO: este e-mail foi gerado em ambiente de teste.\n\n'
    : ''

  const blocosItens = opcoes.itens.map((item) =>
    [
      item.tipo.startsWith('automacoes.') || item.tipo === 'comunicacao.enviar_api' ? `- Espaço ID: ${item.espacoId}` : `- Espaço: ${item.espacoNome} (ID: ${item.espacoId})`,
      `  Rotina: ${item.rotinaNome} (${item.tipo})`,
      `  Erro: ${item.ultimoErro}`,
      item.tipo === 'automacoes.envio' ? `  Execução ID: ${item.id}` : `  Tarefa ID: ${item.id}`,
      `  Tentativas: ${item.tentativas}`,
      `  Momento: ${item.momentoFormatado}`,
    ].join('\n'),
  )

  const texto = [
    incluiEnvio ? `${avisoSimulacao}Falhas em aberto em ${diaBr}. Confira os envios no registro de automações de cada espaço.` :
    `${avisoSimulacao}Resumo diário das tarefas atualmente em "desistiu" em ${diaBr} (inclui pendências abertas de dias anteriores):`,
    '',
    ...blocosItens,
    '',
    'Abra /rahz/rotinas para conferir as falhas e usar "Tentar de novo".',
  ].join('\n')

  return { assunto, texto }
}

export async function enviarResumoFalhasRotinasEmail(opcoes: {
  env?: AmbienteEmail & Pick<Bindings, 'EMAIL_ALERTAS_OPERACAO'>
  destinatario?: string
  chaveIdempotencia: string
  diaReferencia: string
  itens: ReadonlyArray<ItemEmailFalhaRotina>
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

  const { assunto, texto } = montarConteudoEmailFalhasRotinas({
    diaReferencia: opcoes.diaReferencia,
    itens: opcoes.itens,
    simulacao: opcoes.simulacao,
  })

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
      text: texto,
    }),
    signal: AbortSignal.timeout(8_000),
  })

  if (!resposta.ok) {
    throw new ErroEnvioEmail(
      'RESEND_ERRO',
      'Não foi possível enviar o resumo diário de falhas das rotinas.',
      resposta.status,
    )
  }
}

// Aviso das segundas com o link do resumo da semana (GES.6). Sem números, nomes de pessoas nem dinheiro.
export async function enviarResumoSemanaEmail(opcoes: {
  env?: AmbienteEmail
  destinatario: string
  chaveIdempotencia: string
  espacoNome: string
  inicio: string
  fim: string
  link: string
  simulacao?: boolean
  fetchImpl?: FetchEmail
}): Promise<void> {
  const remetente = validarRemetente(opcoes.env?.EMAIL_REMETENTE)
  const chave = opcoes.env?.RESEND_API_KEY?.trim()
  if (!chave) {
    throw new ErroEnvioEmail('RESEND_CHAVE_AUSENTE', 'Chave do provedor de e-mail não configurada.')
  }

  // O assunto é um cabeçalho: quebra de linha no nome não pode chegar até ele.
  const nome = opcoes.espacoNome.replace(/\s+/g, ' ').trim()
  const periodo = `${formatarDiaIsoParaBr(opcoes.inicio)} a ${formatarDiaIsoParaBr(opcoes.fim)}`
  const prefixoAssunto = opcoes.simulacao ? '[SIMULAÇÃO DE TESTE] ' : ''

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
      to: [opcoes.destinatario],
      subject: `${prefixoAssunto}Resumo da semana: ${nome}`,
      text: [
        `O resumo de ${nome} na semana de ${periodo} está pronto.`,
        '',
        'Abra para ver os números, as metas e o que o sistema fez por você:',
        opcoes.link,
        '',
        'Por segurança, os números ficam só no aplicativo.',
      ].join('\n'),
    }),
    signal: AbortSignal.timeout(8_000),
  })
  if (resposta.ok) return

  // A chave já foi aceita com outro conteúdo (o nome do espaço mudou entre as tentativas): o aviso já saiu.
  if (resposta.status === 409) {
    const corpo = (await resposta.json().catch(() => null)) as { name?: string } | null
    if (corpo?.name === 'invalid_idempotent_request') return
  }
  throw new ErroEnvioEmail('RESEND_ERRO', 'Não foi possível enviar o resumo da semana.', resposta.status)
}

export interface HyperdriveBinding {
  connectionString: string
}

export interface RateLimitBinding {
  limit(opcoes: { key: string }): Promise<{ success: boolean }>
}

export interface Bindings {
  AMBIENTE?: string
  APP_URL?: string
  LIMITE_SAUDE?: RateLimitBinding
  LIMITE_WEBHOOK?: RateLimitBinding
  LIMITE_LINK_PUBLICO?: RateLimitBinding
  HYPERDRIVE?: HyperdriveBinding
  DATABASE_URL?: string
  BETTER_AUTH_SECRET?: string
  RESEND_API_KEY?: string
  EMAIL_REMETENTE?: string
  WEBHOOK_TESTE_SEGREDO?: string
  CONEXOES_CHAVE_CIFRA?: string
  WHATSAPP_APP_SEGREDO?: string
  WHATSAPP_WEBHOOK_TOKEN_VERIFICACAO?: string
  SENTRY_DSN?: string
  CLOUDFLARE_ACCOUNT_ID?: string
  CLOUDFLARE_ANALYTICS_TOKEN?: string
  EMAIL_ALERTAS_OPERACAO?: string
  CLOUDFLARE_COTA_DIARIA_REQUISICOES?: string
  ALERTA_CONSUMO_LIMIAR_PERCENTUAL?: string
}

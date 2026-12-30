// Preferências de recebimento de mensagens automáticas por pessoa e tipo (COM.7).
// Compartilhado entre servidor, blocos, pacotes e telas.

import { MODELO_TEXTO_LIVRE } from './comunicacao.ts'

export const TIPOS_PREFERENCIA_ENVIO = [
  'avisos',
  'lembretes_pagamento',
  'cuidado',
  'aniversario',
  'avaliacao',
] as const
export type TipoPreferenciaEnvio = (typeof TIPOS_PREFERENCIA_ENVIO)[number]

export const CANAIS_PREFERENCIA_ENVIO = ['whatsapp', 'dono', 'link'] as const
export type CanalPreferenciaEnvio = (typeof CANAIS_PREFERENCIA_ENVIO)[number]

export const ROTULOS_TIPO_PREFERENCIA_ENVIO: Readonly<Record<TipoPreferenciaEnvio, string>> = {
  avisos: 'Avisos',
  lembretes_pagamento: 'Lembretes de pagamento',
  cuidado: 'Cuidado e acompanhamento',
  aniversario: 'Aniversário',
  avaliacao: 'Avaliação',
}

export const MENSAGEM_PESSOA_SAIU_ASSISTIDO = 'Esta pessoa pediu para não receber mensagens'

const CONJUNTO_TIPOS_PREFERENCIA: ReadonlySet<string> = new Set(TIPOS_PREFERENCIA_ENVIO)

// Mapa único entre chave de modelo de mensagem e tipo de preferência (COM.7).
// Modelo ausente deste mapa cai no tipo padrão "avisos".
export const MAPA_MODELO_TIPO_PREFERENCIA: Readonly<Record<string, TipoPreferenciaEnvio>> = {
  boas_vindas: 'avisos',
  campanha_avaliacao: 'avaliacao',
  consentimento: 'avisos',
  cuidado: 'cuidado',
  lembrete_antes: 'lembretes_pagamento',
  lembrete_depois: 'lembretes_pagamento',
  pesquisa_saida: 'cuidado',
  reativacao: 'cuidado',
  hello_world: 'avisos',
  [MODELO_TEXTO_LIVRE]: 'avisos',
}

export function ehTipoPreferenciaEnvio(valor: string): valor is TipoPreferenciaEnvio {
  return CONJUNTO_TIPOS_PREFERENCIA.has(valor)
}

export function resolverTipoPreferenciaEnvio(modeloOuTipo: string): TipoPreferenciaEnvio {
  const limpo = modeloOuTipo.trim()
  if (Object.hasOwn(MAPA_MODELO_TIPO_PREFERENCIA, limpo)) {
    return MAPA_MODELO_TIPO_PREFERENCIA[limpo]!
  }
  if (ehTipoPreferenciaEnvio(limpo)) {
    return limpo
  }
  return 'avisos'
}

export interface PreferenciaEnvioDto {
  tipo: TipoPreferenciaEnvio
  recebe: boolean
  alteradoEm: string | null
  canal: CanalPreferenciaEnvio | null
}

export interface RespostaPreferenciasEnvioDto {
  pessoaId: string
  preferencias: PreferenciaEnvioDto[]
}

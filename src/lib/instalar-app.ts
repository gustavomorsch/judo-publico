// Detecção pura de plataforma para instalação da PWA no celular (NUC.16).

export type PlataformaInstalacao =
  | 'standalone'
  | 'android-prompt'
  | 'android-sem-prompt'
  | 'ios-safari'
  | 'ios-outro-navegador'
  | 'outro'

export interface EntradaDeteccaoPlataforma {
  userAgent: string
  maxTouchPoints?: number
  standalone: boolean
  temPromptInstalacao: boolean
}

export const ID_ENCAIXE_INSTALAR_APP = 'nucleo.instalar_app'
export const TITULO_CARTAO_INSTALAR_APP = 'Instalar o app no celular'
export const MENSAGEM_IOS_OUTRO_NAVEGADOR = 'Abra este endereço no Safari para instalar'
export const MENSAGEM_APP_JA_INSTALADO = 'O app já está instalado neste aparelho'

const PADRAO_IOS_DISPOSITIVO = /iPhone|iPad|iPod/i
const PADRAO_IOS_NAVEGADOR_TERCEIRO =
  /(CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|YaBrowser|GSA\/|FBAN|FBAV|Instagram|Line\/)/i
const PADRAO_ANDROID = /Android/i

function ehDispositivoIos(userAgent: string, maxTouchPoints = 0): boolean {
  if (PADRAO_IOS_DISPOSITIVO.test(userAgent)) return true
  // iPadOS 13+ em modo desktop informa Macintosh com tela sensível ao toque.
  return /Macintosh/i.test(userAgent) && maxTouchPoints > 1
}

export function detectarPlataformaInstalacao(
  entrada: EntradaDeteccaoPlataforma,
): PlataformaInstalacao {
  if (entrada.standalone) {
    return 'standalone'
  }

  const ua = entrada.userAgent ?? ''

  if (ehDispositivoIos(ua, entrada.maxTouchPoints)) {
    const temOutroNavegador = PADRAO_IOS_NAVEGADOR_TERCEIRO.test(ua)
    const temSafari = /Safari\//i.test(ua) && /Version\//i.test(ua)
    if (temOutroNavegador || !temSafari) {
      return 'ios-outro-navegador'
    }
    return 'ios-safari'
  }

  if (entrada.temPromptInstalacao) {
    return 'android-prompt'
  }

  if (PADRAO_ANDROID.test(ua)) {
    return 'android-sem-prompt'
  }

  return 'outro'
}

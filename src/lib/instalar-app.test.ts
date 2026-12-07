import { describe, expect, it } from 'vitest'
import { detectarPlataformaInstalacao } from './instalar-app.ts'

const UA_ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
const UA_IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const UA_IPHONE_CHROME =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.108 Mobile/15E148 Safari/604.1'
const UA_IPHONE_FIREFOX =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/127.0 Mobile/15E148 Safari/605.1.15'
const UA_IPHONE_EDGE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/126.0.2592.61 Mobile/15E148 Safari/605.1.15'
const UA_IPHONE_OPERA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) OPiOS/16.0.0 Mobile/15E148 Safari/605.1.15'
const UA_IPHONE_WEBVIEW =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
const UA_MAC_SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
const UA_DESKTOP_CHROME =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

describe('detectarPlataformaInstalacao (NUC.16)', () => {
  it('retorna standalone sempre que o app já estiver aberto pelo ícone, independente do navegador', () => {
    for (const userAgent of [UA_ANDROID_CHROME, UA_IPHONE_SAFARI, UA_IPHONE_CHROME, UA_DESKTOP_CHROME]) {
      expect(
        detectarPlataformaInstalacao({
          userAgent,
          standalone: true,
          temPromptInstalacao: true,
        }),
      ).toBe('standalone')
    }
  })

  it('classifica Android com beforeinstallprompt como android-prompt e sem prompt como android-sem-prompt', () => {
    expect(
      detectarPlataformaInstalacao({
        userAgent: UA_ANDROID_CHROME,
        standalone: false,
        temPromptInstalacao: true,
      }),
    ).toBe('android-prompt')

    expect(
      detectarPlataformaInstalacao({
        userAgent: UA_ANDROID_CHROME,
        standalone: false,
        temPromptInstalacao: false,
      }),
    ).toBe('android-sem-prompt')
  })

  it('classifica Safari no iPhone e iPadOS (com toque) como ios-safari', () => {
    expect(
      detectarPlataformaInstalacao({
        userAgent: UA_IPHONE_SAFARI,
        standalone: false,
        temPromptInstalacao: false,
      }),
    ).toBe('ios-safari')

    expect(
      detectarPlataformaInstalacao({
        userAgent: UA_MAC_SAFARI,
        maxTouchPoints: 5,
        standalone: false,
        temPromptInstalacao: false,
      }),
    ).toBe('ios-safari')
  })

  it('classifica Chrome (CriOS), Firefox (FxiOS), Edge (EdgiOS), Opera (OPiOS) e webview no iPhone como ios-outro-navegador', () => {
    for (const userAgent of [
      UA_IPHONE_CHROME,
      UA_IPHONE_FIREFOX,
      UA_IPHONE_EDGE,
      UA_IPHONE_OPERA,
      UA_IPHONE_WEBVIEW,
    ]) {
      expect(
        detectarPlataformaInstalacao({
          userAgent,
          standalone: false,
          temPromptInstalacao: false,
        }),
      ).toBe('ios-outro-navegador')
    }
  })

  it('classifica desktop com prompt como android-prompt e desktop sem prompt como outro', () => {
    expect(
      detectarPlataformaInstalacao({
        userAgent: UA_DESKTOP_CHROME,
        standalone: false,
        temPromptInstalacao: true,
      }),
    ).toBe('android-prompt')

    expect(
      detectarPlataformaInstalacao({
        userAgent: UA_MAC_SAFARI,
        maxTouchPoints: 0,
        standalone: false,
        temPromptInstalacao: false,
      }),
    ).toBe('outro')

    expect(
      detectarPlataformaInstalacao({
        userAgent: UA_DESKTOP_CHROME,
        standalone: false,
        temPromptInstalacao: false,
      }),
    ).toBe('outro')
  })
})

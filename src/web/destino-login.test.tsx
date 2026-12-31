import { afterEach, describe, expect, it } from 'vitest'
import { esquecerDestinoLogin, guardarDestinoLogin, lerDestinoLogin } from './destino-login'

describe('destino depois do login (GES.6)', () => {
  afterEach(() => {
    window.sessionStorage.clear()
    window.history.replaceState(null, '', '/')
  })
  const guardarEm = (caminho: string) => {
    window.history.replaceState(null, '', caminho)
    guardarDestinoLogin()
    return lerDestinoLogin()
  }

  it('guarda o link do resumo da semana e esquece depois', () => {
    const link = '/resumo/semana/2026-S53?espaco=019a0000-0000-7000-8000-000000000001'
    expect(lerDestinoLogin()).toBe('/hoje')
    expect(guardarEm(link)).toBe(link)
    // Passar por outra tela não troca o destino.
    expect(guardarEm('/clientes')).toBe(link)
    esquecerDestinoLogin()
    expect(lerDestinoLogin()).toBe('/hoje')
  })

  it.each([
    '/clientes',
    '/resumo/semana/2026-S53?espaco=https://outro.example',
    '/resumo/semana/2026-S53?volta=//outro.example',
    '/resumo/semana/qualquer',
  ])('não guarda %s', (caminho) => {
    expect(guardarEm(caminho)).toBe('/hoje')
  })

  it('ignora valor adulterado no navegador', () => {
    window.sessionStorage.setItem('rahz:destino-login', 'https://outro.example/resumo/semana/2026-S53')
    expect(lerDestinoLogin()).toBe('/hoje')
  })
})

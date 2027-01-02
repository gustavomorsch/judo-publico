// O link do e-mail das segundas abre o app, que pode estar sem login (GES.6). O caminho fica guardado só nesta aba e só
// quando é o do resumo da semana, para a pessoa chegar nele depois do código em vez de cair no Hoje.
const CHAVE = 'rahz:destino-login'
const PADRAO = /^\/resumo\/semana\/20\d{2}-S\d{2}(\?espaco=[0-9a-f-]{36})?$/

export function guardarDestinoLogin(): void {
  const caminho = window.location.pathname + window.location.search
  if (!PADRAO.test(caminho)) return
  try {
    window.sessionStorage.setItem(CHAVE, caminho)
  } catch {
    // Sem sessionStorage, o login termina no Hoje, como sempre.
  }
}

export function lerDestinoLogin(): string | null {
  try {
    const caminho = window.sessionStorage.getItem(CHAVE)
    return caminho && PADRAO.test(caminho) ? caminho : null
  } catch {
    return null
  }
}

// Lê e apaga: o destino vale para uma navegação só, mesmo que a pessoa não possa abrir aquela tela.
export function usarDestinoLogin(padrao = '/hoje'): string {
  const destino = lerDestinoLogin() ?? padrao
  esquecerDestinoLogin()
  return destino
}

export function esquecerDestinoLogin(): void {
  try {
    window.sessionStorage.removeItem(CHAVE)
  } catch {
    // Nada foi guardado.
  }
}
